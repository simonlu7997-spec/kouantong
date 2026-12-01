/**
 * 开发种子（ARCH_SPEC §6.4）：角色、商品一级分类、演示商家与测试账号。
 * 幂等：重复执行不产生重复数据；生产环境禁止执行（不含真实手机号与密钥）。
 *
 * 覆盖范围（Task 26 + 高德 POI 演示样本）：8 家合成住宿、6 家合成餐饮、6 家合成休闲，
 * 另含 2 家高德住宿 POI、2 家高德餐饮 POI、2 家高德休闲 POI；合成样本不带地图坐标。
 * 三语（zh-CN / ru-RU / kk-KZ）名称/简介/地址齐备，使 find_hotel / find_food / find_leisure
 * 的 3 选 1 稳定产出 ≥3 个可对比候选。
 */
import type pg from 'pg';
import { createKysely } from '../src/client.ts';
import { KyselyStaffUserRepository } from '../src/repositories/staff.ts';
import { generateTotpSecret, hashPassword, totpCode } from '@ktt/domain-identity';

const DEFAULT_DEV_PASSWORD = 'DevStaff!2026';

/** 种子运行环境：KTT_ENV 优先，兼容仅设置 NODE_ENV=production 的部署（审查 P1-10）。 */
function seedEnvironment(): string {
  if (process.env.KTT_ENV) return process.env.KTT_ENV;
  return process.env.NODE_ENV === 'production' ? 'production' : 'local';
}

/**
 * 解析演示口令（ARCH_SPEC §6.4 / 审查 P1-10：生产不得存在默认口令）：
 * - production：runSeed 启动即硬拒绝；
 * - staging：必须显式提供 KTT_SEED_PASSWORD，禁止默认值；
 * - local：允许本地默认演示口令，但显式告警标注，绝不用于公网环境。
 */
function resolveDemoPassword(): string {
  const provided = process.env.KTT_SEED_PASSWORD;
  if (provided && provided.length >= 8) return provided;
  if (provided !== undefined && provided.length > 0) {
    throw new Error('[db:seed] KTT_SEED_PASSWORD 长度不足 8，拒绝弱口令');
  }
  const environment = seedEnvironment();
  if (environment !== 'local') {
    throw new Error('[db:seed] 非本地环境（' + environment + '）必须显式提供 KTT_SEED_PASSWORD，禁止默认口令');
  }
  console.warn('[db:seed] 使用本地开发默认演示口令（仅 KTT_ENV=local 生效；生产/预发禁止）');
  return DEFAULT_DEV_PASSWORD;
}

/** 房态种子覆盖天数（未来 30–60 天区间内取 45 天）。 */
const INVENTORY_DAYS = 45;

const CATEGORIES = [
  { code: 'auto_parts', name_zh: '汽车配件' },
  { code: 'daily_goods', name_zh: '日用百货' },
  { code: 'apparel', name_zh: '服装鞋帽' },
  { code: 'digital', name_zh: '数码配件' },
  { code: 'home_living', name_zh: '家居生活' },
];

type DemoLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';

interface DemoTranslation {
  locale: DemoLocale;
  displayName: string;
  summary: string;
  addressText: string;
}

interface DemoRoomType {
  code: string;
  nameZh: string;
  names: Record<DemoLocale, string>;
  capacity: number;
  bedType: string;
  basePriceFen: number;
  depositFen: number;
}

interface DemoMerchant {
  key: string;
  category: 'hotel' | 'restaurant' | 'leisure';
  legalName: string;
  displayName: string;
  addressText: string;
  /** Only populated for source-verified AMap POI demo samples. */
  longitude: number | null;
  latitude: number | null;
  /** Source reference kept in code only; ARCH_SPEC freezes the DB schema. */
  sourcePoiId?: string;
  priceBand: 'budget' | 'mid' | 'premium';
  halal: boolean;
  parkingTags: string[];
  featureTags: string[];
  translations: DemoTranslation[];
  roomTypes?: DemoRoomType[];
}

const ROOM_STD_DOUBLE: DemoRoomType = {
  code: 'STD-DOUBLE',
  nameZh: '标准双床房',
  names: { 'zh-CN': '标准双床房', 'ru-RU': 'Стандарт двухместный', 'kk-KZ': 'Стандарт қос орынды' },
  capacity: 2,
  bedType: 'twin',
  basePriceFen: 22800,
  depositFen: 10000,
};

const MERCHANTS: DemoMerchant[] = [
  // —— 住宿 1：保留既有演示宾馆（测试账号 hotel-demo-admin / hotel-demo-staff 依赖）——
  {
    key: 'demo-hotel',
    category: 'hotel',
    legalName: '霍尔果斯口岸示范宾馆有限公司',
    displayName: '口岸示范宾馆',
    addressText: '霍尔果斯市友谊路 1 号',
    longitude: null,
    latitude: null,
    priceBand: 'mid',
    halal: true,
    parkingTags: ['large_truck', 'free'],
    featureTags: ['front_desk_24h', 'kazakh_speaking'],
    translations: [
      { locale: 'zh-CN', displayName: '口岸示范宾馆', summary: '距口岸 5 分钟车程，含大车停车位。', addressText: '霍尔果斯市友谊路 1 号' },
      { locale: 'ru-RU', displayName: 'Гостиница Порт', summary: 'В 5 минутах от КПП, парковка для фур.', addressText: 'г. Хоргос, ул. Дружбы 1' },
      { locale: 'kk-KZ', displayName: 'Порт қонақ үйі', summary: 'Өткелден 5 минут, жүк көлігіне тұрақ.', addressText: 'Қорғас қ., Достық к-сі 1' },
    ],
    roomTypes: [
      ROOM_STD_DOUBLE,
      {
        code: 'DELUXE-KING',
        nameZh: '豪华大床房',
        names: { 'zh-CN': '豪华大床房', 'ru-RU': 'Люкс с большой кроватью', 'kk-KZ': 'Люкс үлкен төсек' },
        capacity: 2,
        bedType: 'king',
        basePriceFen: 38800,
        depositFen: 20000,
      },
      {
        code: 'FAMILY-SUITE',
        nameZh: '家庭套房',
        names: { 'zh-CN': '家庭套房', 'ru-RU': 'Семейный люкс', 'kk-KZ': 'Отбасылық люкс' },
        capacity: 4,
        bedType: 'suite',
        basePriceFen: 58800,
        depositFen: 30000,
      },
    ],
  },
  {
    key: 'khorgos-biz',
    category: 'hotel',
    legalName: '霍尔果斯商务酒店有限公司',
    displayName: '霍尔果斯商务酒店',
    addressText: '霍尔果斯市口岸大道 26 号',
    longitude: null,
    latitude: null,
    priceBand: 'mid',
    halal: false,
    parkingTags: ['free'],
    featureTags: ['front_desk_24h', 'russian_speaking'],
    translations: [
      { locale: 'zh-CN', displayName: '霍尔果斯商务酒店', summary: '口岸商务出行，含免费停车与会议室。', addressText: '霍尔果斯市口岸大道 26 号' },
      { locale: 'ru-RU', displayName: 'Бизнес-отель Хоргос', summary: 'Для деловых поездок, бесплатная парковка и переговорная.', addressText: 'г. Хоргос, пр. Порт 26' },
      { locale: 'kk-KZ', displayName: 'Қорғас бизнес қонақ үйі', summary: 'Іскерлік сапарларға, тегін тұрақ және жиналыс бөлмесі.', addressText: 'Қорғас қ., Порт даңғылы 26' },
    ],
    roomTypes: [
      {
        code: 'BIZ-STANDARD',
        nameZh: '商务标准间',
        names: { 'zh-CN': '商务标准间', 'ru-RU': 'Бизнес стандарт', 'kk-KZ': 'Бизнес стандарт' },
        capacity: 2,
        bedType: 'twin',
        basePriceFen: 26800,
        depositFen: 10000,
      },
      {
        code: 'BIZ-TWIN',
        nameZh: '商务双床房',
        names: { 'zh-CN': '商务双床房', 'ru-RU': 'Бизнес двухместный', 'kk-KZ': 'Бизнес қос орынды' },
        capacity: 3,
        bedType: 'twin',
        basePriceFen: 42800,
        depositFen: 20000,
      },
    ],
  },
  {
    key: 'yindu-hotel',
    category: 'hotel',
    legalName: '霍尔果斯银都大酒店有限公司',
    displayName: '银都大酒店',
    addressText: '霍尔果斯市建设路 8 号',
    longitude: null,
    latitude: null,
    priceBand: 'premium',
    halal: true,
    parkingTags: ['large_truck', 'paid'],
    featureTags: ['front_desk_24h', 'kazakh_speaking', 'russian_speaking'],
    translations: [
      { locale: 'zh-CN', displayName: '银都大酒店', summary: '口岸高端住宿，大车停车与三语前台。', addressText: '霍尔果斯市建设路 8 号' },
      { locale: 'ru-RU', displayName: 'Отель Иньду', summary: 'Премиум-проживание, стоянка для фур и трёхъязычная стойка.', addressText: 'г. Хоргос, ул. Цзяньшэ 8' },
      { locale: 'kk-KZ', displayName: 'Иньду үлкен қонақ үйі', summary: 'Премиум тұру, жүк көлігі тұрағы, үш тілде қызмет.', addressText: 'Қорғас қ., Цзяньшэ к-сі 8' },
    ],
    roomTypes: [
      {
        code: 'YIN-STANDARD',
        nameZh: '银都标准间',
        names: { 'zh-CN': '银都标准间', 'ru-RU': 'Стандарт Иньду', 'kk-KZ': 'Иньду стандарт' },
        capacity: 2,
        bedType: 'double',
        basePriceFen: 32800,
        depositFen: 15000,
      },
      {
        code: 'YIN-DELUXE',
        nameZh: '银都豪华房',
        names: { 'zh-CN': '银都豪华房', 'ru-RU': 'Люкс Иньду', 'kk-KZ': 'Иньду люкс' },
        capacity: 3,
        bedType: 'king',
        basePriceFen: 48800,
        depositFen: 25000,
      },
      {
        code: 'YIN-SUITE',
        nameZh: '银都套房',
        names: { 'zh-CN': '银都套房', 'ru-RU': 'Апартаменты Иньду', 'kk-KZ': 'Иньду апартаменті' },
        capacity: 4,
        bedType: 'suite',
        basePriceFen: 68800,
        depositFen: 40000,
      },
    ],
  },
  {
    key: 'biancheng-hotel',
    category: 'hotel',
    legalName: '霍尔果斯边城宾馆有限公司',
    displayName: '边城宾馆',
    addressText: '霍尔果斯市边境路 15 号',
    longitude: null,
    latitude: null,
    priceBand: 'budget',
    halal: false,
    parkingTags: ['large_truck', 'street'],
    featureTags: ['front_desk_24h'],
    translations: [
      { locale: 'zh-CN', displayName: '边城宾馆', summary: '性价比住宿，卡车临时停车。', addressText: '霍尔果斯市边境路 15 号' },
      { locale: 'ru-RU', displayName: 'Гостиница Бяньчэн', summary: 'Недорогое проживание, стоянка для грузовиков.', addressText: 'г. Хоргос, ул. Бяньцзин 15' },
      { locale: 'kk-KZ', displayName: 'Бяньчэн қонақ үйі', summary: 'Үнемді тұру, жүк көлігіне уақытша тұрақ.', addressText: 'Қорғас қ., Бяньцзин к-сі 15' },
    ],
    roomTypes: [
      {
        code: 'BC-TWIN',
        nameZh: '经济双床房',
        names: { 'zh-CN': '经济双床房', 'ru-RU': 'Эконом двухместный', 'kk-KZ': 'Эконом қос орынды' },
        capacity: 2,
        bedType: 'twin',
        basePriceFen: 16800,
        depositFen: 5000,
      },
      {
        code: 'BC-DOUBLE',
        nameZh: '经济大床房',
        names: { 'zh-CN': '经济大床房', 'ru-RU': 'Эконом с большой кроватью', 'kk-KZ': 'Эконом үлкен төсек' },
        capacity: 2,
        bedType: 'double',
        basePriceFen: 19800,
        depositFen: 8000,
      },
    ],
  },
  {
    key: 'kouan-grand',
    category: 'hotel',
    legalName: '霍尔果斯口岸大酒店有限公司',
    displayName: '口岸大酒店',
    addressText: '霍尔果斯市迎宾路 99 号',
    longitude: null,
    latitude: null,
    priceBand: 'premium',
    halal: true,
    parkingTags: ['large_truck', 'free'],
    featureTags: ['front_desk_24h', 'kazakh_speaking'],
    translations: [
      { locale: 'zh-CN', displayName: '口岸大酒店', summary: '口岸地标酒店，含大车免费停车。', addressText: '霍尔果斯市迎宾路 99 号' },
      { locale: 'ru-RU', displayName: 'Гранд-отель Порт', summary: 'Знаковый отель, бесплатная стоянка для фур.', addressText: 'г. Хоргос, ул. Инбин 99' },
      { locale: 'kk-KZ', displayName: 'Порт гранд қонақ үйі', summary: 'Өткелдің белгілі қонақ үйі, жүк көлігіне тегін тұрақ.', addressText: 'Қорғас қ., Инбин к-сі 99' },
    ],
    roomTypes: [
      {
        code: 'KG-KING',
        nameZh: '口岸大床房',
        names: { 'zh-CN': '口岸大床房', 'ru-RU': 'Номер с большой кроватью', 'kk-KZ': 'Үлкен төсекті бөлме' },
        capacity: 2,
        bedType: 'king',
        basePriceFen: 55800,
        depositFen: 30000,
      },
      {
        code: 'KG-TWIN',
        nameZh: '口岸双床房',
        names: { 'zh-CN': '口岸双床房', 'ru-RU': 'Двухместный номер', 'kk-KZ': 'Қос орынды бөлме' },
        capacity: 2,
        bedType: 'twin',
        basePriceFen: 39800,
        depositFen: 20000,
      },
    ],
  },
  {
    key: 'jinyuan-inn',
    category: 'hotel',
    legalName: '霍尔果斯金源快捷酒店有限公司',
    displayName: '金源快捷酒店',
    addressText: '霍尔果斯市兴业路 3 号',
    longitude: null,
    latitude: null,
    priceBand: 'budget',
    halal: false,
    parkingTags: ['street'],
    featureTags: ['front_desk_24h'],
    translations: [
      { locale: 'zh-CN', displayName: '金源快捷酒店', summary: '经济快捷，步行可达合作中心。', addressText: '霍尔果斯市兴业路 3 号' },
      { locale: 'ru-RU', displayName: 'Экспресс-отель Цзиньуюань', summary: 'Недорого, рядом с центром сотрудничества.', addressText: 'г. Хоргос, ул. Синъе 3' },
      { locale: 'kk-KZ', displayName: 'Цзиньуюань экспресс қонақ үйі', summary: 'Үнемді, ынтымақтастық орталығына жақын.', addressText: 'Қорғас қ., Синъе к-сі 3' },
    ],
    roomTypes: [
      {
        code: 'JY-SINGLE',
        nameZh: '标准单人间',
        names: { 'zh-CN': '标准单人间', 'ru-RU': 'Стандарт одноместный', 'kk-KZ': 'Стандарт бір орынды' },
        capacity: 1,
        bedType: 'single',
        basePriceFen: 12800,
        depositFen: 5000,
      },
      {
        code: 'JY-TWIN',
        nameZh: '标准双床房',
        names: { 'zh-CN': '标准双床房', 'ru-RU': 'Стандарт двухместный', 'kk-KZ': 'Стандарт қос орынды' },
        capacity: 2,
        bedType: 'twin',
        basePriceFen: 15800,
        depositFen: 8000,
      },
    ],
  },
  {
    key: 'silu-hotel',
    category: 'hotel',
    legalName: '霍尔果斯丝路驿站酒店有限公司',
    displayName: '丝路驿站酒店',
    addressText: '霍尔果斯市丝路大道 66 号',
    longitude: null,
    latitude: null,
    priceBand: 'mid',
    halal: true,
    parkingTags: ['large_truck'],
    featureTags: ['front_desk_24h', 'russian_speaking'],
    translations: [
      { locale: 'zh-CN', displayName: '丝路驿站酒店', summary: '含清真早餐，大车停车位充足。', addressText: '霍尔果斯市丝路大道 66 号' },
      { locale: 'ru-RU', displayName: 'Отель Шёлковый путь', summary: 'Халяльный завтрак, много мест для фур.', addressText: 'г. Хоргос, пр. Шёлковый путь 66' },
      { locale: 'kk-KZ', displayName: 'Жібек жолы қонақ үйі', summary: 'Халал таңғы ас, жүк көлігіне жеткілікті тұрақ.', addressText: 'Қорғас қ., Жібек жолы даңғылы 66' },
    ],
    roomTypes: [
      {
        code: 'SL-TWIN',
        nameZh: '丝路双床房',
        names: { 'zh-CN': '丝路双床房', 'ru-RU': 'Двухместный Шёлковый путь', 'kk-KZ': 'Жібек жолы қос орынды' },
        capacity: 2,
        bedType: 'twin',
        basePriceFen: 23800,
        depositFen: 10000,
      },
      {
        code: 'SL-TRIPLE',
        nameZh: '丝路三人间',
        names: { 'zh-CN': '丝路三人间', 'ru-RU': 'Трёхместный Шёлковый путь', 'kk-KZ': 'Жібек жолы үш орынды' },
        capacity: 3,
        bedType: 'triple',
        basePriceFen: 33800,
        depositFen: 15000,
      },
    ],
  },
  {
    key: 'heli-hotel',
    category: 'hotel',
    legalName: '霍尔果斯河狸主题酒店有限公司',
    displayName: '河狸主题酒店',
    addressText: '霍尔果斯市滨河路 18 号',
    longitude: null,
    latitude: null,
    priceBand: 'mid',
    halal: false,
    parkingTags: ['free'],
    featureTags: ['front_desk_24h', 'family_friendly'],
    translations: [
      { locale: 'zh-CN', displayName: '河狸主题酒店', summary: '亲子主题房，临河安静。', addressText: '霍尔果斯市滨河路 18 号' },
      { locale: 'ru-RU', displayName: 'Тематический отель Бобёр', summary: 'Семейные номера, тихо у реки.', addressText: 'г. Хоргос, ул. Биньхэ 18' },
      { locale: 'kk-KZ', displayName: 'Құндыз тақырыпты қонақ үйі', summary: 'Отбасылық бөлмелер, өзен жағасында тыныш.', addressText: 'Қорғас қ., Биньхэ к-сі 18' },
    ],
    roomTypes: [
      {
        code: 'HL-THEME',
        nameZh: '主题双床房',
        names: { 'zh-CN': '主题双床房', 'ru-RU': 'Тематический двухместный', 'kk-KZ': 'Тақырыпты қос орынды' },
        capacity: 2,
        bedType: 'twin',
        basePriceFen: 29800,
        depositFen: 15000,
      },
      {
        code: 'HL-FAMILY',
        nameZh: '亲子家庭房',
        names: { 'zh-CN': '亲子家庭房', 'ru-RU': 'Семейный номер', 'kk-KZ': 'Отбасылық бөлме' },
        capacity: 4,
        bedType: 'family',
        basePriceFen: 36800,
        depositFen: 20000,
      },
    ],
  },

  // —— 餐饮 6 家（含既有「丝路餐厅」，halal=true 被既有测试依赖）——
  {
    key: 'demo-restaurant',
    category: 'restaurant',
    legalName: '霍尔果斯丝路餐饮有限公司',
    displayName: '丝路餐厅',
    addressText: '霍尔果斯市合作中心东侧 12 号',
    longitude: null,
    latitude: null,
    priceBand: 'budget',
    halal: true,
    parkingTags: ['street'],
    featureTags: ['halal_certified', 'russian_menu'],
    translations: [
      { locale: 'zh-CN', displayName: '丝路餐厅', summary: '清真家常菜，含俄语菜单。', addressText: '霍尔果斯市合作中心东侧 12 号' },
      { locale: 'ru-RU', displayName: 'Ресторан Шёлковый путь', summary: 'Халяль, меню на русском языке.', addressText: 'г. Хоргос, восточнее ЦП 12' },
      { locale: 'kk-KZ', displayName: 'Жібек жолы мейрамханасы', summary: 'Халал ас, орысша мәзір.', addressText: 'Қорғас қ., ШҚ шығысы 12' },
    ],
  },
  {
    key: 'food-zhuafan',
    category: 'restaurant',
    legalName: '霍尔果斯口岸抓饭王餐饮有限公司',
    displayName: '口岸抓饭王',
    addressText: '霍尔果斯市合作中心西侧 5 号',
    longitude: null,
    latitude: null,
    priceBand: 'budget',
    halal: true,
    parkingTags: ['free'],
    featureTags: ['halal_certified', 'local_cuisine'],
    translations: [
      { locale: 'zh-CN', displayName: '口岸抓饭王', summary: '新疆抓饭与烤肉，清真认证。', addressText: '霍尔果斯市合作中心西侧 5 号' },
      { locale: 'ru-RU', displayName: 'Плов-хаус Порт', summary: 'Синьцзянский плов и шашлык, халяль.', addressText: 'г. Хоргос, западнее ЦП 5' },
      { locale: 'kk-KZ', displayName: 'Порт палау патшасы', summary: 'Шыңжаң палауы мен кәуап, халал.', addressText: 'Қорғас қ., ШҚ батысы 5' },
    ],
  },
  {
    key: 'food-kazakh',
    category: 'restaurant',
    legalName: '霍尔果斯哈萨克风味餐饮有限公司',
    displayName: '哈萨克风味餐厅',
    addressText: '霍尔果斯市团结路 21 号',
    longitude: null,
    latitude: null,
    priceBand: 'mid',
    halal: true,
    parkingTags: ['free'],
    featureTags: ['halal_certified', 'kazakh_speaking'],
    translations: [
      { locale: 'zh-CN', displayName: '哈萨克风味餐厅', summary: '马肉纳仁与包尔萨克，哈萨克语服务。', addressText: '霍尔果斯市团结路 21 号' },
      { locale: 'ru-RU', displayName: 'Казахская кухня', summary: 'Наурыз-коже и баурсаки, обслуживание на казахском.', addressText: 'г. Хоргос, ул. Туаньцзе 21' },
      { locale: 'kk-KZ', displayName: 'Қазақ асханасы', summary: 'Наурыз көже мен бауырсақ, қазақша қызмет.', addressText: 'Қорғас қ., Тұтастық к-сі 21' },
    ],
  },
  {
    key: 'food-russian',
    category: 'restaurant',
    legalName: '霍尔果斯俄式餐厅有限公司',
    displayName: '俄式餐厅',
    addressText: '霍尔果斯市友谊路 33 号',
    longitude: null,
    latitude: null,
    priceBand: 'mid',
    halal: false,
    parkingTags: ['paid'],
    featureTags: ['russian_menu', 'russian_speaking'],
    translations: [
      { locale: 'zh-CN', displayName: '俄式餐厅', summary: '红菜汤与俄式烤肉，俄语服务。', addressText: '霍尔果斯市友谊路 33 号' },
      { locale: 'ru-RU', displayName: 'Русский ресторан', summary: 'Борщ и шашлык, обслуживание на русском.', addressText: 'г. Хоргос, ул. Дружбы 33' },
      { locale: 'kk-KZ', displayName: 'Орыс мейрамханасы', summary: 'Борщ пен кәуап, орысша қызмет.', addressText: 'Қорғас қ., Достық к-сі 33' },
    ],
  },
  {
    key: 'food-sichuan',
    category: 'restaurant',
    legalName: '霍尔果斯川味小馆餐饮有限公司',
    displayName: '川味小馆',
    addressText: '霍尔果斯市口岸大道 40 号',
    longitude: null,
    latitude: null,
    priceBand: 'budget',
    halal: false,
    parkingTags: ['street'],
    featureTags: ['spicy', 'quick_service'],
    translations: [
      { locale: 'zh-CN', displayName: '川味小馆', summary: '家常川菜，出餐快。', addressText: '霍尔果斯市口岸大道 40 号' },
      { locale: 'ru-RU', displayName: 'Сычуаньская закусочная', summary: 'Домашняя сычуаньская кухня, быстро.', addressText: 'г. Хоргос, пр. Порт 40' },
      { locale: 'kk-KZ', displayName: 'Сычуань асханасы', summary: 'Үй сычуань асы, тез дайындалады.', addressText: 'Қорғас қ., Порт даңғылы 40' },
    ],
  },
  {
    key: 'food-noodle',
    category: 'restaurant',
    legalName: '霍尔果斯老马牛肉面有限公司',
    displayName: '老马牛肉面',
    addressText: '霍尔果斯市兴业路 9 号',
    longitude: null,
    latitude: null,
    priceBand: 'budget',
    halal: true,
    parkingTags: ['street'],
    featureTags: ['halal_certified', 'quick_service'],
    translations: [
      { locale: 'zh-CN', displayName: '老马牛肉面', summary: '手工拉面与牛肉汤，清真。', addressText: '霍尔果斯市兴业路 9 号' },
      { locale: 'ru-RU', displayName: 'Лапша Лао Ма', summary: 'Лапша ручной работы и говяжий бульон, халяль.', addressText: 'г. Хоргос, ул. Синъе 9' },
      { locale: 'kk-KZ', displayName: 'Лау Ма сиыр кеспесі', summary: 'Қолдан жасалған кеспе мен сиыр сорпасы, халал.', addressText: 'Қорғас қ., Синъе к-сі 9' },
    ],
  },

  // —— 休闲 6 家（含既有「驿站休闲中心」）——
  {
    key: 'demo-leisure',
    category: 'leisure',
    legalName: '霍尔果斯驿站休闲中心有限公司',
    displayName: '驿站休闲中心',
    addressText: '霍尔果斯市口岸大道 88 号',
    longitude: null,
    latitude: null,
    priceBand: 'premium',
    halal: false,
    parkingTags: ['free'],
    featureTags: ['sauna', 'bathhouse'],
    translations: [
      { locale: 'zh-CN', displayName: '驿站休闲中心', summary: '洗浴与休息区，24 小时营业。', addressText: '霍尔果斯市口岸大道 88 号' },
      { locale: 'ru-RU', displayName: 'Центр отдыха Станция', summary: 'Сауна и зона отдыха, круглосуточно.', addressText: 'г. Хоргос, пр. Порт 88' },
      { locale: 'kk-KZ', displayName: 'Бекет демалыс орталығы', summary: 'Сауна және демалыс аймағы, тәулік бойы.', addressText: 'Қорғас қ., Порт даңғылы 88' },
    ],
  },
  {
    key: 'leisure-tianshan',
    category: 'leisure',
    legalName: '霍尔果斯天山洗浴有限公司',
    displayName: '天山洗浴中心',
    addressText: '霍尔果斯市团结路 50 号',
    longitude: null,
    latitude: null,
    priceBand: 'mid',
    halal: false,
    parkingTags: ['free'],
    featureTags: ['bathhouse', 'massage'],
    translations: [
      { locale: 'zh-CN', displayName: '天山洗浴中心', summary: '洗浴与按摩，家庭友好。', addressText: '霍尔果斯市团结路 50 号' },
      { locale: 'ru-RU', displayName: 'Баня Тяньшань', summary: 'Баня и массаж, подходит для семьи.', addressText: 'г. Хоргос, ул. Туаньцзе 50' },
      { locale: 'kk-KZ', displayName: 'Тяньшань моншасы', summary: 'Монша және массаж, отбасыға ыңғайлы.', addressText: 'Қорғас қ., Тұтастық к-сі 50' },
    ],
  },
  {
    key: 'leisure-massage',
    category: 'leisure',
    legalName: '霍尔果斯丝路按摩养生有限公司',
    displayName: '丝路按摩养生馆',
    addressText: '霍尔果斯市友谊路 60 号',
    longitude: null,
    latitude: null,
    priceBand: 'mid',
    halal: false,
    parkingTags: ['street'],
    featureTags: ['massage', 'kazakh_speaking'],
    translations: [
      { locale: 'zh-CN', displayName: '丝路按摩养生馆', summary: '中式推拿与足疗。', addressText: '霍尔果斯市友谊路 60 号' },
      { locale: 'ru-RU', displayName: 'Массаж Шёлковый путь', summary: 'Китайский массаж и педикюр.', addressText: 'г. Хоргос, ул. Дружбы 60' },
      { locale: 'kk-KZ', displayName: 'Жібек жолы массаж салоны', summary: 'Қытай массажы және аяқ күтімі.', addressText: 'Қорғас қ., Достық к-сі 60' },
    ],
  },
  {
    key: 'leisure-billiards',
    category: 'leisure',
    legalName: '霍尔果斯口岸台球俱乐部有限公司',
    displayName: '口岸台球俱乐部',
    addressText: '霍尔果斯市兴业路 22 号',
    longitude: null,
    latitude: null,
    priceBand: 'budget',
    halal: false,
    parkingTags: ['free'],
    featureTags: ['billiards'],
    translations: [
      { locale: 'zh-CN', displayName: '口岸台球俱乐部', summary: '斯诺克与中式八球，营业至凌晨。', addressText: '霍尔果斯市兴业路 22 号' },
      { locale: 'ru-RU', displayName: 'Бильярдный клуб Порт', summary: 'Снукер и китайский пул, до утра.', addressText: 'г. Хоргос, ул. Синъе 22' },
      { locale: 'kk-KZ', displayName: 'Порт бильярд клубы', summary: 'Снукер және қытай бильярды, таңға дейін.', addressText: 'Қорғас қ., Синъе к-сі 22' },
    ],
  },
  {
    key: 'leisure-sauna',
    category: 'leisure',
    legalName: '霍尔果斯哈萨克汗蒸馆有限公司',
    displayName: '哈萨克汗蒸馆',
    addressText: '霍尔果斯市滨河路 7 号',
    longitude: null,
    latitude: null,
    priceBand: 'premium',
    halal: true,
    parkingTags: ['large_truck', 'free'],
    featureTags: ['sauna', 'kazakh_speaking'],
    translations: [
      { locale: 'zh-CN', displayName: '哈萨克汗蒸馆', summary: '传统汗蒸与休息区，可停大车。', addressText: '霍尔果斯市滨河路 7 号' },
      { locale: 'ru-RU', displayName: 'Казахская сауна', summary: 'Традиционная сауна и зона отдыха, стоянка для фур.', addressText: 'г. Хоргос, ул. Биньхэ 7' },
      { locale: 'kk-KZ', displayName: 'Қазақ саунасы', summary: 'Дәстүрлі сауна және демалыс, жүк көлігіне тұрақ.', addressText: 'Қорғас қ., Биньхэ к-сі 7' },
    ],
  },
  {
    key: 'leisure-foot',
    category: 'leisure',
    legalName: '霍尔果斯边境足疗有限公司',
    displayName: '边境足疗',
    addressText: '霍尔果斯市边境路 44 号',
    longitude: null,
    latitude: null,
    priceBand: 'budget',
    halal: false,
    parkingTags: ['street'],
    featureTags: ['foot_massage', 'russian_speaking'],
    translations: [
      { locale: 'zh-CN', displayName: '边境足疗', summary: '足疗与肩颈放松，价格实惠。', addressText: '霍尔果斯市边境路 44 号' },
      { locale: 'ru-RU', displayName: 'Массаж стоп Бяньцзин', summary: 'Массаж стоп и шеи, недорого.', addressText: 'г. Хоргос, ул. Бяньцзин 44' },
      { locale: 'kk-KZ', displayName: 'Бяньцзин аяқ массажы', summary: 'Аяқ және мойын массажы, қымбат емес.', addressText: 'Қорғас қ., Бяньцзин к-сі 44' },
    ],
  },
  // 高德 POI 演示样本：2026-10-15 通过高德 Web 服务 POI 搜索/ID 详情查询；API 返回的 location 为 GCJ-02 (longitude, latitude)。
  // 这些是位置演示而非合作商户；房型/库存/服务资料仅为本地测试内容，生产种子禁止执行。
  {
    key: 'amap-yijiang-hotel-demo',
    sourcePoiId: 'B0KDBAYJ40',
    category: 'hotel',
    legalName: '[演示样本] AMap POI B0KDBAYJ40',
    displayName: '霍尔果斯伊疆大酒店（演示定位）',
    addressText: '霍尔果斯口岸建设路 6 号',
    longitude: 80.419622,
    latitude: 44.209402,
    priceBand: 'mid',
    halal: false,
    parkingTags: [],
    featureTags: [],
    translations: [
      { locale: 'zh-CN', displayName: '霍尔果斯伊疆大酒店（演示定位）', summary: '高德地图 POI 坐标演示；房型、价格、房态及合作关系均未由酒店确认。', addressText: '霍尔果斯口岸建设路 6 号' },
      { locale: 'ru-RU', displayName: 'Отель «Ицзян» в Хоргосе (демо-локация)', summary: 'Демонстрационная точка AMap; номера, цены, наличие и сотрудничество отелем не подтверждены.', addressText: 'Хоргос, дорога Цзяньшэ, 6' },
      { locale: 'kk-KZ', displayName: 'Қорғастағы «Ицзян» қонақ үйі (демо-орын)', summary: 'AMap POI орнының демонстрациясы; бөлмелер, бағалар, қолжетімділік және серіктестік расталмаған.', addressText: 'Қорғас, Цзяньшэ жолы, 6' },
    ],
    roomTypes: [
      {
        code: 'AMAP-DEMO-TWIN',
        nameZh: '演示双床房',
        names: { 'zh-CN': '演示双床房', 'ru-RU': 'Демо-номер с двумя кроватями', 'kk-KZ': 'Екі төсекті демо-бөлме' },
        capacity: 2,
        bedType: 'twin',
        basePriceFen: 22800,
        depositFen: 10000,
      },
    ],
  },
  {
    key: 'amap-grand-hotel-demo',
    sourcePoiId: 'B0FFL16T4M',
    category: 'hotel',
    legalName: '[演示样本] AMap POI B0FFL16T4M',
    displayName: '霍尔果斯大酒店（国门店·演示定位）',
    addressText: '丁香湾酒店栋 3-7 层',
    longitude: 80.413375,
    latitude: 44.205725,
    priceBand: 'mid',
    halal: false,
    parkingTags: [],
    featureTags: [],
    translations: [
      { locale: 'zh-CN', displayName: '霍尔果斯大酒店（国门店·演示定位）', summary: '高德地图 POI 坐标演示；房型、价格、房态及合作关系均未由酒店确认。', addressText: '丁香湾酒店栋 3-7 层' },
      { locale: 'ru-RU', displayName: 'Гранд-отель Хоргос (у КПП, демо-локация)', summary: 'Демонстрационная точка AMap; номера, цены, наличие и сотрудничество отелем не подтверждены.', addressText: 'Здание отеля Динсянвань, этажи 3–7' },
      { locale: 'kk-KZ', displayName: 'Қорғас үлкен қонақ үйі (демо-орын)', summary: 'AMap POI орнының демонстрациясы; бөлмелер, бағалар, қолжетімділік және серіктестік расталмаған.', addressText: 'Динсянвань қонақ үйі ғимараты, 3–7-қабат' },
    ],
    roomTypes: [
      {
        code: 'AMAP-DEMO-DOUBLE',
        nameZh: '演示大床房',
        names: { 'zh-CN': '演示大床房', 'ru-RU': 'Демо-номер с большой кроватью', 'kk-KZ': 'Үлкен төсекті демо-бөлме' },
        capacity: 2,
        bedType: 'king',
        basePriceFen: 25800,
        depositFen: 10000,
      },
    ],
  },
  {
    key: 'amap-heizouma-restaurant-demo',
    sourcePoiId: 'B0JB2SZ5LC',
    category: 'restaurant',
    legalName: '[演示样本] AMap POI B0JB2SZ5LC',
    displayName: '霍尔果斯黑走马疆味餐厅（演示定位）',
    addressText: '友谊路 14-111 门面房',
    longitude: 80.412596,
    latitude: 44.202019,
    priceBand: 'mid',
    halal: false,
    parkingTags: [],
    featureTags: [],
    translations: [
      { locale: 'zh-CN', displayName: '霍尔果斯黑走马疆味餐厅（演示定位）', summary: '高德地图 POI 坐标演示；菜单、营业信息、价格及合作关系均未核实。', addressText: '友谊路 14-111 门面房' },
      { locale: 'ru-RU', displayName: 'Ресторан «Хэй Цзоума» в Хоргосе (демо-локация)', summary: 'Демонстрационная точка AMap; меню, часы работы, цены и сотрудничество не проверены.', addressText: 'Улица Юи, помещение 14-111' },
      { locale: 'kk-KZ', displayName: 'Қорғастағы «Хэй Цзоума» мейрамханасы (демо-орын)', summary: 'AMap POI орнының демонстрациясы; мәзір, жұмыс уақыты, бағалар және серіктестік расталмаған.', addressText: 'Юи көшесі, 14-111-жай' },
    ],
  },
  {
    key: 'amap-xiantao-restaurant-demo',
    sourcePoiId: 'B0FFFFPB0R',
    category: 'restaurant',
    legalName: '[演示样本] AMap POI B0FFFFPB0R',
    displayName: '新仙桃餐厅（演示定位）',
    addressText: '友谊西路 5 号仙桃国际酒店旁',
    longitude: 80.416002,
    latitude: 44.203463,
    priceBand: 'budget',
    halal: false,
    parkingTags: [],
    featureTags: [],
    translations: [
      { locale: 'zh-CN', displayName: '新仙桃餐厅（演示定位）', summary: '高德地图 POI 坐标演示；菜单、营业信息、价格及合作关系均未核实。', addressText: '友谊西路 5 号仙桃国际酒店旁' },
      { locale: 'ru-RU', displayName: 'Ресторан «Синь Сяньтао» (демо-локация)', summary: 'Демонстрационная точка AMap; меню, часы работы, цены и сотрудничество не проверены.', addressText: 'Западная улица Юи, 5, рядом с отелем «Сяньтао»' },
      { locale: 'kk-KZ', displayName: '«Синь Сяньтао» мейрамханасы (демо-орын)', summary: 'AMap POI орнының демонстрациясы; мәзір, жұмыс уақыты, бағалар және серіктестік расталмаған.', addressText: 'Юи Батыс көшесі, 5, Сяньтао халықаралық қонақ үйінің жанында' },
    ],
  },
  {
    key: 'amap-shenghai-foot-demo',
    sourcePoiId: 'B0JG9PZCCC',
    category: 'leisure',
    legalName: '[演示样本] AMap POI B0JG9PZCCC',
    displayName: '圣海足道（丁香湾店·演示定位）',
    addressText: '滨河北路丁香湾商业 3 层',
    longitude: 80.413551,
    latitude: 44.204966,
    priceBand: 'mid',
    halal: false,
    parkingTags: [],
    featureTags: ['foot_massage'],
    translations: [
      { locale: 'zh-CN', displayName: '圣海足道（丁香湾店·演示定位）', summary: '高德地图 POI 坐标演示；服务、营业信息、价格及合作关系均未核实。', addressText: '滨河北路丁香湾商业 3 层' },
      { locale: 'ru-RU', displayName: 'Массажный салон «Шэнхай» (Динсянвань, демо-локация)', summary: 'Демонстрационная точка AMap; услуги, часы работы, цены и сотрудничество не проверены.', addressText: 'Коммерческий этаж 3, Биньхэ-Бэйлу, Динсянвань' },
      { locale: 'kk-KZ', displayName: '«Шэнхай» массаж салоны (Динсянвань, демо-орын)', summary: 'AMap POI орнының демонстрациясы; қызметтер, жұмыс уақыты, бағалар және серіктестік расталмаған.', addressText: 'Биньхэ Бэй жолы, Динсянвань коммерциялық ғимараты, 3-қабат' },
    ],
  },
  {
    key: 'amap-geek-billiards-demo',
    sourcePoiId: 'B0MDSXJDMO',
    category: 'leisure',
    legalName: '[演示样本] AMap POI B0MDSXJDMO',
    displayName: 'GEEK 桌球（演示定位）',
    addressText: '滨河路二巷与亚欧路交叉口西南 60 米',
    longitude: 80.417003,
    latitude: 44.205713,
    priceBand: 'budget',
    halal: false,
    parkingTags: [],
    featureTags: ['billiards'],
    translations: [
      { locale: 'zh-CN', displayName: 'GEEK 桌球（演示定位）', summary: '高德地图 POI 坐标演示；服务、营业信息、价格及合作关系均未核实。', addressText: '滨河路二巷与亚欧路交叉口西南 60 米' },
      { locale: 'ru-RU', displayName: 'Бильярдный клуб GEEK (демо-локация)', summary: 'Демонстрационная точка AMap; услуги, часы работы, цены и сотрудничество не проверены.', addressText: 'В 60 м к юго-западу от перекрёстка переулка Биньхэ 2 и дороги Ячжоу' },
      { locale: 'kk-KZ', displayName: 'GEEK бильярд клубы (демо-орын)', summary: 'AMap POI орнының демонстрациясы; қызметтер, жұмыс уақыты, бағалар және серіктестік расталмаған.', addressText: 'Биньхэ 2-аллеясы мен Ячжоу жолы қиылысынан оңтүстік-батысқа қарай 60 м' },
    ],
  },
];

/** Asia/Shanghai 当日 ISO 日期（与业务日期口径一致）。 */
function kttTodayIso(): string {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function addDaysIso(iso: string, days: number): string {
  const base = new Date(iso + 'T00:00:00Z');
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
}

/** 稳定字符串哈希（决定房态的确定性波动，保证重复执行结果一致）。 */
function stableHash(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) % 1000003;
  }
  return hash;
}

/** 单个房型某天的房态：周末溢价、可订量确定性波动（≥2）。 */
function inventoryForDay(input: { code: string; basePriceFen: number; date: string; dayIndex: number }) {
  const weekday = new Date(input.date + 'T00:00:00Z').getUTCDay();
  const busy = weekday === 5 || weekday === 6;
  const priceFen = busy ? Math.round(input.basePriceFen * 1.2) : input.basePriceFen;
  const wobble = (stableHash(input.code) + input.dayIndex * 7) % 5;
  const totalRooms = 10;
  const availableRooms = Math.max(2, totalRooms - wobble - (busy ? 2 : 0));
  return { priceFen, totalRooms, availableRooms };
}

export async function runSeed(pool: pg.Pool): Promise<void> {
  // 生产环境硬拒绝：不得创建任何演示账号/默认口令（ARCH_SPEC §6.4 / 审查 P1-10）。
  if (seedEnvironment() === 'production') {
    throw new Error('[db:seed] 拒绝执行：KTT_ENV=production 环境禁止写入演示种子');
  }
  const demoPassword = resolveDemoPassword();
  const demoTotpSecret = process.env.KTT_SEED_TOTP_SECRET ?? generateTotpSecret();
  const totpProvisionedUsernames: string[] = [];
  // 注意：createKysely 复用调用方的 pool，此处不得 destroy（连接池由调用方关闭）。
  const db = createKysely(pool);
  {
    for (const category of CATEGORIES) {
      await db
        .insertInto('product_categories')
        .values({ code: category.code, name_zh: category.name_zh })
        .onConflict((oc) => oc.column('code').doNothing())
        .execute();
    }

    const merchantIds: Record<string, string> = {};
    let roomTypeCount = 0;
    let inventoryRowCount = 0;
    const todayIso = kttTodayIso();

    for (const merchant of MERCHANTS) {
      const existing = await db
        .selectFrom('merchants')
        .select(['id'])
        .where('legal_name', '=', merchant.legalName)
        .executeTakeFirst();
      let merchantId = existing?.id;
      if (existing) {
        // MERCHANTS owns development fixtures only. Synchronize coordinates so legacy synthetic
        // (unverified) locations are cleared while the source-verified AMap demo POIs stay mappable.
        await db
          .updateTable('merchants')
          .set({ longitude: merchant.longitude, latitude: merchant.latitude })
          .where('id', '=', existing.id)
          .execute();
      }
      if (!merchantId) {
        const inserted = await db
          .insertInto('merchants')
          .values({
            category: merchant.category,
            legal_name: merchant.legalName,
            display_name: merchant.displayName,
            address_text: merchant.addressText,
            longitude: merchant.longitude,
            latitude: merchant.latitude,
            price_band: merchant.priceBand,
            halal: merchant.halal,
            parking_tags: merchant.parkingTags,
            feature_tags: merchant.featureTags,
            supports_kazakh: merchant.translations.some((entry) => entry.locale === 'kk-KZ'),
            supports_russian: merchant.translations.some((entry) => entry.locale === 'ru-RU'),
            verification_status: 'active',
            status: 'active',
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        merchantId = inserted.id;
      }
      for (const translation of merchant.translations) {
        await db
          .insertInto('merchant_translations')
          .values({
            merchant_id: merchantId,
            locale: translation.locale,
            display_name: translation.displayName,
            summary: translation.summary,
            address_text: translation.addressText,
          })
          .onConflict((oc) => oc.columns(['merchant_id', 'locale']).doNothing())
          .execute();
      }
      merchantIds[merchant.key] = merchantId;

      // 住宿：房型 + 未来 INVENTORY_DAYS 天房态（幂等）。
      for (const roomType of merchant.roomTypes ?? []) {
        const existingRoom = await db
          .selectFrom('hotel_room_types')
          .select(['id'])
          .where('merchant_id', '=', merchantId)
          .where('code', '=', roomType.code)
          .executeTakeFirst();
        let roomTypeId = existingRoom?.id;
        if (!roomTypeId) {
          const inserted = await db
            .insertInto('hotel_room_types')
            .values({
              merchant_id: merchantId,
              code: roomType.code,
              name_zh: roomType.nameZh,
              capacity: roomType.capacity,
              bed_type: roomType.bedType,
              base_price_fen: roomType.basePriceFen,
              deposit_fen: roomType.depositFen,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          roomTypeId = inserted.id;
        }
        roomTypeCount += 1;
        for (const locale of ['zh-CN', 'ru-RU', 'kk-KZ'] as const) {
          await db
            .insertInto('hotel_room_type_translations')
            .values({ room_type_id: roomTypeId, locale, name: roomType.names[locale] })
            .onConflict((oc) => oc.columns(['room_type_id', 'locale']).doNothing())
            .execute();
        }

        for (let offset = 0; offset < INVENTORY_DAYS; offset += 1) {
          const date = addDaysIso(todayIso, offset);
          const plan = inventoryForDay({
            code: roomType.code,
            basePriceFen: roomType.basePriceFen,
            date,
            dayIndex: offset,
          });
          await db
            .insertInto('hotel_room_inventory')
            .values({
              room_type_id: roomTypeId,
              inventory_date: date,
              total_rooms: plan.totalRooms,
              available_rooms: plan.availableRooms,
              held_rooms: 0,
              price_fen: plan.priceFen,
            })
            .onConflict((oc) => oc.columns(['room_type_id', 'inventory_date']).doNothing())
            .execute();
          inventoryRowCount += 1;
        }
      }
    }

    // 测试账号（本地开发密码，禁止用于生产）
    const staffUsers = new KyselyStaffUserRepository(db);
    const accounts = [
      { username: 'admin', role: 'super_admin' as const, displayName: '平台超级管理员', merchantId: null },
      { username: 'operator', role: 'operator' as const, displayName: '运营专员', merchantId: null },
      {
        username: 'hotel-demo-admin',
        role: 'merchant_admin' as const,
        displayName: '示范宾馆管理员',
        merchantId: merchantIds['demo-hotel'] ?? null,
      },
      {
        username: 'hotel-demo-staff',
        role: 'merchant_staff' as const,
        displayName: '示范宾馆前台',
        merchantId: merchantIds['demo-hotel'] ?? null,
      },
    ];
    for (const account of accounts) {
      const existing = await staffUsers.findByUsername(account.username);
      if (existing) {
        // 2026-10-12：TOTP 改为可选，不再为演示超管自动绑定（历史已绑定的密钥不会被此改动清除）。
        continue;
      }
      await staffUsers.create({
        username: account.username,
        passwordHash: hashPassword(demoPassword),
        role: account.role,
        displayName: account.displayName,
        merchantId: account.merchantId,
        totpSecretCiphertext: null,
      });
    }

    const hotelCount = MERCHANTS.filter((entry) => entry.category === 'hotel').length;
    const restaurantCount = MERCHANTS.filter((entry) => entry.category === 'restaurant').length;
    const leisureCount = MERCHANTS.filter((entry) => entry.category === 'leisure').length;
    console.log(
      '[db:seed] 分类 ' +
        CATEGORIES.length +
        ' 个，住宿 ' +
        hotelCount +
        ' 家 / 房型 ' +
        roomTypeCount +
        ' 个 / 房态 ' +
        inventoryRowCount +
        ' 行（' +
        INVENTORY_DAYS +
        ' 天 × 房型），餐饮 ' +
        restaurantCount +
        ' 家，休闲 ' +
        leisureCount +
        ' 家，测试账号 ' +
        accounts.length +
        ' 个',
    );
    if (totpProvisionedUsernames.length > 0) {
      console.log(
        '[db:seed] 已为演示超管启用 TOTP（' +
          totpProvisionedUsernames.join(', ') +
          '）：secret=' +
          demoTotpSecret +
          '，当前验证码=' +
          totpCode(demoTotpSecret, new Date()) +
          '（KTT_ENV=local 演示专用；可用 pnpm --filter @ktt/db totp:code 获取当前验证码）',
      );
    }
  }
}
