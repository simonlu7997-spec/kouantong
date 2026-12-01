import fs from 'node:fs';
import { Client } from './pg-client.mjs';
const url = fs.readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n').find((l) => l.startsWith('DATABASE_URL=')).split('=').slice(1).join('=').trim();
const c = new Client({ connectionString: url });
await c.connect();
try {
  await c.query('BEGIN');
  await c.query("delete from promotion_campaigns where campaign_code = 'DEMO_SHOP_FOOTER'");
  const r = await c.query(
    "insert into promotion_campaigns (campaign_code, advertiser_name, placement, status, target_type, target_value, priority, starts_at, ends_at) values ('DEMO_SHOP_FOOTER', '口岸跨境商品城', 'SHOP_RESULTS_FOOTER', 'active', 'app_target', '/shop', 50, now() - interval '1 day', now() + interval '30 day') returning id",
  );
  const id = r.rows[0].id;
  const tr = [
    ['zh-CN', '口岸跨境商品城', '代搜下单立减 30 元', '中 / 俄 / 哈 三语客服 · 当日送达', '去看看'],
    ['ru-RU', 'Торговый центр', 'Скидка 30 юаней на заказ', 'Поддержка на трёх языках · доставка в тот же день', 'Смотреть'],
    ['kk-KZ', 'Сауда орталығы', 'Тапсырысқа 30 юань жеңілдік', 'Үш тілде қолдау · сол күні жеткізу', 'Қарау'],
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
