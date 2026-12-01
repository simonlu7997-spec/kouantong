/**
 * @ktt/domain-communication / ports —— 通知与语音领域 Port（ARCH_SPEC §4.1 #14 / §4.3 规则 4/5 / §7.8）
 *
 * 领域包不导入 Kysely / pg / SQL，也不导入外部 SDK：ASR/TTS 经 SpeechPort 注入，
 * 音频落盘经 AudioAssetStorePort 注入（Gate C 用文件系统实现，不新增数据库表）。
 */
export type AppLocale = 'zh-CN' | 'ru-RU' | 'kk-KZ';

export interface ClockPort {
  now(): Date;
}

export interface IdGeneratorPort {
  next(): string;
}

export const systemClock: ClockPort = { now: () => new Date() };

// ── 语音 Provider（§7.8 SpeechPort；§3：环境变量选择，Gate C 交付 stub）────────

export type SpeechProviderName = 'none' | 'stub' | 'real' | 'dashscope';

/** ARCH_SPEC §7.8 SpeechPort：转写与合成。 */
export interface SpeechPort {
  transcribe(input: {
    locale: AppLocale;
    audio: Buffer;
    mimeType: string;
  }): Promise<{ text: string; confidence: number }>;
  synthesize(input: {
    locale: AppLocale;
    text: string;
    voice?: string;
  }): Promise<{ audio: Buffer; mimeType: string }>;
}

/**
 * 可插拔 Provider：除 §7.8 契约外，显式暴露可用性。
 * real 缺配置时构造函数即抛 SpeechConfigError，绝不伪造「已接通」。
 */
export interface SpeechProviderPort extends SpeechPort {
  readonly providerName: SpeechProviderName;
  isAvailable(): boolean;
}

// ── 音频资产（§2.4：音频处理完成即删除，最长 24 小时）────────────────────────

export interface AudioAssetRecord {
  id: string;
  visitorId: string;
  conversationId: string | null;
  locale: AppLocale;
  sha256: string;
  mimeType: string;
  byteLength: number;
  durationSeconds: number | null;
  storagePath: string;
  transcript: string | null;
  confidence: number | null;
  createdAt: Date;
  expiresAt: Date;
  deletedAt: Date | null;
}

export interface AudioAssetPutInput {
  id: string;
  visitorId: string;
  conversationId: string | null;
  locale: AppLocale;
  sha256: string;
  mimeType: string;
  durationSeconds: number | null;
  data: Buffer;
  expiresAt: Date;
}

export interface AudioAssetStorePort {
  put(input: AudioAssetPutInput): Promise<AudioAssetRecord>;
  findById(id: string): Promise<AudioAssetRecord | null>;
  /** 文件 SHA256 + locale 去重：返回 since 之后仍未删除的相同资产。 */
  findBySha256(input: { sha256: string; locale: AppLocale; since: Date }): Promise<AudioAssetRecord | null>;
  readData(record: AudioAssetRecord): Promise<Buffer | null>;
  updateTranscript(input: { id: string; text: string; confidence: number }): Promise<AudioAssetRecord>;
  listExpired(input: { now: Date }): Promise<AudioAssetRecord[]>;
  markDeleted(id: string, at: Date): Promise<void>;
  /**
   * 孤儿回收（审查 P1-6）：扫描存储目录，删除索引中不存在或已标记删除的数据文件。
   * 可选实现；索引不可用时必须抛错而非返回 0（不得基于空索引误删）。
   */
  sweepOrphans?(now: Date): Promise<number>;
}

// ── 作业队列（§4.1 #15：24h 清理走 job_queue）──────────────────────────────

export interface JobEnqueuePort {
  enqueue(input: {
    jobType: string;
    payload: unknown;
    runAt?: Date;
    dedupeKey?: string;
    maxAttempts?: number;
    priority?: number;
  }): Promise<string>;
}

// ── 领域错误 ────────────────────────────────────────────────────────────────

export class SpeechUnavailableError extends Error {
  readonly code = 'KTT_2601';
  readonly details: Record<string, unknown>;

  constructor(message = '语音服务不可用，请改用文字', details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'SpeechUnavailableError';
    this.details = details;
  }
}

export class SpeechConfigError extends Error {
  readonly code = 'SPEECH_CONFIG_INVALID';
  readonly details: Record<string, unknown>;

  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'SpeechConfigError';
    this.details = details;
  }
}
