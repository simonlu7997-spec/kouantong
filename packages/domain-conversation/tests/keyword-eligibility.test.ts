/**
 * Task 32 —— §4.4「名称/关键词槽位契约」编排层布尔资格门与确定性排序。
 *
 * 覆盖（§10.4.1）：可选 query 缺省不澄清；命中优先于未命中；零命中不扩池；
 * 简/俄/哈三语命中；% / _ 字面量；候选恒为 0..3；search_product 的必填 query 不受影响。
 */
import { describe, expect, it } from 'vitest';
import {
  applyKeywordEligibility,
  deterministicRank,
  normalizeKeywordQuery,
  presentChoices,
} from '../src/domain/present.ts';
import { MAX_CHOICES } from '../src/domain/intents.ts';
import { OPTIONAL_SLOTS, REQUIRED_SLOTS, knownSlots, missingRequiredSlots } from '../src/domain/slots.ts';
import type { ChoiceCandidate } from '../src/ports/index.ts';

function candidate(id: string, title: string, extra: Record<string, unknown> = {}): ChoiceCandidate {
  return { id, kind: 'merchant', title, subtitle: '', score: 10, payload: { ...extra } };
}

describe('Task 32 槽位声明（§4.4）', () => {
  it('三个浏览意图的 query 是可选的，且不进入必填/澄清', () => {
    for (const intent of ['find_hotel', 'find_food', 'find_leisure'] as const) {
      expect(OPTIONAL_SLOTS[intent]).toContain('query');
      expect(REQUIRED_SLOTS[intent]).not.toContain('query');
      expect(knownSlots(intent)).toContain('query');
      expect(missingRequiredSlots(intent, {})).not.toContain('query');
    }
  });

  it('search_product 的 query 仍是必填，二者不共用规则', () => {
    expect(REQUIRED_SLOTS.search_product).toContain('query');
    expect(missingRequiredSlots('search_product', {})).toEqual(['query']);
  });
});

describe('Task 32 关键词资格门（§4.4 规则 3/4/5）', () => {
  it('query 缺省（undefined/空串/纯空白）保持既有全品类浏览', () => {
    const all = [candidate('a', '甲店'), candidate('b', '乙店'), candidate('c', '丙店')];
    for (const missing of [undefined, null, '', '   ']) {
      expect(applyKeywordEligibility(all, 'find_hotel', missing)).toHaveLength(3);
      expect(normalizeKeywordQuery(missing)).toBeNull();
    }
    expect(normalizeKeywordQuery('  口岸  ')).toBe('口岸');
  });

  it('三语命中：中文按字面、俄文/哈文按大小写折叠后包含', () => {
    const zh = candidate('zh', '霍尔果斯口岸国际酒店');
    const ru = candidate('ru', 'Гостиница «Хоргос»', { matchNames: ['Гостиница «Хоргос»', '霍爾果斯'] });
    const kk = candidate('kk', 'Хоргос қонақ үйі', { matchNames: ['Хоргос қонақ үйі'] });
    const other = candidate('other', '阿拉木图商务酒店');
    const all = [zh, ru, kk, other];
    expect(applyKeywordEligibility(all, 'find_hotel', '口岸').map((c) => c.id)).toEqual(['zh']);
    expect(applyKeywordEligibility(all, 'find_hotel', 'хоргос').map((c) => c.id).sort()).toEqual(['kk', 'ru']);
    expect(applyKeywordEligibility(all, 'find_hotel', 'ХОРГОС').map((c) => c.id).sort()).toEqual(['kk', 'ru']);
  });

  it('% / _ 是字面量，不是通配模式', () => {
    const literal = candidate('pct', '折扣%店');
    const underscore = candidate('und', 'A_B 烤肉');
    const plain = candidate('plain', '普通烤肉店');
    const all = [literal, underscore, plain];
    expect(applyKeywordEligibility(all, 'find_food', '%').map((c) => c.id)).toEqual(['pct']);
    expect(applyKeywordEligibility(all, 'find_food', '_').map((c) => c.id)).toEqual(['und']);
    expect(applyKeywordEligibility(all, 'find_food', 'A_').map((c) => c.id)).toEqual(['und']);
  });

  it('命中集合为 0 时返回空集合，绝不扩池（由调用方走 no_result）', () => {
    const all = [candidate('a', '甲店'), candidate('b', '乙店')];
    const eligible = applyKeywordEligibility(all, 'find_hotel', '完全不存在的名字');
    expect(eligible).toEqual([]);
    expect(presentChoices(deterministicRank(eligible, null))).toEqual({ choices: [], choiceReason: 'no_result' });
  });

  it('命中是硬资格：未命中的高分商户不得参与排序，也不得用于补足', () => {
    const hit = candidate('hit', '口岸宾馆');
    const higherScoreMiss = candidate('miss', '无关商户');
    higherScoreMiss.score = 999;
    const eligible = applyKeywordEligibility([higherScoreMiss, hit], 'find_hotel', '口岸');
    expect(eligible.map((c) => c.id)).toEqual(['hit']);
    const presented = presentChoices(deterministicRank(eligible, null));
    expect(presented.choices.map((c) => c.id)).toEqual(['hit']);
    expect(presented.choiceReason).toBe('insufficient_supply');
  });

  it('候选恒为 0..3：命中集合按既有确定性分数排序、恰好 3 个、同分按 id 升序', () => {
    const many = [5, 4, 3, 2, 1].map((n) => candidate('id-' + String(n), '口岸店' + String(n), { keywordMatched: true }));
    const ranked = deterministicRank(applyKeywordEligibility(many, 'find_food', '口岸'), null);
    const presented = presentChoices(ranked);
    expect(presented.choices).toHaveLength(MAX_CHOICES);
    expect(presented.choiceReason).toBe('normal');
    expect(presented.choices.map((c) => c.id)).toEqual(['id-1', 'id-2', 'id-3']);
    expect(presentChoices([]).choices).toHaveLength(0);
  });

  it('1–2 个命中标记 insufficient_supply，不凑数', () => {
    const one = [candidate('only', '口岸宾馆')];
    expect(presentChoices(deterministicRank(one, null)).choiceReason).toBe('insufficient_supply');
  });

  it('search_product 的 query 是商品描述，不做商户名称资格过滤', () => {
    const products = [candidate('p1', '10000mAh 充电宝'), candidate('p2', 'USB-C 数据线')];
    expect(applyKeywordEligibility(products, 'search_product', '充电宝')).toHaveLength(2);
  });

  it('数据层显式标记命中（keywordMatched）时不受本地化标题差异影响', () => {
    const ruLocalized = candidate('ru2', 'Гостиница «Хоргос»', { keywordMatched: true });
    const miss = candidate('m', 'Другой отель', { keywordMatched: false });
    expect(applyKeywordEligibility([ruLocalized, miss], 'find_hotel', '霍尔果斯').map((c) => c.id)).toEqual(['ru2']);
  });
});
