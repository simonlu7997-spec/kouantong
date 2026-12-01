/**
 * @ktt/api / routes/voice —— 语音转写与合成（ARCH_SPEC §7.3 / Task 19-20）
 *
 * 转写：multipart/form-data（≤10MB / ≤60s）→ Task 19 stub Provider；Provider 不可用或 ASR
 * 失败时按 §8 返回空转写（H5 显示文本快捷短语），不静默提交错误文本、不向上抛 500。
 * 合成：text ≤500 字符；Gate C 不落地持久音频，统一返回 browserSpeechFallback（浏览器 Web Speech）。
 */
import { z } from 'zod';
import { publicApi, localeSchema, KttError } from '@ktt/contracts';
import type { CommunicationUseCases } from '../bootstrap/communication.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { requireVisitor } from '../plugins/auth.ts';
import { envelope } from '../plugins/errors.ts';

export interface VoiceRouteDeps {
  communication: CommunicationUseCases;
}

const ALLOWED_FIELD = { prefix: 'audio' } as const;

export async function registerVoiceRoutes(app: AppFastify, deps: VoiceRouteDeps): Promise<void> {
  app.post('/voice/transcriptions', async (request, reply) => {
    const visitorId = requireVisitor(request);
    if (!request.isMultipart()) {
      throw new KttError('KTT_1000', '语音转写必须使用 multipart/form-data');
    }
    let localeValue: string | null = null;
    let fileBuffer: Buffer | null = null;
    let mimeType = '';
    let durationSeconds: number | null = null;

    for await (const part of request.parts()) {
      if (part.type === 'field') {
        if (part.fieldname === 'locale' && typeof part.value === 'string') localeValue = part.value;
        if (part.fieldname === 'durationSeconds' && typeof part.value === 'string') {
          const parsed = Number(part.value);
          durationSeconds = Number.isFinite(parsed) ? parsed : null;
        }
        continue;
      }
      if (part.fieldname !== 'audio' && part.fieldname !== 'file') {
        // 丢弃未使用文件，避免连接悬挂。
        await part.toBuffer();
        continue;
      }
      mimeType = part.mimetype;
      fileBuffer = await part.toBuffer();
    }

    if (typeof localeValue !== 'string') {
      throw new KttError('KTT_1000', '缺少 locale 字段');
    }
    const locale = localeSchema.safeParse(localeValue);
    if (!locale.success) {
      throw new KttError('KTT_1000', 'locale 必须是 zh-CN / ru-RU / kk-KZ', { locale: localeValue });
    }
    if (!fileBuffer || fileBuffer.byteLength === 0) {
      throw new KttError('KTT_1000', '缺少音频文件字段 audio');
    }

    const result = await deps.communication.transcription.transcribe({
      visitorId,
      locale: locale.data,
      audio: fileBuffer,
      mimeType,
      durationSeconds,
    });

    // provider 字段让「桩(provider=stub)」与「真实/不可用(provider=dashscope)」在响应中一目了然，
    // 客户端绝不把桩文本误当成真实转写（Task 26 / 甲方反馈 STUB-ASR）。
    const data: Record<string, unknown> = {
      provider: deps.communication.providerMode,
      audioAssetId: result.audioAssetId,
      text: result.text,
      confidence: result.confidence,
      requiresConfirmation: result.requiresConfirmation,
      fallback: result.fallback,
    };
    // ASR 不可用：显式暴露错误码（KTT_2601），而非静默返回空文本。
    if (result.fallback) data.code = result.fallback.code;
    return reply.send(envelope(request, data));
  });

  app.post(
    '/voice/syntheses',
    { schema: { body: publicApi.voiceSynthesisInputSchema } },
    async (request, reply) => {
      requireVisitor(request);
      const body = request.body as z.infer<typeof publicApi.voiceSynthesisInputSchema>;
      const result = await deps.communication.synthesis.synthesize({
        locale: body.locale,
        text: body.text,
        ...(body.voice ? { voice: body.voice } : {}),
      });
      // Gate C：音频不落持久存储，统一由浏览器 Web Speech 合成（§7.3 允许该回退）。
      return reply.send(
        envelope(request, {
          browserSpeechFallback: true,
          providerProducedAudio: result.audio !== null,
        }),
      );
    },
  );
}

export const VOICE_ALLOWED_FIELD = ALLOWED_FIELD;
