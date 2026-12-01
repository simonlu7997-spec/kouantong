/**
 * 数据脚本 v2：每家酒店固定 5 个房型（标准间 / 大床房 / 三床房 / 豪华房 / 套房）
 *
 * 背景：v1 只加了 3 个房型，老数据里还有「标准双床房」「银都标准间」这类同义房型，
 * 造成标准间重复。v2 把同义房型合并归档，保证每家酒店 active 房型恰好 5 个，
 * 并统一补齐未来 10 天 × 5 间可售。
 *
 * 幂等：按 (merchant_id, code) upsert；重复房型置为 archived（不删数据、保留历史订单引用）。
 */
import fs from 'node:fs';
import { Client } from './pg-client.mjs';

const url = fs
  .readFileSync(new URL('../.env', import.meta.url), 'utf8')
  .split('\n')
  .find((line) => line.startsWith('DATABASE_URL='))
  .split('=')
  .slice(1)
  .join('=')
  .trim();

const HOTEL_COUNT = 20;
const DAYS = 10;
const ROOMS_PER_TYPE = 5;

/** 每店固定 5 型；reusePattern 用于把已有的同义房型改名复用，避免重复。 */
const CATALOG = [
  { code: 'AUTO-STD', nameZh: '标准间', capacity: 2, bedType: 'double', priceFen: 26800, ru: 'Стандартный номер', kk: 'Стандартты бөлме', reuse: /标准|双床|标间|经济/i },
  { code: 'AUTO-KING', nameZh: '大床房', capacity: 2, bedType: 'king', priceFen: 32800, ru: 'Номер с большой кроватью', kk: 'Үлкен төсекті бөлме', reuse: /大床/i },
  { code: 'AUTO-TRIPLE', nameZh: '三床房', capacity: 3, bedType: 'twin_double', priceFen: 39800, ru: 'Трёхместный номер', kk: 'Үш орындық бөлме', reuse: /三床|三人/i },
  { code: 'AUTO-DELUXE', nameZh: '豪华房', capacity: 3, bedType: 'king', priceFen: 49800, ru: 'Люкс-номер', kk: 'Люкс бөлме', reuse: /豪华|商务|deluxe/i },
  { code: 'AUTO-SUITE', nameZh: '套房', capacity: 4, bedType: 'suite', priceFen: 68800, ru: 'Номер люкс', kk: 'Люкс', reuse: /套房|家庭|suite/i },
];

const client = new Client({ connectionString: url });
await client.connect();

const summary = { hotels: [], created: 0, reused: 0, archivedDuplicates: 0, inventoryRows: 0 };

async function ensureTranslations(roomTypeId, nameZh, ru, kk) {
  for (const [locale, name] of [['zh-CN', nameZh], ['ru-RU', ru], ['kk-KZ', kk]]) {
    await client.query(
      `insert into hotel_room_type_translations (room_type_id, locale, name)
       values ($1, $2::app_locale, $3)
       on conflict (room_type_id, locale) do update set name = excluded.name`,
      [roomTypeId, locale, name],
    );
  }
}

try {
  await client.query('BEGIN');

  const hotels = await client.query(
    `select m.id, m.display_name,
            (select count(*) from hotel_room_types rt where rt.merchant_id = m.id)::int as room_type_count
       from merchants m
      where m.category = 'hotel' and m.status = 'active'
      order by room_type_count desc, m.created_at asc, m.id asc
      limit $1`,
    [HOTEL_COUNT],
  );
  if (hotels.rows.length < HOTEL_COUNT) throw new Error('活跃酒店不足 ' + HOTEL_COUNT + ' 家');

  for (const hotel of hotels.rows) {
    const existing = await client.query(
      'select id, code, name_zh from hotel_room_types where merchant_id = $1',
      [hotel.id],
    );
    const byCode = new Map(existing.rows.map((row) => [row.code, row]));
    const claimed = new Set();
    const keepIds = [];

    for (const item of CATALOG) {
      let roomTypeId = byCode.get(item.code)?.id;

      // 同码房型不存在时，尝试复用一个语义相同的已有房型（改名），避免「标准间 + 标准双床房」并存
      if (!roomTypeId) {
        const reusable = existing.rows.find(
          (row) => !claimed.has(row.id) && !row.code.startsWith('AUTO-') && item.reuse.test(row.name_zh),
        );
        if (reusable) {
          roomTypeId = reusable.id;
          await client.query('update hotel_room_types set code = $2 where id = $1', [roomTypeId, item.code]);
        }
      }

      if (roomTypeId) {
        await client.query(
          `update hotel_room_types
              set name_zh = $2, capacity = $3, bed_type = $4, base_price_fen = $5, status = 'active', updated_at = now()
            where id = $1`,
          [roomTypeId, item.nameZh, item.capacity, item.bedType, item.priceFen],
        );
        summary.reused += 1;
      } else {
        const created = await client.query(
          `insert into hotel_room_types
             (merchant_id, code, name_zh, capacity, bed_type, base_price_fen, deposit_fen, attributes, status)
           values ($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb, 'active')
           returning id`,
          [hotel.id, item.code, item.nameZh, item.capacity, item.bedType, item.priceFen, Math.round(item.priceFen * 0.3)],
        );
        roomTypeId = created.rows[0].id;
        summary.created += 1;
      }

      await ensureTranslations(roomTypeId, item.nameZh, item.ru, item.kk);
      claimed.add(roomTypeId);
      keepIds.push({ id: roomTypeId, priceFen: item.priceFen });
    }

    // 其余同义房型归档（不删除：保留历史订单/库存引用）
    const archived = await client.query(
      `update hotel_room_types
          set status = 'archived', updated_at = now()
        where merchant_id = $1 and id <> all($2::uuid[]) and status = 'active'
        returning id`,
      [hotel.id, keepIds.map((item) => item.id)],
    );
    summary.archivedDuplicates += archived.rowCount ?? 0;

    for (const type of keepIds) {
      for (let day = 1; day <= DAYS; day += 1) {
        await client.query(
          `insert into hotel_room_inventory
             (room_type_id, inventory_date, total_rooms, available_rooms, held_rooms, price_fen, version)
           values ($1, current_date + $2::int, $3, $3, 0, $4, 1)
           on conflict (room_type_id, inventory_date) do update
             set total_rooms = excluded.total_rooms,
                 available_rooms = excluded.available_rooms,
                 held_rooms = 0,
                 price_fen = excluded.price_fen,
                 version = hotel_room_inventory.version + 1,
                 updated_at = now()`,
          [type.id, day, ROOMS_PER_TYPE, type.priceFen],
        );
        summary.inventoryRows += 1;
      }
    }

    summary.hotels.push(hotel.display_name);
  }

  await client.query('COMMIT');
} catch (error) {
  await client.query('ROLLBACK');
  console.error('FAILED:', error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}

if (!process.exitCode) {
  console.log(JSON.stringify({ ...summary, hotels: summary.hotels.length + ' 家', sample: summary.hotels.slice(0, 3) }, null, 1));
}
