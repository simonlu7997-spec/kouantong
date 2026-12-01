/**
 * tests/integration/speech-dashscope —— Task 26：SPEECH_PROVIDER=dashscope 下单次上传转写不得伪造 STUB-ASR。
 *
 * 背景：H5 语音按钮在实时 WS 不可用时回退 HTTP /voice/transcriptions。dashscope 模式的 SpeechPort
 * 不支持缓冲式一次性转写（实时协议），必须显式返回 KTT_2601 兜底（空文本 + 可读 notice），
 * 而不是返回 stub 文本；stub 模式保留桩行为但 provider 可辨识。
 *
 * 全程离线：不发起任何 DashScope 网络请求（transcribe 在连接前即抛）。
 */
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileSystemAudioAssetStore, createSpeechProvider } from '../../packages/adapters/src/index.ts';
import { TranscriptionService } from '../../packages/domain-communication/src/index.ts';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '../..');

function silentWav(byteLength = 1024): Buffer {
  const buffer = Buffer.alloc(byteLength);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(byteLength - 8, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(8000, 24);
  buffer.writeUInt32LE(16000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(byteLength - 44, 40);
  return buffer;
}

let storageDir: string;
let store: FileSystemAudioAssetStore;

beforeAll(async () => {
  // 合规：临时音频目录放在项目内 artifacts/（不写项目外），测试结束即删除。
  storageDir = await mkdtemp(path.join(PROJECT_ROOT, 'artifacts', 'test-dashscope-audio-'));
  store = new FileSystemAudioAssetStore({ rootDir: storageDir });
});

afterAll(async () => {
  await rm(storageDir, { recursive: true, force: true });
});

function buildTranscription(mode: 'dashscope' | 'stub'): TranscriptionService {
  const bundle = createSpeechProvider({
    mode,
    dashscope:
      mode === 'dashscope'
        ? { apiKey: 'test-key', wsBaseUrl: 'wss://example.invalid/api-ws/v1/realtime' }
        : null,
  });
  return new TranscriptionService({
    provider: bundle.provider,
    assets: store,
    clock: { now: () => new Date('2026-10-08T02:00:00.000Z') },
    ids: { next: () => randomUUID() },
    retentionHours: 24,
  });
}

describe('dashscope 模式：HTTP 单次转写绝不返回 STUB-ASR', () => {
  it('返回空文本 + KTT_2601 兜底（显式错误码与可读提示）', async () => {
    const service = buildTranscription('dashscope');
    const result = await service.transcribe({
      visitorId: randomUUID(),
      locale: 'zh-CN',
      audio: silentWav(),
      mimeType: 'audio/wav',
    });
    expect(result.text).toBe('');
    expect(result.confidence).toBe(0);
    expect(result.fallback?.code).toBe('KTT_2601');
    expect(result.fallback?.reason).toBe('asr_failed');
    expect(result.fallback?.notice.length).toBeGreaterThan(0);
    expect(result.fallback?.shortcuts.length).toBeGreaterThan(0);
    expect(JSON.stringify(result)).not.toContain('STUB-ASR');
  });

  it('输出不含任何伪造转写文本', async () => {
    const service = buildTranscription('dashscope');
    const result = await service.transcribe({
      visitorId: randomUUID(),
      locale: 'ru-RU',
      audio: silentWav(512),
      mimeType: 'audio/wav',
    });
    expect(result.text.trim()).toBe('');
    expect(JSON.stringify(result).toLowerCase()).not.toContain('stub');
  });
});

describe('stub 模式：保留桩行为但可辨识', () => {
  it('provider=stub，且默认桩文本可被识别', async () => {
    const bundle = createSpeechProvider({ mode: 'stub' });
    expect(bundle.mode).toBe('stub');
    expect(bundle.provider.providerName).toBe('stub');
    const service = buildTranscription('stub');
    const result = await service.transcribe({
      visitorId: randomUUID(),
      locale: 'zh-CN',
      audio: silentWav(256),
      mimeType: 'audio/wav',
    });
    expect(result.text).toBe('STUB-ASR');
    expect(result.fallback).toBeNull();
  });
});
