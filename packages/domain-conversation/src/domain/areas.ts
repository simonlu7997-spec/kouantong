/**
 * @ktt/domain-conversation / domain / areas —— 区域受控枚举（ARCH_SPEC v1.0.17 §4.4）。
 *
 * 设计要点：
 *  - `area` 槽位只接受本文件的 12 个 code 或 null；自由文本必须经 resolveAreaCode 映射，
 *    映射不上返回 null（禁止猜最近似值，禁止把未识别文本当 area 使用）。
 *  - 坐标由高德官方 Web Service 于 2026-10-17 逐条核验；作为代码常量，不入库、不新增 DB 字段。
 *  - 解析完全确定性（最长别名优先，其次取文本中出现位置更靠前者），不新增 LLM 调用。
 */
import type { AppLocale } from './intents-reexport.ts';

export const AREA_CODES = [
  'horgos_city',
  'horgos_coop',
  'horgos_port',
  'horgos_bonded',
  'xpcc_division',
  'regiment_61',
  'regiment_62',
  'regiment_63',
  'regiment_64',
  'cocodala',
  'yiche_gashan',
  'mohuer',
] as const;

export type AreaCode = (typeof AREA_CODES)[number];

export interface AreaDefinition {
  code: AreaCode;
  /** 规范名（按 locale 展示；ru/kk 为音译，待本地化复核）。 */
  names: Record<AppLocale, string>;
  /** 别名（含中文常用说法与音译）；匹配时大小写不敏感、忽略空格。 */
  aliases: readonly string[];
  /** 高德核验坐标。 */
  center: { longitude: number; latitude: number };
  /** 过滤半径（米）。 */
  radiusMeters: number;
}

export const AREA_REGISTRY: readonly AreaDefinition[] = [
  {
    code: 'horgos_city',
    names: { 'zh-CN': '霍尔果斯市区', 'ru-RU': 'Хоргос (город)', 'kk-KZ': 'Қорғас қаласы' },
    aliases: ['霍尔果斯市区', '霍尔果斯市', '霍尔果斯城区', '霍尔果斯', '市区', '市中心', 'Хоргос', 'Қорғас'],
    center: { longitude: 80.414614, latitude: 44.218381 },
    radiusMeters: 6000,
  },
  {
    code: 'horgos_coop',
    names: {
      'zh-CN': '中哈霍尔果斯国际边境合作中心',
      'ru-RU': 'Центр приграничного сотрудничества Хоргос',
      'kk-KZ': 'Қорғас шекаралық ынтымақтастық орталығы',
    },
    aliases: ['中哈霍尔果斯国际边境合作中心', '中哈合作中心', '边境合作中心', '合作中心'],
    center: { longitude: 80.410556, latitude: 44.211061 },
    radiusMeters: 2500,
  },
  {
    code: 'horgos_port',
    names: { 'zh-CN': '霍尔果斯口岸（国门）', 'ru-RU': 'КПП Хоргос', 'kk-KZ': 'Қорғас өткелі' },
    aliases: ['霍尔果斯口岸', '新国门', '国门景区', '国门', '口岸'],
    center: { longitude: 80.416792, latitude: 44.160719 },
    radiusMeters: 3000,
  },
  {
    code: 'horgos_bonded',
    names: { 'zh-CN': '霍尔果斯综合保税区', 'ru-RU': 'Бондовая зона Хоргос', 'kk-KZ': 'Қорғас кеден аймағы' },
    aliases: ['霍尔果斯综合保税区', '综合保税区', '保税区'],
    center: { longitude: 80.416564, latitude: 44.167317 },
    radiusMeters: 2000,
  },
  {
    code: 'xpcc_division',
    names: {
      'zh-CN': '兵团分区',
      'ru-RU': 'Дивизион Синьцзянского корпуса',
      'kk-KZ': 'ШҰҚ бөлімшесі',
    },
    aliases: ['霍尔果斯经济开发区兵团分区', '经济开发区兵团分区', '兵团分区', '兵团'],
    center: { longitude: 80.448314, latitude: 44.148729 },
    radiusMeters: 4000,
  },
  {
    code: 'regiment_61',
    names: { 'zh-CN': '六十一团', 'ru-RU': '61-й полк', 'kk-KZ': '61-полк' },
    aliases: ['农四师六十一团', '六十一团', '61团'],
    center: { longitude: 80.558868, latitude: 44.248709 },
    radiusMeters: 4000,
  },
  {
    code: 'regiment_62',
    names: { 'zh-CN': '六十二团', 'ru-RU': '62-й полк', 'kk-KZ': '62-полк' },
    aliases: ['农四师六十二团', '六十二团', '62团'],
    center: { longitude: 80.458486, latitude: 44.143399 },
    radiusMeters: 4000,
  },
  {
    code: 'regiment_63',
    names: { 'zh-CN': '六十三团', 'ru-RU': '63-й полк', 'kk-KZ': '63-полк' },
    aliases: ['农四师六十三团', '六十三团', '63团'],
    center: { longitude: 80.548909, latitude: 43.963436 },
    radiusMeters: 4000,
  },
  {
    code: 'regiment_64',
    names: { 'zh-CN': '六十四团', 'ru-RU': '64-й полк', 'kk-KZ': '64-полк' },
    aliases: ['农四师六十四团', '六十四团', '64团'],
    center: { longitude: 80.631286, latitude: 44.127826 },
    radiusMeters: 4000,
  },
  {
    code: 'cocodala',
    names: { 'zh-CN': '可克达拉市', 'ru-RU': 'Кокдала', 'kk-KZ': 'Көкдала' },
    aliases: ['可克达拉市', '可克达拉'],
    center: { longitude: 80.994153, latitude: 43.940381 },
    radiusMeters: 8000,
  },
  {
    code: 'yiche_gashan',
    names: { 'zh-CN': '伊车嘎善锡伯族乡', 'ru-RU': 'Ичэгашань', 'kk-KZ': 'Ичэгашань' },
    aliases: ['伊车嘎善锡伯族乡', '伊车嘎善', '锡伯族乡'],
    center: { longitude: 80.647895, latitude: 44.240494 },
    radiusMeters: 6000,
  },
  {
    code: 'mohuer',
    names: { 'zh-CN': '莫乎尔牧场', 'ru-RU': 'Мохур', 'kk-KZ': 'Мохур' },
    aliases: ['莫乎尔牧场', '莫乎尔'],
    center: { longitude: 80.525225, latitude: 44.029675 },
    radiusMeters: 8000,
  },
];

const BY_CODE = new Map<string, AreaDefinition>(AREA_REGISTRY.map((area) => [area.code, area]));

export function isAreaCode(value: unknown): value is AreaCode {
  return typeof value === 'string' && BY_CODE.has(value);
}

export function areaByCode(code: string | null | undefined): AreaDefinition | null {
  if (!code) return null;
  return BY_CODE.get(code) ?? null;
}

/** 规范名（按 locale）；未知 code 返回 null，绝不回显原始自由文本。 */
export function areaDisplayName(code: string | null | undefined, locale: AppLocale): string | null {
  const area = areaByCode(code);
  return area ? area.names[locale] ?? area.names['zh-CN'] : null;
}

function normalizeForMatch(input: string): string {
  return input.replace(/\s+/g, '').toLowerCase();
}

/**
 * 最长别名优先解析；同长度取文本中出现位置更靠前者。
 * 无法映射时返回 null（调用方必须按“未提供区域”处理）。
 */
export function resolveAreaCode(input: unknown): AreaCode | null {
  if (typeof input !== 'string') return null;
  if (isAreaCode(input)) return input;
  const haystack = normalizeForMatch(input);
  if (haystack.length === 0) return null;
  let best: { code: AreaCode; length: number; index: number } | null = null;
  for (const area of AREA_REGISTRY) {
    for (const alias of area.aliases) {
      const needle = normalizeForMatch(alias);
      if (needle.length === 0) continue;
      const index = haystack.indexOf(needle);
      if (index < 0) continue;
      if (
        best === null ||
        needle.length > best.length ||
        (needle.length === best.length && index < best.index)
      ) {
        best = { code: area.code, length: needle.length, index };
      }
    }
  }
  return best ? best.code : null;
}

/** haversine 距离（米）；与既有距离计算口径一致。 */
export function distanceMeters(
  latitude1: number,
  longitude1: number,
  latitude2: number,
  longitude2: number,
): number {
  const earthRadiusMeters = 6371000;
  const toRadians = (value: number): number => (value * Math.PI) / 180;
  const deltaLat = toRadians(latitude2 - latitude1);
  const deltaLng = toRadians(longitude2 - longitude1);
  const a =
    Math.sin(deltaLat / 2) * Math.sin(deltaLat / 2) +
    Math.cos(toRadians(latitude1)) * Math.cos(toRadians(latitude2)) * Math.sin(deltaLng / 2) * Math.sin(deltaLng / 2);
  return 2 * earthRadiusMeters * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** 商户坐标是否落在该区域半径内；区域或坐标无效时返回 false（不入选）。 */
export function isWithinArea(
  code: string | null | undefined,
  latitude: number | null | undefined,
  longitude: number | null | undefined,
): boolean {
  const area = areaByCode(code);
  if (!area) return false;
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return false;
  return distanceMeters(latitude, longitude, area.center.latitude, area.center.longitude) <= area.radiusMeters;
}
