import fs from 'node:fs';
import { Client } from './pg-client.mjs';

const url = fs.readFileSync(new URL('../.env', import.meta.url), 'utf8')
  .split('\n').find((l) => l.startsWith('DATABASE_URL=')).split('=').slice(1).join('=').trim();
const c = new Client({ connectionString: url });
await c.connect();
try {
  await c.query('BEGIN');
  // 已认证车辆的型号与最近位置（乘客端地图用）
  await c.query(
    "update ride_vehicles set vehicle_model = coalesce(vehicle_model, '大众 朗逸'), last_latitude = 44.219200, last_longitude = 80.416200, location_updated_at = now() where plate_no = '新F123456'",
  );
  const base = await c.query("select contact_phone_ciphertext, contact_phone_hash, password_hash, operator_company from ride_vehicles where plate_no = '新F123456'");
  if (base.rows.length > 0 && base.rows[0].contact_phone_ciphertext) {
    const b = base.rows[0];
    const demos = [
      { plate: '新F654321', model: '丰田 卡罗拉', lat: 44.217000, lng: 80.412000, driver: '阿依古丽' },
      { plate: '新F888888', model: '别克 GL8', lat: 44.220500, lng: 80.418500, driver: '张伟' },
    ];
    for (const d of demos) {
      await c.query(
        `insert into ride_vehicles
           (operator_company, plate_no, driver_name, vehicle_model, qualification_status, contact_phone_ciphertext, contact_phone_hash,
            supports_kazakh, supports_russian, subscription_status, status, password_hash,
            last_latitude, last_longitude, location_updated_at)
         values ($1,$2,$3,$4,'verified',$5,$6,true,true,'active','active',$7,$8,$9,now())
         on conflict do nothing`,
        [b.operator_company, d.plate, d.driver, d.model, b.contact_phone_ciphertext, b.contact_phone_hash + '-' + d.plate, b.password_hash, d.lat, d.lng],
      );
    }
  }
  await c.query('COMMIT');
  const check = await c.query("select plate_no, vehicle_model, last_latitude, last_longitude from ride_vehicles where qualification_status='verified' and status='active' and last_latitude is not null order by plate_no");
  console.log(JSON.stringify(check.rows, null, 1));
} catch (e) {
  await c.query('ROLLBACK');
  console.error('FAILED', e.message);
  process.exitCode = 1;
} finally {
  await c.end();
}
