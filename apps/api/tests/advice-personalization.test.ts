import { describe, expect, it } from 'vitest';

import { buildAdviceCacheKey, hashFactPack, audienceBucket, AdviceCache } from '../src/services/advice/cache.ts';
import { validateAdviceOutput } from '../src/services/advice/guardrails.ts';
import { createAdvicePersonalizer } from '../src/services/advice/personalize.ts';
import type { AdviceFactPack } from '../src/services/advice/types.ts';

const pack: AdviceFactPack = {
  schemaVersion: 'advice-facts-v1',
  target: { type: 'merchant', id: 'm-1', title: '丝路餐厅' },
  locale: 'zh-CN',
  generatedAt: '2026-11-19T00:00:00.000Z',
  freshness: [{ source: 'detail', asOf: '2026-11-19T00:00:00.000Z', expiresAt: null }],
  audience: { headcount: 2, preferenceTags: [] },
  facts: [
    { factId: 'f-party', field: 'partySize', value: 2, unit: 'person', source: 'request' },
    { factId: 'f-per-head', field: 'perHeadFen', value: 2700, unit: 'fen', source: 'rule' },
    { factId: 'f-name', field: 'offeringName', value: '招牌手抓饭', source: 'offering' },
  ],
  comparisons: [],
  allowedEntityIds: ['o-1'],
  fallbackTemplate: { templateId: 'merchant-rule-v1', variables: { text: '建议点 2 道菜，人均约 ¥27（按 2 人算）。' } },
};

describe('guardrails', () => {
  it('数字能溯源时通过', () => {
    const result = validateAdviceOutput({
      text: '2 人建议人均约 ¥27。',
      claims: [{ text: '2 人建议人均约 ¥27。', factIds: ['f-party', 'f-per-head'], comparisonIds: [] }],
      pack,
    });
    expect(result.ok).toBe(true);
  });

  it('凭空多出的数字被拒', () => {
    const result = validateAdviceOutput({
      text: '2 人建议人均约 ¥27，仅剩 3 间。',
      claims: [{ text: '2 人建议人均约 ¥27，仅剩 3 间。', factIds: ['f-party', 'f-per-head'], comparisonIds: [] }],
      pack,
    });
    expect(result).toMatchObject({ ok: false, code: 'unsupported_number' });
  });

  it('未知证据 / URL / 超长被拒', () => {
    const unknown = validateAdviceOutput({
      text: '建议点 2 道菜。',
      claims: [{ text: '建议点 2 道菜。', factIds: ['f-missing'], comparisonIds: [] }],
      pack,
    });
    expect(unknown).toMatchObject({ ok: false, code: 'unknown_evidence' });

    const url = validateAdviceOutput({
      text: '详见 https://example.com 。',
      claims: [{ text: '详见 https://example.com 。', factIds: ['f-party'], comparisonIds: [] }],
      pack,
    });
    expect(url).toMatchObject({ ok: false, code: 'url_forbidden' });

    const long = validateAdviceOutput({
      text: '建'.repeat(401),
      claims: [{ text: '建'.repeat(401), factIds: ['f-party'], comparisonIds: [] }],
      pack,
    });
    expect(long).toMatchObject({ ok: false, code: 'too_long' });
  });
});

describe('cache', () => {
  it('键稳定，事实变化则 hash 变化', () => {
    expect(hashFactPack(pack)).toBe(hashFactPack(structuredClone(pack)));
    const changed = structuredClone(pack);
    const target = changed.facts[1];
    if (!target) throw new Error('fixture 缺少 perHead 事实');
    target.value = 2800;
    expect(hashFactPack(changed)).not.toBe(hashFactPack(pack));
    expect(audienceBucket({ headcount: 2, preferenceTags: [] })).toBe(audienceBucket({ headcount: 2, preferenceTags: [] }));
    expect(audienceBucket({ headcount: 2, budgetFen: 20000, preferenceTags: [] })).not.toBe(
      audienceBucket({ headcount: 2, budgetFen: 30000, preferenceTags: [] }),
    );
    const key = buildAdviceCacheKey({
      targetType: 'merchant',
      targetId: 'm-1',
      locale: 'zh-CN',
      factsHash: 'abc',
      audienceBucket: '2|any||',
      promptVersion: 'advice-v1',
      model: 'deepseek-chat',
    });
    expect(key).toBe('advice:v1:merchant:m-1:zh-CN:abc:2|any||:advice-v1:deepseek-chat');
  });

  it('single-flight 合并并发且过期后失效', async () => {
    let now = 0;
    const cache = new AdviceCache({ ttlMs: 1000, now: () => now });
    let calls = 0;
    const producer = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { value: calls };
    };
    const [a, b] = await Promise.all([cache.run('k', producer), cache.run('k', producer)]);
    expect(calls).toBe(1);
    expect(a).toEqual(b);
    now = 2000;
    await cache.run('k', producer);
    expect(calls).toBe(2);
  });
});

describe('personalize', () => {
  const makeCache = () => new AdviceCache({ ttlMs: 1000 });

  it('开关关闭 → 规则降级（disabled）', async () => {
    const personalize = createAdvicePersonalizer({ mode: 'off', cache: makeCache(), composer: null, timeoutMs: 100 });
    const result = await personalize(pack);
    expect(result).toMatchObject({ mode: 'rule_fallback', reasonCode: 'disabled' });
    expect(result.text).toContain('人均约');
  });

  it('模型输出合法 → llm；非法数字 → 降级 invalid_output', async () => {
    const good = {
      model: 'test',
      compose: async () => ({
        text: '2 人建议人均约 ¥27。',
        claims: [{ text: '2 人建议人均约 ¥27。', factIds: ['f-party', 'f-per-head'], comparisonIds: [] }],
      }),
    };
    const okPersonalize = createAdvicePersonalizer({ mode: 'on', cache: makeCache(), composer: good, timeoutMs: 500 });
    expect((await okPersonalize(pack)).mode).toBe('llm');

    const bad = {
      model: 'test',
      compose: async () => ({
        text: '2 人建议人均约 ¥99。',
        claims: [{ text: '2 人建议人均约 ¥99。', factIds: ['f-party', 'f-per-head'], comparisonIds: [] }],
      }),
    };
    const badPersonalize = createAdvicePersonalizer({ mode: 'on', cache: makeCache(), composer: bad, timeoutMs: 500 });
    expect(await badPersonalize(pack)).toMatchObject({ mode: 'rule_fallback', reasonCode: 'invalid_output' });
  });

  it('shadow 只计算不返回模型文案', async () => {
    const composer = {
      model: 'test',
      compose: async () => ({
        text: '2 人建议人均约 ¥27。',
        claims: [{ text: '2 人建议人均约 ¥27。', factIds: ['f-party', 'f-per-head'], comparisonIds: [] }],
      }),
    };
    const personalize = createAdvicePersonalizer({ mode: 'shadow', cache: makeCache(), composer, timeoutMs: 500 });
    const result = await personalize(pack);
    expect(result.mode).toBe('rule_fallback');
  });
});
