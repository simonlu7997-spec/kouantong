-- 202610271500_merchant_leisure_outdoor.sql —— 休闲类目细化：新增二级「户外休闲」+ 三级「垂钓 / 露营」
-- 背景：高德导入后 leisure.general 里混有垂钓园、露营营地，需要单独归类。
-- 只回填 data_source='amap' 的已有导入行，不触碰人工维护的商家。

BEGIN;

INSERT INTO merchant_categories (code, level, parent_code, name_zh, name_ru, name_kk, name_en, sort_order) VALUES
  ('leisure.outdoor', 2, 'leisure', '户外休闲', 'Активный отдых', 'Ашық демалыс', 'Outdoor', 309),
  ('leisure.outdoor.fishing', 3, 'leisure.outdoor', '垂钓', 'Рыбалка', 'Балық аулау', 'Fishing', 3091),
  ('leisure.outdoor.camping', 3, 'leisure.outdoor', '露营', 'Кемпинг', 'Кемпинг', 'Camping', 3092)
ON CONFLICT (code) DO NOTHING;

UPDATE merchants
SET category_code = 'leisure.outdoor.fishing', updated_at = now()
WHERE data_source = 'amap'
  AND category_code = 'leisure.general'
  AND (display_name ~ '垂钓|钓鱼|钓场|钓园|渔场|鱼塘');

UPDATE merchants
SET category_code = 'leisure.outdoor.camping', updated_at = now()
WHERE data_source = 'amap'
  AND category_code = 'leisure.general'
  AND (display_name ~ '露营|营地|房车');

COMMIT;
