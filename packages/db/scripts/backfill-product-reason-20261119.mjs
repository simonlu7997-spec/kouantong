/**
 * 一次性数据补齐：给剩余 40 个演示商品补「小二哥推荐理由」与交付说明（三语）。
 *
 * 背景：商品详情页的「小二哥推荐」只在 recommendation_reason 非空时显示；
 *   此前只有手工补的 5 个商品有内容，其余 40 个整块不显示。
 *
 * 口径：只用可核验事实（品类、起价、含运费与服务费、提货点与时效），不编造库存、销量或评价。
 *   - 已有手工理由（5 个）不覆盖；
 *   - 三语按品类模板生成，起价取 products.min_price_fen。
 *
 * 用法：
 *   node scripts/backfill-product-reason-20261119.mjs --dry
 *   node scripts/backfill-product-reason-20261119.mjs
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

const TEMPLATES = {
  'DEMO-DIGITAL': {
    zh: '3C 数码配件，接口与功率以规格参数为准；起价约 ¥{price}，含运费与服务费，合作区服务点自提 2–4 天。',
    ru: 'Цифровой аксессуар: интерфейсы и мощность см. в характеристиках; от ¥{price}, доставка и сервисный сбор включены, самовывоз в сервисном пункте зоны сотрудничества 2–4 дня.',
    kk: 'Цифрлық аксессуар: интерфейстер мен қуат сипаттамада; ¥{price}-дан бастап, жеткізу мен сервистік алым кіреді, ынтымақтастық аймағының қызмет пунктінде 2–4 күнде алынады.',
  },
  'DEMO-HOMELIVING': {
    zh: '家居日用，材质与尺寸见规格参数；起价约 ¥{price}，含运费与服务费，合作区服务点自提 2–4 天。',
    ru: 'Товар для дома: материал и размеры в характеристиках; от ¥{price}, доставка и сервисный сбор включены, самовывоз в сервисном пункте зоны сотрудничества 2–4 дня.',
    kk: 'Үй тұрмысына арналған: материал мен өлшемдер сипаттамада; ¥{price}-дан бастап, жеткізу мен сервистік алым кіреді, ынтымақтастық аймағының қызмет пунктінде 2–4 күнде алынады.',
  },
  'DEMO-AUTOPARTS': {
    zh: '汽车配件，下单前请核对车型与尺寸；起价约 ¥{price}，含运费与服务费，合作区服务点自提 2–4 天。',
    ru: 'Автозапчасть: перед заказом проверьте модель и размеры; от ¥{price}, доставка и сервисный сбор включены, самовывоз в сервисном пункте зоны сотрудничества 2–4 дня.',
    kk: 'Автобөлшек: тапсырыс бермес бұрын модель мен өлшемді тексеріңіз; ¥{price}-дан бастап, жеткізу мен сервистік алым кіреді, ынтымақтастық аймағының қызмет пунктінде 2–4 күнде алынады.',
  },
};

const DELIVERY = {
  zh: '合作区服务点自提，2–4 天到货。',
  ru: 'Самовывоз в сервисном пункте зоны сотрудничества, 2–4 дня.',
  kk: 'Ынтымақтастық аймағының қызмет пунктінде алынады, 2–4 күн.',
};

const LOCALES = [
  ['zh-CN', 'zh'],
  ['ru-RU', 'ru'],
  ['kk-KZ', 'kk'],
];

function priceText(fen) {
  const yuan = Number(fen) / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL, applicationName: 'ktt-backfill-product-reason' });
await client.connect();

const rows = await client.query(`
  select p.id, p.source_product_id, p.min_price_fen,
         coalesce((select t.recommendation_reason from product_detail_translations t
                   where t.product_id = p.id and t.locale = 'zh-CN'), '') as reason_zh
  from products p
  where p.status = 'active'
  order by p.title_zh
`);

let filled = 0;
let skipped = 0;

for (const product of rows.rows) {
  if (String(product.reason_zh || '').trim() !== '') {
    skipped += 1;
    continue;
  }
  const prefix = String(product.source_product_id || '').split('-').slice(0, 2).join('-');
  const template = TEMPLATES[prefix] ?? TEMPLATES['DEMO-DIGITAL'];
  const price = priceText(product.min_price_fen);

  for (const [locale, key] of LOCALES) {
    const reason = template[key].replace('{price}', price);
    if (!dry) {
      await client.query(
        `insert into product_detail_translations (product_id, locale, translated_title, recommendation_reason, delivery_note, translation_status)
         values ($1,$2,null,$3,$4,'human')
         on conflict (product_id, locale) do update set
           recommendation_reason = excluded.recommendation_reason,
           delivery_note = coalesce(nullif(product_detail_translations.delivery_note, ''), excluded.delivery_note),
           translation_status = 'human'`,
        [product.id, locale, reason, DELIVERY[key]],
      );
    }
  }
  filled += 1;
}

console.log((dry ? '[dry-run] ' : '') + JSON.stringify({ products: rows.rowCount, filled, skipped }));
await client.end();
