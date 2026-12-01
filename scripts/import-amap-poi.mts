#!/usr/bin/env node
/**
 * scripts/import-amap-poi.mts —— 高德 POI → 口岸通商家库（合规导入）
 *
 * 用法：
 *   pnpm amap:import -- --dry-run                 # 只拉取+归类，不写库
 *   pnpm amap:import -- --city=huoerguosi         # 写库（默认 draft，人工复核后上线）
 *   pnpm amap:import -- --city=all --max-pages=3
 *
 * 环境变量：
 *   AMAP_WEB_KEY   高德「Web 服务」类型 Key（JS API Key 不可用，会返回 USERKEY_PLAT_NOMATCH）
 *   DATABASE_URL   数据库连接串（默认从仓库根 .env 载入）
 *
 * 合规边界（重要）：
 *   - 只导入事实字段：名称 / 地址 / 坐标 / 类目 / 营业时间文本 / 人均价格 / 标签；
 *   - **不导入**他人评价、评分、图片；联系电话只留在 raw_payload 供人工核实，不写加密列；
 *   - 所有导入行 status='draft' + verification_status='pending_review'，人工复核后才对外；
 *   - 每行带 data_source='amap'、source_ref（高德 POI ID）、raw_payload，可追溯、可回滚。
 */
import process from 'node:process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createPool } from '../packages/db/src/client.ts';
import { connectOptions, findRepoRoot, loadProjectEnv } from '../packages/db/scripts/_env.ts';
import { legacyCategoryFor, mapAmapCategory } from './lib/amap-category-map.mts';

const AMAP_ENDPOINT = 'https://restapi.amap.com/v3/place/text';

/** 口岸场景城市（高德 adcode）。 */
const CITIES: Record<string, { adcode: string; label: string }> = {
  huoerguosi: { adcode: '654004', label: '霍尔果斯市' },
  kashi: { adcode: '653101', label: '喀什市' },
  yining: { adcode: '654002', label: '伊宁市' },
};

/** 高德一级类目（只取口岸通需要的六类）。 */
const SEARCH_TYPES: Array<{ code: string; label: string }> = [
  { code: '050000', label: '餐饮服务' },
  { code: '100000', label: '住宿服务' },
  { code: '080000', label: '体育休闲' },
  { code: '060000', label: '购物服务' },
  { code: '070000', label: '生活服务' },
  { code: '150000', label: '交通设施' },
];

interface AmapPoi {
  id: string;
  name: string;
  type?: string;
  typecode?: string;
  address?: string | string[];
  location?: string;
  tel?: string | string[];
  pname?: string;
  cityname?: string;
  adname?: string;
  business_area?: string;
  tag?: string | string[];
  biz_ext?: { cost?: string | string[]; rating?: string; opentime2?: string };
}

interface AmapResponse {
  status: string;
  info?: string;
  infocode?: string;
  count?: string;
  pois?: AmapPoi[] | '';
}

interface Options {
  dryRun: boolean;
  cities: string[];
  maxPages: number;
  delayMs: number;
}

function parseArgs(argv: string[]): Options {
  const options: Options = { dryRun: false, cities: ['huoerguosi', 'kashi'], maxPages: 4, delayMs: 350 };
  for (const arg of argv) {
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg.startsWith('--city=')) {
      const value = arg.slice('--city='.length);
      options.cities = value === 'all' ? Object.keys(CITIES) : value.split(',').filter(Boolean);
    } else if (arg.startsWith('--max-pages=')) options.maxPages = Math.max(1, Number(arg.slice(12)) || 1);
    else if (arg.startsWith('--delay-ms=')) options.delayMs = Math.max(0, Number(arg.slice(11)) || 0);
  }
  for (const city of options.cities) {
    if (!CITIES[city]) throw new Error('未知城市：' + city + '（可选：' + Object.keys(CITIES).join(', ') + ' 或 all）');
  }
  return options;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function firstOf(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value.length > 0 && value[0] ? value[0] : null;
  return value && value !== '[]' ? value : null;
}

function toNumber(value: string | string[] | undefined): number | null {
  const raw = firstOf(value);
  if (raw === null) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

async function fetchPage(params: {
  key: string;
  cityAdcode: string;
  typeCode: string;
  page: number;
}): Promise<AmapPoi[]> {
  const url = new URL(AMAP_ENDPOINT);
  url.searchParams.set('key', params.key);
  url.searchParams.set('types', params.typeCode);
  url.searchParams.set('city', params.cityAdcode);
  url.searchParams.set('citylimit', 'true');
  url.searchParams.set('offset', '25');
  url.searchParams.set('page', String(params.page));
  url.searchParams.set('extensions', 'all');
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' 拉取失败');
  const payload = (await response.json()) as AmapResponse;
  if (payload.status !== '1') {
    throw new Error('高德返回错误：' + (payload.info ?? '') + ' / ' + (payload.infocode ?? ''));
  }
  const pois = Array.isArray(payload.pois) ? payload.pois : [];
  return pois;
}

function buildAddress(poi: AmapPoi): string {
  const address = firstOf(poi.address);
  const parts = [poi.pname, poi.cityname, poi.adname, address].filter((part): part is string => Boolean(part));
  const text = parts.join('');
  return text.length > 0 ? text : poi.name;
}

function buildBusinessHours(poi: AmapPoi): string {
  const opentime = poi.biz_ext?.opentime2;
  return JSON.stringify(opentime ? { text: opentime } : {});
}

function coordinatesOf(poi: AmapPoi): { longitude: number | null; latitude: number | null } {
  const location = poi.location;
  if (!location || !location.includes(',')) return { longitude: null, latitude: null };
  const [lng, lat] = location.split(',').map(Number);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return { longitude: null, latitude: null };
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return { longitude: null, latitude: null };
  return { longitude: lng, latitude: lat };
}

const UPSERT_SQL = `
INSERT INTO merchants (
  category, legal_name, display_name, address_text, longitude, latitude,
  business_hours, feature_tags, verification_status, status,
  category_code, province, city, district, business_area, amap_poi_id,
  avg_price_fen, data_source, source_ref, source_updated_at, confidence, imported_at, raw_payload
) VALUES (
  $1, $2, $3, $4, $5, $6,
  $7::jsonb, $8::text[], 'pending_review', 'draft',
  $9, $10, $11, $12, $13, $14,
  $15, 'amap', $14, now(), 70, now(), $16::jsonb
)
ON CONFLICT (amap_poi_id) WHERE amap_poi_id IS NOT NULL DO UPDATE SET
  display_name   = EXCLUDED.display_name,
  address_text   = EXCLUDED.address_text,
  longitude      = EXCLUDED.longitude,
  latitude       = EXCLUDED.latitude,
  category       = EXCLUDED.category,
  category_code  = EXCLUDED.category_code,
  province       = EXCLUDED.province,
  city           = EXCLUDED.city,
  district       = EXCLUDED.district,
  business_area  = EXCLUDED.business_area,
  avg_price_fen  = COALESCE(EXCLUDED.avg_price_fen, merchants.avg_price_fen),
  feature_tags   = EXCLUDED.feature_tags,
  source_updated_at = now(),
  raw_payload    = EXCLUDED.raw_payload,
  updated_at     = now()
RETURNING (xmax = 0) AS inserted
`;

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const apiKey = process.env.AMAP_WEB_KEY ?? process.env.AMAP_KEY ?? '';
  if (!apiKey) {
    console.error('缺少 AMAP_WEB_KEY：请在高德开放平台创建「Web 服务」类型 Key 后重试。');
    process.exitCode = 2;
    return;
  }

  const collected = new Map<string, AmapPoi>();
  for (const city of options.cities) {
    const meta = CITIES[city];
    for (const type of SEARCH_TYPES) {
      for (let page = 1; page <= options.maxPages; page += 1) {
        let pois: AmapPoi[] = [];
        try {
          pois = await fetchPage({ key: apiKey, cityAdcode: meta.adcode, typeCode: type.code, page });
        } catch (error) {
          console.error('[warn] ' + meta.label + ' / ' + type.label + ' 第 ' + page + ' 页失败：' + (error as Error).message);
          break;
        }
        for (const poi of pois) if (poi.id && poi.name) collected.set(poi.id, poi);
        console.log('[fetch] ' + meta.label + ' / ' + type.label + ' 第 ' + page + ' 页：' + pois.length + ' 条（累计 ' + collected.size + '）');
        if (pois.length < 25) break;
        await sleep(options.delayMs);
      }
      await sleep(options.delayMs);
    }
  }

  const rows: Array<{ poi: AmapPoi; categoryCode: string | null; legacy: string }> = [];
  const skipped: string[] = [];
  for (const poi of collected.values()) {
    const categoryCode = mapAmapCategory(poi);
    if (!categoryCode) {
      skipped.push(poi.name);
      continue;
    }
    rows.push({ poi, categoryCode, legacy: legacyCategoryFor(categoryCode) });
  }

  const byCategory = rows.reduce<Record<string, number>>((acc, row) => {
    acc[row.categoryCode as string] = (acc[row.categoryCode as string] ?? 0) + 1;
    return acc;
  }, {});

  console.log('\n=== 汇总 ===');
  console.log('抓取去重后：' + collected.size + ' 条；可归类：' + rows.length + ' 条；跳过：' + skipped.length + ' 条');
  console.log('类目分布：' + JSON.stringify(byCategory, null, 0));

  const reportDir = path.join(findRepoRoot(), 'artifacts', 'imports');
  mkdirSync(reportDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = path.join(reportDir, 'amap-poi-' + stamp + '.json');
  writeFileSync(
    reportPath,
    JSON.stringify({ generatedAt: new Date().toISOString(), options, byCategory, skipped, rows: rows.map((r) => ({ id: r.poi.id, name: r.poi.name, categoryCode: r.categoryCode, address: buildAddress(r.poi) })) }, null, 2),
  );
  console.log('报告：' + reportPath);

  if (options.dryRun) {
    console.log('\n[dry-run] 未写库。示例：');
    for (const row of rows.slice(0, 5)) {
      console.log('  - ' + row.poi.name + '  [' + row.categoryCode + ']  ' + buildAddress(row.poi));
    }
    return;
  }

  const env = loadProjectEnv();
  const pool = createPool(connectOptions(env));
  const client = await pool.connect();
  let inserted = 0;
  let updated = 0;
  let failed = 0;
  try {
    for (const row of rows) {
      const { poi, categoryCode, legacy } = row;
      const { longitude, latitude } = coordinatesOf(poi);
      const costYuan = toNumber(poi.biz_ext?.cost);
      const tags = firstOf(poi.tag);
      try {
        const result = await client.query(UPSERT_SQL, [
          legacy,
          poi.name,
          poi.name,
          buildAddress(poi),
          longitude,
          latitude,
          buildBusinessHours(poi),
          tags ? tags.split(';').map((t) => t.trim()).filter(Boolean) : [],
          categoryCode,
          poi.pname ?? null,
          poi.cityname ?? null,
          poi.adname ?? null,
          poi.business_area ?? null,
          poi.id,
          costYuan === null ? null : Math.round(costYuan * 100),
          JSON.stringify(poi),
        ]);
        if (result.rows[0]?.inserted) inserted += 1;
        else updated += 1;
      } catch (error) {
        failed += 1;
        console.error('[fail] ' + poi.name + '：' + (error as Error).message);
      }
    }
  } finally {
    client.release();
    await pool.end();
  }

  console.log('\n=== 写库结果 ===');
  console.log('新增 ' + inserted + ' 条，更新 ' + updated + ' 条，失败 ' + failed + ' 条');
  console.log('全部为新导入的 draft 记录，需人工复核后才能对外展示。');
}

await main();
