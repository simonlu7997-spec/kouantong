import fs from 'node:fs';
import { Client } from './pg-client.mjs';
const url = fs.readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n').find((l) => l.startsWith('DATABASE_URL=')).split('=').slice(1).join('=').trim();
const c = new Client({ connectionString: url });
await c.connect();
try {
  await c.query('BEGIN');
  await c.query("delete from promotion_campaigns where campaign_code = 'DEMO_STAY_SLOT_3'");
  const r = await c.query(
    "insert into promotion_campaigns (campaign_code, advertiser_name, placement, status, target_type, target_value, priority, starts_at, ends_at) values ('DEMO_STAY_SLOT_3', '口岸美食城', 'STAY_LIST_SLOT_3', 'active', 'app_target', '/stay?segment=food', 50, now() - interval '1 day', now() + interval '30 day') returning id",
  );
  const id = r.rows[0].id;
  const tr = [
    ['zh-CN', '推广', '凭边小二到店 · 满 100 减 20', '中 / 俄 / 哈 三语菜单 · 步行 5 分钟', '去看看'],
    ['ru-RU', 'Реклама', 'Скидка 20 при заказе от 100', 'Меню на трёх языках · 5 минут пешком', 'Смотреть'],
    ['kk-KZ', 'Жарнама', '100-ден жоғары тапсырысқа 20 жеңілдік', 'Үш тілдегі мәзір · 5 минут жаяу', 'Қарау'],
  ];
  for (const [loc, sponsor, title, sub, cta] of tr) {
    await c.query(
      'insert into promotion_translations (campaign_id, locale, sponsor_label, title, subtitle, cta_label) values ($1,$2::app_locale,$3,$4,$5,$6)',
      [id, loc, sponsor, title, sub, cta],
    );
  }
  await c.query('COMMIT');
  console.log('seeded', id);
} catch (e) {
  await c.query('ROLLBACK');
  console.error('FAILED', e.message);
  process.exitCode = 1;
} finally {
  await c.end();
}
