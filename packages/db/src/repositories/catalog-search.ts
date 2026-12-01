/**
 * @ktt/db / repositories / catalog-search —— 三语向量与关键词检索的 SQL 实现（Task 14-15）。
 * 对应 ARCH_SPEC §6（三个 HNSW 部分索引）与 §7.3 分层检索。
 * 领域层通过 @ktt/domain-catalog 的 CatalogSearchRepositoryPort 使用；本文件不导入领域包。
 *
 * 注意：locale 过滤是命中 HNSW 部分索引（WHERE locale = ...）的前提。
 */
import type { CatalogSearchHit } from '@ktt/domain-catalog';
import { sql } from 'kysely';
import type { DbExecutor } from './staff.ts';

export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';

interface HitRow {
  product_id: string;
  locale: AppLocale;
  title: string;
  score: number | string;
}

function toVectorLiteral(embedding: number[]): string {
  return '[' + embedding.map((value) => (Number.isFinite(value) ? value : 0)).join(',') + ']';
}

export class KyselyCatalogSearchRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async searchByVector(input: {
    embedding: number[];
    locale: AppLocale;
    limit: number;
    categoryId?: string | null;
    excludeProductIds?: string[];
  }): Promise<CatalogSearchHit[]> {
    const literal = toVectorLiteral(input.embedding);
    const category = input.categoryId ? sql`AND p.category_id = ${input.categoryId}::uuid` : sql``;
    const exclude =
      input.excludeProductIds && input.excludeProductIds.length > 0
        ? sql`AND t.product_id <> ALL(${input.excludeProductIds}::uuid[])`
        : sql``;
    const result = await sql<HitRow>`
      SELECT t.product_id, t.locale, t.title,
             (1 - (t.embedding <=> ${literal}::vector))::float8 AS score
      FROM product_translations t
      JOIN products p ON p.id = t.product_id
      WHERE t.locale = ${input.locale}::app_locale
        AND t.embedding IS NOT NULL
        AND p.status = 'active'
        ${category}
        ${exclude}
      ORDER BY t.embedding <=> ${literal}::vector
      LIMIT ${input.limit}
    `.execute(this.db);
    return result.rows.map((row) => ({
      productId: row.product_id,
      locale: row.locale,
      title: row.title,
      score: Number(row.score),
      source: 'vector' as const,
    }));
  }

  async searchByKeyword(input: {
    query: string;
    locale: AppLocale;
    limit: number;
    categoryId?: string | null;
    excludeProductIds?: string[];
  }): Promise<CatalogSearchHit[]> {
    const query = input.query.trim();
    if (query === '') return [];
    /**
     * v1.0.23：中文无空格复合词兜底。
     * 实测模型会把「手机 保护壳」压成「手机保护壳」；商品名是「手机硅胶保护壳」，
     * 整串 ILIKE 必然落空。这里把连续中文串切成二字组，命中最少 2 个二字组才算候选。
     */
    const cjkBigrams = (text: string): string[] => {
      const runs = text.match(/[\u4e00-\u9fff]{3,}/gu) ?? [];
      const grams: string[] = [];
      for (const run of runs) {
        for (let index = 0; index + 2 <= run.length; index += 1) {
          grams.push(run.slice(index, index + 2));
        }
      }
      return Array.from(new Set(grams));
    };
    const like = '%' + query + '%';
    /**
     * v1.0.23：多词查询必须逐词 AND 匹配。
     * 旧实现把整句当一个 LIKE 模式（'%手机 保护壳%'），带空格的自然语言描述必然 0 命中；
     * 实测「代搜 手机 保护壳」在库里有货的情况下也返回 0 候选。
     * 单词查询行为保持不变（terms.length === 1 时与原 SQL 等价）。
     */
    const terms = query
      .split(/[\s,，、;；/]+/u)
      .map((term) => term.trim())
      .filter((term) => term.length > 0)
      .slice(0, 5);
    const termConditions = terms.map((term) => {
      const pattern = '%' + term + '%';
      const lower = '%' + term.toLowerCase() + '%';
      return sql<boolean>`(
        t.title ILIKE ${pattern}
        OR coalesce(t.description, '') ILIKE ${pattern}
        OR t.search_document @@ plainto_tsquery('simple', ${term})
        OR EXISTS (SELECT 1 FROM unnest(t.keywords) AS k WHERE k ILIKE ${lower})
      )`;
    });
    const whereAllTerms =
      termConditions.length > 1 ? sql.join(termConditions, sql` AND `) : termConditions[0]!;
    const titleAllTerms = sql.join(
      terms.map((term) => sql<boolean>`t.title ILIKE ${'%' + term + '%'}`),
      sql` AND `,
    );
    const category = input.categoryId ? sql`AND p.category_id = ${input.categoryId}::uuid` : sql``;
    const exclude =
      input.excludeProductIds && input.excludeProductIds.length > 0
        ? sql`AND t.product_id <> ALL(${input.excludeProductIds}::uuid[])`
        : sql``;
    const result = await sql<HitRow>`
      SELECT t.product_id, t.locale, t.title,
        (CASE
           WHEN (${titleAllTerms}) THEN 1.0
           WHEN t.title ILIKE ${like} THEN 0.9
           WHEN t.search_document @@ plainto_tsquery('simple', ${query}) THEN 0.7
           WHEN coalesce(t.description, '') ILIKE ${like} THEN 0.6
           ELSE 0.5
         END)::float8 AS score
      FROM product_translations t
      JOIN products p ON p.id = t.product_id
      WHERE t.locale = ${input.locale}::app_locale
        AND p.status = 'active'
        AND (${whereAllTerms})
        ${category}
        ${exclude}
      ORDER BY score DESC, t.updated_at DESC
      LIMIT ${input.limit}
    `.execute(this.db);
    if (result.rows.length > 0) {
      return result.rows.map((row) => ({
        productId: row.product_id,
        locale: row.locale,
        title: row.title,
        score: Number(row.score),
        source: 'keyword' as const,
      }));
    }

    // 严格匹配 0 命中 → 中文二字组兜底（至少命中 2 组），只放宽召回，不改写事实。
    const grams = cjkBigrams(query);
    if (grams.length < 2) return [];
    const gramConditions = grams.map((gram) => {
      const pattern = '%' + gram + '%';
      const lower = '%' + gram.toLowerCase() + '%';
      return sql<boolean>`(
        t.title ILIKE ${pattern}
        OR coalesce(t.description, '') ILIKE ${pattern}
        OR EXISTS (SELECT 1 FROM unnest(t.keywords) AS k WHERE k ILIKE ${lower})
      )`;
    });
    const matchCount = sql.join(
      gramConditions.map((condition) => sql`(CASE WHEN ${condition} THEN 1 ELSE 0 END)`),
      sql` + `,
    );
    // 短查询（≤3 组）允许只命中 1 组：如「汽车刹车」只有「刹车」能对上「刹车片」；
    // 长查询仍要求 2 组，避免过宽召回。排序始终按命中覆盖率降序。
    const minMatches = grams.length <= 3 ? 1 : 2;
    const fuzzy = await sql<HitRow>`
      SELECT t.product_id, t.locale, t.title,
             ((${matchCount})::float8 / ${grams.length}::float8) AS score
      FROM product_translations t
      JOIN products p ON p.id = t.product_id
      WHERE t.locale = ${input.locale}::app_locale
        AND p.status = 'active'
        AND (${matchCount}) >= ${minMatches}
        ${category}
        ${exclude}
      ORDER BY score DESC, t.updated_at DESC
      LIMIT ${input.limit}
    `.execute(this.db);
    return fuzzy.rows.map((row) => ({
      productId: row.product_id,
      locale: row.locale,
      title: row.title,
      score: Number(row.score),
      source: 'keyword' as const,
    }));
  }
}
