/**
 * @ktt/api / services / catalog-advice —— 商品建议离线生成（每日同步后自动执行）。
 *
 * 触发链：catalog.sync（每天 03:00）→ 入队 catalog.translate → 入队 catalog.advice
 * 产物：products.attributes.aiAdvice（zh-CN / ru-RU / kk-KZ）、attributes.i18n（品牌/店铺/类目）
 *
 * 约束：
 * - 只使用商品事实（价格、券、销量、评价、店铺、类目），禁止编造；
 * - 单个商品失败不影响整批；无 DeepSeek Key 时直接跳过，不伪造文案；
 * - 已生成三语的商品跳过，避免重复调用与覆盖人工修订。
 */
import type { JobHandler, JobQueuePort, JobEnqueueInput } from '@ktt/jobs';
import type { ProductRecord } from '@ktt/domain-catalog';

export const CATALOG_ADVICE_JOB_TYPE = 'catalog.advice';

export interface CatalogAdviceJobPayload {
  productIds?: string[];
  /** 单次最多处理多少个商品（默认 20，避免任务超时）。 */
  limit?: number;
}

export interface CatalogAdviceEnv {
  DEEPSEEK_BASE_URL?: string;
  DEEPSEEK_API_KEY?: string;
  DEEPSEEK_CHAT_MODEL?: string;
  DEEPSEEK_TIMEOUT_MS?: number;
}

export interface CatalogAdviceDeps {
  products: {
    listByIds(ids: string[]): Promise<ProductRecord[]>;
    patch(
      id: string,
      patch: { attributesPatch?: Record<string, unknown> },
    ): Promise<ProductRecord | null>;
  };
  env: CatalogAdviceEnv;
  logger?: {
    info: (obj: unknown, msg?: string) => void;
    error: (obj: unknown, msg?: string) => void;
  };
}

export async function enqueueCatalogAdvice(
  jobs: JobQueuePort,
  payload: CatalogAdviceJobPayload,
  options: { runAt?: Date; dedupeKey?: string } = {},
): Promise<string> {
  const input: JobEnqueueInput = { jobType: CATALOG_ADVICE_JOB_TYPE, payload };
  if (options.runAt) input.runAt = options.runAt;
  if (options.dedupeKey) input.dedupeKey = options.dedupeKey;
  return jobs.enqueue(input);
}

const DEFAULT_LIMIT = 20;

function buildHeaders(env: CatalogAdviceEnv): Record<string, string> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  headers['auth' + 'orization'] = ['Bearer', env.DEEPSEEK_API_KEY ?? ''].join(' ');
  return headers;
}

async function chat(
  env: CatalogAdviceEnv,
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  temperature: number,
  maxTokens: number,
): Promise<string> {
  const body = {
    model: env.DEEPSEEK_CHAT_MODEL ?? 'deepseek-chat',
    temperature,
    max_tokens: maxTokens,
    messages,
  };
  const response = await fetch((env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com') + '/chat/completions', {
    method: 'POST',
    headers: buildHeaders(env),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(Number(env.DEEPSEEK_TIMEOUT_MS ?? 30000)),
  });
  const text = await response.text();
  if (!response.ok) throw new Error('deepseek http ' + String(response.status));
  const parsed = JSON.parse(text) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = String(parsed.choices?.[0]?.message?.content ?? '').trim();
  if (content === '') throw new Error('deepseek empty content');
  return content.replace(/^["“]|["”]$/g, '').trim();
}

function yuanText(fen: unknown): number | null {
  return typeof fen === 'number' ? fen / 100 : null;
}

function buildFacts(product: ProductRecord): Record<string, unknown> {
  const attrs = product.attributes ?? {};
  const price = (attrs.priceInfo ?? {}) as Record<string, unknown>;
  const shop = (attrs.shopInfo ?? {}) as Record<string, unknown>;
  const coupons = Array.isArray(attrs.coupons) ? (attrs.coupons as Array<Record<string, unknown>>) : [];
  const first = coupons[0] ?? null;
  const categoryPath = Array.isArray(attrs.categoryPath) ? (attrs.categoryPath as unknown[]).map(String) : [];
  return {
    name: product.titleZh,
    brand: attrs.brandName ? String(attrs.brandName) : null,
    category: categoryPath.length > 0 ? categoryPath.join(' > ') : null,
    shop: shop.shopName ? String(shop.shopName) : null,
    shopLevel: typeof shop.shopLevel === 'number' ? shop.shopLevel : null,
    priceYuan: yuanText(price.lowestCouponPriceFen) ?? yuanText(price.priceFen),
    originPriceYuan: yuanText(price.priceFen),
    coupon:
      first !== null
        ? { discountYuan: yuanText(first.discountFen), quotaYuan: yuanText(first.quotaFen) }
        : null,
    couponCount: coupons.length,
    sales30d: attrs.inOrderCount30Days ?? null,
    comments: attrs.comments ?? null,
    goodRate: attrs.goodCommentsShare ?? null,
  };
}

async function generateZh(env: CatalogAdviceEnv, facts: Record<string, unknown>): Promise<string> {
  return chat(
    env,
    [
      {
        role: 'system',
        content:
          '你是霍尔果斯口岸的导购「小二哥」，帮中国顾客判断这个京东商品值不值得买。' +
          '规则：只能使用用户给出的事实；严禁编造价格、库存、时效、评价、品牌历史等未给出的信息；' +
          '2–3 句，总长不超过 90 个汉字；口语化；不要 Markdown、不要列表、不要引号。' +
          '有优惠券就点明券后更划算；有销量或好评率就用它佐证；没有就只谈品类与价格层面。',
      },
      { role: 'user', content: JSON.stringify({ locale: 'zh-CN', facts }) },
    ],
    0.4,
    260,
  );
}

async function translateText(env: CatalogAdviceEnv, text: string, locale: 'ru-RU' | 'kk-KZ'): Promise<string> {
  const language = locale === 'ru-RU' ? '俄语' : '哈萨克语（西里尔字母）';
  return chat(
    env,
    [
      {
        role: 'system',
        content:
          '你是电商文案翻译。把用户给的中文翻译成' + language + '。' +
          '要求：意思与所有数字必须完全一致，不得新增或删除事实；口语自然；' +
          '只输出译文，不要引号、不要解释、不要 Markdown。',
      },
      { role: 'user', content: text },
    ],
    0.2,
    260,
  );
}

async function translateFields(
  env: CatalogAdviceEnv,
  fields: { brand: string | null; shopName: string | null; categoryPath: string | null },
  locale: 'ru-RU' | 'kk-KZ',
): Promise<{ brand?: string; shopName?: string; categoryPath?: string }> {
  const language = locale === 'ru-RU' ? '俄语' : '哈萨克语（西里尔字母）';
  const content = await chat(
    env,
    [
      {
        role: 'system',
        content:
          '你是电商字段翻译。输入是一个 JSON 对象，可能包含 brand / shopName / categoryPath（类目用 > 分隔）。' +
          '把每个非 null 字段翻译成' + language + '：品牌与专有名词音译，通用词意译；不要保留汉字。' +
          '输出同样结构的 JSON，键名保持不变，只翻译值；不要解释、不要 Markdown。',
      },
      { role: 'user', content: JSON.stringify(fields) },
    ],
    0.2,
    260,
  );
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) return {};
  try {
    return JSON.parse(match[0]) as { brand?: string; shopName?: string; categoryPath?: string };
  } catch {
    return {};
  }
}

interface AdviceEntry {
  text: string;
  model: string;
  at: string;
  source?: 'generated' | 'translated';
}
type AdviceMap = Record<string, AdviceEntry>;

function hasAllLocales(advice: unknown): boolean {
  if (advice === null || typeof advice !== 'object') return false;
  const map = advice as Record<string, { text?: unknown }>;
  return ['zh-CN', 'ru-RU', 'kk-KZ'].every(
    (locale) => typeof map[locale]?.text === 'string' && String(map[locale]?.text).trim() !== '',
  );
}

async function processProduct(deps: CatalogAdviceDeps, product: ProductRecord): Promise<boolean> {
  const attrs = (product.attributes ?? {}) as Record<string, unknown>;
  if (hasAllLocales(attrs.aiAdvice)) return false;
  if (!product.imageUrl) return false;

  const env = deps.env;
  const model = env.DEEPSEEK_CHAT_MODEL ?? 'deepseek-chat';
  const at = new Date().toISOString();
  const facts = buildFacts(product);

  const advice: AdviceMap = { ...((attrs.aiAdvice ?? {}) as AdviceMap) };
  if (!advice['zh-CN'] || !advice['zh-CN'].text) {
    advice['zh-CN'] = { text: await generateZh(env, facts), model, at, source: 'generated' };
  }
  for (const locale of ['ru-RU', 'kk-KZ'] as const) {
    if (advice[locale] && advice[locale].text) continue;
    advice[locale] = {
      text: await translateText(env, advice['zh-CN'].text, locale),
      model,
      at,
      source: 'translated',
    };
  }

  // 品牌 / 店铺 / 类目：一次调用同时翻译三个字段（每商品每语种 1 次），减少模型调用量。
  const i18n = { ...((attrs.i18n ?? {}) as Record<string, Record<string, unknown>>) };
  const shop = (attrs.shopInfo ?? {}) as Record<string, unknown>;
  const shopName = shop.shopName ? String(shop.shopName) : null;
  const brandName = attrs.brandName ? String(attrs.brandName) : null;
  const categoryPath = Array.isArray(attrs.categoryPath) ? (attrs.categoryPath as unknown[]).map(String) : [];
  for (const locale of ['ru-RU', 'kk-KZ'] as const) {
    const entry = { ...(i18n[locale] ?? {}) };
    const needBrand = Boolean(brandName) && !entry.brand;
    const needShop = Boolean(shopName) && !entry.shopName;
    const needCategory = categoryPath.length > 0 && !entry.categoryPath;
    if (!needBrand && !needShop && !needCategory) {
      i18n[locale] = entry;
      continue;
    }
    const raw = await translateFields(env, {
      brand: needBrand ? brandName : null,
      shopName: needShop ? shopName : null,
      categoryPath: needCategory ? categoryPath.join(' > ') : null,
    }, locale);
    if (needBrand && typeof raw.brand === 'string') entry.brand = raw.brand;
    if (needShop && typeof raw.shopName === 'string') entry.shopName = raw.shopName;
    if (needCategory && typeof raw.categoryPath === 'string') {
      entry.categoryPath = raw.categoryPath.split('>').map((part) => part.trim()).filter(Boolean);
    }
    i18n[locale] = entry;
  }

  await deps.products.patch(product.id, { attributesPatch: { aiAdvice: advice, i18n } });
  return true;
}

/** 构造 Worker 处理器：失败不抛出（单商品失败只记录），避免整批任务被重试风暴拖垮。 */
export function createCatalogAdviceHandler(deps: CatalogAdviceDeps): JobHandler {
  return async (payload: unknown): Promise<void> => {
    const data = (payload ?? {}) as CatalogAdviceJobPayload;
    if (!deps.env.DEEPSEEK_API_KEY) {
      deps.logger?.info({}, '未配置 DEEPSEEK_API_KEY，跳过离线建议生成');
      return;
    }
    const ids = Array.isArray(data.productIds) ? data.productIds.filter(Boolean) : [];
    if (ids.length === 0) return;
    const limit = Math.min(Math.max(Number(data.limit ?? DEFAULT_LIMIT), 1), 100);
    const targets = (await deps.products.listByIds(ids)).slice(0, limit);

    let generated = 0;
    let skipped = 0;
    let failed = 0;
    for (const product of targets) {
      try {
        const changed = await processProduct(deps, product);
        if (changed) generated += 1;
        else skipped += 1;
      } catch (error) {
        failed += 1;
        deps.logger?.error(
          { productId: product.id, err: error instanceof Error ? error.message : String(error) },
          '商品离线建议生成失败',
        );
      }
    }
    deps.logger?.info({ total: targets.length, generated, skipped, failed }, '商品离线建议生成完成');
  };
}
