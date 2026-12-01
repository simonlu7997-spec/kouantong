#!/usr/bin/env node
/**
 * scripts/eval-retrieval.mts —— 商品检索三语评测（ARCH_SPEC §10.4 / 审查 P2-5）
 *
 * 口径（沿用 eval:intents 的夹具约定）：夹具自带阈值，离线确定性运行，无外网/无数据库依赖。
 *   * 夹具： tests/fixtures/product-search-zh-ru-kk.json（version / thresholds / products / queries）
 *   * 指标： Recall@5 —— 每语种 query 的 expectedProductId 命中返回前 5 即算命中
 *   * 降级： 向量服务不可用时必须仍返回结果并标记 searchMode=keyword（KTT_2302 语义）
 *
 * 被测对象：真实的 packages/domain-catalog 检索编排（CatalogSearchService + CatalogEmbeddingService）
 * 与真实分层/合并/降级逻辑；仓储与向量服务用进程内确定性实现（无外网、可复现）。
 *
 * 用法：pnpm eval:retrieval [--fixture tests/fixtures/product-search-zh-ru-kk.json]
 * 退出码：0 达标；1 未达标。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  CatalogEmbeddingService,
  CatalogSearchService,
  computeContentHash,
  deriveKeywords,
  EMBEDDING_DIMENSIONS,
} from '../packages/domain-catalog/src/index.ts';
import type {
  AppLocale,
  CatalogSearchHit,
  CatalogSearchRepositoryPort,
  EmbeddingPort,
  PendingEmbeddingRow,
  ProductPage,
  ProductPatchInput,
  ProductRecord,
  ProductRepositoryPort,
  ProductTranslationRecord,
  ProductTranslationRepositoryPort,
  ProductTranslationUpsertInput,
  ProductUpsertInput,
  ProductUpsertResult,
} from '../packages/domain-catalog/src/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DIM = EMBEDDING_DIMENSIONS;
const LOCALES: AppLocale[] = ['zh-CN', 'ru-RU', 'kk-KZ'];

function argValue(flag: string): string | null {
  const index = process.argv.indexOf(flag);
  if (index === -1) return null;
  return process.argv[index + 1] ?? null;
}

interface FixtureProduct {
  id: string;
  categoryId: string;
  titleZh: string;
  titles: Record<string, string>;
}
interface FixtureQuery {
  id: string;
  locale: AppLocale;
  text: string;
  expectedProductId: string;
}
interface Fixture {
  version: number;
  description: string;
  thresholds: { recallAt5: number };
  products: FixtureProduct[];
  queries: FixtureQuery[];
}

// ── 进程内确定性词法实现（离线可复现：token → 1024 维词袋向量 + token 重叠关键词）──

export function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  for (const match of lower.matchAll(/[a-z\u0400-\u04ff0-9]+/g)) {
    const word = match[0];
    tokens.push(word);
    if (word.length > 5) tokens.push(word.slice(0, 5));
  }
  for (const match of lower.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = match[0];
    for (const char of run) tokens.push(char);
    for (let i = 0; i + 2 <= run.length; i += 1) tokens.push(run.slice(i, i + 2));
  }
  return tokens;
}

function hashToken(token: string): number {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % DIM;
}

export function lexicalVector(text: string): number[] {
  const vector = new Array<number>(DIM).fill(0);
  for (const token of tokenize(text)) vector[hashToken(token)] += 1;
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < DIM; i += 1) dot += (a[i] ?? 0) * (b[i] ?? 0);
  return Math.max(0, Math.min(1, dot));
}

class LexicalEmbeddingProvider implements EmbeddingPort {
  ready = true;
  async health(): Promise<{ model: 'BAAI/bge-m3'; dimensions: typeof DIM; ready: boolean }> {
    return { model: 'BAAI/bge-m3', dimensions: DIM, ready: this.ready };
  }
  async embed(input: { locale: AppLocale; texts: string[] }): Promise<number[][]> {
    if (!this.ready) throw new Error('lexical embedder unavailable');
    return input.texts.map(lexicalVector);
  }
}

interface StoredTranslation extends ProductTranslationRecord {
  embedding: number[] | null;
}

class MemoryCatalog {
  readonly products = new Map<string, ProductRecord>();
  readonly translations = new Map<string, StoredTranslation>();
  private seq = 0;

  private translationKey(productId: string, locale: AppLocale): string {
    return productId + ':' + locale;
  }

  seed(): void {
    for (const product of FIXTURE.products) {
      this.seq += 1;
      const now = new Date('2026-10-10T00:00:00Z');
      const record: ProductRecord = {
        id: product.id,
        sourcePlatform: '1688',
        sourceProductId: 'sync-' + product.id,
        categoryId: product.categoryId,
        titleZh: product.titleZh,
        sourceUrl: 'https://detail.1688.com/offer/' + product.id,
        imageUrl: null,
        minPriceFen: 1000,
        maxPriceFen: 2000,
        currency: 'CNY',
        sellerName: 'eval-seller',
        attributes: {},
        sourceUpdatedAt: now,
        lastSyncedAt: now,
        status: 'active',
        createdAt: now,
        updatedAt: now,
      };
      this.products.set(record.id, record);
      this.upsertTranslation({
        productId: product.id,
        locale: 'zh-CN',
        title: product.titleZh,
        contentHash: computeContentHash({ titleZh: product.titleZh }),
      });
      for (const locale of LOCALES) {
        if (locale === 'zh-CN') continue;
        const title = product.titles[locale] ?? '';
        this.upsertTranslation({
          productId: product.id,
          locale,
          title,
          contentHash: computeContentHash({ titleZh: product.titleZh }),
        });
      }
    }
  }

  upsertTranslation(input: ProductTranslationUpsertInput): StoredTranslation {
    const key = this.translationKey(input.productId, input.locale);
    const existing = this.translations.get(key);
    const record: StoredTranslation = {
      productId: input.productId,
      locale: input.locale,
      title: input.title,
      description: input.description ?? null,
      keywords: input.keywords ?? deriveKeywords(input.title),
      embeddingModel: existing?.embeddingModel ?? null,
      translationModel: input.translationModel ?? null,
      contentHash: input.contentHash,
      updatedAt: new Date(),
      embedding: existing && existing.contentHash === input.contentHash ? existing.embedding : null,
    };
    this.translations.set(key, record);
    return record;
  }

  listTranslations(locale: AppLocale): StoredTranslation[] {
    return [...this.translations.values()].filter((record) => record.locale === locale);
  }
}

const FIXTURE: Fixture = JSON.parse(
  readFileSync(path.resolve(ROOT, argValue('--fixture') ?? 'tests/fixtures/product-search-zh-ru-kk.json'), 'utf8'),
) as Fixture;

const store = new MemoryCatalog();
store.seed();

const products: ProductRepositoryPort = {
  async upsert(input: ProductUpsertInput): Promise<ProductUpsertResult> {
    const existing = store.products.get(input.sourceProductId) ?? null;
    const now = new Date();
    const record: ProductRecord = {
      id: existing?.id ?? 'gen-' + String(store.products.size + 1),
      sourcePlatform: input.sourcePlatform,
      sourceProductId: input.sourceProductId,
      categoryId: input.categoryId ?? null,
      titleZh: input.titleZh,
      sourceUrl: input.sourceUrl,
      imageUrl: input.imageUrl ?? null,
      minPriceFen: input.minPriceFen ?? null,
      maxPriceFen: input.maxPriceFen ?? null,
      currency: input.currency ?? 'CNY',
      sellerName: input.sellerName ?? null,
      attributes: input.attributes ?? {},
      sourceUpdatedAt: input.sourceUpdatedAt ? new Date(input.sourceUpdatedAt) : null,
      lastSyncedAt: now,
      status: 'active',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    store.products.set(record.id, record);
    return { record, created: existing === null };
  },
  async findById(id: string): Promise<ProductRecord | null> {
    return store.products.get(id) ?? null;
  },
  async list(filter: { ids?: string[]; cursor?: string | null; pageSize?: number }): Promise<ProductPage> {
    const sorted = [...store.products.values()].filter((p) => (filter.ids ? filter.ids.includes(p.id) : true)).sort((a, b) => a.id.localeCompare(b.id));
    const pageSize = Math.max(1, filter.pageSize ?? 20);
    const after = filter.cursor ?? null;
    const slice = (after ? sorted.filter((p) => p.id > after) : sorted).slice(0, pageSize);
    return { items: slice, nextCursor: slice.length === pageSize ? slice[slice.length - 1]!.id : null };
  },
  async listByIds(ids: string[]): Promise<ProductRecord[]> {
    return ids.map((id) => store.products.get(id)).filter((record): record is ProductRecord => record !== undefined);
  },
  async patch(id: string, patch: ProductPatchInput): Promise<ProductRecord | null> {
    const record = store.products.get(id);
    if (!record) return null;
    const updated = { ...record, ...patch, attributes: { ...record.attributes, ...(patch.attributesPatch ?? {}) }, updatedAt: new Date() };
    store.products.set(id, updated);
    return updated;
  },
};

const translations: ProductTranslationRepositoryPort = {
  async get(productId: string, locale: AppLocale): Promise<ProductTranslationRecord | null> {
    return store.translations.get(productId + ':' + locale) ?? null;
  },
  async upsert(input: ProductTranslationUpsertInput): Promise<ProductTranslationRecord> {
    return store.upsertTranslation(input);
  },
  async listByProduct(productId: string): Promise<ProductTranslationRecord[]> {
    return [...store.translations.values()].filter((record) => record.productId === productId);
  },
  async listPendingEmbedding(input: {
    locales: AppLocale[];
    productIds?: string[];
    limit: number;
    force?: boolean;
    afterProductId?: string;
  }): Promise<PendingEmbeddingRow[]> {
    const rows = [...store.translations.values()]
      .filter((record) => input.locales.includes(record.locale))
      .filter((record) => (input.productIds ? input.productIds.includes(record.productId) : true))
      .filter((record) => (input.force ? true : record.embedding === null))
      .filter((record) => (input.afterProductId ? record.productId > input.afterProductId : true))
      .sort((a, b) => a.productId.localeCompare(b.productId))
      .slice(0, Math.max(1, input.limit));
    return rows.map((record) => ({
      productId: record.productId,
      locale: record.locale,
      title: record.title,
      description: record.description,
      keywords: record.keywords,
      contentHash: record.contentHash,
    }));
  },
  async saveEmbedding(input: { productId: string; locale: AppLocale; embedding: number[]; embeddingModel: string }): Promise<void> {
    const key = input.productId + ':' + input.locale;
    const record = store.translations.get(key);
    if (!record) throw new Error('missing translation row: ' + key);
    store.translations.set(key, { ...record, embedding: input.embedding, embeddingModel: input.embeddingModel });
  },
  async countEmbeddings(locales: AppLocale[]): Promise<number> {
    return [...store.translations.values()].filter((r) => locales.includes(r.locale) && r.embedding !== null).length;
  },
};

const search: CatalogSearchRepositoryPort = {
  async searchByVector(input: { embedding: number[]; locale: AppLocale; limit: number }): Promise<CatalogSearchHit[]> {
    return store
      .listTranslations(input.locale)
      .filter((record) => record.embedding !== null)
      .map((record) => ({ record, score: cosine(input.embedding, record.embedding as number[]) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.record.productId.localeCompare(b.record.productId))
      .slice(0, Math.max(1, input.limit))
      .map((entry) => ({ productId: entry.record.productId, locale: input.locale, title: entry.record.title, score: entry.score, source: 'vector' as const }));
  },
  async searchByKeyword(input: { query: string; locale: AppLocale; limit: number }): Promise<CatalogSearchHit[]> {
    const queryTokens = new Set(tokenize(input.query));
    if (queryTokens.size === 0) return [];
    return store
      .listTranslations(input.locale)
      .map((record) => {
        const haystack = new Set(tokenize(record.title + ' ' + record.keywords.join(' ')));
        let overlap = 0;
        for (const token of queryTokens) if (haystack.has(token)) overlap += 1;
        return { record, score: overlap / queryTokens.size };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.record.productId.localeCompare(b.record.productId))
      .slice(0, Math.max(1, input.limit))
      .map((entry) => ({ productId: entry.record.productId, locale: input.locale, title: entry.record.title, score: entry.score, source: 'keyword' as const }));
  },
};

const clock = { now: () => new Date() };
const embedder = new LexicalEmbeddingProvider();
const embeddingService = new CatalogEmbeddingService({
  products,
  translations,
  embedder,
  clock,
  embeddingModel: 'BAAI/bge-m3',
});
const service = new CatalogSearchService({
  search,
  products,
  translations,
  embeddings: embeddingService,
  clock,
  minLocalResults: 1,
  vectorMinScore: 0.05,
});

async function main(): Promise<void> {
  const indexSummary = await embeddingService.index();
  console.log('检索评估夹具：' + path.resolve(ROOT, argValue('--fixture') ?? 'tests/fixtures/product-search-zh-ru-kk.json'));
  console.log('索引：候选 ' + String(indexSummary.candidates) + '，已补向量 ' + String(indexSummary.embedded) + '，失败 ' + String(indexSummary.failed));

  let recalled = 0;
  const failures: string[] = [];
  for (const query of FIXTURE.queries) {
    const result = await service.search({ query: query.text, locale: query.locale, limit: 5, allowOfficialFallback: false });
    const ranked = result.items.map((item) => item.productId);
    const ok = ranked.includes(query.expectedProductId);
    if (ok) recalled += 1;
    console.log(
      (ok ? '  ok   ' : '  MISS ') +
        query.id +
        ' [' +
        query.locale +
        '] "' +
        query.text +
        '" -> ' +
        ranked.join(',') +
        '（期望 ' +
        query.expectedProductId +
        '，mode=' +
        result.mode +
        '）',
    );
  }
  const recallAt5 = FIXTURE.queries.length === 0 ? 0 : recalled / FIXTURE.queries.length;
  console.log('Recall@5：' + (recallAt5 * 100).toFixed(2) + '%（阈值 ' + (FIXTURE.thresholds.recallAt5 * 100).toFixed(0) + '%）');
  if (recallAt5 < FIXTURE.thresholds.recallAt5) failures.push('Recall@5 低于阈值');

  // 降级：向量服务不可用时仍返回结果并标记 searchMode=keyword。
  embedder.ready = false;
  let degradedOk = true;
  for (const query of FIXTURE.queries) {
    const result = await service.search({ query: query.text, locale: query.locale, limit: 5, allowOfficialFallback: false });
    if (result.vectorAvailable !== false || result.mode !== 'keyword' || result.items.length === 0) {
      degradedOk = false;
      failures.push('降级失败：' + query.id + ' vectorAvailable=' + String(result.vectorAvailable) + ' mode=' + result.mode + ' items=' + String(result.items.length));
    }
  }
  console.log('向量降级（embedder 不可用）：' + (degradedOk ? '全部返回关键词结果并标记 searchMode=keyword' : '存在未降级样本'));

  if (failures.length > 0) {
    console.error('EVAL_RETRIEVAL_FAILED: ' + failures.join('; '));
    process.exitCode = 1;
    return;
  }
  console.log('EVAL_RETRIEVAL_OK');
}

await main();
