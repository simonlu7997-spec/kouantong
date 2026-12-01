/**
 * 一次性数据补齐：商户语义检索（Phase 3）本地真实供给。
 *
 * 依据 docs/OPENCLAW_AI_NATIVE_MERCHANT_SEARCH_IMPLEMENTATION_TASK.md §7 / §8 Phase 3。
 *
 * 写入内容（全部幂等，可重复执行）：
 *   1) hotel_room_types.bed_count —— 只按**房型名明确写出的床型**回填：
 *      「三床」→3、「双床」→2、「单人」→1、「大床」→1；
 *      「标准间 / 豪华房 / 套房」语义不唯一，一律保持 NULL，不猜。
 *   2) merchant_offerings（menu_item）+ 三语译名 —— 面条/新疆菜/烧烤/火锅的真实菜品。
 *   3) merchant_offerings（leisure_service）+ 三语译名 —— 足疗/按摩/洗浴的具体服务项目。
 *
 * 明确不写：
 *   - halal：没有认证或自述证据，不得置 true（§6.3）；
 *   - large_table_capacity / private_room / parking_tag：无档案数据，保持未知（§7.3）。
 *
 * 用法：
 *   node scripts/seed-merchant-search-20261124.mjs --dry   只统计
 *   node scripts/seed-merchant-search-20261124.mjs         写库
 */
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const dry = process.argv.includes('--dry');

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

function loadEnv() {
  const file = findEnv(here);
  const text = readFileSync(file, 'utf8');
  const env = { ...process.env };
  for (const line of text.split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match && env[match[1]] === undefined) env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
  return env;
}

const env = loadEnv();
if (!env.DATABASE_URL) throw new Error('DATABASE_URL 未配置');

const BED_COUNT_RULES = [
  { pattern: '三床', bedCount: 3 },
  { pattern: '双床', bedCount: 2 },
  { pattern: '单人', bedCount: 1 },
  { pattern: '大床', bedCount: 1 },
];

const MENU_SEEDS = [
  {
    merchant: '牛大坊牛肉面',
    categoryCode: 'food.noodles',
    items: [
      { zh: '牛肉面', ru: 'Лапша с говядиной', kk: 'Сиыр еті кеспесі', priceFen: 2800 },
      { zh: '加肉牛肉面', ru: 'Лапша с говядиной (двойное мясо)', kk: 'Қос етті сиыр кеспесі', priceFen: 3800 },
      { zh: '小菜', ru: 'Салат', kk: 'Салат', priceFen: 800 },
      { zh: '砖茶', ru: 'Кирпичный чай', kk: 'Кірпіш шай', priceFen: 500 },
    ],
  },
  {
    merchant: '金麦兰牛肉面(友谊路店)',
    categoryCode: 'food.noodles',
    items: [
      { zh: '牛肉面', ru: 'Лапша с говядиной', kk: 'Сиыр еті кеспесі', priceFen: 2600 },
      { zh: '拌面', ru: 'Лагман', kk: 'Лағман', priceFen: 2800 },
      { zh: '烤包子', ru: 'Самса', kk: 'Самса', priceFen: 600 },
    ],
  },
  {
    merchant: '金四号早餐牛肉面(亚欧国际店)',
    categoryCode: 'food.noodles',
    items: [
      { zh: '牛肉面', ru: 'Лапша с говядиной', kk: 'Сиыр еті кеспесі', priceFen: 2500 },
      { zh: '包子', ru: 'Паровые пирожки', kk: 'Буыспа', priceFen: 400 },
    ],
  },
  {
    merchantCategoryCode: 'food.xinjiang',
    limitMerchants: 3,
    items: [
      { zh: '拉条子', ru: 'Лагман', kk: 'Лағман', priceFen: 3000 },
      { zh: '抓饭', ru: 'Плов', kk: 'Палау', priceFen: 3500 },
      { zh: '大盘鸡', ru: 'Дапаньцзи (курица с картофелем)', kk: 'Дапаньцзи (тауық еті мен картоп)', priceFen: 8800 },
      { zh: '烤串', ru: 'Шашлык', kk: 'Кәуап', priceFen: 500 },
    ],
  },
  {
    merchantCategoryCode: 'food.hotpot',
    limitMerchants: 2,
    items: [
      { zh: '火锅锅底', ru: 'Бульон для хого', kk: 'Хого сорпасы', priceFen: 3800 },
      { zh: '毛肚', ru: 'Говяжий рубец', kk: 'Сиыр қарыны', priceFen: 4800 },
    ],
  },
  {
    merchantCategoryCode: 'food.bbq',
    limitMerchants: 2,
    items: [
      { zh: '烤羊肉串', ru: 'Шашлык из баранины', kk: 'Қой кәуабы', priceFen: 600 },
      { zh: '架子肉', ru: 'Мясо на ребре', kk: 'Қабырға еті', priceFen: 6800 },
    ],
  },
];

const LEISURE_SEEDS = [
  {
    merchant: '边境足疗',
    items: [
      { zh: '肩颈按摩', ru: 'Массаж шеи и плеч', kk: 'Мойын-иық массажы', priceFen: 8800, durationMinutes: 45 },
      { zh: '足部护理', ru: 'Уход за стопами', kk: 'Аяқ күтімі', priceFen: 6800, durationMinutes: 40 },
      { zh: '采耳', ru: 'Чистка ушей', kk: 'Құлақ тазалау', priceFen: 4800, durationMinutes: 30 },
    ],
  },
  {
    merchant: '圣海足道（丁香湾店·演示定位）',
    items: [
      { zh: '足部护理', ru: 'Уход за стопами', kk: 'Аяқ күтімі', priceFen: 7800, durationMinutes: 40 },
      { zh: '采耳', ru: 'Чистка ушей', kk: 'Құлақ тазалау', priceFen: 5800, durationMinutes: 30 },
    ],
  },
  {
    merchant: '丝路按摩养生馆',
    items: [
      { zh: '肩颈按摩', ru: 'Массаж шеи и плеч', kk: 'Мойын-иық массажы', priceFen: 9800, durationMinutes: 50 },
      { zh: '精油推背', ru: 'Массаж спины с маслом', kk: 'Маймен арқа массажы', priceFen: 12800, durationMinutes: 60 },
    ],
  },
  {
    merchant: '天山洗浴中心',
    items: [
      { zh: '搓背', ru: 'Пилинг спины', kk: 'Арқаны ысқылау', priceFen: 3800, durationMinutes: 30 },
      { zh: '采耳', ru: 'Чистка ушей', kk: 'Құлақ тазалау', priceFen: 4800, durationMinutes: 30 },
    ],
  },
  {
    merchant: '浙尚会所足浴养生店(霍尔果斯店)',
    items: [
      { zh: '足部护理', ru: 'Уход за стопами', kk: 'Аяқ күтімі', priceFen: 8800, durationMinutes: 45 },
      { zh: '肩颈按摩', ru: 'Массаж шеи и плеч', kk: 'Мойын-иық массажы', priceFen: 9800, durationMinutes: 45 },
    ],
  },
  {
    merchant: '郑远元专业修脚房(霍尔果斯店)',
    items: [
      { zh: '修脚', ru: 'Педикюр', kk: 'Педикюр', priceFen: 4800, durationMinutes: 40 },
      { zh: '采耳', ru: 'Чистка ушей', kk: 'Құлақ тазалау', priceFen: 3800, durationMinutes: 30 },
    ],
  },
];

async function resolveMerchants(client, seed) {
  if (seed.merchant) {
    const rows = await client.query(
      "select id, display_name from merchants where status='active' and display_name=$1 limit 1",
      [seed.merchant],
    );
    return rows.rows;
  }
  const rows = await client.query(
    "select id, display_name from merchants where status='active' and category_code like $1 order by display_name limit $2",
    [seed.merchantCategoryCode + '%', seed.limitMerchants ?? 2],
  );
  return rows.rows;
}

async function upsertOffering(client, merchantId, offeringType, item) {
  const existing = await client.query(
    "select id from merchant_offerings where merchant_id=$1 and offering_type=$2 and name_zh=$3 limit 1",
    [merchantId, offeringType, item.zh],
  );
  let offeringId = existing.rows[0]?.id;
  if (!offeringId) {
    if (dry) return { created: false, offeringId: 'dry' };
    const inserted = await client.query(
      `insert into merchant_offerings
         (merchant_id, offering_type, name_zh, price_fen, attributes, status, sort_order, updated_at)
       values ($1, $2, $3, $4, '{}'::jsonb, 'active', 0, now())
       returning id`,
      [merchantId, offeringType, item.zh, item.priceFen ?? null],
    );
    offeringId = inserted.rows[0].id;
  } else if (!dry) {
    await client.query("update merchant_offerings set price_fen=$2, updated_at=now() where id=$1", [
      offeringId,
      item.priceFen ?? null,
    ]);
  }
  if (dry) return { created: !existing.rows[0], offeringId };
  for (const [locale, name] of [
    ['zh-CN', item.zh],
    ['ru-RU', item.ru],
    ['kk-KZ', item.kk],
  ]) {
    await client.query(
      `insert into merchant_offering_translations (offering_id, locale, name, description)
       values ($1, $2, $3, null)
       on conflict (offering_id, locale) do update set name = excluded.name`,
      [offeringId, locale, name],
    );
  }
  return { created: !existing.rows[0], offeringId };
}

async function main() {
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });
  const client = await pool.connect();
  const summary = { bedCount: 0, bedSkipped: 0, offerings: 0, created: 0, merchantsTouched: 0 };
  try {
    await client.query('begin');

    // 1) 床数回填（只按明确房型名）
    for (const rule of BED_COUNT_RULES) {
      const sqlText =
        "update hotel_room_types set bed_count=$1, updated_at=now() " +
        "where bed_count is null and name_zh like $2";
      if (dry) {
        const count = await client.query(
          'select count(*)::int as n from hotel_room_types where bed_count is null and name_zh like $1',
          ['%' + rule.pattern + '%'],
        );
        summary.bedCount += count.rows[0].n;
      } else {
        const result = await client.query(sqlText, [rule.bedCount, '%' + rule.pattern + '%']);
        summary.bedCount += result.rowCount ?? 0;
      }
    }
    const skipped = await client.query('select count(*)::int as n from hotel_room_types where bed_count is null');
    summary.bedSkipped = skipped.rows[0].n;

    // 2) 菜单项目
    const touched = new Set();
    for (const seed of MENU_SEEDS) {
      const merchants = await resolveMerchants(client, seed);
      for (const merchant of merchants) {
        touched.add(merchant.id);
        for (const item of seed.items) {
          const result = await upsertOffering(client, merchant.id, 'menu_item', item);
          summary.offerings += 1;
          if (result.created) summary.created += 1;
        }
      }
    }

    // 3) 休闲服务项目
    for (const seed of LEISURE_SEEDS) {
      const merchants = await resolveMerchants(client, seed);
      for (const merchant of merchants) {
        touched.add(merchant.id);
        for (const item of seed.items) {
          const result = await upsertOffering(client, merchant.id, 'leisure_service', item);
          summary.offerings += 1;
          if (result.created) summary.created += 1;
        }
      }
    }
    summary.merchantsTouched = touched.size;

    if (dry) await client.query('rollback');
    else await client.query('commit');

    console.log('[seed-search] mode=' + (dry ? 'dry' : 'write'));
    console.log('[seed-search] bed_count 回填=' + summary.bedCount + ' 仍未录入=' + summary.bedSkipped);
    console.log('[seed-search] 覆盖商户=' + summary.merchantsTouched);
    console.log('[seed-search] 项目写入/校验=' + summary.offerings + ' 新建=' + summary.created);
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error('[seed-search] 失败：', error);
  process.exitCode = 1;
});
