/**
 * Grounded Compose 证据校验测试（智能层 v1 · Phase 1）。
 * 覆盖：合法三语、编造数字、无证据、超范围绝对化、Markdown/联系方式、
 * 未知候选、locale 不匹配、超长。
 */
import { describe, expect, it } from 'vitest';
import {
  buildGroundedComparisons,
  buildGroundedFacts,
  validateGroundedComposeResult,
  type ChoiceCandidate,
  type GroundedComposeResult,
} from '../src/index.ts';

const candidates: ChoiceCandidate[] = [
  { id: 'c1', kind: 'hotel', title: '边城宾馆', subtitle: '口岸区', score: 3, payload: { priceFen: 20000, distanceMeters: 300 } },
  { id: 'c2', kind: 'hotel', title: '口岸大酒店', subtitle: '口岸区', score: 2, payload: { priceFen: 30000, distanceMeters: 800 } },
];
const facts = buildGroundedFacts(candidates);
const comparisons = buildGroundedComparisons(candidates);

function validate(result: GroundedComposeResult, locale: 'zh-CN' | 'ru-RU' | 'kk-KZ' = 'zh-CN') {
  return validateGroundedComposeResult({ result, facts, comparisons, candidates, locale });
}

describe('validateGroundedComposeResult', () => {
  it('接受引用证据的合法中文输出', () => {
    const result: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['边城宾馆价格 200 元，距离 300 米。'],
      claims: [
        { text: '价格 200 元', evidenceFactIds: ['c1:priceFen'] },
        { text: '距离 300 米', evidenceFactIds: ['c1:distanceMeters'] },
      ],
    };
    expect(validate(result)).toEqual({ ok: true, code: 'ok' });
  });

  it('接受俄语输出', () => {
    const result: GroundedComposeResult = {
      locale: 'ru-RU',
      sentences: ['Гостиница рядом, цена 200 юаней.'],
      claims: [{ text: 'цена 200', evidenceFactIds: ['c1:priceFen'] }],
    };
    expect(validate(result, 'ru-RU')).toEqual({ ok: true, code: 'ok' });
  });

  it('拒绝编造的数字', () => {
    const result: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['边城宾馆价格 88 元。'],
      claims: [{ text: '价格 88 元', evidenceFactIds: ['c1:priceFen'] }],
    };
    expect(validate(result)).toMatchObject({ ok: false, code: 'unsupported_number' });
  });

  it('拒绝不存在的证据 ID', () => {
    const result: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['边城宾馆不错。'],
      claims: [{ text: '不错', evidenceFactIds: ['c9:priceFen'] }],
    };
    expect(validate(result)).toMatchObject({ ok: false, code: 'unknown_evidence' });
  });

  it('拒绝没有证据的 claim', () => {
    const result: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['这家很好。'],
      claims: [{ text: '这家很好', evidenceFactIds: [] }],
    };
    expect(validate(result)).toMatchObject({ ok: false, code: 'missing_evidence' });
  });

  it('绝对化措辞必须有匹配的比较证据', () => {
    const result: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['边城宾馆是最便宜的。'],
      claims: [{ text: '最便宜', evidenceFactIds: ['c1:priceFen'] }],
    };
    expect(validate(result)).toMatchObject({ ok: false, code: 'unsupported_superlative' });
  });

  it('引用最低价比较后允许“最便宜”', () => {
    const cheapest = comparisons.find((item) => item.kind === 'lowest_price');
    expect(cheapest).toBeDefined();
    const result: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['边城宾馆最便宜，200 元。'],
      claims: [
        {
          text: '最便宜，200 元',
          evidenceFactIds: ['c1:priceFen'],
          comparisonIds: [cheapest!.comparisonId],
        },
      ],
    };
    expect(validate(result)).toEqual({ ok: true, code: 'ok' });
  });

  it('拒绝 Markdown、URL 与联系方式', () => {
    const markdown: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['**边城宾馆** 200 元'],
      claims: [{ text: '价格 200', evidenceFactIds: ['c1:priceFen'] }],
    };
    expect(validate(markdown)).toMatchObject({ code: 'markdown_forbidden' });

    const withUrl: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['详情见 https://example.com'],
      claims: [{ text: '价格 200', evidenceFactIds: ['c1:priceFen'] }],
    };
    expect(validate(withUrl)).toMatchObject({ code: 'url_forbidden' });

    const withPhone: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['电话 13800001111'],
      claims: [{ text: '价格 200', evidenceFactIds: ['c1:priceFen'] }],
    };
    expect(validate(withPhone)).toMatchObject({ code: 'contact_forbidden' });
  });

  it('拒绝候选之外的商家名', () => {
    const result: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['推荐你去丝路大酒店。'],
      claims: [{ text: '推荐', evidenceFactIds: ['c1:title'] }],
    };
    expect(validate(result)).toMatchObject({ code: 'unknown_candidate' });
  });

  it('拒绝语言脚本不匹配', () => {
    const result: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['Good price 200'],
      claims: [{ text: 'price 200', evidenceFactIds: ['c1:priceFen'] }],
    };
    expect(validate(result, 'zh-CN')).toMatchObject({ code: 'locale_mismatch' });
  });

  it('拒绝超长输出', () => {
    const result: GroundedComposeResult = {
      locale: 'zh-CN',
      sentences: ['边城宾馆' + '很好'.repeat(200)],
      claims: [{ text: '价格 200', evidenceFactIds: ['c1:priceFen'] }],
    };
    expect(validate(result)).toMatchObject({ code: 'too_long' });
  });
});
