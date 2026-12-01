/**
 * 一次性数据补齐：5 个演示商品的完整详情数据（图片 / 三语标题与说明 / 规格 / 属性 / 披露）。
 *
 * 背景：这些是演示商品（source_platform=1688、seller_name=演示商家），原始数据只有标题与价格区间，
 *   详情页只能显示「图片暂时不可用 / 暂无评价」，看不出完整效果。
 *
 * 写入内容（幂等，可重复执行）：
 *   1) products.image_url → 本地静态图 /images/products/<slug>.jpg
 *   2) product_detail_translations → zh-CN / ru-RU / kk-KZ 的标题、推荐理由、交付说明（human）
 *   3) product_attributes + 三语翻译 → 材质 / 规格 / 重量 / 容量或功率
 *   4) product_disclosures + 三语翻译 → 报价窗口（需确认）、退换政策
 *   5) product_sku_translations → 规格标签与 plain_hint（三语）
 *
 * 用法：
 *   node scripts/backfill-product-full-20261119.mjs --dry
 *   node scripts/backfill-product-full-20261119.mjs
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

const ITEMS = [
  {
    slug: 'wok',
    source: 'DEMO-HOMELIVING-005',
    titles: { zh: '不粘炒锅', ru: 'Антипригарная сковорода вок', kk: 'Күймейтін вок таба' },
    reasons: {
      zh: '铸铁质感不粘涂层，32cm 口径适合 3–5 人份；燃气灶与电磁炉都能用。',
      ru: 'Чугунное основание с антипригарным покрытием, диаметр 32 см на 3–5 порций; подходит для газа и индукции.',
      kk: 'Шойын негізді күймейтін жабын, 32 см диаметрі 3–5 адамға; газ және индукция плиталарына жарамды.',
    },
    delivery: {
      zh: '合作区服务点自提，2–4 天到货；大件商品需本人签收。',
      ru: 'Самовывоз в сервисном пункте зоны сотрудничества, 2–4 дня; крупногабаритный товар выдаётся лично.',
      kk: 'Ынтымақтастық аймағының қызмет пунктінде алынады, 2–4 күн; үлкен затты өзі алу қажет.',
    },
    attrs: [
      { code: 'material', name: { zh: '材质', ru: 'Материал', kk: 'Материал' }, value: { zh: '铸铁 + 不粘涂层', ru: 'Чугун + антипригарное покрытие', kk: 'Шойын + күймейтін жабын' }, unit: null },
      { code: 'size', name: { zh: '口径', ru: 'Диаметр', kk: 'Диаметрі' }, value: { zh: '32', ru: '32', kk: '32' }, unit: 'cm' },
      { code: 'weight', name: { zh: '重量', ru: 'Вес', kk: 'Салмағы' }, value: { zh: '1.2', ru: '1.2', kk: '1.2' }, unit: 'kg' },
      { code: 'hob', name: { zh: '适用炉具', ru: 'Тип плиты', kk: 'Плита түрі' }, value: { zh: '燃气灶 / 电磁炉', ru: 'Газ / индукция', kk: 'Газ / индукция' }, unit: null },
    ],
    disclosures: [
      { code: 'quote_window', ack: true, text: { zh: '报价有效期 7 天，含商品价、运费与服务费；采购价或汇率变动会重新报价。', ru: 'Предложение действительно 7 дней и включает цену товара, доставку и сервисный сбор; при изменении закупочной цены или курса предложение пересчитывается.', kk: 'Ұсыныс 7 күн жарамды, тауар бағасы, жеткізу және сервистік алым кіреді; сатып алу бағасы немесе бағам өзгерсе, ұсыныс қайта есептеледі.' } },
      { code: 'return_policy', ack: false, text: { zh: '到货 48 小时内可申请退换；人为损坏、已拆封耗材不支持退换。', ru: 'Возврат или обмен возможен в течение 48 часов после получения; повреждения по вине покупателя и вскрытые расходники не принимаются.', kk: 'Тауарды алғаннан кейін 48 сағат ішінде қайтаруға немесе айырбастауға болады; адам келтірген зақым және ашылған шығын материалдары қабылданбайды.' } },
    ],
    skuHints: { zh: ['标准 32cm', '加厚 34cm'], ru: ['Стандарт 32 см', 'Усиленная 34 см'], kk: ['Стандарт 32 см', 'Қалыңдатылған 34 см'] },
  },
  {
    slug: 'powerbank',
    source: 'DEMO-DIGITAL-002',
    titles: { zh: '20000mAh 移动电源', ru: 'Внешний аккумулятор 20000 мА·ч', kk: '20000 мА·сағ сыртқы аккумулятор' },
    reasons: {
      zh: '20000mAh 容量可给手机充 4–5 次；双 USB-A 加 USB-C 三口，支持 22.5W 快充。',
      ru: 'Ёмкость 20000 мА·ч, 4–5 зарядок телефона; два USB-A и один USB-C, быстрая зарядка 22,5 Вт.',
      kk: '20000 мА·сағ сыйымдылығы телефонды 4–5 рет зарядтайды; екі USB-A және бір USB-C, 22,5 Вт жылдам зарядтау.',
    },
    delivery: {
      zh: '合作区服务点自提，2–4 天到货；锂电池需当面验货。',
      ru: 'Самовывоз в сервисном пункте зоны сотрудничества, 2–4 дня; литиевый аккумулятор проверяется при получении.',
      kk: 'Ынтымақтастық аймағының қызмет пунктінде алынады, 2–4 күн; литий аккумуляторын алу кезінде тексеру қажет.',
    },
    attrs: [
      { code: 'capacity', name: { zh: '容量', ru: 'Ёмкость', kk: 'Сыйымдылығы' }, value: { zh: '20000', ru: '20000', kk: '20000' }, unit: 'mAh' },
      { code: 'power', name: { zh: '输出功率', ru: 'Выходная мощность', kk: 'Шығыс қуаты' }, value: { zh: '22.5', ru: '22,5', kk: '22,5' }, unit: 'W' },
      { code: 'ports', name: { zh: '接口', ru: 'Порты', kk: 'Порттары' }, value: { zh: '2×USB-A + 1×USB-C', ru: '2×USB-A + 1×USB-C', kk: '2×USB-A + 1×USB-C' }, unit: null },
      { code: 'weight', name: { zh: '重量', ru: 'Вес', kk: 'Салмағы' }, value: { zh: '380', ru: '380', kk: '380' }, unit: 'g' },
    ],
    disclosures: [
      { code: 'quote_window', ack: true, text: { zh: '报价有效期 7 天，含商品价、运费与服务费；采购价或汇率变动会重新报价。', ru: 'Предложение действительно 7 дней и включает цену товара, доставку и сервисный сбор; при изменении закупочной цены или курса предложение пересчитывается.', kk: 'Ұсыныс 7 күн жарамды, тауар бағасы, жеткізу және сервистік алым кіреді; сатып алу бағасы немесе бағам өзгерсе, ұсыныс қайта есептеледі.' } },
      { code: 'return_policy', ack: false, text: { zh: '到货 48 小时内可申请退换；人为损坏、已拆封耗材不支持退换。', ru: 'Возврат или обмен возможен в течение 48 часов после получения; повреждения по вине покупателя и вскрытые расходники не принимаются.', kk: 'Тауарды алғаннан кейін 48 сағат ішінде қайтаруға немесе айырбастауға болады; адам келтірген зақым және ашылған шығын материалдары қабылданбайды.' } },
    ],
    skuHints: { zh: ['标准 20000mAh', '带数显 20000mAh'], ru: ['Стандарт 20000 мА·ч', 'С дисплеем 20000 мА·ч'], kk: ['Стандарт 20000 мА·сағ', 'Дисплейлі 20000 мА·сағ'] },
  },
  {
    slug: 'charger',
    source: 'DEMO-DIGITAL-010',
    titles: { zh: '65W 氮化镓充电器', ru: 'Зарядное устройство GaN 65 Вт', kk: '65 Вт GaN қуаттағыш' },
    reasons: {
      zh: 'GaN 方案体积小、发热低；65W 可给笔记本供电，双 USB-C 加 USB-A 三口。',
      ru: 'GaN-схема: компактный корпус и низкий нагрев; 65 Вт питает ноутбук, два USB-C и один USB-A.',
      kk: 'GaN схемасы: шағын корпус және аз қызу; 65 Вт ноутбукты қоректендіреді, екі USB-C және бір USB-A.',
    },
    delivery: {
      zh: '合作区服务点自提，2–4 天到货；含欧标转换头。',
      ru: 'Самовывоз в сервисном пункте зоны сотрудничества, 2–4 дня; адаптер под вилку ЕС в комплекте.',
      kk: 'Ынтымақтастық аймағының қызмет пунктінде алынады, 2–4 күн; ЕО ашасына арналған адаптер жинақта.',
    },
    attrs: [
      { code: 'power', name: { zh: '总功率', ru: 'Мощность', kk: 'Қуаты' }, value: { zh: '65', ru: '65', kk: '65' }, unit: 'W' },
      { code: 'ports', name: { zh: '接口', ru: 'Порты', kk: 'Порттары' }, value: { zh: '2×USB-C + 1×USB-A', ru: '2×USB-C + 1×USB-A', kk: '2×USB-C + 1×USB-A' }, unit: null },
      { code: 'input', name: { zh: '输入电压', ru: 'Входное напряжение', kk: 'Кіріс кернеуі' }, value: { zh: '100–240', ru: '100–240', kk: '100–240' }, unit: 'V' },
      { code: 'weight', name: { zh: '重量', ru: 'Вес', kk: 'Салмағы' }, value: { zh: '120', ru: '120', kk: '120' }, unit: 'g' },
    ],
    disclosures: [
      { code: 'quote_window', ack: true, text: { zh: '报价有效期 7 天，含商品价、运费与服务费；采购价或汇率变动会重新报价。', ru: 'Предложение действительно 7 дней и включает цену товара, доставку и сервисный сбор; при изменении закупочной цены или курса предложение пересчитывается.', kk: 'Ұсыныс 7 күн жарамды, тауар бағасы, жеткізу және сервистік алым кіреді; сатып алу бағасы немесе бағам өзгерсе, ұсыныс қайта есептеледі.' } },
      { code: 'return_policy', ack: false, text: { zh: '到货 48 小时内可申请退换；人为损坏、已拆封耗材不支持退换。', ru: 'Возврат или обмен возможен в течение 48 часов после получения; повреждения по вине покупателя и вскрытые расходники не принимаются.', kk: 'Тауарды алғаннан кейін 48 сағат ішінде қайтаруға немесе айырбастауға болады; адам келтірген зақым және ашылған шығын материалдары қабылданбайды.' } },
    ],
    skuHints: { zh: ['单口 65W', '三口 65W'], ru: ['Один порт 65 Вт', 'Три порта 65 Вт'], kk: ['Бір порт 65 Вт', 'Үш порт 65 Вт'] },
  },
  {
    slug: 'hub',
    source: 'DEMO-DIGITAL-009',
    titles: { zh: 'USB 3.0 集线器', ru: 'USB 3.0 хаб на 4 порта', kk: 'USB 3.0 4 портты хаб' },
    reasons: {
      zh: '4 口 USB 3.0，5Gbps 带宽；铝合金外壳散热好，15cm 短线适合笔记本。',
      ru: '4 порта USB 3.0, пропускная способность 5 Гбит/с; алюминиевый корпус, кабель 15 см для ноутбука.',
      kk: '4 USB 3.0 порты, 5 Гбит/с өткізу қабілеті; алюминий корпус, ноутбукке арналған 15 см кабель.',
    },
    delivery: {
      zh: '合作区服务点自提，2–4 天到货；小件可合并取货。',
      ru: 'Самовывоз в сервисном пункте зоны сотрудничества, 2–4 дня; мелкие товары можно получить вместе.',
      kk: 'Ынтымақтастық аймағының қызмет пунктінде алынады, 2–4 күн; ұсақ заттарды бірге алуға болады.',
    },
    attrs: [
      { code: 'ports', name: { zh: '接口数量', ru: 'Количество портов', kk: 'Порт саны' }, value: { zh: '4×USB 3.0', ru: '4×USB 3.0', kk: '4×USB 3.0' }, unit: null },
      { code: 'speed', name: { zh: '传输速率', ru: 'Скорость передачи', kk: 'Берілу жылдамдығы' }, value: { zh: '5', ru: '5', kk: '5' }, unit: 'Gbps' },
      { code: 'material', name: { zh: '外壳材质', ru: 'Материал корпуса', kk: 'Корпус материалы' }, value: { zh: '铝合金', ru: 'Алюминий', kk: 'Алюминий' }, unit: null },
      { code: 'cable', name: { zh: '线长', ru: 'Длина кабеля', kk: 'Кабель ұзындығы' }, value: { zh: '15', ru: '15', kk: '15' }, unit: 'cm' },
    ],
    disclosures: [
      { code: 'quote_window', ack: true, text: { zh: '报价有效期 7 天，含商品价、运费与服务费；采购价或汇率变动会重新报价。', ru: 'Предложение действительно 7 дней и включает цену товара, доставку и сервисный сбор; при изменении закупочной цены или курса предложение пересчитывается.', kk: 'Ұсыныс 7 күн жарамды, тауар бағасы, жеткізу және сервистік алым кіреді; сатып алу бағасы немесе бағам өзгерсе, ұсыныс қайта есептеледі.' } },
      { code: 'return_policy', ack: false, text: { zh: '到货 48 小时内可申请退换；人为损坏、已拆封耗材不支持退换。', ru: 'Возврат или обмен возможен в течение 48 часов после получения; повреждения по вине покупателя и вскрытые расходники не принимаются.', kk: 'Тауарды алғаннан кейін 48 сағат ішінде қайтаруға немесе айырбастауға болады; адам келтірген зақым және ашылған шығын материалдары қабылданбайды.' } },
    ],
    skuHints: { zh: ['4 口标准版', '4 口带供电'], ru: ['4 порта, базовая', '4 порта с питанием'], kk: ['4 порт, негізгі', '4 порт, қуат көзімен'] },
  },
  {
    slug: 'thermos',
    source: 'DEMO-HOMELIVING-002',
    titles: { zh: '不锈钢保温杯', ru: 'Термос из нержавеющей стали', kk: 'Тот баспайтын болаттан жасалған термос' },
    reasons: {
      zh: '304 不锈钢内胆，500ml；12 小时保温，杯口宽好清洗，适合口岸通勤。',
      ru: 'Колба из нержавеющей стали 304, 500 мл; держит тепло 12 часов, широкое горло удобно мыть.',
      kk: '304 тот баспайтын болат ішкі ыдыс, 500 мл; 12 сағат жылу сақтайды, кең аузы жууға қолайлы.',
    },
    delivery: {
      zh: '合作区服务点自提，2–4 天到货；可与其它小件合并。',
      ru: 'Самовывоз в сервисном пункте зоны сотрудничества, 2–4 дня; можно объединить с другими мелкими товарами.',
      kk: 'Ынтымақтастық аймағының қызмет пунктінде алынады, 2–4 күн; басқа ұсақ заттармен біріктіруге болады.',
    },
    attrs: [
      { code: 'capacity', name: { zh: '容量', ru: 'Объём', kk: 'Көлемі' }, value: { zh: '500', ru: '500', kk: '500' }, unit: 'ml' },
      { code: 'material', name: { zh: '内胆材质', ru: 'Материал колбы', kk: 'Ішкі ыдыс материалы' }, value: { zh: '304 不锈钢', ru: 'Нержавеющая сталь 304', kk: '304 тот баспайтын болат' }, unit: null },
      { code: 'keepwarm', name: { zh: '保温时长', ru: 'Держит тепло', kk: 'Жылу сақтау' }, value: { zh: '12', ru: '12', kk: '12' }, unit: 'h' },
      { code: 'weight', name: { zh: '重量', ru: 'Вес', kk: 'Салмағы' }, value: { zh: '320', ru: '320', kk: '320' }, unit: 'g' },
    ],
    disclosures: [
      { code: 'quote_window', ack: true, text: { zh: '报价有效期 7 天，含商品价、运费与服务费；采购价或汇率变动会重新报价。', ru: 'Предложение действительно 7 дней и включает цену товара, доставку и сервисный сбор; при изменении закупочной цены или курса предложение пересчитывается.', kk: 'Ұсыныс 7 күн жарамды, тауар бағасы, жеткізу және сервистік алым кіреді; сатып алу бағасы немесе бағам өзгерсе, ұсыныс қайта есептеледі.' } },
      { code: 'return_policy', ack: false, text: { zh: '到货 48 小时内可申请退换；人为损坏、已拆封耗材不支持退换。', ru: 'Возврат или обмен возможен в течение 48 часов после получения; повреждения по вине покупателя и вскрытые расходники не принимаются.', kk: 'Тауарды алғаннан кейін 48 сағат ішінде қайтаруға немесе айырбастауға болады; адам келтірген зақым және ашылған шығын материалдары қабылданбайды.' } },
    ],
    skuHints: { zh: ['500ml 普通盖', '500ml 弹盖'], ru: ['500 мл, обычная крышка', '500 мл, крышка-пуш'], kk: ['500 мл, қарапайым қақпақ', '500 мл, серпінді қақпақ'] },
  },
];

const LOCALES = ['zh-CN', 'ru-RU', 'kk-KZ'];

const client = new pg.Client({ connectionString: process.env.DATABASE_URL, applicationName: 'ktt-backfill-product-full' });
await client.connect();

const stats = { products: 0, images: 0, translations: 0, attributes: 0, disclosures: 0, skuHints: 0 };

for (const item of ITEMS) {
  const found = await client.query("select id, min_price_fen, max_price_fen from products where source_product_id = $1", [item.source]);
  if (found.rowCount === 0) {
    console.log('MISSING ' + item.source);
    continue;
  }
  const product = found.rows[0];
  stats.products += 1;

  if (!dry) {
    await client.query("update products set image_url = $2, updated_at = now() where id = $1", [
      product.id,
      '/images/products/' + item.slug + '.jpg',
    ]);
  }
  stats.images += 1;

  for (const locale of LOCALES) {
    const key = locale === 'zh-CN' ? 'zh' : locale === 'ru-RU' ? 'ru' : 'kk';
    if (!dry) {
      await client.query(
        `insert into product_detail_translations (product_id, locale, translated_title, recommendation_reason, delivery_note, translation_status)
         values ($1,$2,$3,$4,$5,'human')
         on conflict (product_id, locale) do update set
           translated_title = excluded.translated_title,
           recommendation_reason = excluded.recommendation_reason,
           delivery_note = excluded.delivery_note,
           translation_status = 'human'`,
        [product.id, locale, item.titles[key], item.reasons[key], item.delivery[key]],
      );
    }
    stats.translations += 1;
  }

  let sort = 0;
  for (const attr of item.attrs) {
    if (!dry) {
      const row = await client.query(
        `insert into product_attributes (product_id, attribute_code, sort_order)
         values ($1,$2,$3)
         on conflict (product_id, attribute_code) do update set sort_order = excluded.sort_order
         returning id`,
        [product.id, attr.code, sort],
      );
      const attrId = row.rows[0].id;
      for (const locale of LOCALES) {
        const key = locale === 'zh-CN' ? 'zh' : locale === 'ru-RU' ? 'ru' : 'kk';
        await client.query(
          `insert into product_attribute_translations (attribute_id, locale, name, value, unit)
           values ($1,$2,$3,$4,$5)
           on conflict (attribute_id, locale) do update set
             name = excluded.name, value = excluded.value, unit = excluded.unit`,
          [attrId, locale, attr.name[key], attr.value[key], attr.unit],
        );
      }
    }
    stats.attributes += 1;
    sort += 1;
  }

  let dSort = 0;
  for (const d of item.disclosures) {
    if (!dry) {
      const row = await client.query(
        `insert into product_disclosures (product_id, disclosure_code, required_ack, sort_order)
         values ($1,$2,$3,$4)
         on conflict (product_id, disclosure_code) do update set
           required_ack = excluded.required_ack, sort_order = excluded.sort_order
         returning id`,
        [product.id, d.code, d.ack, dSort],
      );
      const disclosureId = row.rows[0].id;
      for (const locale of LOCALES) {
        const key = locale === 'zh-CN' ? 'zh' : locale === 'ru-RU' ? 'ru' : 'kk';
        await client.query(
          `insert into product_disclosure_translations (disclosure_id, locale, text)
           values ($1,$2,$3)
           on conflict (disclosure_id, locale) do update set text = excluded.text`,
          [disclosureId, locale, d.text[key]],
        );
      }
    }
    stats.disclosures += 1;
    dSort += 1;
  }

  const skus = await client.query("select id, source_sku_ref from product_skus where product_id = $1 order by sort_order", [product.id]);
  for (const sku of skus.rows) {
    const idx = sku.source_sku_ref.endsWith('B') ? 1 : 0;
    for (const locale of LOCALES) {
      const key = locale === 'zh-CN' ? 'zh' : locale === 'ru-RU' ? 'ru' : 'kk';
      const hint = item.skuHints[key][idx] ?? null;
      if (!dry) {
        await client.query(
          `insert into product_sku_translations (sku_id, locale, label, plain_hint)
           values ($1,$2,$3,$4)
           on conflict (sku_id, locale) do update set plain_hint = excluded.plain_hint`,
          [sku.id, locale, locale === 'zh-CN' ? (idx === 0 ? '标准装' : '加量装') : (idx === 0 ? 'Стандарт' : 'Большой'), hint],
        );
      }
      stats.skuHints += 1;
    }
  }
}

console.log((dry ? '[dry-run] ' : '') + JSON.stringify(stats));
await client.end();
