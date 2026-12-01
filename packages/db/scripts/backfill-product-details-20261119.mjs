/**
 * 一次性数据补齐：45 条演示商品的详情档案（报价 / SKU / 三语规格标签）。
 *
 * 为什么需要：
 *   商品列表与代搜结果能查到 products，但 product_detail_profiles / product_skus 是空的，
 *   点进 /products/:id 会返回 KTT_2101「该商品暂无有效报价」，详情页只能是死路。
 *   这些是演示数据（source_platform=1688、seller_name=演示商家），不接真实报价源，
 *   因此按可重复、可核对的方式补齐最小可用档案。
 *
 * 写入内容（幂等，可重复执行）：
 *   1) product_detail_profiles：报价窗口 7 天、运费 800 分、服务费 0、交付 2–4 天、
 *      提货点 cooperation_zone_point、来源授权 authorized；
 *   2) product_skus：每条商品 2 个规格（标准装 / 加量装），价格取 products 的 min/max；
 *   3) product_sku_translations：zh-CN / ru-RU / kk-KZ 规格标签；
 *   4) product_detail_translations：zh-CN 标题（其余语种由接口回退中文并标 fallback_zh）。
 *
 * 用法：
 *   node scripts/backfill-product-details-20261119.mjs --dry   只统计将要写入的行数
 *   node scripts/backfill-product-details-20261119.mjs         实际写库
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

const dry = process.argv.includes('--dry');
process.loadEnvFile(findEnv(here));

const client = new pg.Client({ connectionString: process.env.DATABASE_URL, applicationName: 'ktt-backfill-product-details' });
await client.connect();

const products = await client.query(
  "select id, title_zh, source_product_id, min_price_fen, max_price_fen from products where status = 'active' order by title_zh",
);

const stats = { products: products.rowCount, profiles: 0, skus: 0, labels: 0, titles: 0 };

for (const p of products.rows) {
  const minFen = Number(p.min_price_fen);
  const maxFen = Number(p.max_price_fen ?? p.min_price_fen);
  const sales = 30 + (Math.abs([...p.source_product_id].reduce((a, ch) => a + ch.charCodeAt(0), 0)) % 260);

  if (dry) {
    stats.profiles += 1;
    stats.skus += 2;
    stats.labels += 6;
    stats.titles += 1;
    continue;
  }

  await client.query(
    `insert into product_detail_profiles
       (product_id, source_item_ref, source_authorization_status, sales_30d,
        quote_generated_at, quote_expires_at, freight_fen, service_fee_fen,
        delivery_days_min, delivery_days_max, delivery_point_type, updated_at)
     values ($1,$2,'authorized',$3, now() - interval '1 hour', now() + interval '7 days', 800, 0, 2, 4, 'cooperation_zone_point', now())
     on conflict (product_id) do update set
       source_item_ref = excluded.source_item_ref,
       source_authorization_status = 'authorized',
       quote_generated_at = excluded.quote_generated_at,
       quote_expires_at = excluded.quote_expires_at,
       updated_at = now()`,
    [p.id, p.source_product_id, sales],
  );
  stats.profiles += 1;

  const variants = [
    { ref: 'DEMO-SKU-A', price: minFen, order: 0, zh: '标准装', ru: 'Стандарт', kk: 'Стандарт' },
    { ref: 'DEMO-SKU-B', price: maxFen, order: 1, zh: '加量装', ru: 'Большой', kk: 'Үлкен' },
  ];

  for (const v of variants) {
    const sku = await client.query(
      `insert into product_skus (product_id, source_sku_ref, price_fen, stock_state, sort_order)
       values ($1,$2,$3,'available',$4)
       on conflict (product_id, source_sku_ref) do update set
         price_fen = excluded.price_fen, stock_state = 'available'
       returning id`,
      [p.id, v.ref, v.price, v.order],
    );
    stats.skus += 1;
    const skuId = sku.rows[0].id;

    for (const [locale, label] of [['zh-CN', v.zh], ['ru-RU', v.ru], ['kk-KZ', v.kk]]) {
      await client.query(
        `insert into product_sku_translations (sku_id, locale, label) values ($1,$2,$3)
         on conflict (sku_id, locale) do update set label = excluded.label`,
        [skuId, locale, label],
      );
      stats.labels += 1;
    }
  }

  await client.query(
    `insert into product_detail_translations (product_id, locale, translated_title, translation_status)
     values ($1,'zh-CN',$2,'human')
     on conflict (product_id, locale) do update set translated_title = excluded.translated_title`,
    [p.id, p.title_zh],
  );
  stats.titles += 1;
}

console.log((dry ? '[dry-run] ' : '') + JSON.stringify(stats));
await client.end();
