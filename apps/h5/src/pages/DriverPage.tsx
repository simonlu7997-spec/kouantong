/**
 * @ktt/h5 / pages / DriverPage —— 司机端：叫车单、地图与实时位置共享。
 *
 * 设计要点：
 *  - 司机令牌**仅驻内存**（ARCH_SPEC §6.3 规则 8）：刷新页面需重新登录，不写 localStorage。
 *  - 登录后即开启 watchPosition，地图上实时显示「我的位置」；
 *    点「开始实时共享」才按 8 秒节流上报给乘客端（每次上报刷新 30 分钟 TTL）。
 *  - 只有已联系该单的司机才能上报（服务端 P0-7 强制）；乘客端每 5 秒轮询。
 *  - 停止共享只停上报；关单 / 退出 / 卸载会同时停上报与定位监听。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Field, LocaleSwitcher } from '@ktt/ui';
import { useLocale } from '../lib/i18n.ts';
import { SUPPORTED_LOCALES } from '../index.ts';
import { apiFetch, ApiError } from '../lib/api.ts';
import { RideTrackMap, type TrackPoint } from '../components/RideTrackMap.tsx';

/** 上报节流：8 秒一次（乘客端 5 秒轮询，视觉上接近连续）。 */
const SHARE_INTERVAL_MS = 8_000;

interface DriverRideItem {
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

interface Coords {
  latitude: number;
  longitude: number;
}

function driverErrorText(caught: unknown, t: (key: string) => string): string {
  if (caught instanceof ApiError) {
    if (caught.code === 'KTT_1001') return t('driver.errAuth');
    if (caught.code === 'KTT_1002') return t('driver.errNotAllowed');
    if (caught.code === 'KTT_1004') return t('driver.errState');
    if (caught.code === 'NETWORK') return t('driver.errNetwork');
  }
  return t('driver.failed');
}

export function DriverPage() {
  const { locale, t, change } = useLocale();

  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [vehicleId, setVehicleId] = useState<string | null>(null);
  const [rides, setRides] = useState<DriverRideItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedRideId, setSelectedRideId] = useState<string | null>(null);

  const [liveCoords, setLiveCoords] = useState<Coords | null>(null);
  const [sharingRideId, setSharingRideId] = useState<string | null>(null);
  const [lastSentAt, setLastSentAt] = useState<Date | null>(null);

  const watchIdRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const latestCoordsRef = useRef<Coords | null>(null);
  const lastUiUpdateRef = useRef(0);
  const sharingRideIdRef = useRef<string | null>(null);
  const tokenRef = useRef<string | null>(null);

  const authHeaders = useCallback(
    (current: string | null): Record<string, string> =>
      current ? { authorization: 'Bearer ' + current } : {},
    [],
  );

  const loadRides = useCallback(
    async (current: string | null) => {
      if (!current) return;
      try {
        const data = await apiFetch<{ items: DriverRideItem[] }>('/driver/rides', {
          headers: authHeaders(current),
        });
        setRides(data.items ?? []);
      } catch (caught) {
        setError(driverErrorText(caught, t));
      }
    },
    [authHeaders, t],
  );

  /** 只停止上报（保留定位监听，地图继续显示我的位置）。 */
  const stopSharing = useCallback(() => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = null;
    sharingRideIdRef.current = null;
    setSharingRideId(null);
  }, []);

  /** 彻底停止：上报 + 定位监听（关单 / 退出 / 卸载）。 */
  const stopAll = useCallback(() => {
    stopSharing();
    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
    }
    watchIdRef.current = null;
    latestCoordsRef.current = null;
    setLiveCoords(null);
  }, [stopSharing]);

  useEffect(() => () => stopAll(), [stopAll]);

  // 登录后即开始定位：地图要能看到「我的位置」，不必等到开始共享。
  useEffect(() => {
    if (!token) return undefined;
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError(t('driver.geoUnsupported'));
      return undefined;
    }
    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const coords = { latitude: position.coords.latitude, longitude: position.coords.longitude };
        // 上报用的坐标始终保持最新；界面状态最多每 2 秒更新一次，避免高频 setState 造成卡顿。
        latestCoordsRef.current = coords;
        const now = Date.now();
        if (now - lastUiUpdateRef.current >= 2_000) {
          lastUiUpdateRef.current = now;
          setLiveCoords(coords);
        }
      },
      () => setError(t('driver.geoDenied')),
      { enableHighAccuracy: true, maximumAge: 3_000, timeout: 15_000 },
    );
    return () => {
      if (watchIdRef.current !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    };
  }, [token, t]);

  const startSharing = useCallback(
    (rideId: string) => {
      if (!tokenRef.current) return;
      stopSharing();
      sharingRideIdRef.current = rideId;
      setSharingRideId(rideId);
      setError(null);

      const push = async (): Promise<void> => {
        const coords = latestCoordsRef.current;
        const currentRide = sharingRideIdRef.current;
        const currentToken = tokenRef.current;
        if (!coords || !currentRide || !currentToken) return;
        try {
          await apiFetch('/driver/rides/' + currentRide + '/share-location', {
            method: 'POST',
            headers: authHeaders(currentToken),
            body: { latitude: coords.latitude, longitude: coords.longitude },
          });
          setLastSentAt(new Date());
        } catch (caught) {
          setError(driverErrorText(caught, t));
          if (caught instanceof ApiError && (caught.code === 'KTT_1004' || caught.code === 'KTT_1002')) {
            stopSharing();
          }
        }
      };

      void push();
      timerRef.current = window.setInterval(() => void push(), SHARE_INTERVAL_MS);
    },
    [authHeaders, stopSharing, t],
  );

  const login = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ vehicleId: string; accessToken: string }>('/driver/auth/login', {
        method: 'POST',
        body: { account: account.trim(), password },
      });
      setToken(data.accessToken);
      tokenRef.current = data.accessToken;
      setVehicleId(data.vehicleId);
      setPassword('');
      await loadRides(data.accessToken);
    } catch (caught) {
      setError(driverErrorText(caught, t));
    } finally {
      setLoading(false);
    }
  };

  const logout = (): void => {
    stopAll();
    setToken(null);
    tokenRef.current = null;
    setVehicleId(null);
    setRides([]);
    setSelectedRideId(null);
    setNotice(null);
  };

  const contactRide = async (rideId: string): Promise<void> => {
    if (!tokenRef.current) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ passengerPhone: string | null }>('/driver/rides/' + rideId + '/contact', {
        method: 'POST',
        headers: authHeaders(tokenRef.current),
        body: {},
      });
      setNotice(data.passengerPhone ? t('driver.phonePrefix') + ' ' + data.passengerPhone : t('driver.contacted'));
      setSelectedRideId(rideId);
      await loadRides(tokenRef.current);
    } catch (caught) {
      setError(driverErrorText(caught, t));
    } finally {
      setLoading(false);
    }
  };

  const closeRide = async (rideId: string): Promise<void> => {
    if (!tokenRef.current) return;
    setLoading(true);
    setError(null);
    try {
      await apiFetch('/driver/rides/' + rideId + '/close', {
        method: 'POST',
        headers: authHeaders(tokenRef.current),
        body: {},
      });
      if (sharingRideIdRef.current === rideId) stopSharing();
      await loadRides(tokenRef.current);
    } catch (caught) {
      setError(driverErrorText(caught, t));
    } finally {
      setLoading(false);
    }
  };

  // 已登录时轮询列表，及时看到新单与状态变化。
  useEffect(() => {
    if (!token) return undefined;
    // 列表（含乘客上车点坐标）刷新：20s → 8s，新单与坐标变化更及时。
    const timer = window.setInterval(() => void loadRides(tokenRef.current), 8_000);
    return () => window.clearInterval(timer);
  }, [token, loadRides]);

  const mapRide =
    rides.find((ride) => ride.rideRequestId === selectedRideId) ??
    rides.find((ride) => ride.contactedByMe) ??
    null;
  const originPoint: TrackPoint | null =
    mapRide && mapRide.originLat !== null && mapRide.originLng !== null
      ? { lat: mapRide.originLat, lng: mapRide.originLng }
      : null;
  const driverPoint: TrackPoint | null = liveCoords
    ? { lat: liveCoords.latitude, lng: liveCoords.longitude }
    : null;

  return (
    <div className="ktt-app bx-app" data-testid="driver-page">
      <div className="bx-screen">
        <div className="page-head">
          <div className="row-gap10 align-center">
            <div className="col">
              <h1 className="page-title">{t('driver.title')}</h1>
              <span className="page-sub">{t('driver.note')}</span>
            </div>
          </div>
          <div className="row-gap10 align-center">
            <LocaleSwitcher
              locales={SUPPORTED_LOCALES.map((value) => ({ value, label: t('locale.' + value) }))}
              current={locale}
              onChange={(next) => change(next as typeof locale)}
            />
          </div>
        </div>

        <div className="content pad0">
          {token === null ? (
            <div className="card">
              <span className="card-head">{t('driver.loginTitle')}</span>
              <Field label={t('driver.account')} value={account} onChange={setAccount} testId="driver-account" />
              <Field
                label={t('driver.password')}
                value={password}
                onChange={setPassword}
                type="password"
                testId="driver-password"
              />
              <Button block onClick={() => void login()} disabled={loading || account.trim() === '' || password === ''}>
                {t('driver.login')}
              </Button>
              <p className="ktt-muted">{t('driver.loginHint')}</p>
            </div>
          ) : (
            <>
              {/* 司机端地图：蓝点=乘客上车点，橙点=我的实时位置 */}
              <div className="card" data-testid="driver-map-card">
                <RideTrackMap
                  t={t}
                  origin={originPoint}
                  driver={driverPoint}
                  originLabel={t('driver.pickup')}
                  driverLabel={t('driver.myPosition')}
                  testId="driver-track-map"
                />
                {mapRide === null ? <p className="ktt-muted">{t('driver.mapHint')}</p> : null}
                {mapRide !== null && originPoint === null ? (
                  <p className="ktt-notice" data-testid="driver-no-pickup">
                    {t('driver.noPickupPoint')}
                  </p>
                ) : null}
              </div>

              <div className="card">
                <div className="row-between">
                  <span className="card-head">{t('driver.rides')}</span>
                  <Button size="sm" variant="ghost" onClick={logout} disabled={loading}>
                    {t('driver.logout')}
                  </Button>
                </div>
                {rides.length === 0 ? (
                  <p className="ktt-muted" data-testid="driver-empty">
                    {t('driver.empty')}
                  </p>
                ) : (
                  rides.map((ride) => (
                    <div
                      key={ride.rideRequestId}
                      className="card"
                      data-testid={'driver-ride-' + ride.rideRequestId}
                      style={{ position: 'relative' }}
                    >
                      <button
                        type="button"
                        aria-label={t('driver.select')}
                        onClick={() => setSelectedRideId(ride.rideRequestId)}
                        style={{
                          position: 'absolute',
                          inset: 0,
                          zIndex: 1,
                          border: 0,
                          background: 'transparent',
                          cursor: 'pointer',
                        }}
                      />
                      <div className="row-between" style={{ position: 'relative', zIndex: 2 }}>
                        <span>
                          {ride.originText} → {ride.destinationText}
                        </span>
                        <span className="meta-9">
                          {t('driver.passengers')}: {ride.passengerCount}
                        </span>
                      </div>
                      <div className="row-gap10 align-center" style={{ position: 'relative', zIndex: 2 }}>
                        {ride.contactedByMe ? (
                          sharingRideId === ride.rideRequestId ? (
                            <Button size="sm" variant="ghost" onClick={stopSharing}>
                              {t('driver.stopShare')}
                            </Button>
                          ) : (
                            <Button size="sm" onClick={() => startSharing(ride.rideRequestId)}>
                              {t('driver.startShare')}
                            </Button>
                          )
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={loading || ride.contactedByOther}
                            onClick={() => void contactRide(ride.rideRequestId)}
                          >
                            {ride.contactedByOther ? t('driver.taken') : t('driver.contact')}
                          </Button>
                        )}
                        {ride.contactedByMe ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={loading}
                            onClick={() => void closeRide(ride.rideRequestId)}
                          >
                            {t('driver.close')}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {sharingRideId !== null ? (
                <div className="card" data-testid="driver-sharing">
                  <span className="card-head">{t('driver.sharing')}</span>
                  <p className="ktt-muted">
                    {lastSentAt
                      ? t('driver.lastSent') + ' ' + lastSentAt.toLocaleTimeString()
                      : t('driver.locating')}
                  </p>
                </div>
              ) : null}
            </>
          )}

          {notice ? <p className="ktt-notice" data-testid="driver-notice">{notice}</p> : null}
          {error ? <p className="ktt-notice" data-testid="driver-error">{error}</p> : null}
          {vehicleId ? (
            <p className="ktt-muted">
              {t('driver.vehicle')}: {vehicleId.slice(0, 8)}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
