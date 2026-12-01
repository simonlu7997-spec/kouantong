/**
 * 补 translation_model：给 2026-10-31 那批外部脚本直灌的演示商品标注来源。
 *
 * 语义：
 *  - 这批 135 条译文不是 CatalogTranslationService 生成的（translation_model 全为 null），
 *    真实来源无法还原模型，只能标记为「外部批量导入」；
 *  - 本次人工/规则修过的 90 条再追加 manual-fix 标记，便于区分「原样」与「已修」。
 *
 * 幂等：重复执行不会改变结果。
 * 用法：node scripts/backfill-translation-model-20261113.mjs [--dry]
 */
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
function findEnv(start) {
  let dir = start;
  for (let i = 0; i < 6; i += 1) {
    const candidate = resolve(dir, '.env');
    try {
      readFileSync(candidate);
      return candidate;
    } catch {
      dir = resolve(dir, '..');
    }
  }
  throw new Error('找不到 .env');
}
const env = Object.fromEntries(
  readFileSync(findEnv(here), 'utf8')
    .split('\n')
    .filter((line) => line.includes('=') && !line.trim().startsWith('#'))
    .map((line) => {
      const i = line.indexOf('=');
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
    }),
);
const DRY = process.argv.includes('--dry');

const ORIGIN = 'external-batch-2026-10-31';
const FIXED = ORIGIN + ';manual-fix-2026-11-13';

const client = new pg.Client({ connectionString: env.DATABASE_URL });
await client.connect();

const fixedRows = await client.query(
  "SELECT product_id, locale FROM product_translations WHERE locale IN ('ru-RU','kk-KZ') AND translation_model IS NULL AND description LIKE '%Kouantong%'",
);
console.log('已修条目（补 manual-fix 标记）= ' + String(fixedRows.rowCount));

const before = await client.query('SELECT coalesce(translation_model, \'null\') m, count(*) n FROM product_translations GROUP BY 1 ORDER BY 1');
console.log('改前：' + before.rows.map((r) => r.m + '=' + r.n).join(', '));

if (!DRY) {
  await client.query('BEGIN');
  await client.query(
    'UPDATE product_translations SET translation_model = $1 WHERE translation_model IS NULL',
    [ORIGIN],
  );
  for (const row of fixedRows.rows) {
    await client.query(
      'UPDATE product_translations SET translation_model = $1 WHERE product_id = $2 AND locale = $3',
      [FIXED, row.product_id, row.locale],
    );
  }
  await client.query('COMMIT');
}

const after = await client.query('SELECT translation_model m, count(*) n FROM product_translations GROUP BY 1 ORDER BY 1');
console.log('改后：' + after.rows.map((r) => r.m + '=' + r.n).join(', '));
await client.end();
