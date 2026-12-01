/**
 * @ktt/api / bootstrap/communication —— 语音用例装配（ARCH_SPEC Task 19/20/25 / §7.3 / §7.8 / §7.9）。
 *
 * Provider 由 SPEECH_PROVIDER 选择：
 *  - none（默认）：文本/快捷短语兜底，实时网关立即返回 KTT_2601；
 *  - stub：本地可插拔实现（无外部调用）；
 *  - dashscope：DashScope Qwen3.5-LiveTranslate 实时 ASR + 云端三语 TTS（缺 DASHSCOPE_API_KEY 构造即抛）。
 * 音频资产用文件系统实现（Task 19 契约缺口登记：不新增数据库表），目录固定在项目 artifacts/audio。
 */
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { Env } from '@ktt/config';
import { SPEECH_ERROR_CODES, type SpeechLocale } from '@ktt/contracts';
import {
  DisabledRealtimeSpeechUpstream,
  FileSystemAudioAssetStore,
  StubRealtimeSpeechUpstream,
  createRealtimeSpeechUpstream,
  createSpeechProvider,
  type SpeechProviderMode,
} from '@ktt/adapters';
import {
  SpeechRealtimeGatewayService,
  SynthesisService,
  TranscriptionService,
  classifySpeechError,
  consoleSpeechDiagnostics,
  createAudioCleanupHandler,
  speechDiagnosticReason,
  systemClock,
  textFallbackFor,
  type AudioCleanupHandler,
  type ReplyGeneratorPort,
  type RealtimeSpeechUpstreamPort,
  type SpeechDiagnosticsPort,
} from '@ktt/domain-communication';
import type { JobHandler } from '@ktt/jobs';
import { toConversationMessageData } from './conversation-message.ts';
import type { ConversationUseCases } from './conversation.ts';

export interface CommunicationUseCases {
  transcription: TranscriptionService;
  synthesis: SynthesisService;
  providerMode: SpeechProviderMode;
  providerAvailable: boolean;
  /** 实时语音网关（§7.9）；none 模式下 upstream 不可用，仍保留端点以返回 KTT_2601。 */
  realtime: SpeechRealtimeGatewayService;
  realtimeProvider: 'dashscope' | 'stub';
  realtimeAvailable: boolean;
  /** 音频 24h 清理 handler（注册到 API 进程的统一 job_queue 消费者）。 */
  audioCleanup: AudioCleanupHandler;
  /** 本领域在共享 job_queue 上注册的 handler 集合。 */
  jobHandlers: Record<string, JobHandler>;
}

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

function dashScopeOptions(env: Env) {
  return {
    apiKey: env.DASHSCOPE_API_KEY ?? '',
    wsBaseUrl: env.DASHSCOPE_WS_URL,
    realtimeModel: env.DASHSCOPE_REALTIME_MODEL,
    asrModel: env.DASHSCOPE_ASR_MODEL,
    ttsModel: env.DASHSCOPE_TTS_MODEL,
  };
}

function voiceFor(env: Env, locale: SpeechLocale): string | undefined {
  const table: Record<SpeechLocale, string> = {
    'zh-CN': env.DASHSCOPE_TTS_VOICE_ZH,
    'ru-RU': env.DASHSCOPE_TTS_VOICE_RU,
    'kk-KZ': env.DASHSCOPE_TTS_VOICE_KK,
  };
  const voice = table[locale]?.trim();
  return voice && voice.length > 0 ? voice : undefined;
}

function buildRealtimeUpstream(env: Env): { upstream: RealtimeSpeechUpstreamPort; provider: 'dashscope' | 'stub'; available: boolean } {
  if (env.SPEECH_PROVIDER === 'dashscope') {
    return { upstream: createRealtimeSpeechUpstream(dashScopeOptions(env)), provider: 'dashscope', available: true };
  }
  if (env.SPEECH_PROVIDER === 'stub') {
    return { upstream: new StubRealtimeSpeechUpstream(), provider: 'stub', available: true };
  }
  return { upstream: new DisabledRealtimeSpeechUpstream(), provider: 'stub', available: false };
}

/** ASR 最终文本 → 助手回答；失败时返回三语兜底文案（绝不抛错阻断核心旅程，§7.9/§8）。
 *
 * 成功时随 `assistant.text` 原子回传 §7.3 结构化结果（复用 conversationMessageDataSchema 同名字段），
 * 客户端据此直接渲染、不再为同一句语音调用 HTTP /messages（消除重复 LLM 调用）。
 */
export function createReplyGenerator(
  conversation: ConversationUseCases | undefined,
  /** 结构化诊断出口（审查 P1-7）：回答生成降级不得静默；缺省走 consoleSpeechDiagnostics。 */
  diagnostics: SpeechDiagnosticsPort = consoleSpeechDiagnostics,
): ReplyGeneratorPort {
  return {
    async reply(input) {
      const fallbackNotice = textFallbackFor(input.locale).notice;
      if (!conversation) {
        diagnostics.record({
          stage: 'realtime.reply',
          code: SPEECH_ERROR_CODES.conversationFailed,
          errorClass: 'provider_unavailable',
          reason: 'conversation_not_wired',
          conversationId: input.conversationId ?? null,
        });
        return { text: fallbackNotice, locale: input.locale, fallback: true };
      }
      try {
        let conversationId = input.conversationId ?? null;
        if (!conversationId) {
          const created = await conversation.service.startConversation({
            visitorId: input.visitorId,
            channel: 'h5',
            locale: input.locale,
          });
          conversationId = created.id;
        }
        const result = await conversation.service.handleTurn({
          conversationId,
          visitorId: input.visitorId,
          clientMessageId: crypto.randomUUID(),
          locale: input.locale,
          text: input.text,
        });
        const recent = await conversation.messages.listByConversation({ conversationId, limit: 1 });
        const last = recent[recent.length - 1];
        const data = toConversationMessageData({
          result,
          messageId: last ? last.id : conversationId,
          createdAt: last ? last.createdAt : new Date(),
        });
        return {
          text: result.message.text,
          locale: result.message.locale,
          fallback: result.fallback.mode !== 'none',
          conversationId,
          structured: {
            assistantMessage: data.assistantMessage,
            state: data.state,
            intent: data.intent,
            missingSlots: data.missingSlots,
            choices: data.choices,
          },
          ...(result.fallback.code ? { code: result.fallback.code } : {}),
        };
      } catch (error) {
        // 审查 P1-7：不再静默吞错 —— 分类记录（内部错误不伪装成供应商降级），对外保持兜底语义。
        diagnostics.record({
          stage: 'realtime.reply',
          code: SPEECH_ERROR_CODES.conversationFailed,
          errorClass: classifySpeechError(error),
          reason: speechDiagnosticReason(error),
          conversationId: input.conversationId ?? null,
        });
        return { text: fallbackNotice, locale: input.locale, fallback: true };
      }
    },
  };
}

export function buildCommunicationUseCases(input: { env: Env; conversation?: ConversationUseCases }): CommunicationUseCases {
  const { env } = input;
  const bundle = createSpeechProvider({
    mode: env.SPEECH_PROVIDER,
    baseUrl: env.SPEECH_BASE_URL ?? null,
    asrKey: env.SPEECH_ASR_APP_KEY ?? null,
    ttsKey: env.SPEECH_TTS_APP_KEY ?? null,
    dashscope: env.SPEECH_PROVIDER === 'dashscope' ? dashScopeOptions(env) : null,
  });
  const audioRoot = path.join(PROJECT_ROOT, 'artifacts', 'audio');
  const assets = new FileSystemAudioAssetStore({ rootDir: audioRoot });
  const clock = systemClock;
  /** 语音失败/降级的统一结构化诊断出口（审查 P1-7）。 */
  const speechDiagnostics: SpeechDiagnosticsPort = consoleSpeechDiagnostics;
  const realtimeUpstream = buildRealtimeUpstream(env);
  // 音频 24h 清理：走共享 job_queue，由 API 进程内的常驻消费者领取执行（幂等）。
  const audioCleanup = createAudioCleanupHandler({
    assets,
    clock,
    // 清理任务按存储实例隔离（审查 P1-6 延伸）：本地消费者只领取指向本存储根的任务。
    scope: audioRoot,
    intervalMinutes: env.AUDIO_CLEANUP_INTERVAL_MINUTES,
  });
  const realtime = new SpeechRealtimeGatewayService({
    upstream: realtimeUpstream.upstream,
    replies: createReplyGenerator(input.conversation, speechDiagnostics),
    clock,
    ids: { next: () => crypto.randomUUID() },
    sessionTtlSeconds: env.SPEECH_SESSION_TTL_SECONDS,
    voiceFor: (locale) => voiceFor(env, locale),
    diagnostics: speechDiagnostics,
  });
  return {
    transcription: new TranscriptionService({
      provider: bundle.provider,
      assets,
      clock,
      ids: { next: () => crypto.randomUUID() },
      retentionHours: env.AUDIO_RETENTION_HOURS,
      diagnostics: speechDiagnostics,
    }),
    synthesis: new SynthesisService({
      provider: bundle.provider,
      clock,
      retentionHours: env.AUDIO_RETENTION_HOURS,
    }),
    providerMode: bundle.mode,
    providerAvailable: bundle.available,
    realtime,
    realtimeProvider: realtimeUpstream.provider,
    realtimeAvailable: realtimeUpstream.available,
    audioCleanup,
    jobHandlers: { [audioCleanup.jobType]: audioCleanup },
  };
}
