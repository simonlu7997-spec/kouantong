/**
 * @ktt/adapters / speech / stub-provider —— 可插拔本地语音实现（Task 19 / ARCH_SPEC §3 语音）。
 *
 * 与真实 Provider 同契约（SpeechPort）；支持注入：设置转写文本/置信度、模拟转写失败、模拟不可用，
 * 用于验证「ASR 失败 → 文本/快捷短语兜底」与「低置信度 → 转写确认」链路。
 */
import { DEFAULT_AUDIO_RETENTION_HOURS } from './constants.ts';
import { SpeechProviderError } from './errors.ts';
import type { AppLocale, SpeechProviderPort } from './types.ts';

export interface StubTranscribeCall {
  locale: AppLocale;
  mimeType: string;
  byteLength: number;
}

export interface StubSynthesizeCall {
  locale: AppLocale;
  text: string;
  voice: string | null;
}

/** 生成最小合法 WAV（44 字节 RIFF 头 + 静音样本），保证 mimeType 与内容一致。 */
export function buildSilentWav(durationMs = 50, sampleRate = 8000): Buffer {
  const samples = Math.max(1, Math.floor((durationMs / 1000) * sampleRate));
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

export class StubSpeechProvider implements SpeechProviderPort {
  readonly providerName = 'stub' as const;
  readonly transcribeCalls: StubTranscribeCall[] = [];
  readonly synthesizeCalls: StubSynthesizeCall[] = [];
  private available = true;
  private transcriptText = '';
  private transcriptConfidence = 0.95;
  private failTranscribeTimes = 0;
  private failSynthesizeTimes = 0;

  setAvailable(available: boolean): void {
    this.available = available;
  }

  isAvailable(): boolean {
    return this.available;
  }

  /** 设定下一次转写返回的文本与置信度（模拟真实 ASR 输出）。 */
  setTranscript(text: string, confidence = 0.95): void {
    this.transcriptText = text;
    this.transcriptConfidence = confidence;
  }

  failTranscribe(times = 1): void {
    this.failTranscribeTimes = times;
  }

  failSynthesize(times = 1): void {
    this.failSynthesizeTimes = times;
  }

  async transcribe(input: { locale: AppLocale; audio: Buffer; mimeType: string }): Promise<{
    text: string;
    confidence: number;
  }> {
    this.transcribeCalls.push({
      locale: input.locale,
      mimeType: input.mimeType,
      byteLength: input.audio.byteLength,
    });
    if (this.failTranscribeTimes > 0) {
      this.failTranscribeTimes -= 1;
      throw new SpeechProviderError('SPEECH_NETWORK_ERROR', 'stub 转写失败（注入）');
    }
    const text = this.transcriptText.length > 0 ? this.transcriptText : 'STUB-ASR';
    return { text, confidence: this.transcriptConfidence };
  }

  async synthesize(input: { locale: AppLocale; text: string; voice?: string }): Promise<{
    audio: Buffer;
    mimeType: string;
  }> {
    this.synthesizeCalls.push({ locale: input.locale, text: input.text, voice: input.voice ?? null });
    if (this.failSynthesizeTimes > 0) {
      this.failSynthesizeTimes -= 1;
      throw new SpeechProviderError('SPEECH_NETWORK_ERROR', 'stub 合成失败（注入）');
    }
    return { audio: buildSilentWav(), mimeType: 'audio/wav' };
  }
}

export const STUB_AUDIO_RETENTION_HOURS = DEFAULT_AUDIO_RETENTION_HOURS;
