-- 202610271300_merchant_library_v2.sql —— 商家库 v2：按美团/大众点评维度重建（8 组）
-- 设计原则：全部增量变更，保留既有 merchants.category 枚举与所有旧列，旧代码零改动。
-- 数据原则：外部数据只存事实字段（名称/地址/坐标/电话/营业时间/类目），不存他人评价与图片；
--           导入行一律 status='draft' + verification_status='pending_review'，人工复核后才上线。
-- 治理原则：每行都带 data_source / source_ref / confidence / imported_at / raw_payload，可追溯可回滚。

BEGIN;

-- ============================================================================
-- 1. 类目体系（三级，门店唯一归类）
-- ============================================================================
CREATE TABLE IF NOT EXISTS merchant_categories (
  code        text PRIMARY KEY,
  level       smallint NOT NULL CHECK (level BETWEEN 1 AND 3),
  parent_code text REFERENCES merchant_categories(code) ON DELETE RESTRICT,
  name_zh     text NOT NULL,
  name_ru     text,
  name_kk     text,
  name_en     text,
  sort_order  integer NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((level = 1 AND parent_code IS NULL) OR (level > 1 AND parent_code IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_merchant_categories_parent ON merchant_categories(parent_code, sort_order);

INSERT INTO merchant_categories (code, level, parent_code, name_zh, name_ru, name_kk, name_en, sort_order) VALUES
  ('food', 1, NULL, '美食', 'Еда', 'Тағам', 'Food', 10),
  ('lodging', 1, NULL, '住宿', 'Проживание', 'Тұру', 'Lodging', 20),
  ('leisure', 1, NULL, '休闲娱乐', 'Отдых и развлечения', 'Демалыс', 'Leisure', 30),
  ('retail', 1, NULL, '购物', 'Покупки', 'Сатып алу', 'Retail', 40),
  ('services', 1, NULL, '生活服务', 'Бытовые услуги', 'Тұрмыстық қызмет', 'Services', 50),
  ('transport', 1, NULL, '交通出行', 'Транспорт', 'Көлік', 'Transport', 60)
ON CONFLICT (code) DO NOTHING;

INSERT INTO merchant_categories (code, level, parent_code, name_zh, name_ru, name_kk, name_en, sort_order) VALUES
  ('food.restaurant', 2, 'food', '中餐', 'Китайская кухня', 'Қытай асханасы', 'Chinese', 101),
  ('food.hotpot', 2, 'food', '火锅', 'Хого', 'Хого', 'Hotpot', 102),
  ('food.bbq', 2, 'food', '烧烤', 'Барбекю', 'Барбекю', 'BBQ', 103),
  ('food.noodles', 2, 'food', '面馆', 'Лапшичная', 'Кеспехана', 'Noodles', 104),
  ('food.xinjiang', 2, 'food', '新疆菜', 'Синьцзянская кухня', 'Шыңжаң асханасы', 'Xinjiang', 105),
  ('food.western', 2, 'food', '西餐', 'Европейская кухня', 'Еуропалық асхана', 'Western', 106),
  ('food.fastfood', 2, 'food', '快餐', 'Фастфуд', 'Жылдам тағам', 'Fast food', 107),
  ('food.cafe', 2, 'food', '咖啡甜品', 'Кофе и десерты', 'Кофе және десерт', 'Cafe', 108),
  ('food.bar', 2, 'food', '酒吧', 'Бар', 'Бар', 'Bar', 109),
  ('food.breakfast', 2, 'food', '早餐', 'Завтраки', 'Таңғы ас', 'Breakfast', 110),
  ('lodging.hotel', 2, 'lodging', '酒店', 'Отель', 'Қонақ үй', 'Hotel', 201),
  ('lodging.guesthouse', 2, 'lodging', '宾馆/招待所', 'Гостиница', 'Қонақ үй', 'Guesthouse', 202),
  ('lodging.hostel', 2, 'lodging', '青年旅舍', 'Хостел', 'Хостел', 'Hostel', 203),
  ('lodging.apartment', 2, 'lodging', '民宿公寓', 'Апартаменты', 'Пәтер', 'Apartment', 204),
  ('leisure.massage', 2, 'leisure', '按摩足疗', 'Массаж', 'Массаж', 'Massage', 301),
  ('leisure.bath', 2, 'leisure', '洗浴', 'Баня', 'Монша', 'Bath', 302),
  ('leisure.ktv', 2, 'leisure', 'KTV', 'Караоке', 'Караоке', 'KTV', 303),
  ('leisure.cinema', 2, 'leisure', '影院', 'Кинотеатр', 'Кинотеатр', 'Cinema', 304),
  ('leisure.attraction', 2, 'leisure', '景点', 'Достопримечательности', 'Көрікті жерлер', 'Attraction', 305),
  ('leisure.gym', 2, 'leisure', '健身', 'Фитнес', 'Фитнес', 'Gym', 306),
  ('leisure.internet', 2, 'leisure', '网咖', 'Интернет-кафе', 'Интернет-кафе', 'Internet cafe', 307),
  ('leisure.general', 2, 'leisure', '综合休闲', 'Отдых', 'Демалыс', 'General leisure', 308),
  ('retail.supermarket', 2, 'retail', '超市', 'Супермаркет', 'Супермаркет', 'Supermarket', 401),
  ('retail.dutyfree', 2, 'retail', '免税店', 'Дьюти-фри', 'Дьюти-фри', 'Duty free', 402),
  ('retail.market', 2, 'retail', '市场', 'Рынок', 'Базар', 'Market', 403),
  ('retail.specialty', 2, 'retail', '专卖店', 'Специализированный магазин', 'Мамандандырылған дүкен', 'Specialty', 404),
  ('retail.pharmacy', 2, 'retail', '药店', 'Аптека', 'Дәріхана', 'Pharmacy', 405),
  ('services.exchange', 2, 'services', '货币兑换', 'Обмен валюты', 'Валюта айырбастау', 'Currency exchange', 501),
  ('services.telecom', 2, 'services', '通信营业厅', 'Салон связи', 'Байланыс салоны', 'Telecom', 502),
  ('services.laundry', 2, 'services', '洗衣', 'Прачечная', 'Кір жуу', 'Laundry', 503),
  ('services.repair', 2, 'services', '维修', 'Ремонт', 'Жөндеу', 'Repair', 504),
  ('services.logistics', 2, 'services', '快递物流', 'Логистика', 'Логистика', 'Logistics', 505),
  ('services.photo', 2, 'services', '摄影', 'Фотоуслуги', 'Фотоқызмет', 'Photo', 506),
  ('transport.taxi', 2, 'transport', '出租车/网约车', 'Такси', 'Такси', 'Taxi', 601),
  ('transport.parking', 2, 'transport', '停车场', 'Парковка', 'Тұрақ', 'Parking', 602),
  ('transport.station', 2, 'transport', '车站/客运站', 'Вокзал', 'Вокзал', 'Station', 603),
  ('transport.rental', 2, 'transport', '租车', 'Аренда авто', 'Көлік жалдау', 'Car rental', 604),
  ('services.general', 2, 'services', '综合生活服务', 'Прочие услуги', 'Басқа қызметтер', 'General services', 507),
  ('retail.general', 2, 'retail', '综合零售', 'Розница', 'Бөлшек сауда', 'General retail', 406),
  ('transport.general', 2, 'transport', '综合交通', 'Транспорт', 'Көлік', 'General transport', 605)
ON CONFLICT (code) DO NOTHING;

INSERT INTO merchant_categories (code, level, parent_code, name_zh, name_ru, name_kk, name_en, sort_order) VALUES
  ('food.xinjiang.lagman', 3, 'food.xinjiang', '拌面/拉条子', 'Лагман', 'Лағман', 'Lagman', 1051),
  ('food.xinjiang.kebab', 3, 'food.xinjiang', '烤肉', 'Шашлык', 'Кәуап', 'Kebab', 1052),
  ('food.xinjiang.polo', 3, 'food.xinjiang', '抓饭', 'Плов', 'Палау', 'Pilaf', 1053),
  ('food.hotpot.sichuan', 3, 'food.hotpot', '川味火锅', 'Сычуаньский хого', 'Сычуань хого', 'Sichuan hotpot', 1021),
  ('food.restaurant.sichuan', 3, 'food.restaurant', '川菜', 'Сычуаньская кухня', 'Сычуань асханасы', 'Sichuan', 1011),
  ('food.restaurant.cantonese', 3, 'food.restaurant', '粤菜', 'Кантонская кухня', 'Кантон асханасы', 'Cantonese', 1012),
  ('food.restaurant.northeast', 3, 'food.restaurant', '东北菜', 'Северо-восточная кухня', 'Солтүстік-шығыс асханасы', 'Northeast', 1013),
  ('food.noodles.beef', 3, 'food.noodles', '牛肉面', 'Лапша с говядиной', 'Сиыр еті кеспесі', 'Beef noodles', 1041),
  ('food.cafe.coffee', 3, 'food.cafe', '咖啡馆', 'Кофейня', 'Кофехана', 'Coffee shop', 1081)
ON CONFLICT (code) DO NOTHING;

-- ============================================================================
-- 2. 品牌与门店标识
-- ============================================================================
CREATE TABLE IF NOT EXISTS merchant_brands (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name_zh    text NOT NULL,
  name_ru    text,
  name_kk    text,
  logo_url   text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE merchants ADD COLUMN IF NOT EXISTS brand_id uuid REFERENCES merchant_brands(id) ON DELETE SET NULL;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS branch_name text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS aliases text[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS name_ru text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS name_kk text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS category_code text REFERENCES merchant_categories(code);

-- 旧枚举 → 新类目树回填（仅补空值，幂等）
UPDATE merchants SET category_code = CASE category::text
  WHEN 'hotel' THEN 'lodging.hotel'
  WHEN 'restaurant' THEN 'food.restaurant'
  WHEN 'leisure' THEN 'leisure.general'
  WHEN 'shopping_fulfiller' THEN 'retail.specialty'
END
WHERE category_code IS NULL;

-- ============================================================================
-- 3. 位置与可达性
-- ============================================================================
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS province text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS city text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS district text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS business_area text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS floor text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS shop_no text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS amap_poi_id text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS distance_to_port_m integer;
CREATE UNIQUE INDEX IF NOT EXISTS uq_merchants_amap_poi ON merchants(amap_poi_id) WHERE amap_poi_id IS NOT NULL;

-- ============================================================================
-- 4. 营业与联系（结构化，保留旧 business_hours jsonb 兼容）
-- ============================================================================
CREATE TABLE IF NOT EXISTS merchant_business_hours (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  weekday     smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  open_time   time,
  close_time  time,
  is_closed   boolean NOT NULL DEFAULT false,
  UNIQUE (merchant_id, weekday)
);
CREATE TABLE IF NOT EXISTS merchant_special_hours (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  on_date     date NOT NULL,
  is_closed   boolean NOT NULL DEFAULT false,
  open_time   time,
  close_time  time,
  note        text,
  UNIQUE (merchant_id, on_date)
);

-- ============================================================================
-- 5. 价格与交易
-- ============================================================================
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS avg_price_fen integer CHECK (avg_price_fen IS NULL OR avg_price_fen >= 0);
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS currency char(3) NOT NULL DEFAULT 'CNY';
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS accepts_alipay boolean NOT NULL DEFAULT true;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS accepts_wechat boolean NOT NULL DEFAULT true;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS accepts_cash boolean NOT NULL DEFAULT true;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS accepts_card boolean NOT NULL DEFAULT false;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS invoice_supported boolean NOT NULL DEFAULT false;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS reservation_supported boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS merchant_deals (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id        uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  title_zh           text NOT NULL,
  title_ru           text,
  title_kk           text,
  price_fen          integer NOT NULL CHECK (price_fen >= 0),
  original_price_fen integer CHECK (original_price_fen IS NULL OR original_price_fen >= 0),
  valid_from         date,
  valid_to           date,
  terms              text,
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'expired', 'archived')),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_merchant_deals_merchant ON merchant_deals(merchant_id, status);

-- ============================================================================
-- 6. 内容与媒体（必须带授权类型，禁止无授权搬运）
-- ============================================================================
CREATE TABLE IF NOT EXISTS merchant_media (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id   uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('cover', 'gallery', 'menu', 'certificate')),
  url           text NOT NULL,
  width         integer,
  height        integer,
  caption_zh    text,
  caption_ru    text,
  caption_kk    text,
  license_type  text NOT NULL CHECK (license_type IN ('self_owned', 'merchant_granted', 'licensed', 'public_domain', 'amap_poi')),
  license_ref   text,
  attribution   text,
  sort_order    integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_merchant_media_merchant ON merchant_media(merchant_id, kind, sort_order);

ALTER TABLE merchants ADD COLUMN IF NOT EXISTS intro_zh text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS intro_ru text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS intro_kk text;

CREATE TABLE IF NOT EXISTS merchant_highlights (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('dish', 'service', 'feature')),
  name_zh     text NOT NULL,
  name_ru     text,
  name_kk     text,
  price_fen   integer CHECK (price_fen IS NULL OR price_fen >= 0),
  sort_order  integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_merchant_highlights_merchant ON merchant_highlights(merchant_id, sort_order);

-- ============================================================================
-- 7. 口碑（只收真实到店订单评价；绝不导入外部评价）
-- ============================================================================
CREATE TABLE IF NOT EXISTS merchant_reviews (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  order_type  text NOT NULL CHECK (order_type IN ('hotel', 'shopping')),
  order_id    uuid NOT NULL,
  visitor_id  uuid NOT NULL,
  rating      smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  content     text,
  tags        text[] NOT NULL DEFAULT '{}'::text[],
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'hidden')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_type, order_id)
);
CREATE INDEX IF NOT EXISTS idx_merchant_reviews_merchant ON merchant_reviews(merchant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS merchant_rating_stats (
  merchant_id         uuid PRIMARY KEY REFERENCES merchants(id) ON DELETE CASCADE,
  review_count        integer NOT NULL DEFAULT 0,
  rating_avg          numeric(3,2) NOT NULL DEFAULT 0,
  rating_distribution jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- 8. 资质与数据治理
-- ============================================================================
CREATE TABLE IF NOT EXISTS merchant_licenses (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id  uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  license_type text NOT NULL CHECK (license_type IN ('business_license', 'food_permit', 'fire_safety', 'alcohol', 'other')),
  license_no   text,
  issued_by    text,
  valid_from   date,
  valid_to     date,
  file_url     text,
  verified_at  timestamptz,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'expired', 'rejected')),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_merchant_licenses_merchant ON merchant_licenses(merchant_id, license_type);

CREATE TYPE merchant_data_source AS ENUM ('amap', 'self', 'field', 'admin', 'import');
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS data_source merchant_data_source NOT NULL DEFAULT 'admin';
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS source_ref text;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS source_updated_at timestamptz;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS confidence smallint NOT NULL DEFAULT 50 CHECK (confidence BETWEEN 0 AND 100);
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS last_verified_at timestamptz;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS imported_at timestamptz;
ALTER TABLE merchants ADD COLUMN IF NOT EXISTS raw_payload jsonb;
CREATE INDEX IF NOT EXISTS idx_merchants_datasource ON merchants(data_source, status);

-- 设施字典（结构化设施项，替代自由文本 feature_tags 的语义）
CREATE TABLE IF NOT EXISTS merchant_facilities (
  code    text PRIMARY KEY,
  name_zh text NOT NULL,
  name_ru text,
  name_kk text
);
INSERT INTO merchant_facilities (code, name_zh, name_ru, name_kk) VALUES
  ('parking', '停车位', 'Парковка', 'Тұрақ'),
  ('wifi', '无线网络', 'Wi-Fi', 'Wi-Fi'),
  ('private_room', '包间', 'Отдельный кабинет', 'Жеке бөлме'),
  ('outdoor_seat', '露天座位', 'Места на улице', 'Ашық орындық'),
  ('wheelchair', '无障碍通道', 'Доступ для инвалидов', 'Мүгедектерге кіреберіс'),
  ('card_payment', '刷卡', 'Оплата картой', 'Картамен төлеу'),
  ('invoice', '可开发票', 'Счёт-фактура', 'Шот-фактура'),
  ('halal', '清真', 'Халяль', 'Халал'),
  ('russian_service', '俄语服务', 'Обслуживание на русском', 'Орыс тілінде қызмет'),
  ('kazakh_service', '哈萨克语服务', 'Обслуживание на казахском', 'Қазақ тілінде қызмет'),
  ('24h', '24 小时营业', 'Круглосуточно', 'Тәулік бойы')
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS merchant_facility_links (
  merchant_id     uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  facility_code   text NOT NULL REFERENCES merchant_facilities(code) ON DELETE CASCADE,
  PRIMARY KEY (merchant_id, facility_code)
);

COMMIT;
