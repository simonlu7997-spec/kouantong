/**
 * @ktt/domain-conversation / domain / leisure-kinds —— 休闲品类受控枚举（ARCH_SPEC v1.0.18 §4.4）。
 *
 * 作用有三：
 *  1. 生成品类标签向量（语义路由的对照集）；
 *  2. 作为 embedding 不可用时的确定性降级词典；
 *  3. 与 merchants.feature_tags 的取值一一对应，供品类过滤使用。
 */
import type { AppLocale } from './intents-reexport.ts';

export interface LeisureKindDefinition {
  /** 与 merchants.feature_tags 取值一致。 */
  code: string;
  synonyms: Record<AppLocale, readonly string[]>;
}

export const LEISURE_KINDS: readonly LeisureKindDefinition[] = [
  {
    code: 'foot_massage',
    synonyms: {
      'zh-CN': ['足疗', '足道', '足浴', '洗脚', '修脚', '泡脚', '脚部按摩', '按脚'],
      'ru-RU': ['массаж стоп', 'педикюр', 'уход за ногами'],
      'kk-KZ': ['аяқ массажы', 'аяқ күтімі'],
    },
  },
  {
    code: 'massage',
    synonyms: {
      'zh-CN': ['按摩', '推拿', '养生馆', '理疗', '指压'],
      'ru-RU': ['массаж', 'мануальная терапия'],
      'kk-KZ': ['массаж', 'қолмен емдеу'],
    },
  },
  {
    code: 'bathhouse',
    synonyms: {
      // 「洗澡」是本地口语里最常见的说法（任务书 §4.4「洗澡还能按脚」验收用例）。
      'zh-CN': ['洗浴', '洗澡', '澡堂', '浴场', '洗浴中心', '泡澡'],
      'ru-RU': ['баня', 'сауна', 'купальня'],
      'kk-KZ': ['монша', 'сауна'],
    },
  },
  {
    code: 'sauna',
    synonyms: {
      'zh-CN': ['汗蒸', '桑拿', '汗蒸馆'],
      'ru-RU': ['хаммам', 'сауна', 'парная'],
      'kk-KZ': ['бу монша', 'сауна'],
    },
  },
  {
    code: 'billiards',
    synonyms: {
      'zh-CN': ['台球', '桌球', '斯诺克', '撞球'],
      'ru-RU': ['бильярд', 'снукер'],
      'kk-KZ': ['бильярд', 'снукер'],
    },
  },
];

export function isLeisureKindCode(value: unknown): value is string {
  return typeof value === 'string' && LEISURE_KINDS.some((kind) => kind.code === value);
}

/** 品类标签向量输入：该品类各语言同义词拼接。 */
export function leisureKindLabelText(kind: LeisureKindDefinition): string {
  return [...kind.synonyms['zh-CN'], ...kind.synonyms['ru-RU'], ...kind.synonyms['kk-KZ']].join(' ');
}

/** 确定性降级：最长同义词优先，命中返回品类 code。 */
export function matchLeisureKindBySynonyms(input: unknown): { code: string; alias: string } | null {
  if (typeof input !== 'string') return null;
  const haystack = input.replace(/\s+/g, '').toLowerCase();
  if (haystack.length === 0) return null;
  let best: { code: string; alias: string; length: number } | null = null;
  for (const kind of LEISURE_KINDS) {
    for (const locale of ['zh-CN', 'ru-RU', 'kk-KZ'] as const) {
      for (const alias of kind.synonyms[locale]) {
        const needle = alias.replace(/\s+/g, '').toLowerCase();
        if (needle.length === 0) continue;
        if (!haystack.includes(needle)) continue;
        if (best === null || needle.length > best.length) best = { code: kind.code, alias, length: needle.length };
      }
    }
  }
  return best ? { code: best.code, alias: best.alias } : null;
}
