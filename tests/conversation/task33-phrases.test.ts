/**
 * tests/conversation/task33-phrases —— Task 33 话术契约（长度/句数/占位符/事实边界）。
 */
import { describe, expect, it } from 'vitest';
import {
  PHRASE_MAX_LENGTH,
  PHRASE_MAX_SENTENCES,
  parsePhraseCandidates,
  validatePhraseText,
} from '../../packages/domain-conversation/src/index.ts';

describe('Task 33 话术长度与句数', () => {
  it('social / guidance 允许 1–3 句且 ≤360 字符', () => {
    expect(PHRASE_MAX_LENGTH).toBe(360);
    expect(PHRASE_MAX_SENTENCES).toBe(3);
    const social = validatePhraseText('social', 'zh-CN', '您好。请问需要什么帮助？我可以帮您查询住宿。');
    expect(social.ok).toBe(true);
    const guidance = validatePhraseText(
      'guidance',
      'zh-CN',
      '我可以帮您：{supportedScopes}。请告诉我具体需求。',
    );
    expect(guidance.ok).toBe(true);
  });

  it('超过 3 句或超过 360 字符整条丢弃', () => {
    const four = validatePhraseText('social', 'zh-CN', '您好。第一句。第二句。第三句。');
    expect(four).toEqual({ ok: false, reason: 'too_many_sentences' });
    const long = validatePhraseText('social', 'zh-CN', '您'.repeat(361));
    expect(long).toEqual({ ok: false, reason: 'too_long' });
  });

  it('social 不允许任何占位符；guidance 仅允许 {supportedScopes}', () => {
    expect(validatePhraseText('social', 'zh-CN', '您好，{count}').ok).toBe(false);
    expect(validatePhraseText('guidance', 'zh-CN', '我可以帮您：{count}。').ok).toBe(false);
    expect(validatePhraseText('guidance', 'zh-CN', '我可以帮您：{supportedScopes}。').ok).toBe(true);
  });

  it('原始话术仍禁止数字与业务事实；非法候选回退模板', () => {
    expect(validatePhraseText('social', 'zh-CN', '您好，现在是 3 点。').ok).toBe(false);
    expect(validatePhraseText('guidance', 'zh-CN', '房价是 {supportedScopes}。').ok).toBe(false);
    const parsed = parsePhraseCandidates(
      {
        social: '您好，现在有 3 个优惠。',
        guidance: '我可以帮您：{supportedScopes}。',
        choices: '为您找到 {count} 个候选。',
      },
      'zh-CN',
    );
    expect(parsed.social).toBeNull();
    expect(parsed.guidance).toBe('我可以帮您：{supportedScopes}。');
    expect(parsed.choices).toBe('为您找到 {count} 个候选。');
  });

  it('choices 合规长度保持可用', () => {
    expect(validatePhraseText('choices', 'zh-CN', '为您找到 {count} 个候选，请选择。').ok).toBe(true);
    expect(validatePhraseText('choices', 'zh-CN', '为您找到 3 个候选。').ok).toBe(false);
  });
});
