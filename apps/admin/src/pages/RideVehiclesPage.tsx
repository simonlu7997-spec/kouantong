/**
 * @ktt/admin / pages / RideVehiclesPage —— 出行车辆资质审核（ARCH_SPEC v1.0.20 §7.10）。
 *
 * 只做平台侧的资质门禁：未通过 verified 的车辆在司机端看不到任何叫车单。
 * 页面不涉及派单、定价或车费。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntdApp, Button, Input, Modal, Select, Switch, Table, Typography, message } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';

type Qualification = 'pending' | 'verified' | 'revoked';
type Subscription = 'trial' | 'active' | 'inactive';
type VehicleStatus = 'active' | 'disabled';

interface RideVehicleRow {
  vehicleId: string;
  operatorCompany: string;
  plateNo: string;
  qualificationStatus: Qualification;
  qualificationNote: string | null;
  subscriptionStatus: Subscription;
  status: VehicleStatus;
  supportsKazakh: boolean;
  supportsRussian: boolean;
  createdAt: string;
}

interface RideVehicleListData {
  items: RideVehicleRow[];
  nextCursor: string | null;
}

export function RideVehiclesPage() {
  // antd v5：静态 Modal.confirm 不接入 <App> 上下文，可能渲染不出来；改用 hook 实例。
  const { modal } = AntdApp.useApp();
  const [rows, setRows] = useState<RideVehicleRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchPage = useCallback(async (next: string | null): Promise<void> => {
    const suffix = next ? '?cursor=' + encodeURIComponent(next) : '';
    const data = await apiFetch<RideVehicleListData>('/admin/ride-vehicles' + suffix);
    setRows((previous) => (next === null ? data.items : [...previous, ...data.items]));
    setCursor(data.nextCursor);
  }, []);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      await fetchPage(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [fetchPage]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async (): Promise<void> => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    try {
      await fetchPage(cursor);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '加载失败');
    } finally {
      setLoadingMore(false);
    }
  };
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  /** 校验/提交失败原因：常驻在弹窗内，避免 toast 一闪而过被忽略。 */
  const [formError, setFormError] = useState<string | null>(null);
  const [draft, setDraft] = useState({
    operatorCompany: '',
    plateNo: '',
    driverName: '',
    contactPhone: '',
    password: '',
    supportsRussian: true,
    supportsKazakh: false,
  });

  const create = async (): Promise<void> => {
    setFormError(null);
    // 前端只挡住明显无效的输入；格式细节交给服务端 zod 裁决，避免过度校验误伤真实车牌。
    const operatorCompany = draft.operatorCompany.trim();
    const plateNo = draft.plateNo.trim();
    const contactPhone = draft.contactPhone.trim();
    if (operatorCompany.length === 0) {
      setFormError('请填写车队/公司名称');
      return;
    }
    if (plateNo.length < 2 || plateNo.length > 20) {
      setFormError('车牌号需为 2–20 个字符');
      return;
    }
    const phoneDigits = contactPhone.replace(/\D/g, '');
    if (phoneDigits.length < 5 || contactPhone.length > 32) {
      setFormError('请填写有效的联系电话');
      return;
    }
    if (draft.password.length < 8) {
      setFormError('初始密码至少 8 位');
      return;
    }
    setSaving(true);
    try {
      await apiFetch('/admin/ride-vehicles', {
        method: 'POST',
        body: {
          operatorCompany,
          plateNo,
          ...(draft.driverName.trim().length > 0 ? { driverName: draft.driverName.trim() } : {}),
          contactPhone,
          password: draft.password,
          supportsRussian: draft.supportsRussian,
          supportsKazakh: draft.supportsKazakh,
        },
      });
      message.success('车辆已开通，账号为车牌号');
      setOpen(false);
      setDraft({ operatorCompany: '', plateNo: '', driverName: '', contactPhone: '', password: '', supportsRussian: true, supportsKazakh: false });
      await load();
    } catch (caught) {
      const text = caught instanceof Error ? caught.message : '开通失败';
      setFormError(text);
      message.error(text);
    } finally {
      setSaving(false);
    }
  };

  /** 同一车辆同一时刻只允许一个 PATCH，避免响应乱序把新状态覆盖回旧值。 */
  const patching = useRef<Set<string>>(new Set());

  const patch = async (vehicleId: string, body: Record<string, unknown>): Promise<boolean> => {
    if (patching.current.has(vehicleId)) {
      message.info('该车辆正在更新，请稍候');
      return false;
    }
    patching.current.add(vehicleId);
    try {
      // 用服务端返回的车辆对象直接覆盖该行：不依赖「重新拉列表」，
      // 避免重拉失败或竞态时单元格仍显示旧值（资质看起来没变）。
      const data = await apiFetch<{ vehicle: Partial<RideVehicleRow> }>('/admin/ride-vehicles/' + vehicleId, {
        method: 'PATCH',
        body,
      });
      setRows((previous) =>
        previous.map((row) => (row.vehicleId === vehicleId ? { ...row, ...data.vehicle } : row)),
      );
      message.success('已更新');
      return true;
    } catch (caught) {
      message.error(caught instanceof Error ? caught.message : '更新失败');
      return false;
    } finally {
      patching.current.delete(vehicleId);
    }
  };

  /**
   * 资质与状态的每一次变更都会立刻改变司机的可见范围（尤其切到「已验证」等于放行全部订单），
   * 因此必须二次确认；订阅状态不涉及访问权限，保持即选即生效。
   */
  const confirmQualification = (row: RideVehicleRow, next: Qualification): void => {
    const label = { pending: '待审核', verified: '已验证', revoked: '已撤销' }[next];
    modal.confirm({
      title: '确认变更资质？',
      content:
        next === 'verified'
          ? '车牌 ' + row.plateNo + ' 将立即变为「已验证」，可看到全部等待联系的叫车单。'
          : '车牌 ' + row.plateNo + ' 的资质将变为「' + label + '」。',
      okText: '确认变更',
      cancelText: '取消',
      onOk: async () => {
        // 失败时 reject：antd 会保持弹窗打开，避免「看起来成功」却未落库。
        if (!(await patch(row.vehicleId, { qualificationStatus: next }))) {
          throw new Error('update failed');
        }
      },
    });
  };

  const confirmStatus = (row: RideVehicleRow, next: VehicleStatus): void => {
    modal.confirm({
      title: '确认变更车辆状态？',
      content:
        next === 'disabled'
          ? '车牌 ' + row.plateNo + ' 停用后将立即看不到任何叫车单。'
          : '车牌 ' + row.plateNo + ' 将恢复为「启用」。',
      okText: '确认变更',
      cancelText: '取消',
      onOk: async () => {
        if (!(await patch(row.vehicleId, { status: next }))) {
          throw new Error('update failed');
        }
      },
    });
  };

  const columns: TableColumnsType<RideVehicleRow> = [
    { title: '车队', dataIndex: 'operatorCompany', width: 160 },
    { title: '车牌', dataIndex: 'plateNo', width: 120 },
    { title: '驾驶员', dataIndex: 'driverName', width: 110, render: (value: string | null) => value ?? '—' },
    {
      title: '资质',
      dataIndex: 'qualificationStatus',
      width: 150,
      render: (value: Qualification, row) => (
        <Select<Qualification>
          size="small"
          value={value}
          style={{ width: 130 }}
          onChange={(next) => confirmQualification(row, next)}
          options={[
            { value: 'pending', label: '待审核' },
            { value: 'verified', label: '已验证' },
            { value: 'revoked', label: '已撤销' },
          ]}
        />
      ),
    },
    {
      title: '订阅',
      dataIndex: 'subscriptionStatus',
      width: 140,
      render: (value: Subscription, row) => (
        <Select<Subscription>
          size="small"
          value={value}
          style={{ width: 120 }}
          onChange={(next) => void patch(row.vehicleId, { subscriptionStatus: next })}
          options={[
            { value: 'trial', label: '试用' },
            { value: 'active', label: '已订阅' },
            { value: 'inactive', label: '未订阅' },
          ]}
        />
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 130,
      render: (value: VehicleStatus, row) => (
        <Select<VehicleStatus>
          size="small"
          value={value}
          style={{ width: 110 }}
          onChange={(next) => confirmStatus(row, next)}
          options={[
            { value: 'active', label: '启用' },
            { value: 'disabled', label: '停用' },
          ]}
        />
      ),
    },
    {
      title: '语言',
      key: 'languages',
      width: 120,
      render: (_value, row) =>
        [row.supportsRussian ? '俄' : null, row.supportsKazakh ? '哈' : null].filter(Boolean).join('/') || '—',
    },
    { title: '创建时间', dataIndex: 'createdAt', width: 170, render: (value: string) => formatDateTime(value) },
  ];

  return (
    <div className="ktt-admin-page" data-testid="ride-vehicles-page">
      <Typography.Title level={4}>出行车辆资质</Typography.Title>
      <Typography.Paragraph type="secondary">
        只有「已验证 + 启用」的车辆才能在司机端看到叫车需求；撤销后立即失效。
      </Typography.Paragraph>
      {error ? (
        <Typography.Paragraph type="danger" data-testid="page-error">
          {error}
        </Typography.Paragraph>
      ) : null}
      <div style={{ marginBottom: 12 }}>
        <Button
          type="primary"
          onClick={() => {
            setFormError(null);
            setOpen(true);
          }}
          data-testid="ride-vehicle-create"
        >
          开通车辆账号
        </Button>
      </div>
      <Table<RideVehicleRow>
        rowKey="vehicleId"
        loading={loading}
        columns={columns}
        dataSource={rows}
        pagination={false}
      />
      {cursor ? (
        <div style={{ marginTop: 12 }}>
          <Button onClick={() => void loadMore()} loading={loadingMore} data-testid="ride-vehicle-load-more">
            加载更多
          </Button>
        </div>
      ) : null}
      <Modal
        title="开通车辆账号"
        open={open}
        onCancel={() => {
          setOpen(false);
          setFormError(null);
          // 关闭即清空草稿，密码等敏感输入不长期留在内存。
          setDraft({ operatorCompany: '', plateNo: '', driverName: '', contactPhone: '', password: '', supportsRussian: true, supportsKazakh: false });
        }}
        onOk={() => void create()}
        confirmLoading={saving}
        okText="开通"
      >
        <Typography.Paragraph type="secondary">
          账号即车牌号；初始密码由你设定，请线下告知司机。资质默认为「待审核」，验证通过前司机看不到任何叫车单。
        </Typography.Paragraph>
        {formError ? (
          <Typography.Paragraph type="danger" data-testid="ride-vehicle-form-error">
            {formError}
          </Typography.Paragraph>
        ) : null}
        <div style={{ marginBottom: 8 }}>
          <Typography.Text type="secondary">车队 / 公司名称</Typography.Text>
          <Input
            placeholder="例如：霍尔果斯某某运输"
            value={draft.operatorCompany}
            onChange={(e) => setDraft({ ...draft, operatorCompany: e.target.value })}
            style={{ marginTop: 4 }}
            data-testid="ride-vehicle-company"
          />
        </div>
        <div style={{ marginBottom: 8 }}>
          <Typography.Text type="secondary">车牌号（登录账号）</Typography.Text>
          <Input
            placeholder="例如：新F12345"
            value={draft.plateNo}
            onChange={(e) => setDraft({ ...draft, plateNo: e.target.value })}
            style={{ marginTop: 4 }}
            data-testid="ride-vehicle-plate"
          />
        </div>
        <div style={{ marginBottom: 8 }}>
          <Typography.Text type="secondary">驾驶员姓名</Typography.Text>
          <Input
            placeholder="例如：张伟"
            value={draft.driverName}
            onChange={(e) => setDraft({ ...draft, driverName: e.target.value })}
            style={{ marginTop: 4 }}
            data-testid="ride-vehicle-driver-name"
          />
        </div>
        <div style={{ marginBottom: 8 }}>
          <Typography.Text type="secondary">司机联系电话</Typography.Text>
          <Input
            placeholder="例如：13800000000"
            value={draft.contactPhone}
            onChange={(e) => setDraft({ ...draft, contactPhone: e.target.value })}
            style={{ marginTop: 4 }}
            data-testid="ride-vehicle-phone"
          />
        </div>
        <Input.Password
          placeholder="初始密码（至少 8 位）"
          value={draft.password}
          onChange={(e) => setDraft({ ...draft, password: e.target.value })}
          style={{ marginBottom: 8 }}
        />
        <div style={{ display: 'flex', gap: 16, marginBottom: 8 }}>
          <label>
            <Switch checked={draft.supportsRussian} onChange={(v) => setDraft({ ...draft, supportsRussian: v })} /> 会俄语
          </label>
          <label>
            <Switch checked={draft.supportsKazakh} onChange={(v) => setDraft({ ...draft, supportsKazakh: v })} /> 会哈语
          </label>
        </div>
      </Modal>
    </div>
  );
}
