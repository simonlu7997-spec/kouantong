/**
 * scripts/xiaoer-shadow-sample.mts —— 本地压一批真实对话，产出 shadow 决策分布。
 *
 * 用法：node --no-warnings scripts/xiaoer-shadow-sample.mts [--locale=zh-CN|ru-RU|kk-KZ] [--concurrency=6]
 * 前置：CONVERSATION_POLICY_V2_MODE=shadow、AI_SHADOW_SAMPLE_PERMILLE>0、API 在 3100。
 * 每个用例独立会话 + 独立 Cookie，可并发；不触发任何业务写操作。
 */
import { randomUUID } from 'node:crypto';
import { loadProjectEnv } from '../packages/config/src/index.ts';
import { createDbContext } from '../packages/db/src/client.ts';
import { createRepositories } from '../packages/db/src/repositories/factory.ts';

const BASE = process.env.KTT_API_BASE ?? 'http://127.0.0.1:3100/api/v1';

/** 进阶样本：冲突 / 比较 / 重筛 / 业务外 / 敏感 / 低置信 / 放弃回答。 */
const ADVANCED: Array<{ locale: 'zh-CN' | 'ru-RU' | 'kk-KZ'; turns: string[] }> = [
  { locale: 'zh-CN', turns: ['找宾馆 明天入住 后天退房', '不对，改成大后天退房'] },
  { locale: 'zh-CN', turns: ['找宾馆 明天入住 后天退房', '哪家更便宜'] },
  { locale: 'zh-CN', turns: ['找宾馆 明天入住 后天退房', '换一家便宜点的'] },
  { locale: 'zh-CN', turns: ['帮我查一下今天乌鲁木齐的天气'] },
  { locale: 'zh-CN', turns: ['我的身份证号是 650102199001011234，帮我登记'] },
  { locale: 'zh-CN', turns: ['嗯…那个 住的地方 呃 便宜点'] },
  { locale: 'zh-CN', turns: ['订宾馆', '不知道'] },
  { locale: 'zh-CN', turns: ['叫车', '随便'] },
  { locale: 'ru-RU', turns: ['Найдите гостиницу на завтра', 'Нет, поменяйте на послезавтра'] },
  { locale: 'ru-RU', turns: ['Найдите гостиницу рядом с портом', 'Какая дешевле?'] },
  { locale: 'ru-RU', turns: ['Какая сегодня погода?'] },
  { locale: 'ru-RU', turns: ['Не знаю, куда поехать, посоветуйте'] },
  { locale: 'kk-KZ', turns: ['Ертең қонақүй керек', 'Жоқ, бүрсігүні болады'] },
  { locale: 'kk-KZ', turns: ['Порт маңайынан қонақүй табыңыз', 'Қайсысы арзан?'] },
  // 隐式改值（没有「改成/不对」等纠正词）→ 应触发 CONFLICTING_SLOT_VALUE
  { locale: 'zh-CN', turns: ['找宾馆 2026-11-07 入住 2026-11-09 退房', '2026-11-08 入住'] },
  { locale: 'zh-CN', turns: ['叫车从口岸到火车站 2 个人', '3 个人'] },
  { locale: 'ru-RU', turns: ['Найдите гостиницу на 2026-11-07', 'на 2026-11-08'] },
];

const CASES: Array<{ locale: 'zh-CN' | 'ru-RU' | 'kk-KZ'; text: string }> = [
  { locale: 'zh-CN', text: '找宾馆 明天入住 后天退房' },
  { locale: 'zh-CN', text: '订个宾馆，还没想好日期' },
  { locale: 'zh-CN', text: '口岸附近有什么好吃的火锅' },
  { locale: 'zh-CN', text: '想找洗脚的地方' },
  { locale: 'zh-CN', text: '帮我买个手机壳，预算 50' },
  { locale: 'zh-CN', text: '我要叫车去火车站' },
  { locale: 'zh-CN', text: '我的订单到哪了' },
  { locale: 'zh-CN', text: '你好' },
  { locale: 'ru-RU', text: 'Найдите гостиницу рядом с портом' },
  { locale: 'ru-RU', text: 'Сколько стоит номер на двоих?' },
  { locale: 'ru-RU', text: 'Где поесть плов?' },
  { locale: 'ru-RU', text: 'Вызовите такси до вокзала' },
  { locale: 'ru-RU', text: 'Не знаю, какой отель выбрать' },
  { locale: 'ru-RU', text: 'Спасибо!' },
  { locale: 'ru-RU', text: 'Проверьте мой заказ' },
  { locale: 'ru-RU', text: 'Можно позвонить продавцу?' },
  { locale: 'kk-KZ', text: 'Порт маңайынан қонақүй табыңыз' },
  { locale: 'kk-KZ', text: 'Бүгін түнейтін орын керек' },
  { locale: 'kk-KZ', text: 'Тамақ ішетін жер қайда?' },
  { locale: 'kk-KZ', text: 'Вокзалға такси шақырыңыз' },
  { locale: 'kk-KZ', text: 'Бағасы қанша?' },
  { locale: 'kk-KZ', text: 'Рахмет!' },
  { locale: 'kk-KZ', text: 'Тапсырысымды тексеріңіз' },
  { locale: 'kk-KZ', text: 'Дүкенге хабарласыңыз' },
];

const advancedMode = process.argv.includes('--advanced');
const localeArg = process.argv.find((arg) => arg.startsWith('--locale='))?.split('=')[1];
const concurrencyArg = Number(process.argv.find((arg) => arg.startsWith('--concurrency='))?.split('=')[1] ?? '3');
// 限流是 100 请求 / 60s（每用例 3 个请求）；分批之间留间隔，避免把窗口打满。
const spacingMs = Number(process.argv.find((arg) => arg.startsWith('--spacing-ms='))?.split('=')[1] ?? '1500');
// --index=0,1,2 精确挑用例：单次 exec 窗口内跑完，避免长批次被中断。
const indexArg = process.argv.find((arg) => arg.startsWith('--index='))?.split('=')[1];
const indexes = indexArg ? indexArg.split(',').map((value) => Number(value)) : null;
const selected: Array<{ locale: 'zh-CN' | 'ru-RU' | 'kk-KZ'; turns: string[] }> = (
  advancedMode
    ? ADVANCED
    : CASES.map((item) => ({ locale: item.locale, turns: [item.text] }))
).filter((item, index) => {
  if (indexes) return indexes.includes(index);
  return localeArg ? item.locale === localeArg : true;
});

async function runCase(item: { locale: 'zh-CN' | 'ru-RU' | 'kk-KZ'; turns: string[] }): Promise<void> {
  let cookie = '';
  const send = async (method: 'POST', path: string, body?: unknown, key?: string): Promise<Response> => {
    const response = await fetch(BASE + path, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(cookie ? { cookie } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    return response;
  };

  const session = await send('POST', '/sessions/anonymous', { locale: item.locale, channel: 'h5' });
  if (!session.ok) throw new Error('session ' + session.status);
  const created = await send('POST', '/conversations', { channel: 'h5', locale: item.locale }, randomUUID());
  if (!created.ok) throw new Error('create ' + created.status + ' ' + (await created.text()).slice(0, 100));
  const conversationId = ((await created.json()) as { data: { conversationId: string } }).data.conversationId;
  for (const text of item.turns) {
    const sent = await send('POST', '/conversations/' + conversationId + '/messages', {
      clientMessageId: randomUUID(),
      text,
    });
    if (!sent.ok) throw new Error('message ' + sent.status + ' ' + (await sent.text()).slice(0, 100));
  }
}

let ok = 0;
const failures: string[] = [];
for (let index = 0; index < selected.length; index += concurrencyArg) {
  const chunk = selected.slice(index, index + concurrencyArg);
  if (index > 0 && spacingMs > 0) await new Promise((resolve) => setTimeout(resolve, spacingMs));
  const results = await Promise.allSettled(chunk.map((item) => runCase(item)));
  results.forEach((result, offset) => {
    if (result.status === 'fulfilled') {
      ok += 1;
    } else {
      failures.push(
        chunk[offset].locale + ' | ' + chunk[offset].turns.join(' → ').slice(0, 32) + ' | ' + String(result.reason),
      );
    }
  });
}

console.log('turns ok=' + ok + '/' + selected.length + ' failures=' + failures.length);
for (const failure of failures) console.log('  FAIL ' + failure);

const env = loadProjectEnv();
const ctx = createDbContext({ connectionString: env.DATABASE_URL, applicationName: 'xiaoer-shadow-sample' });
try {
  const repos = createRepositories(ctx.db);
  const today = new Date().toISOString().slice(0, 10);
  const summary = await repos.xiaoerShadow.summarize(today, today);
  console.log('SUMMARY ' + JSON.stringify(summary));
} finally {
  await ctx.close();
}
