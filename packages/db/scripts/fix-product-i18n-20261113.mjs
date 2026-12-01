/**
 * 一次性数据修复：45 条演示商品的三语标题与描述。
 *
 * 修什么：
 *  1) 俄语标题 4 处：四件套/实木/应急启动 信息缺失，10 шт. 与模板撞出双句号；
 *  2) 哈萨克语标题 11 处：语法不完整（缺 -лық / 缺中心词）、语义偏移、生硬直译；
 *  3) 全部 135 条描述补回被截断的第三句（中文本有，俄/哈翻丢了）。
 *
 * 用法：
 *   node scripts/fix-product-i18n-20261113.mjs --dry   只打印 diff
 *   node scripts/fix-product-i18n-20261113.mjs         实际写库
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
const envPath = findEnv(here);
const env = Object.fromEntries(
  readFileSync(envPath, 'utf8')
    .split('\n')
    .filter((line) => line.includes('=') && !line.trim().startsWith('#'))
    .map((line) => {
      const i = line.indexOf('=');
      return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
    }),
);

const DRY = process.argv.includes('--dry');

/** 标题修正：按中文原名匹配（45 条里唯一）。只列需要改的。 */
const TITLE_FIXES = {
  '四件套床品': {
    ru: 'Комплект постельного белья из 4 предметов',
    kk: '4 бөліктен тұратын төсек жинағы',
    why: '「四件套」丢失，俄语只译成泛指的床上用品',
  },
  '实木衣架 10 只装': {
    ru: 'Вешалки из массива дерева, 10 шт.',
    kk: 'Тұтас ағаш ілгіштер, 10 дана',
    why: '「实木」降级为「木制」',
  },
  '应急启动电源': {
    ru: 'Пусковое устройство для экстренного запуска',
    kk: 'Шұғыл іске қосу қуат көзі',
    why: '「应急」信息弱化',
  },
  '电容触控笔': {
    kk: 'Сыйымдылық экранға арналған стилус',
    why: '哈语为「电容性」硬译，缺「屏幕用」限定',
  },
  '纯棉浴巾': {
    kk: 'Мақта монша сүлгісі',
    why: '«ванна сүлгісі» 结构生硬，哈萨克语用 монша（澡堂）',
  },
  '陶瓷餐具套装': {
    kk: 'Керамикалық ыдыс жинағы',
    why: '名词堆叠，缺形容词后缀 -лық',
  },
  '桌面收纳盒': {
    kk: 'Үстелге арналған қорапша',
    why: '«ұйымдастырғыш» 是「组织者」直译',
  },
  '遮光窗帘': {
    kk: 'Қараңғылайтын перде',
    why: '「阻挡光线」字面堆叠，非标准说法',
  },
  '懒人沙发': {
    kk: 'Жұмсақ қап кресло',
    why: '«қап тәрізді кресло» 是「像袋子的椅子」，非通用说法',
  },
  '无骨雨刷': {
    kk: 'Қаңқасыз әйнек тазалағыш щетка',
    why: '丢了「玻璃」，只剩「清洁刷」',
  },
  '胎压监测器': {
    kk: 'Шина қысымын бақылау құрылғысы',
    why: '缺中心词，显示成「监测胎压」这个动作而非商品',
  },
  '后视镜雨眉': {
    kk: 'Айна жаңбыр қалқаны',
    why: '«күнқағар» 是遮阳板，雨眉应是挡雨',
  },
};

/** 描述第三句（中文原文有，俄/哈被截断）。 */
const DESC_TAIL = {
  ru: 'Используется для приёмки процесса поиска и интерфейса товарного пула Kouantong.',
  kk: 'Kouantong іздеу процесі мен тауар пулы интерфейсін қабылдауға арналған.',
};

/** 去掉标题自带的句点，避免「шт..」这种双句号。 */
function trimDot(text) {
  return String(text).trim().replace(/[.。]+$/, '');
}

const client = new pg.Client({ connectionString: env.DATABASE_URL });
await client.connect();

const products = await client.query('SELECT id, title_zh FROM products ORDER BY created_at');
if (products.rowCount !== 45) {
  console.warn('警告：商品数为 ' + String(products.rowCount) + '，与预期的 45 不一致，仍按匹配执行');
}

const changes = [];
for (const product of products.rows) {
  const titleFix = TITLE_FIXES[product.title_zh];
  const rows = await client.query('SELECT locale, title, description FROM product_translations WHERE product_id = $1', [product.id]);
  const byLocale = Object.fromEntries(rows.rows.map((row) => [row.locale, row]));

  const nextTitle = {
    'ru-RU': titleFix?.ru ?? byLocale['ru-RU']?.title,
    'kk-KZ': titleFix?.kk ?? byLocale['kk-KZ']?.title,
  };

  for (const locale of ['ru-RU', 'kk-KZ']) {
    const current = byLocale[locale];
    if (!current) continue;
    const targetTitle = nextTitle[locale];
    const targetDesc =
      locale === 'ru-RU'
        ? 'Демонстрационный товар (не реальный): ' + trimDot(targetTitle) + '. ' + DESC_TAIL.ru
        : 'Демо өнім (нақты емес): ' + trimDot(targetTitle) + '. ' + DESC_TAIL.kk;

    const titleChanged = targetTitle !== current.title;
    const descChanged = targetDesc !== current.description;
    if (!titleChanged && !descChanged) continue;
    changes.push({
      productId: product.id,
      titleZh: product.title_zh,
      locale,
      oldTitle: current.title,
      newTitle: targetTitle,
      oldDesc: current.description,
      newDesc: targetDesc,
      why: titleFix?.why ?? '描述第三句缺失',
    });
  }
}

console.log('待改条目：' + String(changes.length));
for (const change of changes) {
  const mark = change.oldTitle !== change.newTitle ? 'TITLE' : 'DESC ';
  console.log('[' + mark + '] ' + change.titleZh + ' / ' + change.locale);
  if (change.oldTitle !== change.newTitle) {
    console.log('   - ' + change.oldTitle);
    console.log('   + ' + change.newTitle);
  }
  if (change.oldDesc !== change.newDesc) {
    console.log('   desc - ' + String(change.oldDesc).slice(0, 90));
    console.log('   desc + ' + String(change.newDesc).slice(0, 90));
  }
}

if (DRY) {
  console.log('\n[dry-run] 未写库');
  await client.end();
  process.exit(0);
}

await client.query('BEGIN');
let updated = 0;
for (const change of changes) {
  await client.query(
    'UPDATE product_translations SET title = $1, description = $2, updated_at = now() WHERE product_id = $3 AND locale = $4',
    [change.newTitle, change.newDesc, change.productId, change.locale],
  );
  updated += 1;
}
await client.query('COMMIT');
console.log('\n已更新 ' + String(updated) + ' 条');
await client.end();
