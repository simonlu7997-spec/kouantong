/**
 * @ktt/domain-communication / application / transcription-service —— 语音上传与 ASR（Task 19 / §7.3）。
 *
 * 流程：格式/大小校验 → SHA256+locale 24h 去重 → 落盘 → Provider 转写 → 写回转写文本。
 * ASR 不可用或抛错时不向上抛错，而是返回结构化文本/快捷短语兜底（§8 / §10.9）。
 */
import { createHash } from 'node:crypto';
import { KttError } from '@ktt/contracts';
import {
  assertValidAudioUpload,
  DEFAULT_AUDIO_RETENTION_HOURS,
  expiresAt,
  MAX_AUDIO_SECONDS,
} from '../domain/audio.ts';
import { estimateAudioDurationSeconds } from '../domain/audio-duration.ts';
import { requiresTranscriptConfirmation, textFallbackFor, type TextFallback } from '../domain/fallback.ts';
import {
  classifySpeechError,
  consoleSpeechDiagnostics,
  speechDiagnosticReason,
  type SpeechDiagnosticsPort,
} from '../domain/diagnostics.ts';
import type {
  AppLocale,
  AudioAssetRecord,
  AudioAssetStorePort,
  ClockPort,
  IdGeneratorPort,
  SpeechProviderPort,
} from '../ports/index.ts';

export interface TranscriptionServiceDeps {
  provider: SpeechProviderPort;
  assets: AudioAssetStorePort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  retentionHours?: number;
  /** 结构化诊断出口（审查 P1-7）：降级路径不得静默；缺省走 consoleSpeechDiagnostics。 */
  diagnostics?: SpeechDiagnosticsPort;
}

export interface TranscribeCommand {
  visitorId: string;
  conversationId?: string | null;
  locale: AppLocale;
  audio: Buffer;
  mimeType: string;
  durationSeconds?: number | null;
}

export interface TranscribeResult {
  audioAssetId: string;
  text: string;
  confidence: number;
  deduped: boolean;
  requiresConfirmation: boolean;
  fallback: (TextFallback & { code: string; mode: 'text_shortcuts'; reason: string }) | null;
}

export class TranscriptionService {
  readonly deps: TranscriptionServiceDeps;

  constructor(deps: TranscriptionServiceDeps) {
    this.deps = deps;
  }

  get retentionHours(): number {
    return this.deps.retentionHours ?? DEFAULT_AUDIO_RETENTION_HOURS;
  }

  async transcribe(command: TranscribeCommand): Promise<TranscribeResult> {
    // P2-4：服务端从容器/PCM 样本推导真实时长；客户端 durationSeconds 仅作提示。
    const observedDurationSeconds = estimateAudioDurationSeconds(command.audio, command.mimeType);
    const effectiveDurationSeconds = observedDurationSeconds ?? command.durationSeconds ?? null;
    assertValidAudioUpload({
      mimeType: command.mimeType,
      byteLength: command.audio.byteLength,
      durationSeconds: command.durationSeconds ?? null,
      derivedDurationSeconds: observedDurationSeconds,
    });
    const now = this.deps.clock.now();
    const sha256 = createHash('sha256').update(command.audio).digest('hex');
    const since = new Date(now.getTime() - this.retentionHours * 60 * 60 * 1000);

    const existing = await this.deps.assets.findBySha256({ sha256, locale: command.locale, since });
    if (existing && existing.transcript !== null) {
      return {
        audioAssetId: existing.id,
        text: existing.transcript,
        confidence: existing.confidence ?? 0,
        deduped: true,
        requiresConfirmation: requiresTranscriptConfirmation(existing.confidence ?? 0),
        fallback: null,
      };
    }

    const record =
      existing ??
      (await this.deps.assets.put({
        id: this.deps.ids.next(),
        visitorId: command.visitorId,
        conversationId: command.conversationId ?? null,
        locale: command.locale,
        sha256,
        mimeType: command.mimeType,
        durationSeconds: effectiveDurationSeconds,
        data: command.audio,
        expiresAt: expiresAt(now, this.retentionHours),
      }));

    if (!this.deps.provider.isAvailable()) {
      this.recordDiagnostic({
        stage: 'transcription.asr',
        code: 'KTT_2601',
        errorClass: 'provider_unavailable',
        reason: 'provider_unavailable',
        conversationId: command.conversationId ?? null,
        provider: this.deps.provider.providerName,
      });
      return this.fallback(record, command.locale, 'provider_unavailable');
    }

    try {
      const audio = await this.deps.assets.readData(record);
      const transcribed = await this.deps.provider.transcribe({
        locale: command.locale,
        audio: audio ?? command.audio,
        mimeType: command.mimeType,
      });
      const updated = await this.deps.assets.updateTranscript({
        id: record.id,
        text: transcribed.text,
        confidence: transcribed.confidence,
      });
      return {
        audioAssetId: updated.id,
        text: transcribed.text,
        confidence: transcribed.confidence,
        deduped: false,
        requiresConfirmation: requiresTranscriptConfirmation(transcribed.confidence),
        fallback: null,
      };
    } catch (error) {
      // 审查 P1-7：分类记录（内部错误绝不伪装成供应商降级），对外仍保持 KTT_2601 文本兜底语义。
      this.recordDiagnostic({
        stage: 'transcription.asr',
        code: 'KTT_2601',
        errorClass: classifySpeechError(error),
        reason: speechDiagnosticReason(error),
        conversationId: command.conversationId ?? null,
        provider: this.deps.provider.providerName,
      });
      return this.fallback(record, command.locale, 'asr_failed');
    }
  }

  /** 记录结构化诊断；出口缺省为 consoleSpeechDiagnostics（不静默）。 */
  private recordDiagnostic(
    event: Parameters<SpeechDiagnosticsPort['record']>[0],
  ): void {
    (this.deps.diagnostics ?? consoleSpeechDiagnostics).record(event);
  }

  /**
   * ASR 失败/不可用：返回文本快捷短语兜底，不抛错（§8：语音不是唯一入口）。
   * 响应显式携带 KTT_2601 + 可读 notice + reason，绝不返回伪造转写（如 STUB-ASR）。
   */
  private fallback(record: AudioAssetRecord, locale: AppLocale, reason: string): TranscribeResult {
    const fallback = textFallbackFor(locale);
    return {
      audioAssetId: record.id,
      text: '',
      confidence: 0,
      deduped: false,
      requiresConfirmation: true,
      fallback: { ...fallback, code: 'KTT_2601', mode: 'text_shortcuts', reason },
    };
  }

  /** 供 HTTP 层构造上限提示（≤10MB / ≤60s）。 */
  limits(): { maxBytes: number; maxSeconds: number } {
    return { maxBytes: 10 * 1024 * 1024, maxSeconds: MAX_AUDIO_SECONDS };
  }

  /** 会话中引用音频时必须校验归属（避免越权引用他人音频）。 */
  async getOwned(assetId: string, visitorId: string): Promise<AudioAssetRecord> {
    const record = await this.deps.assets.findById(assetId);
    if (!record || record.deletedAt !== null) {
      throw new KttError('KTT_1003', '音频不存在或已清理', { audioAssetId: assetId });
    }
    if (record.visitorId !== visitorId) {
      throw new KttError('KTT_1002', '无权访问该音频', { audioAssetId: assetId });
    }
    return record;
  }
}
