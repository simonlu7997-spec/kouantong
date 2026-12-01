/**
 * @ktt/contracts / speech —— 实时语音 WebSocket 契约（ARCH_SPEC §7.9 / Task 25）
 *
 * 本文件是三端共享的**唯一事件事实来源**：帧常量、客户端事件、服务端事件的 Zod Schema 与 TS 类型。
 * 传输层（apps/api/src/routes/speech-gateway）与前端（apps/h5/src/lib/voice-realtime.ts）都必须依赖此处，
 * 不得各自硬编码事件名或字段。
 */
import { z } from 'zod';
import { uuidSchema } from '../common/index.ts';
import { conversationMessageDataSchema } from '../public/index.ts';

// ── 帧与音频常量（§7.9 帧格式）─────────────────────────────────────────────
/** 端点路径（挂载在 API_BASE_PATH 之下，见 registerRoutes）。 */
export const SPEECH_REALTIME_PATH = '/voice/realtime';
/** 音频编码固定为 16kHz / 16bit / PCM little-endian / 单声道。 */
export const SPEECH_AUDIO_ENCODING = 'pcm_s16le' as const;
export const SPEECH_SAMPLE_RATE_HZ = 16000 as const;
export const SPEECH_BITS_PER_SAMPLE = 16 as const;
export const SPEECH_CHANNELS = 1 as const;
/** 字节/毫秒：16000 samples/s × 2 bytes ÷ 1000 = 32。 */
export const SPEECH_BYTES_PER_MS = (SPEECH_SAMPLE_RATE_HZ * (SPEECH_BITS_PER_SAMPLE / 8)) / 1000;
/** 建议 20–100ms，优先 40ms（1280 bytes）。 */
export const SPEECH_FRAME_MIN_MS = 20;
export const SPEECH_FRAME_MAX_MS = 100;
export const SPEECH_FRAME_PREFERRED_MS = 40;
export const SPEECH_FRAME_PREFERRED_BYTES = SPEECH_BYTES_PER_MS * SPEECH_FRAME_PREFERRED_MS;
/** 单帧上限 3200 bytes（硬约束）。 */
export const SPEECH_FRAME_MAX_BYTES = 3200;
/** 二进制帧必须为偶数长度（16bit 样本对齐）。 */
export const SPEECH_FRAME_MIN_BYTES = 2;

// ── locale（§7.9：start.locale 允许 auto；识别结果返回具体语言）───────────
export const speechLocaleSchema = z.enum(['zh-CN', 'ru-RU', 'kk-KZ']);
export const speechStartLocaleSchema = z.enum(['auto', 'zh-CN', 'ru-RU', 'kk-KZ']);
export type SpeechLocale = z.infer<typeof speechLocaleSchema>;
export type SpeechStartLocale = z.infer<typeof speechStartLocaleSchema>;

/** 上游/识别返回的短语言码（zh/ru/kk/en…）映射到本平台 locale。 */
export function mapDetectedLocale(code: string | null | undefined): SpeechLocale | null {
  if (!code) return null;
  const lower = code.toLowerCase();
  if (lower.startsWith('zh')) return 'zh-CN';
  if (lower.startsWith('ru')) return 'ru-RU';
  if (lower.startsWith('kk') || lower.startsWith('kz')) return 'kk-KZ';
  return null;
}

// ── 客户端 → 服务端事件 ────────────────────────────────────────────────────
export const speechStartAudioSchema = z.object({
  encoding: z.literal(SPEECH_AUDIO_ENCODING),
  sampleRateHz: z.literal(SPEECH_SAMPLE_RATE_HZ),
  bitsPerSample: z.literal(SPEECH_BITS_PER_SAMPLE),
  channels: z.literal(SPEECH_CHANNELS),
});

export const speechStartSchema = z.object({
  event: z.literal('speech.start'),
  requestId: z.string().min(1).max(128),
  conversationId: z.string().min(1).max(128).optional(),
  locale: speechStartLocaleSchema,
  audio: speechStartAudioSchema,
  tts: z.object({
    enabled: z.boolean(),
    locale: speechLocaleSchema.optional(),
    voice: z.string().min(1).max(64).optional(),
  }),
});

export const speechEndReasonSchema = z.enum(['user_stop', 'silence', 'client_cancel']);
export const speechEndSchema = z.object({
  event: z.literal('speech.end'),
  requestId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128).optional(),
  reason: speechEndReasonSchema,
});

export const speechClientEventSchema = z.union([speechStartSchema, speechEndSchema]);
export type SpeechStartEvent = z.infer<typeof speechStartSchema>;
export type SpeechEndEvent = z.infer<typeof speechEndSchema>;
export type SpeechEndReason = z.infer<typeof speechEndReasonSchema>;
export type SpeechClientEvent = z.infer<typeof speechClientEventSchema>;

// ── 服务端 → 客户端事件 ────────────────────────────────────────────────────
export const speechReadySchema = z.object({
  event: z.literal('speech.ready'),
  requestId: z.string(),
  sessionId: z.string(),
  acceptedAudio: speechStartAudioSchema,
  provider: z.enum(['dashscope', 'stub']),
});

export const asrPartialSchema = z.object({
  event: z.literal('asr.partial'),
  requestId: z.string(),
  sessionId: z.string(),
  sequence: z.number().int().nonnegative(),
  text: z.string(),
  detectedLocales: z.array(speechLocaleSchema),
  isFinal: z.literal(false),
});

export const asrFinalSchema = z.object({
  event: z.literal('asr.final'),
  requestId: z.string(),
  sessionId: z.string(),
  sequence: z.number().int().nonnegative(),
  text: z.string(),
  detectedLocales: z.array(speechLocaleSchema),
  confidence: z.number().min(0).max(1).optional(),
  isFinal: z.literal(true),
});

/**
 * §7.9 结构化结果：直接复用 §7.3 `POST /conversations/:id/messages` 响应 Schema 的同名字段
 * （conversationMessageDataSchema），不另建 WebSocket 专用意图/候选/状态定义。
 *
 * 候选上限、字段语义与 §7.3 完全一致（choices 由 §7.3 的 choiceSchema 定义并 max(3)）。
 * 领域编排已同时产生回答文本与候选结果，随 assistant.text 一次原子回传。
 */
const conversationMessageShape = conversationMessageDataSchema.shape;
export const assistantStructuredResultSchema = z.object({
  assistantMessage: conversationMessageShape.assistantMessage,
  state: conversationMessageShape.state,
  intent: conversationMessageShape.intent,
  missingSlots: conversationMessageShape.missingSlots,
  choices: conversationMessageShape.choices,
});
export type AssistantStructuredResult = z.infer<typeof assistantStructuredResultSchema>;

/**
 * 服务端 → 客户端 `assistant.text`。
 *
 * 新增结构化字段均为**可选**：新服务端始终回传，旧服务端缺失时客户端按原 HTTP 路径降级
 * （§7.9「仅当…收到不含这些新增字段的 assistant.text 时，才允许按原 HTTP 路径降级」）。
 * `fallback` 为 §7.3 同名同义字段，维持既有必填；`text` 是 assistantMessage.text 的展示/TTS 投影。
 */
export const assistantTextSchema = z.object({
  event: z.literal('assistant.text'),
  requestId: z.string(),
  sessionId: z.string(),
  /** 本次结果所属会话（未在 speech.start 提供时由服务端创建并回传）。 */
  conversationId: uuidSchema.optional(),
  locale: speechLocaleSchema,
  text: z.string(),
  assistantMessage: conversationMessageShape.assistantMessage.optional(),
  state: conversationMessageShape.state.optional(),
  intent: conversationMessageShape.intent.optional(),
  missingSlots: conversationMessageShape.missingSlots.optional(),
  choices: conversationMessageShape.choices.optional(),
  /** §7.3 同名同义字段（直接复用，未另建）。 */
  fallback: conversationMessageShape.fallback,
});

export const ttsStartSchema = z.object({
  event: z.literal('tts.start'),
  requestId: z.string(),
  sessionId: z.string(),
  locale: speechLocaleSchema,
  encoding: z.string(),
  sampleRateHz: z.number().int().positive(),
  channels: z.number().int().positive(),
});

export const ttsEndSchema = z.object({
  event: z.literal('tts.end'),
  requestId: z.string(),
  sessionId: z.string(),
  durationMs: z.number().int().nonnegative().optional(),
});

export const speechErrorEventSchema = z.object({
  event: z.literal('error'),
  requestId: z.string(),
  sessionId: z.string().optional(),
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
  fatal: z.boolean(),
  retryable: z.boolean(),
});

export const speechServerEventSchema = z.union([
  speechReadySchema,
  asrPartialSchema,
  asrFinalSchema,
  assistantTextSchema,
  ttsStartSchema,
  ttsEndSchema,
  speechErrorEventSchema,
]);
export type SpeechReadyEvent = z.infer<typeof speechReadySchema>;
export type AsrPartialEvent = z.infer<typeof asrPartialSchema>;
export type AsrFinalEvent = z.infer<typeof asrFinalSchema>;
export type AssistantTextEvent = z.infer<typeof assistantTextSchema>;
export type TtsStartEvent = z.infer<typeof ttsStartSchema>;
export type TtsEndEvent = z.infer<typeof ttsEndSchema>;
export type SpeechErrorEvent = z.infer<typeof speechErrorEventSchema>;
export type SpeechServerEvent = z.infer<typeof speechServerEventSchema>;

// ── 事件名常量（避免字符串漂移）────────────────────────────────────────────
export const SPEECH_EVENTS = {
  start: 'speech.start',
  ready: 'speech.ready',
  end: 'speech.end',
  asrPartial: 'asr.partial',
  asrFinal: 'asr.final',
  assistantText: 'assistant.text',
  ttsStart: 'tts.start',
  ttsEnd: 'tts.end',
  error: 'error',
} as const;

export const SPEECH_ERROR_CODES = {
  unavailable: 'KTT_2601',
  badFrame: 'KTT_2602',
  outOfOrder: 'KTT_2603',
  upstreamInterrupted: 'KTT_2604',
  unauthenticated: 'KTT_1001',
  invalidPayload: 'KTT_1000',
  rateLimited: 'KTT_1100',
  conversationDegraded: 'KTT_2201',
  conversationFailed: 'KTT_2401',
} as const;
