/**
 * apps/admin/src/pages/ProductDetailProfileEditor.tsx —— 代搜商品详情档案编辑。
 *
 * 覆盖：报价快照、交付承诺、三语标题/推荐/交付说明、SKU、参数、风险披露。
 * 边界：不提供在线支付或购物车字段；联系方式与证件不在本表单。
 */
import { useEffect, useState } from 'react';
import { App, Button, Divider, Form, Input, InputNumber, Select, Space, Switch, Typography } from 'antd';
import { apiFetch, withIdempotency } from '../lib/api.ts';

interface SkuRow {
  key: string;
  sourceSkuRef: string;
  label: string;
  priceYuan: number | null;
  stockState: 'available' | 'low' | 'unavailable' | 'unknown';
}

interface AttributeRow {
  key: string;
  attributeCode: string;
  name: string;
  value: string;
  unit: string | null;
}

interface DisclosureRow {
  key: string;
  disclosureCode: string;
  text: string;
  requiredAck: boolean;
}

export interface ProductDetailProfileEditorProps {
  productId: string;
  onSaved: () => void;
}

export function ProductDetailProfileEditor(props: ProductDetailProfileEditorProps) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [skus, setSkus] = useState<SkuRow[]>([]);
  const [attributes, setAttributes] = useState<AttributeRow[]>([]);
  const [disclosures, setDisclosures] = useState<DisclosureRow[]>([]);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      setLoading(true);
      try {
        const data = await apiFetch<{
          profile: {
            sourceAuthorizationStatus: 'authorized' | 'pending' | 'revoked';
            sales30d: number | null;
            quoteExpiresAt: string;
            freightFen: number;
            serviceFeeFen: number;
            deliveryDaysMin: number | null;
            deliveryDaysMax: number | null;
            deliveryPointType: 'hotel_frontdesk' | 'cooperation_zone_point' | 'unknown';
          } | null;
          translations: Array<{
            locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
            translatedTitle: string | null;
            recommendationReason: string | null;
            deliveryNote: string | null;
            translationStatus: 'human' | 'machine_draft' | 'fallback_zh';
          }>;
          skus: Array<{
            skuId: string;
            sourceSkuRef: string;
            priceFen: number;
            stockState: SkuRow['stockState'];
            labels: Array<{ locale: string; label: string }>;
          }>;
          attributes: Array<{
            attributeId: string;
            attributeCode: string;
            values: Array<{ locale: string; name: string; value: string; unit: string | null }>;
          }>;
          disclosures: Array<{
            disclosureId: string;
            disclosureCode: string;
            requiredAck: boolean;
            texts: Array<{ locale: string; text: string }>;
          }>;
        }>('/admin/products/' + props.productId + '/detail-profile');
        if (cancelled) return;
        const zh = data.translations.find((entry) => entry.locale === 'zh-CN');
        const ru = data.translations.find((entry) => entry.locale === 'ru-RU');
        const kk = data.translations.find((entry) => entry.locale === 'kk-KZ');
        form.setFieldsValue({
          sourceAuthorizationStatus: data.profile?.sourceAuthorizationStatus ?? 'pending',
          quoteExpiresAt: data.profile?.quoteExpiresAt ? new Date(data.profile.quoteExpiresAt).toISOString().slice(0, 16) : null,
          freightYuan: (data.profile?.freightFen ?? 0) / 100,
          serviceFeeYuan: (data.profile?.serviceFeeFen ?? 0) / 100,
          deliveryDaysMin: data.profile?.deliveryDaysMin ?? null,
          deliveryDaysMax: data.profile?.deliveryDaysMax ?? null,
          deliveryPointType: data.profile?.deliveryPointType ?? 'unknown',
          titleZh: zh?.translatedTitle ?? null,
          reasonZh: zh?.recommendationReason ?? null,
          deliveryNoteZh: zh?.deliveryNote ?? null,
          titleRu: ru?.translatedTitle ?? null,
          reasonRu: ru?.recommendationReason ?? null,
          deliveryNoteRu: ru?.deliveryNote ?? null,
          titleKk: kk?.translatedTitle ?? null,
          reasonKk: kk?.recommendationReason ?? null,
          deliveryNoteKk: kk?.deliveryNote ?? null,
          translationStatus: zh?.translationStatus ?? 'machine_draft',
        });
        setSkus(
          data.skus.map((sku) => ({
            key: sku.skuId,
            sourceSkuRef: sku.sourceSkuRef,
            label: sku.labels.find((entry) => entry.locale === 'zh-CN')?.label ?? '',
            priceYuan: sku.priceFen / 100,
            stockState: sku.stockState,
          })),
        );
        setAttributes(
          data.attributes.map((attribute) => {
            const value = attribute.values.find((entry) => entry.locale === 'zh-CN') ?? attribute.values[0];
            return {
              key: attribute.attributeId,
              attributeCode: attribute.attributeCode,
              name: value?.name ?? '',
              value: value?.value ?? '',
              unit: value?.unit ?? null,
            };
          }),
        );
        setDisclosures(
          data.disclosures.map((disclosure) => ({
            key: disclosure.disclosureId,
            disclosureCode: disclosure.disclosureCode,
            text: disclosure.texts.find((entry) => entry.locale === 'zh-CN')?.text ?? disclosure.texts[0]?.text ?? '',
            requiredAck: disclosure.requiredAck,
          })),
        );
      } catch (error) {
        message.error(error instanceof Error ? error.message : '加载失败');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [props.productId]);

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      const values = await form.validateFields();
      const translations = [
        {
          locale: 'zh-CN' as const,
          translatedTitle: values.titleZh || null,
          recommendationReason: values.reasonZh || null,
          deliveryNote: values.deliveryNoteZh || null,
          translationStatus: values.translationStatus,
        },
        {
          locale: 'ru-RU' as const,
          translatedTitle: values.titleRu || null,
          recommendationReason: values.reasonRu || null,
          deliveryNote: values.deliveryNoteRu || null,
          translationStatus: values.translationStatus,
        },
        {
          locale: 'kk-KZ' as const,
          translatedTitle: values.titleKk || null,
          recommendationReason: values.reasonKk || null,
          deliveryNote: values.deliveryNoteKk || null,
          translationStatus: values.translationStatus,
        },
      ].filter((entry) => entry.translatedTitle !== null || entry.recommendationReason !== null || entry.deliveryNote !== null);

      await apiFetch('/admin/products/' + props.productId + '/detail-profile', {
        method: 'PUT',
        headers: withIdempotency(),
        body: {
          sourceAuthorizationStatus: values.sourceAuthorizationStatus,
          quoteExpiresAt: values.quoteExpiresAt ? new Date(values.quoteExpiresAt).toISOString() : undefined,
          freightFen: Math.round((values.freightYuan ?? 0) * 100),
          serviceFeeFen: Math.round((values.serviceFeeYuan ?? 0) * 100),
          deliveryDaysMin: values.deliveryDaysMin ?? null,
          deliveryDaysMax: values.deliveryDaysMax ?? null,
          deliveryPointType: values.deliveryPointType,
          translations,
          skus: skus
            .filter((sku) => sku.sourceSkuRef.trim().length > 0)
            .map((sku) => ({
              sourceSkuRef: sku.sourceSkuRef,
              priceFen: Math.round((sku.priceYuan ?? 0) * 100),
              stockState: sku.stockState,
              translations: sku.label ? [{ locale: 'zh-CN' as const, label: sku.label }] : [],
            })),
          attributes: attributes
            .filter((attribute) => attribute.attributeCode.trim().length > 0 && attribute.value.trim().length > 0)
            .map((attribute) => ({
              attributeCode: attribute.attributeCode,
              values: [{ locale: 'zh-CN' as const, name: attribute.name || attribute.attributeCode, value: attribute.value, unit: attribute.unit }],
            })),
          disclosures: disclosures
            .filter((disclosure) => disclosure.disclosureCode.trim().length > 0 && disclosure.text.trim().length > 0)
            .map((disclosure) => ({
              disclosureCode: disclosure.disclosureCode,
              requiredAck: disclosure.requiredAck,
              texts: [{ locale: 'zh-CN' as const, text: disclosure.text }],
            })),
        },
      });
      message.success('详情档案已保存');
      props.onSaved();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="product-detail-profile-editor">
      <Form form={form} layout="vertical" disabled={loading}>
        <Typography.Title level={5}>报价与交付</Typography.Title>
        <Space wrap size={16}>
          <Form.Item label="授权状态" name="sourceAuthorizationStatus" style={{ minWidth: 170 }}>
            <Select
              options={[
                { value: 'authorized', label: '已授权' },
                { value: 'pending', label: '待确认' },
                { value: 'revoked', label: '已撤销' },
              ]}
            />
          </Form.Item>
          <Form.Item label="报价失效时间" name="quoteExpiresAt">
            <Input type="datetime-local" style={{ width: 220 }} />
          </Form.Item>
          <Form.Item label="运费（元）" name="freightYuan">
            <InputNumber min={0} step={1} style={{ width: 130 }} />
          </Form.Item>
          <Form.Item label="服务费（元）" name="serviceFeeYuan">
            <InputNumber min={0} step={1} style={{ width: 130 }} />
          </Form.Item>
        </Space>
        <Space wrap size={16}>
          <Form.Item label="到货最短（天）" name="deliveryDaysMin">
            <InputNumber min={0} max={90} style={{ width: 140 }} />
          </Form.Item>
          <Form.Item label="到货最长（天）" name="deliveryDaysMax">
            <InputNumber min={0} max={90} style={{ width: 140 }} />
          </Form.Item>
          <Form.Item label="交付点" name="deliveryPointType" style={{ minWidth: 210 }}>
            <Select
              options={[
                { value: 'hotel_frontdesk', label: '宾馆前台' },
                { value: 'cooperation_zone_point', label: '合作区服务点' },
                { value: 'unknown', label: '待确认' },
              ]}
            />
          </Form.Item>
          <Form.Item label="译文状态" name="translationStatus" style={{ minWidth: 170 }}>
            <Select
              options={[
                { value: 'human', label: '人工译' },
                { value: 'machine_draft', label: '机翻草稿' },
                { value: 'fallback_zh', label: '仅中文' },
              ]}
            />
          </Form.Item>
        </Space>

        <Divider orientation="left">三语文案</Divider>
        <Space wrap size={24} align="start">
          <Space direction="vertical" size={8}>
            <Typography.Text strong>中文</Typography.Text>
            <Form.Item label="译名" name="titleZh"><Input style={{ width: 240 }} maxLength={200} /></Form.Item>
            <Form.Item label="推荐理由" name="reasonZh"><Input.TextArea rows={2} style={{ width: 240 }} maxLength={320} /></Form.Item>
            <Form.Item label="交付说明" name="deliveryNoteZh"><Input style={{ width: 240 }} maxLength={240} /></Form.Item>
          </Space>
          <Space direction="vertical" size={8}>
            <Typography.Text strong>俄语</Typography.Text>
            <Form.Item label="译名" name="titleRu"><Input style={{ width: 240 }} maxLength={200} /></Form.Item>
            <Form.Item label="推荐理由" name="reasonRu"><Input.TextArea rows={2} style={{ width: 240 }} maxLength={320} /></Form.Item>
            <Form.Item label="交付说明" name="deliveryNoteRu"><Input style={{ width: 240 }} maxLength={240} /></Form.Item>
          </Space>
          <Space direction="vertical" size={8}>
            <Typography.Text strong>哈萨克语</Typography.Text>
            <Form.Item label="译名" name="titleKk"><Input style={{ width: 240 }} maxLength={200} /></Form.Item>
            <Form.Item label="推荐理由" name="reasonKk"><Input.TextArea rows={2} style={{ width: 240 }} maxLength={320} /></Form.Item>
            <Form.Item label="交付说明" name="deliveryNoteKk"><Input style={{ width: 240 }} maxLength={240} /></Form.Item>
          </Space>
        </Space>

        <Divider orientation="left">规格（SKU）</Divider>
        {skus.map((sku, index) => (
          <Space key={sku.key} wrap size={8} style={{ marginBottom: 8 }}>
            <Input
              placeholder="来源 SKU 标识"
              value={sku.sourceSkuRef}
              style={{ width: 180 }}
              onChange={(event) => setSkus((prev) => prev.map((row, i) => (i === index ? { ...row, sourceSkuRef: event.target.value } : row)))}
            />
            <Input
              placeholder="中文规格名"
              value={sku.label}
              style={{ width: 180 }}
              onChange={(event) => setSkus((prev) => prev.map((row, i) => (i === index ? { ...row, label: event.target.value } : row)))}
            />
            <InputNumber
              min={0}
              placeholder="价格（元）"
              value={sku.priceYuan}
              style={{ width: 140 }}
              onChange={(value) => setSkus((prev) => prev.map((row, i) => (i === index ? { ...row, priceYuan: value ?? null } : row)))}
            />
            <Select
              value={sku.stockState}
              style={{ width: 140 }}
              options={[
                { value: 'available', label: '有货' },
                { value: 'low', label: '少量' },
                { value: 'unavailable', label: '断货' },
                { value: 'unknown', label: '未确认' },
              ]}
              onChange={(value) => setSkus((prev) => prev.map((row, i) => (i === index ? { ...row, stockState: value } : row)))}
            />
            <Button danger size="small" onClick={() => setSkus((prev) => prev.filter((_row, i) => i !== index))}>删除</Button>
          </Space>
        ))}
        <Button
          size="small"
          onClick={() =>
            setSkus((prev) => [...prev, { key: 'new-' + String(Date.now()), sourceSkuRef: '', label: '', priceYuan: null, stockState: 'unknown' }])
          }
        >
          添加规格
        </Button>

        <Divider orientation="left">参数</Divider>
        {attributes.map((attribute, index) => (
          <Space key={attribute.key} wrap size={8} style={{ marginBottom: 8 }}>
            <Input placeholder="参数代码" value={attribute.attributeCode} style={{ width: 160 }} onChange={(event) => setAttributes((prev) => prev.map((row, i) => (i === index ? { ...row, attributeCode: event.target.value } : row)))} />
            <Input placeholder="参数名" value={attribute.name} style={{ width: 160 }} onChange={(event) => setAttributes((prev) => prev.map((row, i) => (i === index ? { ...row, name: event.target.value } : row)))} />
            <Input placeholder="参数值" value={attribute.value} style={{ width: 200 }} onChange={(event) => setAttributes((prev) => prev.map((row, i) => (i === index ? { ...row, value: event.target.value } : row)))} />
            <Button danger size="small" onClick={() => setAttributes((prev) => prev.filter((_row, i) => i !== index))}>删除</Button>
          </Space>
        ))}
        <Button size="small" onClick={() => setAttributes((prev) => [...prev, { key: 'new-' + String(Date.now()), attributeCode: '', name: '', value: '', unit: null }])}>
          添加参数
        </Button>

        <Divider orientation="left">风险披露</Divider>
        {disclosures.map((disclosure, index) => (
          <Space key={disclosure.key} wrap size={8} style={{ marginBottom: 8 }}>
            <Input placeholder="披露代码（如 no_return）" value={disclosure.disclosureCode} style={{ width: 200 }} onChange={(event) => setDisclosures((prev) => prev.map((row, i) => (i === index ? { ...row, disclosureCode: event.target.value } : row)))} />
            <Input placeholder="披露文案" value={disclosure.text} style={{ width: 320 }} onChange={(event) => setDisclosures((prev) => prev.map((row, i) => (i === index ? { ...row, text: event.target.value } : row)))} />
            <Switch checked={disclosure.requiredAck} onChange={(value) => setDisclosures((prev) => prev.map((row, i) => (i === index ? { ...row, requiredAck: value } : row)))} />
            <Typography.Text type="secondary">必须确认</Typography.Text>
            <Button danger size="small" onClick={() => setDisclosures((prev) => prev.filter((_row, i) => i !== index))}>删除</Button>
          </Space>
        ))}
        <Button size="small" onClick={() => setDisclosures((prev) => [...prev, { key: 'new-' + String(Date.now()), disclosureCode: '', text: '', requiredAck: false }])}>
          添加披露
        </Button>

        <Divider />
        <Button type="primary" loading={saving} onClick={() => void save()} data-testid="product-detail-save">
          保存详情档案
        </Button>
      </Form>
    </div>
  );
}
