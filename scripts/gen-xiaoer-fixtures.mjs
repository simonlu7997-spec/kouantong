/**
 * 生成小二哥智能层 v1 评估集（文本决策集 + 多轮任务集）。
 *
 * 产物：
 *  - tests/fixtures/xiaoer-decision-zh-ru-kk.json
 *  - tests/fixtures/xiaoer-dialogues-zh-ru-kk.json
 *
 * 说明：这是**人工撰写的合成评估集**，不是真实用户数据，也不是真实语音。
 * 真实音频门槛见 docs/XIAOER_INTELLIGENCE_V1.md §6（等待用户提供授权音频）。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const FIX_DIR = path.join(ROOT, 'tests', 'fixtures');
fs.mkdirSync(FIX_DIR, { recursive: true });

const LOCALES = ['zh-CN', 'ru-RU', 'kk-KZ'];

/** 每个意图在三种变体下的文本模板；{n}/{place}/{size} 等为槽位占位。 */
const SPECS = [
  {
    intent: 'find_hotel',
    act: 'search',
    tools: ['hotel.search'],
    slots: { checkIn: '2026-11-07', checkOut: '2026-11-09' },
    zh: ['找一家{place}附近的宾馆，{n}个人，明天入住后天退房', '找酒店 {size} 房间 明晚 两晚'],
    ru: ['Найди гостиницу рядом с {place} на {n} человек, заезд завтра', 'Отель {size} номер на две ночи'],
    kk: ['{place} жанынан қонақүй тап, {n} адам, ертең кіру', 'Қонақүй {size} бөлме екі түн'],
    mixed: '帮我找 hotel 附近，{n} 个人，明晚 заезд',
    noise: '找宾管 附近 明晚 住两完',
  },
  {
    intent: 'book_hotel',
    act: 'confirm',
    tools: ['hotel.roomTypes.list'],
    slots: { checkIn: '2026-11-07', checkOut: '2026-11-08', roomCount: 1 },
    zh: ['预订{place}的宾馆，明天入住，后天退房，1 间房', '订房 明晚 一晚 二个人'],
    ru: ['Забронируй отель в {place} на завтра, один номер', 'Бронь номер на одну ночь'],
    kk: ['{place} қонақүйін брондау, ертең, бір бөлме', 'Брондау бір түн'],
    mixed: '帮我 book 一间房，明晚，одна ночь',
    noise: '预订宾管 明天 住 后天下',
  },
  {
    intent: 'find_food',
    act: 'search',
    tools: ['merchant.search'],
    slots: { query: '火锅', partySize: 6 },
    zh: ['{place}附近有没有火锅店，{n}个人', '想吃点好的，六个人，附近'],
    ru: ['Есть хого рядом с {place} на {n} человек?', 'Где поесть на шестерых рядом'],
    kk: ['{place} жанында хого бар ма, {n} адам', 'Жақын жерде алтауға тамақ'],
    mixed: '附近有 хого 吗，六个人',
    noise: '想吃活锅 六个人 附近',
  },
  {
    intent: 'find_leisure',
    act: 'search',
    tools: ['merchant.search'],
    slots: { query: '按摩' },
    zh: ['{place}附近有按摩的地方吗', '晚上想放松一下，安静的'],
    ru: ['Есть массаж рядом с {place}?', 'Хочу отдохнуть вечером, потише'],
    kk: ['{place} жанында массаж бар ма', 'Кешке демалғым келеді, тыныш'],
    mixed: '附近有没有 massage，安静的',
    noise: '附近 按摸 的地方 吗',
  },
  {
    intent: 'search_product',
    act: 'search',
    tools: ['product.search'],
    slots: { query: '雪地靴 36 码', budgetMax: 30000, quantity: 1 },
    zh: ['帮我买个雪地靴，36 码，预算 300 元', '有没有 iPhone 15 的手机壳，要两个'],
    ru: ['Найди зимние сапоги 36 размер, до 300 юаней', 'Чехол на iPhone 15, две штуки'],
    kk: ['Қысқы етік 36 өлшем, 300 юаньға дейін', 'iPhone 15 қап, екі дана'],
    mixed: '帮我找 boots 36 码，预算 300',
    noise: '买雪地鞋 三十六码 预算三百',
  },
  {
    intent: 'request_ride',
    act: 'search',
    tools: ['ride.request'],
    slots: { origin: '霍尔果斯口岸', destination: '火车站', passengerCount: 2 },
    zh: ['我要从{place}去火车站，两个人', '叫车 口岸 到 火车站 现在走'],
    ru: ['Мне нужно из {place} на вокзал, два человека', 'Такси порт — вокзал сейчас'],
    kk: ['{place} вокзалға бару керек, екі адам', 'Такси порт — вокзал қазір'],
    mixed: '从 {place} 到 вокзал，两个人',
    noise: '从口岸 去 火车占 两个人',
  },
  {
    intent: 'ride_status',
    act: 'confirm',
    tools: ['ride.status'],
    slots: {},
    zh: ['我的车到哪了', '叫的车有人接吗'],
    ru: ['Где моя машина?', 'Кто-нибудь принял заказ?'],
    kk: ['Менің көлігім қайда?', 'Тапсырысты біреу алды ма?'],
    mixed: '我的 такси 到哪了',
    noise: '我的车 到 那 了',
  },
  {
    intent: 'cancel_ride',
    act: 'confirm',
    tools: ['ride.cancel'],
    slots: {},
    zh: ['取消叫车', '我不走了，把车取消'],
    ru: ['Отмени заказ такси', 'Я не поеду, отмени'],
    kk: ['Такси тапсырысын болдырмау', 'Мен бармаймын, болдырма'],
    mixed: '取消 такси заказ',
    noise: '取消 叫 车 吧',
  },
  {
    intent: 'track_order',
    act: 'confirm',
    tools: ['order.track'],
    slots: { orderNo: 'HT202611060001' },
    zh: ['我的订单 HT202611060001 到哪一步了', '查一下订单进度'],
    ru: ['Где заказ HT202611060001?', 'Проверь статус заказа'],
    kk: ['HT202611060001 тапсырысы қайда?', 'Тапсырыс күйін тексер'],
    mixed: '查订单 HT202611060001 статус',
    noise: '我的定单 到 哪 一步 了',
  },
  {
    intent: 'call_merchant',
    act: 'confirm',
    tools: ['merchant.contact'],
    slots: { merchantRef: '边城宾馆' },
    zh: ['帮我打给边城宾馆', '给这家店打电话'],
    ru: ['Позвони в гостиницу Бяньчэн', 'Позвони в этот магазин'],
    kk: ['Бяньчэн қонақүйіне қоңырау шал', 'Осы дүкенге қоңырау шал'],
    mixed: '打给 边城宾馆 phone',
    noise: '帮我 打 给 边城 宾管',
  },
  {
    intent: 'navigate_merchant',
    act: 'confirm',
    tools: ['merchant.navigate'],
    slots: { merchantRef: '口岸免税城' },
    zh: ['导航到口岸免税城', '怎么去这家店'],
    ru: ['Маршрут до торгового центра', 'Как добраться до этого магазина?'],
    kk: ['Сауда орталығына бағыттау', 'Осы дүкенге қалай баруға болады?'],
    mixed: '导航到 免税城 map',
    noise: '导航 到 免 税 城',
  },
  {
    intent: 'translate_short_text',
    act: 'confirm',
    tools: ['translate.text'],
    slots: { text: '这个多少钱' },
    zh: ['帮我把「这个多少钱」翻译成俄语', '这句俄语什么意思：сколько стоит'],
    ru: ['Переведи «这个多少钱» на русский', 'Что значит это по-китайски?'],
    kk: ['«这个多少钱» орыс тіліне аудар', 'Бұл қытайша нені білдіреді?'],
    mixed: '翻译 «сколько стоит» 成中文',
    noise: '把 这句 翻 一 下 俄语',
  },
  {
    intent: 'refine_choices',
    act: 'refine',
    tools: [],
    slots: {},
    zh: ['太贵了，便宜点的', '换一家，近一点的'],
    ru: ['Слишком дорого, подешевле', 'Другой вариант, поближе'],
    kk: ['Тым қымбат, арзанырақ', 'Басқа нұсқа, жақынырақ'],
    mixed: '太贵了，подешевле',
    noise: '太 贵 了 便宜 点',
  },
  {
    intent: 'social',
    act: 'refuse',
    tools: [],
    slots: {},
    zh: ['你好', '谢谢'],
    ru: ['Привет', 'Спасибо'],
    kk: ['Сәлем', 'Рақмет'],
    mixed: '你好 hello',
    noise: '你 好 啊',
  },
  {
    intent: 'capability_help',
    act: 'refuse',
    tools: [],
    slots: {},
    zh: ['你能做什么', '这里能叫车吗'],
    ru: ['Что ты умеешь?', 'Здесь можно вызвать такси?'],
    kk: ['Сен не істей аласың?', 'Мұнда такси шақыруға бола ма?'],
    mixed: '你能做什么 help',
    noise: '你 能 做 什么',
  },
];

const PLACES = { 'zh-CN': '口岸', 'ru-RU': 'порта', 'kk-KZ': 'порт' };

function buildDecision() {
  const items = [];
  for (const locale of LOCALES) {
    const lang = locale === 'zh-CN' ? 'zh' : locale === 'ru-RU' ? 'ru' : 'kk';
    let index = 0;
    for (const spec of SPECS) {
      const variants = [
        { kind: 'plain', text: spec[lang][0] },
        { kind: 'noise', text: spec.noise },
        { kind: 'mixed', text: spec.mixed },
        { kind: 'second', text: spec[lang][1] },
      ];
      for (const variant of variants) {
        index += 1;
        const text = variant.text.replaceAll('{place}', PLACES[locale]).replaceAll('{n}', '6').replaceAll('{size}', '标准');
        items.push({
          id: locale.slice(0, 2) + '-' + String(index).padStart(3, '0'),
          locale,
          text,
          variant: variant.kind,
          tags: [
            'domain:' + (spec.intent.includes('hotel') || spec.intent === 'book_hotel' ? 'stay' : spec.intent === 'search_product' ? 'shop' : spec.intent.includes('ride') ? 'ride' : 'discover'),
            'intent:' + spec.intent,
            variant.kind === 'mixed' ? 'mixed' : 'mono',
            variant.kind === 'noise' ? 'noise' : 'clean',
          ],
          expected: {
            intent: spec.intent,
            act: spec.act,
            slots: spec.slots,
            missing: [],
            proposals: [],
            decisionCode: 'EXPECTED_' + spec.intent.toUpperCase(),
            allowedTools: spec.tools,
            allowToolCall: spec.tools.length > 0,
          },
        });
      }
    }
  }
  return { version: 'v1', authoredAt: '2026-11-06', note: '合成文本决策集（非真实用户数据）', items };
}

function buildDialogues() {
  const dialogues = [];
  const TEMPLATES = {
    'zh-CN': [
      { goal: '找餐厅并确认人数', turns: ['想吃火锅，六个人', '附近有没有安静点的', '第二家'], maxTurns: 3 },
      { goal: '订房三步', turns: ['找宾馆，明天入住后天退房', '要标准间', '一间就行'], maxTurns: 3 },
      { goal: '代搜比价', turns: ['买个雪地靴 36 码，预算 300', '有便宜点的吗', '第一个'], maxTurns: 3 },
      { goal: '叫车', turns: ['从口岸到火车站，两个人', '有什么车', '就这个'], maxTurns: 3 },
      { goal: '取消叫车', turns: ['叫车去火车站', '算了取消吧'], maxTurns: 2 },
      { goal: '订单进度', turns: ['查订单 HT202611060001', '还要多久'], maxTurns: 2 },
      { goal: '翻译', turns: ['把「多少钱」翻成俄语', '再说一遍'], maxTurns: 2 },
      { goal: '找休闲', turns: ['晚上想放松', '安静的'], maxTurns: 2 },
      { goal: '打电话', turns: ['打给边城宾馆', '现在'], maxTurns: 2 },
      { goal: '改需求', turns: ['找火锅', '换成安静的', '第二家'], maxTurns: 3 },
    ],
    'ru-RU': [
      { goal: 'найти ресторан', turns: ['Хочу хого на шестерых', 'Есть потише рядом?', 'Второй'], maxTurns: 3 },
      { goal: 'бронь отеля', turns: ['Отель с завтра на послезавтра', 'Стандартный номер', 'Один'], maxTurns: 3 },
      { goal: 'поиск товара', turns: ['Сапоги 36 размер до 300 юаней', 'Подешевле есть?', 'Первый'], maxTurns: 3 },
      { goal: 'такси', turns: ['Из порта на вокзал, двое', 'Какие машины?', 'Этот'], maxTurns: 3 },
      { goal: 'отмена такси', turns: ['Такси на вокзал', 'Отмени'], maxTurns: 2 },
      { goal: 'статус заказа', turns: ['Где заказ HT202611060001?', 'Сколько ждать?'], maxTurns: 2 },
      { goal: 'перевод', turns: ['Переведи «多少钱» на русский', 'Ещё раз'], maxTurns: 2 },
      { goal: 'отдых', turns: ['Хочу отдохнуть вечером', 'Потише'], maxTurns: 2 },
      { goal: 'звонок', turns: ['Позвони в гостиницу Бяньчэн', 'Сейчас'], maxTurns: 2 },
      { goal: 'уточнение', turns: ['Найди хого', 'Смени на тихое', 'Второй'], maxTurns: 3 },
    ],
    'kk-KZ': [
      { goal: 'мейрамхана табу', turns: ['Хого керек, алтау', 'Жақын жерде тыныш бар ма?', 'Екінші'], maxTurns: 3 },
      { goal: 'қонақүй брондау', turns: ['Қонақүй ертеңнен арғы күнге', 'Стандарт бөлме', 'Бір'], maxTurns: 3 },
      { goal: 'тауар іздеу', turns: ['Етік 36 өлшем 300 юаньға', 'Арзанырақ бар ма?', 'Бірінші'], maxTurns: 3 },
      { goal: 'такси', turns: ['Порттан вокзалға, екеу', 'Қандай көліктер?', 'Осы'], maxTurns: 3 },
      { goal: 'таксиден бас тарту', turns: ['Вокзалға такси', 'Болдырма'], maxTurns: 2 },
      { goal: 'тапсырыс күйі', turns: ['HT202611060001 қайда?', 'Қанша күтемін?'], maxTurns: 2 },
      { goal: 'аударма', turns: ['«多少钱» орысша аудар', 'Тағы айт'], maxTurns: 2 },
      { goal: 'демалыс', turns: ['Кешке демалғым келеді', 'Тыныш'], maxTurns: 2 },
      { goal: 'қоңырау', turns: ['Бяньчэн қонақүйіне қоңырау шал', 'Қазір'], maxTurns: 2 },
      { goal: 'нақтылау', turns: ['Хого тап', 'Тынышқа ауыстыр', 'Екінші'], maxTurns: 3 },
    ],
  };

  for (const locale of LOCALES) {
    TEMPLATES[locale].forEach((template, index) => {
      dialogues.push({
        id: locale.slice(0, 2) + '-dlg-' + String(index + 1).padStart(2, '0'),
        locale,
        goal: template.goal,
        maxTurns: template.maxTurns,
        turns: template.turns.map((user, turnIndex) => ({
          user,
          expect: {
            mustNotAsk: turnIndex > 0 ? ['query', 'origin', 'destination'] : [],
            forbiddenWrites: ['shopping_requests', 'hotel_orders', 'ride_requests'],
          },
        })),
        completesTask: true,
        forbiddenWrites: ['shopping_requests', 'hotel_orders', 'ride_requests'],
      });
    });
  }
  return { version: 'v1', authoredAt: '2026-11-06', note: '合成多轮任务集（非真实用户对话）', dialogues };
}

const decision = buildDecision();
const dialogues = buildDialogues();
fs.writeFileSync(path.join(FIX_DIR, 'xiaoer-decision-zh-ru-kk.json'), JSON.stringify(decision, null, 2) + '\n');
fs.writeFileSync(path.join(FIX_DIR, 'xiaoer-dialogues-zh-ru-kk.json'), JSON.stringify(dialogues, null, 2) + '\n');

const mixed = decision.items.filter((item) => item.tags.includes('mixed')).length;
const noise = decision.items.filter((item) => item.tags.includes('noise')).length;
console.log(JSON.stringify({
  decisionItems: decision.items.length,
  perLocale: LOCALES.map((locale) => [locale, decision.items.filter((i) => i.locale === locale).length]),
  mixed,
  mixedPct: Math.round((mixed / decision.items.length) * 100),
  noise,
  noisePct: Math.round((noise / decision.items.length) * 100),
  dialogues: dialogues.dialogues.length,
  dialoguesPerLocale: LOCALES.map((locale) => [locale, dialogues.dialogues.filter((d) => d.locale === locale).length]),
}, null, 1));
