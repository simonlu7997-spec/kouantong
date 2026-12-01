/**
 * tests/integration/speech-upstream-smoke —— 真实上游 ASR 握手冒烟（Task 25 事故回归，关键）。
 *
 * 根因教训：既有语音测试全部使用桩，没有一条真实上游握手断言，协议漂移（上游拒绝
 * session.update）无人发现。本测试调用真实 DashScope realtime 端点，断言：
 *   1. openAsrSession 拿到 session.updated；
 *   2. 送一段真实中文语音后收到 input_audio_transcription.completed 且文本非空。
 *
 * 无真实凭据时**优雅跳过**（不阻塞常规测试）；有凭据时真跑，失败即红。
 * 独立脚本见 scripts/smoke-speech-upstream.mts（pnpm smoke:speech）。
 */
import { describe, expect, it } from 'vitest';
import { runSpeechUpstreamSmoke } from '../../scripts/smoke-speech-upstream.mts';

describe('真实上游 ASR 冒烟（防协议漂移）', () => {
  it('握手 session.updated 且转写非空；无凭据时跳过', async () => {
    const logs: string[] = [];
    const result = await runSpeechUpstreamSmoke({ log: (message) => logs.push(message) });
    console.log(logs.join('\n'));
    if (result.status === 'skip') {
      expect(result.status).toBe('skip');
      return;
    }
    expect(result.status, '上游握手/转写应成功，实际: ' + logs.join(' | ')).toBe('pass');
    expect((result.text ?? '').trim().length).toBeGreaterThan(0);
  }, 90_000);
});
