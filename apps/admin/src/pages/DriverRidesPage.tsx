/**
 * @ktt/admin / pages / DriverRidesPage —— 司机接单台（手机优先 H5 布局）。
 *
 * 布局：上方地图（乘客点 / 目的地 / 我自己），下方接单卡片列表。
 * 动作：联系乘客（号码仅此一次返回）、共享位置（上报给乘客端）、查看位置（仅本机）、完成关单。
 *
 * 合规边界（ARCH_SPEC v1.0.20）：不派单、不报价、不经手车费；首个联系即锁单。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Button, Empty, Space, Spin, Tag, Typography, message } from 'antd';
import { useNavigate } from 'react-router-dom';
import { driverFetch } from '../lib/driver-api.ts';
import { clearDriverSession, loadDriverSession } from '../lib/driver-session.ts';
import { formatDateTime } from '../lib/format.ts';
import { DriverLocationMap } from '../components/DriverLocationMap.tsx';

interface DriverRideRow {
  rideRequestId: string;
  originText: string;
  destinationText: string;
  passengerCount: number;
  locale: string;
  createdAt: string;
  expiresAt: string;
  contactedByMe: boolean;
  contactedByOther: boolean;
  originLat: number | null;
  originLng: number | null;
  destinationLat: number | null;
  destinationLng: number | null;
}

interface DriverRideListData {
  items: DriverRideRow[];
}

interface ContactData {
  rideRequestId: string;
  passengerPhone: string | null;
}

function getCurrentPosition(): Promise<{ latitude: number; longitude: number }> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('当前浏览器不支持定位'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
      () => reject(new Error('定位失败，请检查定位权限')),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 20000 },
    );
  });
}

function clockOf(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return pad(date.getHours()) + ':' + pad(date.getMinutes());
}

export function DriverRidesPage() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<DriverRideRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [phoneById, setPhoneById] = useState<Record<string, string>>({});
  /** 当前在地图上查看的单（不共享，仅本机查看）。 */
  const [activeId, setActiveId] = useState<string | null>(null);
  const [driverPoint, setDriverPoint] = useState<{ latitude: number; longitude: number } | null>(null);
  const [geoNotice, setGeoNotice] = useState<string | null>(null);
  /** 每单最近一次成功共享的时间：用于告诉司机「乘客此刻能不能看到我」。 */
  const [sharedAtById, setSharedAtById] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!loadDriverSession()) {
      navigate('/driver/login', { replace: true });
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const data = await driverFetch<DriverRideListData>('/driver/rides');
      setRows(data.items);
      setActiveId((prev) => (prev && data.items.some((item) => item.rideRequestId === prev) ? prev : data.items[0]?.rideRequestId ?? null));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '加载失败');
      if (!loadDriverSession()) navigate('/driver/login', { replace: true });
    } finally {
      setLoading(false);
    }
  }, [navigate]);

  /** 进页面先定位一次：地图上先有「我」，乘客点才有参照。 */
  const locateMe = useCallback(async (): Promise<void> => {
    try {
      setDriverPoint(await getCurrentPosition());
      setGeoNotice(null);
    } catch (cause) {
      setGeoNotice(cause instanceof Error ? cause.message : '定位失败');
    }
  }, []);

  useEffect(() => {
    if (!loadDriverSession()) {
      navigate('/driver/login', { replace: true });
      return;
    }
    void load();
    void locateMe();
    // 接单台轻量轮询：20 秒刷新一次，页面隐藏时不打扰。
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 20000);
    return () => window.clearInterval(timer);
  }, [load, locateMe, navigate]);

  const contact = async (row: DriverRideRow) => {
    setBusyId(row.rideRequestId);
    try {
      const data = await driverFetch<ContactData>('/driver/rides/' + row.rideRequestId + '/contact', {
        method: 'POST',
      });
      setPhoneById((prev) => ({ ...prev, [row.rideRequestId]: data.passengerPhone ?? '号码不可用' }));
      void message.success('已锁定该单，请尽快联系乘客');
      await load();
    } catch (cause) {
      void message.error(cause instanceof Error ? cause.message : '操作失败');
    } finally {
      setBusyId(null);
    }
  };

  const close = async (row: DriverRideRow) => {
    setBusyId(row.rideRequestId);
    try {
      await driverFetch('/driver/rides/' + row.rideRequestId + '/close', { method: 'POST' });
      void message.success('已标记完成');
      await load();
    } catch (cause) {
      void message.error(cause instanceof Error ? cause.message : '操作失败');
    } finally {
      setBusyId(null);
    }
  };

  /** 共享位置 = 把「我」的坐标上报给乘客端；失败时仍然保留本机坐标供地图使用。 */
  const share = async (row: DriverRideRow) => {
    setBusyId(row.rideRequestId);
    setGeoNotice(null);
    try {
      const position = await getCurrentPosition();
      setDriverPoint(position);
      await driverFetch('/driver/rides/' + row.rideRequestId + '/share-location', {
        method: 'POST',
        body: { latitude: position.latitude, longitude: position.longitude },
      });
      setSharedAtById((prev) => ({ ...prev, [row.rideRequestId]: clockOf(new Date()) }));
      setActiveId(row.rideRequestId);
      void message.success('位置已共享给乘客（短期内可见）');
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : '共享失败';
      setGeoNotice(text);
      void message.error(text);
    } finally {
      setBusyId(null);
    }
  };

  const activeRide = rows.find((row) => row.rideRequestId === activeId) ?? null;

  /**
   * 地图 props 必须是稳定引用：DriverLocationMap 的 marker effect 依赖这些对象，
   * 每次渲染新建 { lat, lng } 会让它反复 remove/add 标记（实测会把渲染线程拖住）。
   */
  const passengerPoint = useMemo(
    () =>
      activeRide && activeRide.originLat !== null && activeRide.originLng !== null
        ? { lat: activeRide.originLat, lng: activeRide.originLng }
        : null,
    [activeRide],
  );
  const destinationPoint = useMemo(
    () =>
      activeRide && activeRide.destinationLat !== null && activeRide.destinationLng !== null
        ? { lat: activeRide.destinationLat, lng: activeRide.destinationLng }
        : null,
    [activeRide],
  );
  const driverLat = driverPoint?.latitude ?? null;
  const driverLng = driverPoint?.longitude ?? null;
  const driverMarkerPoint = useMemo(
    () => (driverLat !== null && driverLng !== null ? { lat: driverLat, lng: driverLng } : null),
    [driverLat, driverLng],
  );

  return (
    <div className="driver-console" data-testid="driver-rides-page">
      <header className="driver-console__bar">
        <div className="driver-console__title">
          <Typography.Text strong>司机接单台</Typography.Text>
          <Typography.Text type="secondary" className="driver-console__count">
            {rows.length} 单可接
          </Typography.Text>
        </div>
        <Space size={6}>
          <Button size="small" data-testid="driver-refresh" onClick={() => void load()} loading={loading}>
            刷新
          </Button>
          <Button
            size="small"
            danger
            data-testid="driver-logout"
            onClick={() => {
              clearDriverSession();
              navigate('/driver/login', { replace: true });
            }}
          >
            退出
          </Button>
        </Space>
      </header>

      <section className="driver-console__map" data-testid="driver-console-map">
        <DriverLocationMap
          passenger={passengerPoint}
          destination={destinationPoint}
          driver={driverMarkerPoint}
          onEnableLocation={() => void locateMe()}
        />
        {geoNotice ? <Alert type="warning" showIcon message={geoNotice} style={{ marginTop: 8 }} /> : null}
      </section>

      <section className="driver-console__list" data-testid="driver-rides-list">
        {error ? <Alert data-testid="driver-rides-error" type="error" message={error} style={{ marginBottom: 10 }} /> : null}
        {loading && rows.length === 0 ? (
          <div style={{ padding: 24, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : rows.length === 0 ? (
          <Empty description="当前没有可接的叫车单" />
        ) : (
          rows.map((row) => {
            const isActive = row.rideRequestId === activeId;
            const sharedAt = sharedAtById[row.rideRequestId];
            return (
              <article
                key={row.rideRequestId}
                className={isActive ? 'driver-ride is-active' : 'driver-ride'}
                data-testid={'driver-ride-' + row.rideRequestId}
                onClick={() => setActiveId(row.rideRequestId)}
              >
                <div className="driver-ride__head">
                  <span className="driver-ride__route">{row.originText}</span>
                  <span className="driver-ride__arrow" aria-hidden="true">
                    →
                  </span>
                  <span className="driver-ride__route">{row.destinationText}</span>
                </div>
                <div className="driver-ride__meta">
                  <span>{formatDateTime(row.createdAt)} 发布</span>
                  <span>·</span>
                  <span>{row.passengerCount} 人</span>
                  <span>·</span>
                  <span>有效至 {formatDateTime(row.expiresAt)}</span>
                </div>
                <div className="driver-ride__tags">
                  {row.contactedByMe ? (
                    <Tag color="green">我已联系</Tag>
                  ) : row.contactedByOther ? (
                    <Tag>同行已联系</Tag>
                  ) : (
                    <Tag color="blue">可联系</Tag>
                  )}
                  {sharedAt ? <Tag color="cyan">已共享 {sharedAt}</Tag> : <Tag>未共享位置</Tag>}
                  {phoneById[row.rideRequestId] ? (
                    <Typography.Text copyable className="driver-ride__phone" data-testid={'driver-phone-' + row.rideRequestId}>
                      {phoneById[row.rideRequestId]}
                    </Typography.Text>
                  ) : null}
                </div>
                <div className="driver-ride__actions">
                  <Button
                    size="small"
                    type="primary"
                    data-testid={'driver-contact-' + row.rideRequestId}
                    loading={busyId === row.rideRequestId}
                    disabled={row.contactedByOther && !row.contactedByMe}
                    onClick={(event) => {
                      event.stopPropagation();
                      void contact(row);
                    }}
                  >
                    联系乘客
                  </Button>
                  <Button
                    size="small"
                    data-testid={'driver-share-' + row.rideRequestId}
                    loading={busyId === row.rideRequestId}
                    disabled={!row.contactedByMe}
                    onClick={(event) => {
                      event.stopPropagation();
                      void share(row);
                    }}
                  >
                    共享位置
                  </Button>
                  <Button
                    size="small"
                    data-testid={'driver-map-' + row.rideRequestId}
                    onClick={(event) => {
                      event.stopPropagation();
                      setActiveId(row.rideRequestId);
                      void locateMe();
                    }}
                  >
                    查看位置
                  </Button>
                  <Button
                    size="small"
                    data-testid={'driver-close-' + row.rideRequestId}
                    loading={busyId === row.rideRequestId}
                    disabled={!row.contactedByMe}
                    onClick={(event) => {
                      event.stopPropagation();
                      void close(row);
                    }}
                  >
                    完成
                  </Button>
                </div>
              </article>
            );
          })
        )}
        <p className="driver-console__hint">
          只展示已通过资质审核车辆可见的开放叫车单；不派单、不报价、不经手车费。「查看位置」只在本机显示，不会把您的位置共享给乘客——共享必须点「共享位置」。
        </p>
      </section>
    </div>
  );
}
