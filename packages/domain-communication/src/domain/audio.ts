/**
 * @ktt/domain-communication / domain / audio —— 音频上传校验与 24h 保留策略（§2.4 / §7.3 / Task 19）。
 *
 * 上传约束（§7.3 POST /voice/transcriptions）：≤10MB、≤60s、仅音频 MIME；
 * 保留策略（§2.4）：音频处理完成即删除，最长 24 小时。
 */
import { KttError } from '@ktt/contracts';
import type { AppLocale } from '../ports/index.ts';

/** POST /voice/transcriptions 上限：10MB。 */
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
/** 语音时长上限：60s。 */
export const MAX_AUDIO_SECONDS = 60;
/** 默认保留时长（小时）；可由 AUDIO_RETENTION_HOURS 覆盖。 */
export const DEFAULT_AUDIO_RETENTION_HOURS = 24;
/** POST /voice/syntheses 文本上限：500 字符。 */
export const MAX_SYNTHESIS_CHARS = 500;

export const ALLOWED_AUDIO_MIME_TYPES: readonly string[] = [
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/ogg',
  'audio/webm',
  'audio/amr',
];

export interface AudioUploadDescriptor {
  mimeType: string;
  byteLength: number;
  /** 客户端提示（不可信，仅作 fallback）。 */
  durationSeconds?: number | null;
  /** 服务端从容器/PCM 样本推导的真实时长（可信，P2-4）；有值时优先于客户端提示。 */
  derivedDurationSeconds?: number | null;
}

/** 校验失败统一抛 KTT_1000（参数或 Schema 校验失败），不进入存储/Provider 调用。 */
export function assertValidAudioUpload(descriptor: AudioUploadDescriptor): void {
  const mime = descriptor.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_AUDIO_MIME_TYPES.includes(mime)) {
    throw new KttError('KTT_1000', '不支持的音频格式', { mimeType: descriptor.mimeType });
  }
  if (!Number.isFinite(descriptor.byteLength) || descriptor.byteLength <= 0) {
    throw new KttError('KTT_1000', '音频内容为空', { byteLength: descriptor.byteLength });
  }
  if (descriptor.byteLength > MAX_AUDIO_BYTES) {
    throw new KttError('KTT_1000', '音频超过 10MB 上限', { byteLength: descriptor.byteLength });
  }
  // P2-4：优先采用服务端推导时长；客户端字段仅在没有推导结果时兜底。
  const derived =
    descriptor.derivedDurationSeconds !== undefined && descriptor.derivedDurationSeconds !== null
      ? descriptor.derivedDurationSeconds
      : null;
  const effective = derived ?? descriptor.durationSeconds ?? null;
  if (effective !== null && effective > MAX_AUDIO_SECONDS) {
    throw new KttError('KTT_1000', '音频超过 60 秒上限', {
      durationSeconds: effective,
      source: derived !== null ? 'container' : 'client_hint',
    });
  }
}

export function assertValidSynthesisText(text: string): void {
  const trimmed = text.trim();
  if (trimmed.length === 0) throw new KttError('KTT_1000', '合成文本不能为空');
  if (trimmed.length > MAX_SYNTHESIS_CHARS) {
    throw new KttError('KTT_1000', '合成文本超过 500 字符上限', { length: trimmed.length });
  }
}

export function expiresAt(createdAt: Date, retentionHours: number): Date {
  const hours = retentionHours > 0 ? retentionHours : DEFAULT_AUDIO_RETENTION_HOURS;
  return new Date(createdAt.getTime() + hours * 60 * 60 * 1000);
}

export function isExpired(input: { createdAt: Date; now: Date; retentionHours: number }): boolean {
  return expiresAt(input.createdAt, input.retentionHours).getTime() <= input.now.getTime();
}

/** 去重键：文件 SHA256 + locale（§7.3）。 */
export function audioDedupeKey(sha256: string, locale: AppLocale): string {
  return sha256 + ':' + locale;
}
