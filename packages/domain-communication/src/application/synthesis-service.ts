/**
 * @ktt/domain-communication / application / synthesis-service —— TTS（Task 19 / §7.3 POST /voice/syntheses）。
 *
 * 文本 ≤500 字符；请求哈希缓存 24h；Provider 不可用时返回 browserSpeechFallback（不报错）。
 */
import { createHash } from 'node:crypto';
import { assertValidSynthesisText, DEFAULT_AUDIO_RETENTION_HOURS } from '../domain/audio.ts';
import {
  classifySpeechError,
  consoleSpeechDiagnostics,
  speechDiagnosticReason,
  type SpeechDiagnosticsPort,
} from '../domain/diagnostics.ts';
import type { AppLocale, ClockPort, SpeechProviderPort } from '../ports/index.ts';

export interface SynthesisServiceDeps {
  provider: SpeechProviderPort;
  clock: ClockPort;
  retentionHours?: number;
  /** 结构化诊断出口（审查 P1-7）：TTS 降级不得静默；缺省走 consoleSpeechDiagnostics。 */
  diagnostics?: SpeechDiagnosticsPort;
}

export interface SynthesizeCommand {
  locale: AppLocale;
  text: string;
  voice?: string;
}

export interface SynthesizeResult {
  audio: Buffer | null;
  mimeType: string | null;
  expiresAt: Date | null;
  cached: boolean;
  browserSpeechFallback: boolean;
  fallbackCode: string | null;
}

interface CacheEntry {
  audio: Buffer;
  mimeType: string;
  expiresAt: Date;
}

export class SynthesisService {
  readonly deps: SynthesisServiceDeps;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(deps: SynthesisServiceDeps) {
    this.deps = deps;
  }

  get retentionHours(): number {
    return this.deps.retentionHours ?? DEFAULT_AUDIO_RETENTION_HOURS;
  }

  async synthesize(command: SynthesizeCommand): Promise<SynthesizeResult> {
    assertValidSynthesisText(command.text);
    const now = this.deps.clock.now();
    const key = this.cacheKey(command.locale, command.text.trim(), command.voice ?? null);
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt.getTime() > now.getTime()) {
      return {
        audio: cached.audio,
        mimeType: cached.mimeType,
        expiresAt: cached.expiresAt,
        cached: true,
        browserSpeechFallback: false,
        fallbackCode: null,
      };
    }
    if (cached) this.cache.delete(key);

    if (!this.deps.provider.isAvailable()) {
      this.recordDiagnostic('provider_unavailable', undefined);
      return this.browserFallback();
    }

    try {
      const result = await this.deps.provider.synthesize({
        locale: command.locale,
        text: command.text.trim(),
        ...(command.voice ? { voice: command.voice } : {}),
      });
      const expiresAt = new Date(now.getTime() + this.retentionHours * 60 * 60 * 1000);
      this.cache.set(key, { audio: result.audio, mimeType: result.mimeType, expiresAt });
      return {
        audio: result.audio,
        mimeType: result.mimeType,
        expiresAt,
        cached: false,
        browserSpeechFallback: false,
        fallbackCode: null,
      };
    } catch (error) {
      // 审查 P1-7：TTS 失败不再静默（分类记录），对外保持 browserSpeechFallback 既有语义。
      this.recordDiagnostic('synthesis_failed', error);
      return this.browserFallback();
    }
  }

  /** 记录结构化诊断；出口缺省为 consoleSpeechDiagnostics（不静默）。 */
  private recordDiagnostic(reason: string, error: unknown): void {
    (this.deps.diagnostics ?? consoleSpeechDiagnostics).record({
      stage: 'realtime.tts',
      code: 'KTT_2601',
      errorClass: error === undefined ? 'provider_unavailable' : classifySpeechError(error),
      reason: error === undefined ? reason : speechDiagnosticReason(error),
      provider: this.deps.provider.providerName,
    });
  }

  private browserFallback(): SynthesizeResult {
    return {
      audio: null,
      mimeType: null,
      expiresAt: null,
      cached: false,
      browserSpeechFallback: true,
      fallbackCode: 'KTT_2601',
    };
  }

  private cacheKey(locale: AppLocale, text: string, voice: string | null): string {
    return createHash('sha256')
      .update(locale + '|' + (voice ?? 'default') + '|' + text)
      .digest('hex');
  }
}
