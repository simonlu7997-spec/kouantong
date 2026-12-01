/**
 * @ktt/domain-catalog / application / translation-service —— DeepSeek 批量翻译用例
 * （ARCH_SPEC Task 13 / §6.3 规则 4）
 *
 * 语义要点：
 * - 批量：同一目标语言按 batchSize 切块调用 TranslationPort.translateBatch；
 * - content_hash 去重：源内容哈希未变且已有有效译文时跳过重译（也不写库）；
 * - 失败保留旧版本：整批译文校验通过后才写库；任一项缺失/空白即整批放弃，
 *   绝不写入半成品或空值，旧行保持原样。
 */
import { computeContentHash, deriveKeywords } from '../domain/content-hash.ts';
import {
  CATALOG_SOURCE_LOCALE,
  CATALOG_TARGET_LOCALES,
  type AppLocale,
  type ClockPort,
  type ProductRecord,
  type ProductRepositoryPort,
  type ProductTranslationRepositoryPort,
  type TranslationPort,
} from '../ports/index.ts';

export interface CatalogTranslationDeps {
  products: ProductRepositoryPort;
  translations: ProductTranslationRepositoryPort;
  translator: TranslationPort;
  clock: ClockPort;
  /** 写入 product_translations.translation_model 的模型标识（如 deepseek-chat / stub）。 */
  translationModel: string;
  /** 未显式给出 productIds 时，单次最多扫描的商品数（防止无界扫描）。 */
  maxProducts?: number;
}

export interface CatalogTranslationInput {
  productIds?: string[];
  locales?: AppLocale[];
  batchSize?: number;
  /** true = 忽略 content_hash 去重，强制重译（用于模型升级或人工触发重译）。 */
  force?: boolean;
}

export interface CatalogTranslationLocaleSummary {
  translated: number;
  skipped: number;
  failed: number;
}

export interface CatalogTranslationSummary {
  candidates: number;
  batches: number;
  translated: number;
  skipped: number;
  failed: number;
  byLocale: Record<string, CatalogTranslationLocaleSummary>;
}

interface PendingItem {
  product: ProductRecord;
  locale: AppLocale;
  /** zh-CN 译文行里的描述源文；为空表示该商品没有描述需要翻译。 */
  descriptionZh: string | null;
}

function emptyLocaleSummary(): CatalogTranslationLocaleSummary {
  return { translated: 0, skipped: 0, failed: 0 };
}

export class CatalogTranslationService {
  readonly deps: CatalogTranslationDeps;

  constructor(deps: CatalogTranslationDeps) {
    this.deps = deps;
  }

  private async loadAllProducts(): Promise<ProductRecord[]> {
    const cap = this.deps.maxProducts ?? 1000;
    const items: ProductRecord[] = [];
    let cursor: string | null = null;
    for (;;) {
      const page = await this.deps.products.list({ cursor, pageSize: Math.min(100, cap - items.length) });
      items.push(...page.items);
      cursor = page.nextCursor;
      if (!cursor || items.length >= cap) break;
    }
    return items.slice(0, cap);
  }

  async translate(input: CatalogTranslationInput = {}): Promise<CatalogTranslationSummary> {
    const batchSize = Math.max(1, input.batchSize ?? 20);
    const force = input.force === true;
    const locales = (input.locales ?? CATALOG_TARGET_LOCALES).filter(
      (locale) => locale !== CATALOG_SOURCE_LOCALE,
    );

    const products = input.productIds
      ? await this.deps.products.listByIds(input.productIds)
      : await this.loadAllProducts();

    const summaries = new Map<AppLocale, CatalogTranslationLocaleSummary>();
    for (const locale of locales) summaries.set(locale, emptyLocaleSummary());
    const summaryFor = (locale: AppLocale): CatalogTranslationLocaleSummary => {
      const current = summaries.get(locale);
      if (current) return current;
      const fresh = emptyLocaleSummary();
      summaries.set(locale, fresh);
      return fresh;
    };

    const pending: PendingItem[] = [];
    for (const product of products) {
      // 源描述不在 products 表，取 zh-CN 译文行；没有就只翻标题。
      const sourceTranslation = await this.deps.translations.get(product.id, CATALOG_SOURCE_LOCALE);
      const descriptionZh = sourceTranslation?.description?.trim()
        ? sourceTranslation.description.trim()
        : null;
      const contentHash = computeContentHash({ titleZh: product.titleZh, descriptionZh });
      for (const locale of locales) {
        const existing = await this.deps.translations.get(product.id, locale);
        // 老数据只有标题、描述为空：源侧有描述时必须补译，否则 content_hash 相同也会被跳过。
        const missingDescription =
          descriptionZh !== null && existing !== null && (existing.description ?? '').trim() === '';
        if (
          !force &&
          existing &&
          existing.contentHash === contentHash &&
          existing.title.trim() !== '' &&
          !missingDescription
        ) {
          summaryFor(locale).skipped += 1;
          continue;
        }
        pending.push({ product, locale, descriptionZh });
      }
    }

    let batches = 0;
    for (const locale of locales) {
      const localeItems = pending.filter((item) => item.locale === locale);
      for (let offset = 0; offset < localeItems.length; offset += batchSize) {
        const chunk = localeItems.slice(offset, offset + batchSize);
        batches += 1;
        try {
          const results = await this.deps.translator.translateBatch({
            sourceLocale: CATALOG_SOURCE_LOCALE,
            targets: [locale],
            items: chunk.map((item) => ({
              id: item.product.id,
              text: item.product.titleZh,
              ...(item.descriptionZh ? { description: item.descriptionZh } : {}),
            })),
          });
          const translatedById = new Map<string, string>();
          const descriptionById = new Map<string, string>();
          for (const entry of results) {
            const value = entry.translations[locale];
            if (typeof value === 'string' && value.trim() !== '') {
              translatedById.set(entry.id, value.trim());
            }
            const description = entry.descriptions?.[locale];
            if (typeof description === 'string' && description.trim() !== '') {
              descriptionById.set(entry.id, description.trim());
            }
          }
          // 整批完整性校验：任一项缺失或空白即视为失败，整批不写库。
          const missing = chunk.filter((item) => !translatedById.has(item.product.id));
          if (missing.length > 0) {
            throw new Error(
              'translateBatch 返回不完整：缺少 ' + missing.length + ' 项（locale=' + locale + '）',
            );
          }
          // 描述同样整批校验：源侧有描述却没拿到译文，按整批失败处理，绝不写半成品。
          const missingDescription = chunk.filter(
            (item) => item.descriptionZh !== null && !descriptionById.has(item.product.id),
          );
          if (missingDescription.length > 0) {
            throw new Error(
              'translateBatch 描述译文不完整：缺少 ' +
                missingDescription.length +
                ' 项（locale=' +
                locale +
                '）',
            );
          }
          for (const item of chunk) {
            const translatedTitle = translatedById.get(item.product.id) as string;
            await this.deps.translations.upsert({
              productId: item.product.id,
              locale,
              title: translatedTitle,
              description: item.descriptionZh !== null ? (descriptionById.get(item.product.id) ?? null) : null,
              keywords: deriveKeywords(translatedTitle),
              translationModel: this.deps.translationModel,
              contentHash: computeContentHash({
                titleZh: item.product.titleZh,
                descriptionZh: item.descriptionZh,
              }),
            });
            summaryFor(locale).translated += 1;
          }
        } catch {
          // 失败保留旧版本：不写任何行，仅记录失败计数。
          summaryFor(locale).failed += chunk.length;
        }
      }
    }

    let translated = 0;
    let skipped = 0;
    let failed = 0;
    const byLocale: Record<string, CatalogTranslationLocaleSummary> = {};
    for (const locale of locales) {
      const summary = summaryFor(locale);
      byLocale[locale] = summary;
      translated += summary.translated;
      skipped += summary.skipped;
      failed += summary.failed;
    }

    return {
      candidates: products.length,
      batches,
      translated,
      skipped,
      failed,
      byLocale,
    };
  }
}
