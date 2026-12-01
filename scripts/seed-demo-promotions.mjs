/**
 * seed-demo-promotions.mjs —— 导入演示推广数据（6 个投放位 × 三语）
 *
 * 用途：生产/演示环境 promotion_campaigns 为空时，快速填充可见广告。
 * 幂等：按 campaign_code 与 (campaign_id, locale) upsert，可重复执行。
 * 运行：node --env-file=/opt/kouantong/.env scripts/seed-demo-promotions.mjs
 */
import pg from 'pg';

const CAMPAIGNS = [
  {
    code: 'DEMO_HOME_BANNER',
    advertiser: '中哈合作中心免税城',
    placement: 'HOME_BANNER',
    targetType: 'app_target',
    targetValue: '/stay',
    priority: 50,
    tr: {
      'zh-CN': ['中哈合作中心 · 免税城', '冬季免税特惠 · 全场 8 折', '口岸自提 · 当日送达', '去看看'],
      'ru-RU': ['ТЦ Duty Free', 'Зимняя скидка 20%', 'Самовывоз в порту', 'Смотреть'],
      'kk-KZ': ['Duty Free сауда орталығы', 'Қысқы 20% жеңілдік', 'Портта алып кету', 'Қарау'],
    },
  },
  {
    code: 'DEMO_HOME_NEARBY',
    advertiser: '口岸跨境商品城',
    placement: 'HOME_NEARBY_SLOT_3',
    targetType: 'app_target',
    targetValue: '/shop',
    priority: 60,
    tr: {
      'zh-CN': ['口岸跨境商品城', '小二哥代搜 · 立减 30 元', '中 / 俄 / 哈 三语客服', '去逛逛'],
      'ru-RU': ['Торговый центр', 'Скидка 30 юаней на поиск', 'Поддержка на трёх языках', 'Смотреть'],
      'kk-KZ': ['Сауда орталығы', 'Тауар іздеуге 30 юань жеңілдік', 'Үш тілде қолдау', 'Қарау'],
    },
  },
  {
    code: 'DEMO_CHAT_INLINE',
    advertiser: '口岸跨境商品城',
    placement: 'CHAT_INLINE',
    targetType: 'app_target',
    targetValue: '/shop',
    priority: 50,
    tr: {
      'zh-CN': ['口岸跨境商品城', '说一句就帮你找货 · 立减 30 元', '当天报价 · 口岸自提', '立即代搜'],
      'ru-RU': ['Торговый центр', 'Опишите товар — найдём за вас', 'Цена сегодня · самовывоз', 'Найти'],
      'kk-KZ': ['Сауда орталығы', 'Тауарды сипаттаңыз — табамыз', 'Бүгін баға · өзіңіз алыңыз', 'Іздеу'],
    },
  },
  {
    code: 'DEMO_STAY_SLOT_3',
    advertiser: '金桥宾馆',
    placement: 'STAY_LIST_SLOT_3',
    targetType: 'app_target',
    targetValue: '/stay',
    priority: 50,
    tr: {
      'zh-CN': ['金桥宾馆 · 距口岸 800m', '今夜特价 ¥168 起', '免费停车 · 24h 前台', '查看房型'],
      'ru-RU': ['Отель Цзиньцяо', 'От 168 ¥ за ночь', 'Парковка · ресепшн 24ч', 'Номера'],
      'kk-KZ': ['Цзиньцяо қонақ үйі', 'Түніне 168 ¥-ден', 'Тұрақ · 24 сағат', 'Бөлмелер'],
    },
  },
  {
    code: 'DEMO_SHOP_FOOTER',
    advertiser: '1688 代购服务',
    placement: 'SHOP_RESULTS_FOOTER',
    targetType: 'app_target',
    targetValue: '/shop',
    priority: 50,
    tr: {
      'zh-CN': ['1688 官方代购', '全网比价 · 3 日达口岸', '假一赔十 · 支持退换', '开始代搜'],
      'ru-RU': ['Покупки на 1688', 'Лучшая цена · 3 дня', 'Гарантия возврата', 'Искать'],
      'kk-KZ': ['1688 сатып алу', 'Үздік баға · 3 күн', 'Қайтаруға кепілдік', 'Іздеу'],
    },
  },
  {
    code: 'DEMO_RIDE_FOOTER',
    advertiser: '口岸专车服务',
    placement: 'RIDE_FOOTER',
    targetType: 'app_target',
    targetValue: '/ride',
    priority: 50,
    tr: {
      'zh-CN': ['口岸专车 · 机场接送', '新用户首单 8 折', '中 / 俄 / 哈 司机 · 可开发票', '立即叫车'],
      'ru-RU': ['Трансфер из порта', 'Скидка 20% первому', 'Водители 3 языка', 'Заказать'],
      'kk-KZ': ['Порт трансфері', 'Бірінші тапсырысқа 20%', 'Үш тілді жүргізуші', 'Шақыру'],
    },
  },
];

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL 未设置');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query('BEGIN');
  let campaignCount = 0;
  let translationCount = 0;
  for (const item of CAMPAIGNS) {
    const res = await client.query(
      `insert into promotion_campaigns
         (campaign_code, advertiser_name, placement, status, target_type, target_value, priority, starts_at, ends_at)
       values ($1,$2,$3::promotion_placement,'active'::promotion_status,$4::promotion_target_type,$5,$6, now() - interval '1 day', now() + interval '180 day')
       on conflict (campaign_code) do update set
         advertiser_name = excluded.advertiser_name,
         placement = excluded.placement,
         status = 'active',
         target_type = excluded.target_type,
         target_value = excluded.target_value,
         priority = excluded.priority,
         starts_at = least(promotion_campaigns.starts_at, excluded.starts_at),
         ends_at = greatest(promotion_campaigns.ends_at, excluded.ends_at),
         updated_at = now(),
         version = promotion_campaigns.version + 1
       returning id`,
      [item.code, item.advertiser, item.placement, item.targetType, item.targetValue, item.priority],
    );
    const campaignId = res.rows[0].id;
    campaignCount += 1;
    for (const [locale, [sponsor, title, subtitle, cta]] of Object.entries(item.tr)) {
      await client.query(
        `insert into promotion_translations (campaign_id, locale, sponsor_label, title, subtitle, cta_label)
         values ($1,$2::app_locale,$3,$4,$5,$6)
         on conflict (campaign_id, locale) do update set
           sponsor_label = excluded.sponsor_label,
           title = excluded.title,
           subtitle = excluded.subtitle,
           cta_label = excluded.cta_label`,
        [campaignId, locale, sponsor, title, subtitle, cta],
      );
      translationCount += 1;
    }
  }
  await client.query('COMMIT');
  console.log('demo promotions seeded:', campaignCount, 'campaigns,', translationCount, 'translations');
} catch (error) {
  await client.query('ROLLBACK');
  console.error('FAILED:', error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
