import fs from 'node:fs';
import { Client } from './pg-client.mjs';

const url = fs.readFileSync(new URL('../.env', import.meta.url), 'utf8')
  .split('\n').find((l) => l.startsWith('DATABASE_URL=')).split('=').slice(1).join('=').trim();
const c = new Client({ connectionString: url });
await c.connect();

const rt = await c.query("select id, merchant_id, code, name_zh, status::text st from hotel_room_types where code like 'AUTO-%' limit 3");
console.log('room types:', JSON.stringify(rt.rows));

const inv = await c.query("select room_type_id, inventory_date::text d, available_rooms from hotel_room_inventory where room_type_id = $1 order by inventory_date limit 3", [rt.rows[0].id]);
console.log('inventory:', JSON.stringify(inv.rows));

const byRange = await c.query("select count(*)::int n from hotel_room_inventory where room_type_id = $1 and inventory_date >= $2 and inventory_date <= $3", [rt.rows[0].id, '2026-11-05', '2026-11-05']);
console.log('range query hits:', byRange.rows[0].n);

const m = await c.query("select id, display_name, status::text st, category::text cat from merchants where id = $1", [rt.rows[0].merchant_id]);
console.log('merchant:', JSON.stringify(m.rows));

await c.end();
