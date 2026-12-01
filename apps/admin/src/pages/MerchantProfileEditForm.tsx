/**
 * apps/admin/src/pages/MerchantProfileEditForm.tsx —— 商家 8 组维度编辑表单。
 *
 * 覆盖：类目 / 标识 / 位置 / 营业时间 / 价格与交易 / 内容简介 / 治理字段 / 设施。
 * 走 PATCH /admin/merchants/:id（乐观锁 version = updated_at 毫秒）。
 * 媒体、证照、团购券、推荐项属于独立子资源，暂不在本表单内编辑。
 */
import { useEffect, useMemo } from 'react';
import {
  App,
  Button,
  Divider,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Table,
  TreeSelect,
  Typography,
} from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';
import { useAsync } from '../lib/use-async.ts';

interface CategoryRow {
  code: string;
  level: number;
  parentCode: string | null;
  nameZh: string;
}

interface CategoryTreeNode {
  title: string;
  value: string;
  children?: CategoryTreeNode[];
}

const FACILITY_OPTIONS = [
  { value: 'parking', label: '停车位' },
  { value: 'wifi', label: '无线网络' },
  { value: 'private_room', label: '包间' },
  { value: 'outdoor_seat', label: '露天座位' },
  { value: 'wheelchair', label: '无障碍通道' },
  { value: 'card_payment', label: '刷卡' },
  { value: 'invoice', label: '可开发票' },
  { value: 'halal', label: '清真' },
  { value: 'russian_service', label: '俄语服务' },
  { value: 'kazakh_service', label: '哈萨克语服务' },
  { value: '24h', label: '24 小时营业' },
];

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

interface HotelProfileRow {
  checkInTime: string;
  checkOutTime: string;
  depositPolicyCode: 'none' | 'cash_at_hotel' | 'card_preauth' | 'unknown';
  petsPolicyCode: 'not_allowed' | 'allowed' | 'on_request' | 'unknown';
  childrenPolicyCode: 'free_under_6' | 'free_under_12' | 'on_request' | 'not_allowed' | 'unknown';
  extraBedAvailable: boolean;
  /** 详情页字段（ARCH_SPEC-detail-pages-v1 §4.3）。 */
  originDriveMinutes: number | null;
  parkingVehicleClass: 'car_only' | 'van' | 'trailer' | 'unknown';
  russianFrontdeskState: 'yes' | 'no' | 'partial' | 'unknown';
  hotWaterState: 'all_day' | 'limited' | 'unknown';
  parkingNoteZh: string | null;
  parkingNoteRu: string | null;
  parkingNoteKk: string | null;
  depositNoteZh: string | null;
  depositNoteRu: string | null;
  depositNoteKk: string | null;
}

/** 商户详情档案：硬条件 + 三语路线提示与结账披露（ARCH_SPEC-detail-pages-v1 §4.2）。 */
interface DetailProfileRow {
  halalLevel: 'certified' | 'self_declared' | 'pending' | 'non_halal';
  halalEvidenceRef: string | null;
  largeTableCapacity: number | null;
  russianMenuState: 'yes' | 'no' | 'partial' | 'unknown';
  cardPaymentState: 'yes' | 'no' | 'partial' | 'unknown';
  originDriveMinutes: number | null;
  nameZh: string | null;
  routeZh: string | null;
  checkoutZh: string | null;
  nameRu: string | null;
  routeRu: string | null;
  checkoutRu: string | null;
  nameKk: string | null;
  routeKk: string | null;
  checkoutKk: string | null;
}

function buildTree(items: CategoryRow[]): CategoryTreeNode[] {
  const byParent = new Map<string | null, CategoryRow[]>();
  for (const item of items) {
    const list = byParent.get(item.parentCode) ?? [];
    list.push(item);
    byParent.set(item.parentCode, list);
  }
  const build = (parent: string | null): CategoryTreeNode[] =>
    (byParent.get(parent) ?? [])
      .slice()
      .sort((a, b) => a.code.localeCompare(b.code))
      .map((item) => {
        const children = build(item.code);
        return { title: item.nameZh, value: item.code, ...(children.length > 0 ? { children } : {}) };
      });
  return build(null);
}

function hhmm(value: string | null | undefined): string {
  return value ? String(value).slice(0, 5) : '';
}

export interface EditableMerchant {
  id: string;
  updatedAt: string;
  categoryCode: string | null;
  displayName: string;
  legalName: string;
  nameRu: string | null;
  nameKk: string | null;
  aliases: string[];
  branchName: string | null;
  addressText: string;
  province: string | null;
  city: string | null;
  district: string | null;
  businessArea: string | null;
  floor: string | null;
  shopNo: string | null;
  longitude: number | null;
  latitude: number | null;
  avgPriceFen: number | null;
  acceptsAlipay: boolean;
  acceptsWechat: boolean;
  acceptsCash: boolean;
  acceptsCard: boolean;
  invoiceSupported: boolean;
  reservationSupported: boolean;
  introZh: string | null;
  introRu: string | null;
  introKk: string | null;
  confidence: number;
}

export interface HoursRow {
  weekday: number;
  isClosed: boolean;
  open_time: string | null;
  close_time: string | null;
}

export function MerchantProfileEditForm(props: {
  merchant: EditableMerchant;
  businessHours: HoursRow[];
  facilities: string[];
  onSaved: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const categories = useAsync(() => apiFetch<{ items: CategoryRow[] }>('/admin/merchant-categories'), []);
  const tree = useMemo(() => buildTree(categories.data?.items ?? []), [categories.data]);

  const [hoursForm] = Form.useForm<{ hours: Array<{ isClosed: boolean; openTime: string; closeTime: string }> }>();
  const [profileForm] = Form.useForm<HotelProfileRow>();
  const hotelProfile = useAsync(
    () => apiFetch<{ profile: HotelProfileRow | null }>('/admin/merchants/' + props.merchant.id + '/hotel-profile'),
    [props.merchant.id],
  );

  useEffect(() => {
    const profile = hotelProfile.data?.profile as
      | (HotelProfileRow & {
          translations?: Array<{
            locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
            parkingNote: string | null;
            depositNote: string | null;
          }>;
        })
      | null
      | undefined;
    if (!profile) return;
    const byLocale = new Map((profile.translations ?? []).map((entry) => [entry.locale, entry]));
    const zh = byLocale.get('zh-CN');
    const ru = byLocale.get('ru-RU');
    const kk = byLocale.get('kk-KZ');
    profileForm.setFieldsValue({
      ...profile,
      parkingNoteZh: zh?.parkingNote ?? null,
      parkingNoteRu: ru?.parkingNote ?? null,
      parkingNoteKk: kk?.parkingNote ?? null,
      depositNoteZh: zh?.depositNote ?? null,
      depositNoteRu: ru?.depositNote ?? null,
      depositNoteKk: kk?.depositNote ?? null,
    });
  }, [hotelProfile.data]);

  const [detailForm] = Form.useForm<DetailProfileRow>();
  const detailProfile = useAsync(
    () =>
      apiFetch<{
        profile: (Omit<DetailProfileRow, 'nameZh' | 'routeZh' | 'checkoutZh' | 'nameRu' | 'routeRu' | 'checkoutRu' | 'nameKk' | 'routeKk' | 'checkoutKk'> & {
          translations: Array<{
            locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
            translatedName: string | null;
            routeHint: string | null;
            checkoutDisclosure: string | null;
          }>;
        }) | null;
      }>('/admin/merchants/' + props.merchant.id + '/detail-profile'),
    [props.merchant.id],
  );

  useEffect(() => {
    const profile = detailProfile.data?.profile;
    if (!profile) return;
    const byLocale = new Map(profile.translations.map((entry) => [entry.locale, entry]));
    const zh = byLocale.get('zh-CN');
    const ru = byLocale.get('ru-RU');
    const kk = byLocale.get('kk-KZ');
    detailForm.setFieldsValue({
      halalLevel: profile.halalLevel,
      halalEvidenceRef: profile.halalEvidenceRef,
      largeTableCapacity: profile.largeTableCapacity,
      russianMenuState: profile.russianMenuState,
      cardPaymentState: profile.cardPaymentState,
      originDriveMinutes: profile.originDriveMinutes,
      nameZh: zh?.translatedName ?? null,
      routeZh: zh?.routeHint ?? null,
      checkoutZh: zh?.checkoutDisclosure ?? null,
      nameRu: ru?.translatedName ?? null,
      routeRu: ru?.routeHint ?? null,
      checkoutRu: ru?.checkoutDisclosure ?? null,
      nameKk: kk?.translatedName ?? null,
      routeKk: kk?.routeHint ?? null,
      checkoutKk: kk?.checkoutDisclosure ?? null,
    });
  }, [detailProfile.data]);

  useEffect(() => {
    form.setFieldsValue({
      ...props.merchant,
      aliases: props.merchant.aliases.join('、'),
      avgPriceYuan: props.merchant.avgPriceFen === null ? null : props.merchant.avgPriceFen / 100,
    });
    const byWeekday = new Map(props.businessHours.map((row) => [row.weekday, row]));
    hoursForm.setFieldsValue({
      hours: Array.from({ length: 7 }, (_, weekday) => {
        const row = byWeekday.get(weekday);
        return {
          isClosed: row?.isClosed ?? true,
          openTime: hhmm(row?.open_time ?? null),
          closeTime: hhmm(row?.close_time ?? null),
        };
      }),
    });
  }, [form, hoursForm, props.merchant, props.businessHours]);

  const save = async (): Promise<void> => {
    const values = await form.validateFields();
    const hoursValues = await hoursForm.validateFields();
    const hours = (hoursValues.hours ?? []).map((row, weekday) => ({
      weekday,
      isClosed: row.isClosed,
      openTime: row.isClosed ? null : row.openTime || null,
      closeTime: row.isClosed ? null : row.closeTime || null,
    }));
    const version = Date.parse(props.merchant.updatedAt);
    if (!Number.isFinite(version) || version < 1) {
      message.error('无法确定商家版本，请刷新后重试');
      return;
    }
    try {
      await apiFetch('/admin/merchants/' + props.merchant.id, {
        method: 'PATCH',
        headers: withIdempotency(),
        body: {
          version,
          displayName: values.displayName,
          legalName: values.legalName,
          categoryCode: values.categoryCode ?? null,
          nameRu: values.nameRu || null,
          nameKk: values.nameKk || null,
          aliases: String(values.aliases ?? '')
            .split(/[、,，]/)
            .map((item: string) => item.trim())
            .filter(Boolean),
          branchName: values.branchName || null,
          addressText: values.addressText,
          province: values.province || null,
          city: values.city || null,
          district: values.district || null,
          businessArea: values.businessArea || null,
          floor: values.floor || null,
          shopNo: values.shopNo || null,
          longitude: values.longitude ?? null,
          latitude: values.latitude ?? null,
          avgPriceFen: values.avgPriceYuan === null || values.avgPriceYuan === undefined ? null : Math.round(values.avgPriceYuan * 100),
          acceptsAlipay: Boolean(values.acceptsAlipay),
          acceptsWechat: Boolean(values.acceptsWechat),
          acceptsCash: Boolean(values.acceptsCash),
          acceptsCard: Boolean(values.acceptsCard),
          invoiceSupported: Boolean(values.invoiceSupported),
          reservationSupported: Boolean(values.reservationSupported),
          introZh: values.introZh || null,
          introRu: values.introRu || null,
          introKk: values.introKk || null,
          confidence: values.confidence,
          facilities: values.facilities ?? [],
          businessHours: hours,
        },
      });
      // 住宿政策单独一张表：与主资料分开提交，避免 PATCH 承担非住宿字段。
      if (props.merchant.categoryCode?.startsWith('lodging.') === true) {
        const profile = await profileForm.validateFields();
        const translations = [
          {
            locale: 'zh-CN' as const,
            parkingNote: profile.parkingNoteZh || null,
            depositNote: profile.depositNoteZh || null,
          },
          {
            locale: 'ru-RU' as const,
            parkingNote: profile.parkingNoteRu || null,
            depositNote: profile.depositNoteRu || null,
          },
          {
            locale: 'kk-KZ' as const,
            parkingNote: profile.parkingNoteKk || null,
            depositNote: profile.depositNoteKk || null,
          },
        ].filter((entry) => entry.parkingNote !== null || entry.depositNote !== null);
        await apiFetch('/admin/merchants/' + props.merchant.id + '/hotel-profile', {
          method: 'PUT',
          headers: withIdempotency(),
          body: {
            checkInTime: profile.checkInTime,
            checkOutTime: profile.checkOutTime,
            depositPolicyCode: profile.depositPolicyCode,
            petsPolicyCode: profile.petsPolicyCode,
            childrenPolicyCode: profile.childrenPolicyCode,
            extraBedAvailable: Boolean(profile.extraBedAvailable),
            originDriveMinutes: profile.originDriveMinutes ?? null,
            parkingVehicleClass: profile.parkingVehicleClass,
            russianFrontdeskState: profile.russianFrontdeskState,
            hotWaterState: profile.hotWaterState,
            translations,
          },
        });
      }
      // 详情页档案：非住宿类目使用（住宿走酒店详情投影）。
      if (props.merchant.categoryCode?.startsWith('lodging.') !== true) {
        const detail = await detailForm.validateFields();
        const translations = [
          {
            locale: 'zh-CN' as const,
            translatedName: detail.nameZh || null,
            routeHint: detail.routeZh || null,
            checkoutDisclosure: detail.checkoutZh || null,
          },
          {
            locale: 'ru-RU' as const,
            translatedName: detail.nameRu || null,
            routeHint: detail.routeRu || null,
            checkoutDisclosure: detail.checkoutRu || null,
          },
          {
            locale: 'kk-KZ' as const,
            translatedName: detail.nameKk || null,
            routeHint: detail.routeKk || null,
            checkoutDisclosure: detail.checkoutKk || null,
          },
        ].filter(
          (entry) =>
            entry.translatedName !== null ||
            entry.routeHint !== null ||
            entry.checkoutDisclosure !== null,
        );
        await apiFetch('/admin/merchants/' + props.merchant.id + '/detail-profile', {
          method: 'PUT',
          headers: withIdempotency(),
          body: {
            halalLevel: detail.halalLevel,
            halalEvidenceRef: detail.halalEvidenceRef ?? null,
            largeTableCapacity: detail.largeTableCapacity ?? null,
            russianMenuState: detail.russianMenuState,
            cardPaymentState: detail.cardPaymentState,
            originDriveMinutes: detail.originDriveMinutes ?? null,
            translations,
          },
        });
      }
      message.success('已保存');
      props.onSaved();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    }
  };

  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <Form form={form} layout="vertical">
        <Typography.Title level={5}>类目与标识</Typography.Title>
        <Form.Item label="三级类目" name="categoryCode">
          <TreeSelect allowClear treeDefaultExpandAll placeholder="选择类目" treeData={tree} />
        </Form.Item>
        <Space wrap size={16} style={{ width: '100%' }}>
          <Form.Item label="展示名" name="displayName" style={{ minWidth: 260 }}>
            <Input />
          </Form.Item>
          <Form.Item label="法定名" name="legalName" style={{ minWidth: 260 }}>
            <Input />
          </Form.Item>
        </Space>
        <Space wrap size={16}>
          <Form.Item label="俄语名" name="nameRu">
            <Input />
          </Form.Item>
          <Form.Item label="哈语名" name="nameKk">
            <Input />
          </Form.Item>
          <Form.Item label="别名（顿号/逗号分隔）" name="aliases">
            <Input style={{ width: 260 }} />
          </Form.Item>
          <Form.Item label="分店" name="branchName">
            <Input />
          </Form.Item>
        </Space>

        <Divider />
        <Typography.Title level={5}>位置</Typography.Title>
        <Form.Item label="地址" name="addressText">
          <Input />
        </Form.Item>
        <Space wrap size={16}>
          <Form.Item label="省" name="province">
            <Input style={{ width: 140 }} />
          </Form.Item>
          <Form.Item label="市" name="city">
            <Input style={{ width: 140 }} />
          </Form.Item>
          <Form.Item label="区" name="district">
            <Input style={{ width: 140 }} />
          </Form.Item>
          <Form.Item label="商圈" name="businessArea">
            <Input style={{ width: 160 }} />
          </Form.Item>
          <Form.Item label="楼层" name="floor">
            <Input style={{ width: 100 }} />
          </Form.Item>
          <Form.Item label="铺位" name="shopNo">
            <Input style={{ width: 100 }} />
          </Form.Item>
          <Form.Item label="经度" name="longitude">
            <InputNumber style={{ width: 150 }} step={0.000001} />
          </Form.Item>
          <Form.Item label="纬度" name="latitude">
            <InputNumber style={{ width: 150 }} step={0.000001} />
          </Form.Item>
        </Space>

        <Divider />
        <Typography.Title level={5}>价格与交易</Typography.Title>
        <Space wrap size={16}>
          <Form.Item label="人均（元）" name="avgPriceYuan">
            <InputNumber min={0} step={1} style={{ width: 140 }} />
          </Form.Item>
          <Form.Item label="可信度（0-100）" name="confidence">
            <InputNumber min={0} max={100} style={{ width: 140 }} />
          </Form.Item>
          <Form.Item label="设施" name="facilities" style={{ minWidth: 320 }}>
            <Select mode="multiple" options={FACILITY_OPTIONS} placeholder="选择设施" />
          </Form.Item>
        </Space>
        <Space wrap size={24}>
          <Form.Item label="支付宝" name="acceptsAlipay" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item label="微信支付" name="acceptsWechat" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item label="现金" name="acceptsCash" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item label="刷卡" name="acceptsCard" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item label="可开票" name="invoiceSupported" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item label="可预订" name="reservationSupported" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Space>

        <Divider />
        <Typography.Title level={5}>内容简介</Typography.Title>
        <Form.Item label="中文" name="introZh">
          <Input.TextArea rows={2} maxLength={4000} />
        </Form.Item>
        <Form.Item label="俄语" name="introRu">
          <Input.TextArea rows={2} maxLength={4000} />
        </Form.Item>
        <Form.Item label="哈语" name="introKk">
          <Input.TextArea rows={2} maxLength={4000} />
        </Form.Item>

        <Divider />
        <Typography.Title level={5}>营业时间</Typography.Title>
        <Form form={hoursForm} component={false}>
          <Form.List name="hours">
            {(fields) => (
              <Table
                size="small"
                pagination={false}
                rowKey="key"
                dataSource={fields}
                columns={[
                  { title: '星期', width: 80, render: (_v, row) => WEEKDAYS[row.name] },
                  {
                    title: '休息',
                    width: 80,
                    render: (_v, row) => (
                      <Form.Item name={[row.name, 'isClosed']} valuePropName="checked" noStyle>
                        <Switch size="small" />
                      </Form.Item>
                    ),
                  },
                  {
                    title: '开始',
                    render: (_v, row) => (
                      <Form.Item name={[row.name, 'openTime']} noStyle>
                        <Input placeholder="09:00" style={{ width: 100 }} />
                      </Form.Item>
                    ),
                  },
                  {
                    title: '结束',
                    render: (_v, row) => (
                      <Form.Item name={[row.name, 'closeTime']} noStyle>
                        <Input placeholder="22:00" style={{ width: 100 }} />
                      </Form.Item>
                    ),
                  },
                ]}
              />
            )}
          </Form.List>
        </Form>
      </Form>

      {props.merchant.categoryCode?.startsWith('lodging.') === true ? (
        <Form form={profileForm} layout="vertical">
          <Divider />
          <Typography.Title level={5}>住宿政策</Typography.Title>
          <Space wrap size={16}>
            <Form.Item label="入住时间" name="checkInTime">
              <Input placeholder="14:00" style={{ width: 110 }} />
            </Form.Item>
            <Form.Item label="退房时间" name="checkOutTime">
              <Input placeholder="12:00" style={{ width: 110 }} />
            </Form.Item>
            <Form.Item label="加床" name="extraBedAvailable" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>
          <Space wrap size={16}>
            <Form.Item label="押金" name="depositPolicyCode" style={{ minWidth: 220 }}>
              <Select
                options={[
                  { value: 'none', label: '不收押金' },
                  { value: 'cash_at_hotel', label: '到店现金押金' },
                  { value: 'card_preauth', label: '刷卡预授权' },
                  { value: 'unknown', label: '未确认' },
                ]}
              />
            </Form.Item>
            <Form.Item label="宠物" name="petsPolicyCode" style={{ minWidth: 200 }}>
              <Select
                options={[
                  { value: 'not_allowed', label: '不可携带' },
                  { value: 'allowed', label: '可携带' },
                  { value: 'on_request', label: '需申请' },
                  { value: 'unknown', label: '未确认' },
                ]}
              />
            </Form.Item>
            <Form.Item label="儿童" name="childrenPolicyCode" style={{ minWidth: 220 }}>
              <Select
                options={[
                  { value: 'free_under_6', label: '6 岁以下免费' },
                  { value: 'free_under_12', label: '12 岁以下免费' },
                  { value: 'on_request', label: '需申请' },
                  { value: 'not_allowed', label: '不接待儿童' },
                  { value: 'unknown', label: '未确认' },
                ]}
              />
            </Form.Item>
          </Space>

          <Space wrap size={16}>
            <Form.Item label="从合作区开车（分钟）" name="originDriveMinutes">
              <InputNumber min={0} max={180} style={{ width: 170 }} />
            </Form.Item>
            <Form.Item label="停车车辆级别" name="parkingVehicleClass" style={{ minWidth: 190 }}>
              <Select
                options={[
                  { value: 'car_only', label: '仅小车' },
                  { value: 'van', label: '可停厢式车' },
                  { value: 'trailer', label: '可停挂车' },
                  { value: 'unknown', label: '未确认' },
                ]}
              />
            </Form.Item>
            <Form.Item label="俄语前台" name="russianFrontdeskState" style={{ minWidth: 170 }}>
              <Select
                options={[
                  { value: 'yes', label: '有' },
                  { value: 'no', label: '无' },
                  { value: 'partial', label: '时段性' },
                  { value: 'unknown', label: '未确认' },
                ]}
              />
            </Form.Item>
            <Form.Item label="热水" name="hotWaterState" style={{ minWidth: 170 }}>
              <Select
                options={[
                  { value: 'all_day', label: '24 小时' },
                  { value: 'limited', label: '限时供应' },
                  { value: 'unknown', label: '未确认' },
                ]}
              />
            </Form.Item>
          </Space>

          <Space wrap size={24} align="start">
            <Space direction="vertical" size={8}>
              <Typography.Text strong>中文</Typography.Text>
              <Form.Item label="停车说明" name="parkingNoteZh" tooltip="不得填写完整地址">
                <Input style={{ width: 220 }} maxLength={160} />
              </Form.Item>
              <Form.Item label="押金说明" name="depositNoteZh">
                <Input.TextArea rows={2} style={{ width: 220 }} maxLength={240} />
              </Form.Item>
            </Space>
            <Space direction="vertical" size={8}>
              <Typography.Text strong>俄语</Typography.Text>
              <Form.Item label="停车说明" name="parkingNoteRu">
                <Input style={{ width: 220 }} maxLength={160} />
              </Form.Item>
              <Form.Item label="押金说明" name="depositNoteRu">
                <Input.TextArea rows={2} style={{ width: 220 }} maxLength={240} />
              </Form.Item>
            </Space>
            <Space direction="vertical" size={8}>
              <Typography.Text strong>哈萨克语</Typography.Text>
              <Form.Item label="停车说明" name="parkingNoteKk">
                <Input style={{ width: 220 }} maxLength={160} />
              </Form.Item>
              <Form.Item label="押金说明" name="depositNoteKk">
                <Input.TextArea rows={2} style={{ width: 220 }} maxLength={240} />
              </Form.Item>
            </Space>
          </Space>
        </Form>
      ) : null}

      {/* 详情页档案：硬条件 + 三语披露（ARCH_SPEC-detail-pages-v1 §4.2） */}
      <Form form={detailForm} layout="vertical">
        <Typography.Title level={5}>详情页硬条件</Typography.Title>
        <Space wrap size={16}>
          <Form.Item label="清真等级" name="halalLevel" style={{ minWidth: 200 }}>
            <Select
              options={[
                { value: 'certified', label: '有认证' },
                { value: 'self_declared', label: '店家自述' },
                { value: 'pending', label: '待核' },
                { value: 'non_halal', label: '非清真' },
              ]}
            />
          </Form.Item>
          <Form.Item label="清真依据编号" name="halalEvidenceRef">
            <Input placeholder="证书或核验记录号，不填证件内容" style={{ width: 260 }} />
          </Form.Item>
          <Form.Item label="大桌容量（人）" name="largeTableCapacity">
            <InputNumber min={1} max={99} style={{ width: 130 }} />
          </Form.Item>
          <Form.Item label="从合作区开车（分钟）" name="originDriveMinutes">
            <InputNumber min={0} max={180} style={{ width: 150 }} />
          </Form.Item>
        </Space>
        <Space wrap size={16}>
          <Form.Item label="俄语菜单" name="russianMenuState" style={{ minWidth: 170 }}>
            <Select
              options={[
                { value: 'yes', label: '有' },
                { value: 'no', label: '无' },
                { value: 'partial', label: '时段性/部分' },
                { value: 'unknown', label: '待确认' },
              ]}
            />
          </Form.Item>
          <Form.Item label="刷卡" name="cardPaymentState" style={{ minWidth: 170 }}>
            <Select
              options={[
                { value: 'yes', label: '稳定可用' },
                { value: 'no', label: '不支持' },
                { value: 'partial', label: '不稳定' },
                { value: 'unknown', label: '待确认' },
              ]}
            />
          </Form.Item>
        </Space>

        <Typography.Title level={5}>三语路线提示与结账披露</Typography.Title>
        <Space wrap size={24} align="start">
          <Space direction="vertical" size={8}>
            <Typography.Text strong>中文</Typography.Text>
            <Form.Item label="译名（留空用主名称）" name="nameZh">
              <Input style={{ width: 220 }} maxLength={80} />
            </Form.Item>
            <Form.Item label="路线提示" name="routeZh" tooltip="不得填写完整地址">
              <Input style={{ width: 220 }} maxLength={160} />
            </Form.Item>
            <Form.Item label="结账披露" name="checkoutZh">
              <Input.TextArea rows={2} style={{ width: 220 }} maxLength={240} />
            </Form.Item>
          </Space>
          <Space direction="vertical" size={8}>
            <Typography.Text strong>俄语</Typography.Text>
            <Form.Item label="译名" name="nameRu">
              <Input style={{ width: 220 }} maxLength={80} />
            </Form.Item>
            <Form.Item label="路线提示" name="routeRu">
              <Input style={{ width: 220 }} maxLength={160} />
            </Form.Item>
            <Form.Item label="结账披露" name="checkoutRu">
              <Input.TextArea rows={2} style={{ width: 220 }} maxLength={240} />
            </Form.Item>
          </Space>
          <Space direction="vertical" size={8}>
            <Typography.Text strong>哈萨克语</Typography.Text>
            <Form.Item label="译名" name="nameKk">
              <Input style={{ width: 220 }} maxLength={80} />
            </Form.Item>
            <Form.Item label="路线提示" name="routeKk">
              <Input style={{ width: 220 }} maxLength={160} />
            </Form.Item>
            <Form.Item label="结账披露" name="checkoutKk">
              <Input.TextArea rows={2} style={{ width: 220 }} maxLength={240} />
            </Form.Item>
          </Space>
        </Space>
      </Form>

      <Space>
        <Button type="primary" onClick={() => void save()} data-testid="merchant-profile-save">
          保存
        </Button>
        <Typography.Text type="secondary">保存后立即生效；营业时间为整表替换</Typography.Text>
      </Space>
    </Space>
  );
}
