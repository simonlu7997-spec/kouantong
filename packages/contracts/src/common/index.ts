/**
 * @ktt/contracts / common —— 通用协议（ARCH_SPEC §7.1 / §7.2）
 * 单一事实来源：Zod Schema 同时产出运行时校验、TS 类型与 OpenAPI 3.1 文档。
 */
import { z } from 'zod';

export * from './time.ts';
export * from './app.ts';

export const LOCALES = ['zh-CN', 'ru-RU', 'kk-KZ'] as const;
export const localeSchema = z.enum(LOCALES);
export type Locale = z.infer<typeof localeSchema>;

export const CHANNELS = ['h5', 'alipay_mini', 'admin_assist'] as const;
export const channelSchema = z.enum(CHANNELS);
export type Channel = z.infer<typeof channelSchema>;

/** UUID v4（数据库主键；客户端不得暴露自增序号）。 */
export const uuidSchema = z.string().uuid();
/** ISO 8601 UTC 时间戳。 */
export const isoDateTimeSchema = z.string().datetime({ offset: true });
/** 纯日期 YYYY-MM-DD。 */
export const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '必须是 YYYY-MM-DD');
/**
 * 金额上限（分）：JS 安全整数上限 2^53-1。超过该值的数字已无法精确表示，
 * 参与分账/累加会静默丢精度（P2-3）。
 */
export const MAX_SAFE_FEN = Number.MAX_SAFE_INTEGER;
/**
 * 业务金额上限（分）：100 亿元人民币（1e12 分）。远低于安全整数上限，
 * 用于拦截明显异常的金额输入；如需调整应走契约评审。
 */
export const MAX_BUSINESS_FEN = 1_000_000_000_000;
/** 金额：人民币分（整数，禁止浮点）；限制在安全整数区间内，避免聚合丢精度。 */
export const fenSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_SAFE_FEN)
  .refine(Number.isSafeInteger, { message: '金额必须为 JavaScript 安全整数' });
/** 业务金额：在安全整数基础上再收紧到业务上限，用于金额入参类字段。 */
export const businessFenSchema = z
  .number()
  .int()
  .min(0)
  .max(MAX_BUSINESS_FEN)
  .refine(Number.isSafeInteger, { message: '金额必须为 JavaScript 安全整数' });
/** 费率：numeric(6,5)，0..1。 */
export const rateSchema = z.number().min(0).max(1);
/** 游标分页入参。 */
export const paginationQuerySchema = z.object({
  cursor: z.string().min(1).max(256).optional(),
  pageSize: z.number().int().min(1).max(100).default(20),
});
/** 游标分页返回。 */
export function cursorPageSchema<Item extends z.ZodTypeAny>(item: Item) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
    pageSize: z.number().int(),
  });
}
/** 幂等键：长度 16–128（ARCH_SPEC §7.1）。 */
export const idempotencyKeySchema = z.string().min(16).max(128);
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';

/** 请求 ID（响应 meta.requestId；同时写入日志与 audit_logs）。 */
export const requestIdSchema = uuidSchema;
export const responseMetaSchema = z.object({ requestId: requestIdSchema });

/** 成功包：{ data, meta: { requestId } }。 */
export function successEnvelopeSchema<Data extends z.ZodTypeAny>(data: Data) {
  return z.object({ data: data, meta: responseMetaSchema });
}

/** 错误码表（ARCH_SPEC §7.2，逐条冻结）。 */
export const ERROR_CODES = {
  KTT_1000: 400,
  KTT_1001: 401,
  KTT_1002: 403,
  KTT_1003: 404,
  KTT_1004: 409,
  KTT_1005: 409,
  KTT_1100: 429,
  KTT_2001: 409,
  KTT_2002: 410,
  KTT_2003: 409,
  KTT_2101: 409,
  KTT_2102: 422,
  KTT_2201: 422,
  KTT_2202: 422,
  KTT_2301: 502,
  KTT_2302: 503,
  KTT_2401: 502,
  KTT_2501: 502,
  KTT_2502: 400,
  KTT_2503: 409,
  KTT_2601: 503,
  KTT_2701: 422,
  KTT_2702: 409,
  KTT_2703: 400,
  KTT_9000: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;
export const ERROR_CODE_LIST = Object.keys(ERROR_CODES) as ErrorCode[];

export function isErrorCode(value: string): value is ErrorCode {
  return Object.prototype.hasOwnProperty.call(ERROR_CODES, value);
}

export function httpStatusForErrorCode(code: ErrorCode): number {
  return ERROR_CODES[code];
}

/** 默认（zh-CN）安全文案；多语言版本在 packages/i18n 覆盖。 */
export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  KTT_1000: '请求参数校验失败',
  KTT_1001: '未认证或会话已过期',
  KTT_1002: '权限不足或资源不属于当前商家',
  KTT_1003: '资源不存在',
  KTT_1004: '幂等键冲突：同一幂等键对应了不同的请求体',
  KTT_1005: '资源版本冲突，请刷新后重试',
  KTT_1100: '请求过于频繁，请稍后再试',
  KTT_2001: '房态不足',
  KTT_2002: '房态占用已过期',
  KTT_2003: '当前订单状态不允许该操作',
  KTT_2101: '报价已过期',
  KTT_2102: '无可用商品候选',
  KTT_2201: '未理解您的需求，已转人工/快捷表单',
  KTT_2202: '缺少必填信息',
  KTT_2301: '商品官方接口暂不可用',
  KTT_2302: '向量检索不可用，已降级为关键词检索',
  KTT_2401: 'AI 服务暂不可用，已降级为规则流程',
  KTT_2501: '支付服务调用失败',
  KTT_2502: '支付回调验签失败',
  KTT_2503: '支付金额或商户不匹配',
  KTT_2601: '语音服务不可用，请改用文字',
  KTT_2701: '推广信息不完整（三语或投放位缺失）',
  KTT_2702: '推广时间窗或版本冲突',
  KTT_2703: '推广落地目标不在允许列表',
  KTT_9000: '服务内部错误',
};

export const errorCodeSchema = z.enum(ERROR_CODE_LIST as [ErrorCode, ...ErrorCode[]]);

/** 错误包：{ error: { code, message, details, requestId } }。 */
export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string().min(1),
    details: z.record(z.string(), z.unknown()).default({}),
    requestId: requestIdSchema,
  }),
});

export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

/** 领域/传输层统一的业务错误：API 层据此生成错误包与 HTTP 状态。 */
export class KttError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown>;
  readonly httpStatus: number;

  constructor(code: ErrorCode, message?: string, details: Record<string, unknown> = {}) {
    super(message ?? ERROR_MESSAGES[code]);
    this.name = 'KttError';
    this.code = code;
    this.details = details;
    this.httpStatus = httpStatusForErrorCode(code);
  }
}

export function isKttError(value: unknown): value is KttError {
  return value instanceof KttError;
}

/**
 * 敏感文本脱敏（DLP 单测覆盖；§2.4 / P1-1）。
 *
 * 覆盖：证件号、银行卡、中外手机号、邮箱、精确坐标、各类验证码。
 * 其中验证码属于"一次一密"的高敏信息，一律替换为占位符——原值绝不入库。
 * 说明：完整地址与姓名无法用正则可靠识别（误伤正常文本），
 * 由结构化槽位最小化与后台展示控制处理，不在此处强行匹配。
 */
export function redactSensitiveText(input: string): string {
  return input
    // 验证码：中文/英文/俄语引导词 + 4–8 位数字（含中间空格或连字符）。
    .replace(
      /(验证码|校验码|动态码|短信码|verification code|one-time code|код подтверждения)(?:[\s:：是]|is|are)*\d[\d\s-]{3,11}/gi,
      '$1 [REDACTED_CODE]',
    )
    .replace(/\b\d{15,18}[0-9Xx]\b/g, '[REDACTED_ID]')
    .replace(/\b\d{16,19}\b/g, '[REDACTED_CARD]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]')
    // 精确坐标：纬度,经度（至少 4 位小数才算"精确"，避免误伤普通小数）。
    .replace(/-?\d{1,3}\.\d{4,}\s*[,，]\s*-?\d{1,3}\.\d{4,}/g, '[REDACTED_COORD]')
    .replace(/\b1[3-9]\d{9}\b/g, '[REDACTED_PHONE]')
    // 俄语/哈萨克语常见 11 位手机号：以 7 或 8 开头（+7 701 123 45 67 / 87011234567）。
    // 2026-11-09 由记忆摘要评估集暴露：原实现只覆盖中国手机号，ru/kk 号码会原样进入摘要。
    .replace(/\+?[78]\d{10}\b/g, '[REDACTED_PHONE]')
    .replace(/\+?7[\s-]?\(?\d{3}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}/g, '[REDACTED_PHONE]');
}
