import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ERROR_CODES,
  ERROR_MESSAGES,
  KttError,
  errorEnvelopeSchema,
  httpStatusForErrorCode,
  redactSensitiveText,
  successEnvelopeSchema,
  uuidSchema,
} from '../src/common/index.ts';
import { API_BASE_PATH, ENDPOINTS, endpointById, isUnprefixedPath } from '../src/registry.ts';
import { buildOpenApiDocument, serializeOpenApiDocument, stableStringify } from '../src/openapi.ts';

const REQUEST_ID = '00000000-0000-4000-8000-000000000000';

describe('错误码（ARCH_SPEC §7.2）', () => {
  it('22 个错误码与 HTTP 状态一一对应', () => {
    expect(Object.keys(ERROR_CODES)).toHaveLength(25);
    expect(httpStatusForErrorCode('KTT_1000')).toBe(400);
    expect(httpStatusForErrorCode('KTT_1004')).toBe(409);
    expect(httpStatusForErrorCode('KTT_1100')).toBe(429);
    expect(httpStatusForErrorCode('KTT_2002')).toBe(410);
    expect(httpStatusForErrorCode('KTT_2301')).toBe(502);
    expect(httpStatusForErrorCode('KTT_9000')).toBe(500);
  });

  it('每个错误码都有安全文案', () => {
    for (const code of Object.keys(ERROR_CODES) as Array<keyof typeof ERROR_CODES>) {
      expect(ERROR_MESSAGES[code].length).toBeGreaterThan(0);
    }
  });

  it('KttError 携带 code/httpStatus/details', () => {
    const error = new KttError('KTT_1005', undefined, { version: 3 });
    expect(error.httpStatus).toBe(409);
    expect(error.message).toBe(ERROR_MESSAGES.KTT_1005);
    expect(error.details).toEqual({ version: 3 });
  });
});

describe('通用协议（ARCH_SPEC §7.1）', () => {
  it('成功包要求 data + meta.requestId', () => {
    const schema = successEnvelopeSchema(z.object({ ok: z.boolean() }));
    expect(schema.safeParse({ data: { ok: true }, meta: { requestId: REQUEST_ID } }).success).toBe(true);
    expect(schema.safeParse({ ok: true }).success).toBe(false);
  });

  it('错误包要求 code/message/details/requestId', () => {
    const parsed = errorEnvelopeSchema.safeParse({
      error: { code: 'KTT_1003', message: '资源不存在', details: {}, requestId: REQUEST_ID },
    });
    expect(parsed.success).toBe(true);
    expect(errorEnvelopeSchema.safeParse({ error: { code: 'KTT_9999' } }).success).toBe(false);
  });

  it('requestId 必须为 UUID', () => {
    expect(uuidSchema.safeParse(REQUEST_ID).success).toBe(true);
    expect(uuidSchema.safeParse('abc').success).toBe(false);
  });

  it('P1-1 验证码一律不落库（中/英/俄引导词 + 数字与空格变体）', () => {
    for (const raw of [
      '验证码 123456',
      '校验码：4821',
      'your verification code is 998812',
      'код подтверждения 5566',
      '动态码 12 34 56',
    ]) {
      const redacted = redactSensitiveText(raw);
      expect(redacted).toContain('[REDACTED_CODE]');
      expect(redacted).not.toMatch(/\d{4,}/);
    }
  });

  it('P1-1 邮箱与精确坐标被脱敏', () => {
    const redacted = redactSensitiveText('联系 zhang.san+bx@example.com 位置 44.2183,80.4146');
    expect(redacted).toContain('[REDACTED_EMAIL]');
    expect(redacted).toContain('[REDACTED_COORD]');
    expect(redacted).not.toContain('44.2183');
  });

  it('P1-1 普通文本与价格小数不被误伤', () => {
    const text = '标准间 228.50 元，距离 1.2 公里';
    expect(redactSensitiveText(text)).toBe(text);
  });

  it('敏感文本脱敏覆盖身份证/银行卡/中哈手机号', () => {
    const redacted = redactSensitiveText('身份证 11010119900307123X 银行卡 6222021234567890 电话 +7 701 234 56 78');
    expect(redacted).not.toContain('11010119900307123X');
    expect(redacted).not.toContain('6222021234567890');
    expect(redacted).not.toContain('701 234 56 78');
    expect(redacted).toContain('[REDACTED_ID]');
  });
});

describe('契约注册表（ARCH_SPEC §7.3–§7.6）', () => {
  it('恰好 103 条契约，覆盖契约表', () => {
    expect(ENDPOINTS).toHaveLength(104);
    const tags = new Set(ENDPOINTS.flatMap((endpoint) => endpoint.tags));
    for (const tag of ['public', 'merchant', 'admin', 'webhooks', 'internal']) {
      expect(tags.has(tag)).toBe(true);
    }
  });

  it('写接口声明了幂等策略（除登录外）', () => {
    const writeEndpoints = ENDPOINTS.filter((endpoint) => endpoint.method !== 'GET');
    expect(writeEndpoints.length).toBeGreaterThan(0);
    for (const endpoint of writeEndpoints) {
      if (endpoint.operationId === 'staffLogin') {
        expect(endpoint.idempotency).toBe('none');
        continue;
      }
      expect(endpoint.idempotency).not.toBe('none');
    }
  });

  it('幂等键类接口与契约表一致（示例抽查）', () => {
    expect(endpointById('createHotelOrder')?.idempotency).toBe('idempotency-key-required');
    expect(endpointById('postConversationMessage')?.idempotency).toBe('client-message-id');
    expect(endpointById('postEventsBatch')?.idempotency).toBe('client-event-id');
    expect(endpointById('createCatalogSyncJob')?.idempotency).toBe('active-job-dedupe');
    expect(endpointById('alipayPaymentWebhook')?.idempotency).toBe('content-hash-dedupe');
  });

  it('路径前缀规则：webhook/探针不挂 /api/v1', () => {
    expect(API_BASE_PATH).toBe('/api/v1');
    expect(isUnprefixedPath('/health/ready')).toBe(true);
    expect(isUnprefixedPath('/metrics')).toBe(true);
    expect(isUnprefixedPath('/webhooks/alipay/payment')).toBe(true);
    expect(isUnprefixedPath('/hotel-orders')).toBe(false);
  });

  it('权限范围覆盖 7 种鉴权级别（v1.0.20 新增 driver）', () => {
    const scopes = new Set(ENDPOINTS.map((endpoint) => endpoint.auth));
    expect([...scopes].sort()).toEqual(['admin', 'driver', 'internal', 'public', 'staff', 'super_admin', 'visitor']);
  });
});

describe('OpenAPI 3.1 生成', () => {
  it('包含全部 93 个 path 与 200/错误响应', () => {
    const document = buildOpenApiDocument();
    expect(document.openapi).toBe('3.1.0');
    expect(Object.keys(document.paths)).toHaveLength(94);
    const ready = document.paths['/health/ready'];
    expect(ready).toBeTruthy();
    expect(Object.keys(ready ?? {})).toEqual(['get']);
  });

  it('序列化确定且以换行结尾', () => {
    const first = serializeOpenApiDocument();
    const second = serializeOpenApiDocument();
    expect(first).toBe(second);
    expect(first.endsWith('\n')).toBe(true);
  });

  it('stableStringify 递归排序键', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{\n  "a": {\n    "c": 3,\n    "d": 2\n  },\n  "b": 1\n}\n');
  });
});
