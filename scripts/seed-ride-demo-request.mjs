import fs from 'node:fs';
import { Client } from './pg-client.mjs';

const url = fs.readFileSync(new URL('../.env', import.meta.url), 'utf8')
  .split('\n').find((l) => l.startsWith('DATABASE_URL=')).split('=').slice(1).join('=').trim();

// 1) 建一个匿名访客会话，拿到 cookie 与 visitorId
const sessionRes = await fetch('http://127.0.0.1:3100/api/v1/sessions/anonymous', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ locale: 'zh-CN', channel: 'h5' }),
});
const session = await sessionRes.json();
const cookieRaw = sessionRes.headers.get('set-cookie') || '';
const cookie = cookieRaw.split(';')[0];
const visitorId = session.data.visitorId;

const c = new Client({ connectionString: url });
await c.connect();
try {
  const vehicle = await c.query("select id, plate_no from ride_vehicles where qualification_status='verified' and status='active' order by created_at limit 1");
  const vehicleId = vehicle.rows[0].id;
  const insert = await c.query(
    `insert into ride_requests
       (visitor_id, locale, origin_text, origin_lat, origin_lng, destination_text, passenger_count, luggage_note,
        contact_phone_ciphertext, contact_phone_hash, status, contacted_by_vehicle_id, expires_at)
     values ($1,'zh-CN','霍尔果斯口岸 · 中哈合作中心',44.2184,80.4146,'霍尔果斯火车站',2,null,null,null,'contacted',$2, now() + interval '12 minutes')
     returning id`,
    [visitorId, vehicleId],
  );
  const rideId = insert.rows[0].id;
  fs.writeFileSync('/tmp/ride-demo.json', JSON.stringify({ cookie, visitorId, rideId, vehicleId, plate: vehicle.rows[0].plate_no }, null, 1));
  console.log(JSON.stringify({ rideId, plate: vehicle.rows[0].plate_no }, null, 1));
} finally {
  await c.end();
}
