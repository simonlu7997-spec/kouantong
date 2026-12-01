/**
 * tests/contract/speech-asr-session-payload —— ASR session.update 载荷契约（Task 25 事故回归）。
 *
 * 真实上游实测（2026-10-09，原始输出见 logs/task-<ts>.log）：
 *  - qwen3.5 / qwen3.8 livetranslate 的 session.update **必须**带 translation，
 *    否则返回 error{code:invalid_value,message:'Invalid translation parameter.'} 并 CLOSE 1007，
 *    导致 openAsrSession 失败、网关回 KTT_2601（前端「语音识别失败」）。
 *  - modalities:['text'] 不是拒绝原因；保留它使会话只产出文本。
 *
 * 本测试全程离线（纯函数），无凭据也始终运行 —— 防止未来改动误删必需字段。
 */
import { describe, expect, it } from 'vitest';
import { buildAsrSessionUpdate } from '../../packages/adapters/src/index.ts';

describe('ASR session.update 载荷：translation 为必需字段', () => {
  it('始终包含 translation（缺失即上游 invalid_value / CLOSE 1007）', () => {
    const frame = buildAsrSessionUpdate({ asrModel: 'qwen3-asr-flash-realtime', locale: 'zh-CN' });
    expect(frame.type).toBe('session.update');
    expect(frame.session.translation).toEqual({ language: 'en' });
    expect(frame.session.modalities).toEqual(['text']);
    expect(frame.session.input_audio_format).toBe('pcm');
    expect(frame.session.sample_rate).toBe(16000);
    expect(frame.session.turn_detection).toBeNull();
    expect(frame.session.input_audio_transcription).toEqual({
      model: 'qwen3-asr-flash-realtime',
      language: 'zh',
    });
  });

  it('locale=auto 不带 language；kk-KZ 映射为 kk', () => {
    expect(buildAsrSessionUpdate({ asrModel: 'm', locale: 'auto' }).session.input_audio_transcription).toEqual({
      model: 'm',
    });
    expect(buildAsrSessionUpdate({ asrModel: 'm', locale: 'kk-KZ' }).session.input_audio_transcription).toEqual({
      model: 'm',
      language: 'kk',
    });
  });
});
