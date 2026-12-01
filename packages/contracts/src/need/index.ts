/**
 * @ktt/contracts / need —— Need v1 契约（AI-Native 编排层 DTO）。
 *
 * Need 是**意图快照**，不是业务聚合根：
 *   draft → confirmed → handed_off
 * handoff 之后，purchase / stay / ride 的真实状态由各自领域表与 API 权威持有。
 *
 * 约束（见实施任务书 §3）：
 *  - 经纬度必须声明坐标系（现有中国境内交互使用 GCJ-02）。
 *  - 通用 Need 使用 Money(amountMinor + currency)，不把「分」当成唯一货币模型。
 *  - timeZone 必填：不得只按服务器时区解释「今晚 / 明早」。
 *  - handoff 只允许传非敏感预填条件，禁止手机号、坐标、rawText、token。
 */
import { z } from 'zod';
import { isoDateSchema, isoDateTimeSchema, localeSchema, uuidSchema } from '../common/index.ts';

export * from './ui-projection.ts';

export const NEED_KINDS = ['discover', 'purchase', 'stay', 'ride'] as const;
export const needKindSchema = z.enum(NEED_KINDS);
export type NeedKind = z.infer<typeof needKindSchema>;

/** Need 生命周期只允许这三段；禁止把领域状态写进 Need。 */
export const NEED_STAGES = ['draft', 'confirmed', 'handed_off'] as const;
export const needStageSchema = z.enum(NEED_STAGES);
export type NeedStage = z.infer<typeof needStageSchema>;

export const DETECTED_LANGUAGES = ['zh', 'ru', 'kk', 'mixed', 'unknown'] as const;
export const detectedLanguageSchema = z.enum(DETECTED_LANGUAGES);
export type DetectedLanguage = z.infer<typeof detectedLanguageSchema>;

export const NEED_SOURCES = ['chat', 'page', 'proactive'] as const;
export const needSourceSchema = z.enum(NEED_SOURCES);
export type NeedSource = z.infer<typeof needSourceSchema>;

export const CURRENCIES = ['CNY', 'KZT', 'RUB'] as const;
export const currencySchema = z.enum(CURRENCIES);
export type Currency = z.infer<typeof currencySchema>;

/** 金额：最小货币单位整数（CNY 为分）。禁止浮点。 */
export const moneySchema = z.object({
  amountMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  currency: currencySchema,
});
export type Money = z.infer<typeof moneySchema>;

/** 坐标必须声明坐标系；当前中国境内地图交互统一 GCJ-02。 */
export const geoPointSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  crs: z.literal('GCJ-02'),
  accuracyM: z.number().min(0).max(100_000).optional(),
});
export type GeoPoint = z.infer<typeof geoPointSchema>;

/** 地点引用：文本必填，坐标可选（叫车以地名为准，坐标只能由授权定位或地图选点产生）。 */
export const placeRefSchema = z.object({
  text: z.string().min(1).max(200),
  poiId: z.string().min(1).max(128).optional(),
  point: geoPointSchema.optional(),
});
export type PlaceRef = z.infer<typeof placeRefSchema>;

const envelopeShape = {
  needId: uuidSchema,
  stage: needStageSchema,
  source: needSourceSchema,
  localeHint: localeSchema,
  detectedLanguages: z.array(detectedLanguageSchema).max(3),
  /** IANA 时区，例如 Asia/Shanghai。 */
  timeZone: z.string().min(1).max(64),
  /** 乐观锁：确认与修改必须带 expectedVersion。 */
  version: z.number().int().min(1),
  createdAt: isoDateTimeSchema,
  confirmedAt: isoDateTimeSchema.optional(),
  handedOffAt: isoDateTimeSchema.optional(),
  /** 用户原话：仅用于短期纠错与审计，不得进入埋点属性。 */
  rawText: z.string().max(2000).optional(),
};

export const discoverNeedSchema = z.object({
  ...envelopeShape,
  kind: z.literal('discover'),
  query: z.string().min(1).max(200).optional(),
  category: z.enum(['restaurant', 'leisure']).optional(),
  areaCode: z.string().min(1).max(64).optional(),
  distanceM: z.number().int().min(0).max(100_000).optional(),
  openNow: z.boolean().optional(),
  desiredAt: isoDateTimeSchema.optional(),
  partySize: z.number().int().min(1).max(50).optional(),
});
export type DiscoverNeed = z.infer<typeof discoverNeedSchema>;

export const purchaseNeedSchema = z.object({
  ...envelopeShape,
  kind: z.literal('purchase'),
  /** 商品描述必填：这是代搜需求的核心槽位。 */
  query: z.string().min(1).max(200),
  quantity: z.number().int().min(1).max(999).optional(),
  budgetMax: moneySchema.optional(),
  neededBy: isoDateSchema.optional(),
  specifications: z.string().max(500).optional(),
});
export type PurchaseNeed = z.infer<typeof purchaseNeedSchema>;

export const stayNeedSchema = z
  .object({
    ...envelopeShape,
    kind: z.literal('stay'),
    hotelId: uuidSchema.optional(),
    checkIn: isoDateSchema,
    checkOut: isoDateSchema,
    guests: z.number().int().min(1).max(50),
    rooms: z.number().int().min(1).max(20),
    budgetMax: moneySchema.optional(),
  })
  .refine((value) => value.checkOut > value.checkIn, {
    message: '退房日期必须晚于入住日期',
    path: ['checkOut'],
  });
export type StayNeed = z.infer<typeof stayNeedSchema>;

export const rideNeedSchema = z.object({
  ...envelopeShape,
  kind: z.literal('ride'),
  origin: placeRefSchema,
  destination: placeRefSchema,
  departAt: isoDateTimeSchema.optional(),
  passengers: z.number().int().min(1).max(9).optional(),
  luggageNote: z.string().max(200).optional(),
  /** 合规：手机号只在司机首次联系时一次性披露，Need 内不得携带手机号。 */
  contactPolicy: z.literal('reveal_once_after_driver_contact'),
});
export type RideNeed = z.infer<typeof rideNeedSchema>;

/**
 * Zod 3 的 discriminatedUnion 只接受 ZodObject；stay 带跨字段 refine（退房晚于入住）
 * 后是 ZodEffects（无 shape），放进 discriminatedUnion 会在模块加载时抛
 * "Cannot read properties of undefined (reading 'kind')"。因此：
 *   - 三个纯对象域走判别式联合（保留运行期判别能力）
 *   - stay 以带 refine 的 schema 参与外层 union
 * 类型层面仍是四域判别式联合，NeedOf<K> 通过 Extract 保持精确。
 */
const needCoreSchema = z.discriminatedUnion('kind', [
  discoverNeedSchema,
  purchaseNeedSchema,
  rideNeedSchema,
]);

export const needSchema = z.union([needCoreSchema, stayNeedSchema]);
export type Need = z.infer<typeof needSchema>;
export type NeedOf<K extends NeedKind> = Extract<Need, { kind: K }>;

/** handoff 只允许非敏感、页面可再次确认的条件。 */
export const HANDOFF_PATHS = ['/stay', '/shop', '/ride'] as const;

/** 禁止出现在 handoff query 里的键（隐私与安全）。 */
export const FORBIDDEN_HANDOFF_KEYS = [
  'phone',
  'contactPhone',
  'phoneNumber',
  'lat',
  'lng',
  'latitude',
  'longitude',
  'point',
  'crs',
  'rawText',
  'raw',
  'token',
  'accessToken',
  'refreshToken',
  'contactName',
] as const;

export const handoffSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('discover'),
    path: z.literal('/stay'),
    query: z.record(z.string(), z.string().max(200)),
  }),
  z.object({
    kind: z.literal('purchase'),
    path: z.literal('/shop'),
    query: z.object({ query: z.string().min(1).max(200) }).strict(),
  }),
  z.object({
    kind: z.literal('stay'),
    path: z.literal('/stay'),
    query: z.record(z.string(), z.string().max(200)),
  }),
  z.object({
    kind: z.literal('ride'),
    path: z.literal('/ride'),
    query: z
      .object({
        origin: z.string().min(1).max(200).optional(),
        destination: z.string().min(1).max(200).optional(),
        passengers: z.string().regex(/^[1-9]$/).optional(),
      })
      .strict(),
  }),
]);
export type Handoff = z.infer<typeof handoffSchema>;

/** 检查 query 是否包含禁止键（大小写不敏感）。 */
export function findForbiddenHandoffKeys(query: Record<string, string>): string[] {
  const forbidden = new Set<string>(FORBIDDEN_HANDOFF_KEYS.map((key) => key.toLowerCase()));
  return Object.keys(query).filter((key) => forbidden.has(key.toLowerCase()));
}

export class UnsafeHandoffError extends Error {
  readonly keys: string[];
  constructor(keys: string[]) {
    super('handoff 包含禁止字段：' + keys.join(', '));
    this.name = 'UnsafeHandoffError';
    this.keys = keys;
  }
}

/**
 * Need → Handoff 纯函数。只传递可公开的预填条件：
 *  - discover：类目/关键词/人数/时间（不放坐标）
 *  - purchase：仅商品描述
 *  - stay：日期/人数/房间数/酒店 id
 *  - ride：上下车地名 + 人数（绝不放坐标，坐标由页面授权定位或地图选点产生）
 */
export function buildHandoff(need: Need): Handoff {
  if (need.kind === 'discover') {
    const query: Record<string, string> = {};
    if (need.query) query.query = need.query;
    if (need.category) query.category = need.category;
    if (need.partySize) query.partySize = String(need.partySize);
    if (need.desiredAt) query.desiredAt = need.desiredAt;
    const keys = findForbiddenHandoffKeys(query);
    if (keys.length > 0) throw new UnsafeHandoffError(keys);
    return { kind: 'discover', path: '/stay', query };
  }

  if (need.kind === 'purchase') {
    return { kind: 'purchase', path: '/shop', query: { query: need.query } };
  }

  if (need.kind === 'stay') {
    const query: Record<string, string> = {
      checkIn: need.checkIn,
      checkOut: need.checkOut,
      guests: String(need.guests),
      rooms: String(need.rooms),
    };
    if (need.hotelId) query.hotelId = need.hotelId;
    const keys = findForbiddenHandoffKeys(query);
    if (keys.length > 0) throw new UnsafeHandoffError(keys);
    return { kind: 'stay', path: '/stay', query };
  }

  const query: Record<string, string> = { origin: need.origin.text, destination: need.destination.text };
  if (need.passengers) query.passengers = String(need.passengers);
  const keys = findForbiddenHandoffKeys(query);
  if (keys.length > 0) throw new UnsafeHandoffError(keys);
  return { kind: 'ride', path: '/ride', query };
}

/** 乐观锁校验：确认/修改必须带 expectedVersion，冲突不得静默覆盖。 */
export function assertNeedVersion(need: Need, expectedVersion: number): void {
  if (need.version !== expectedVersion) {
    const error = new Error('Need 版本冲突：请重新确认');
    (error as Error & { code?: string }).code = 'KTT_1004';
    throw error;
  }
}
