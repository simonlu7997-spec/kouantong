/**
 * @ktt/api / routes/conversations —— C 端对话（ARCH_SPEC §7.3 / Task 18-20）
 *
 * 传输层职责：Schema 校验、归属校验、幂等（clientMessageId / Idempotency-Key）、
 * 领域结果 → §7.3 data 形状映射。业务状态机全部在 @ktt/domain-conversation。
 */
import { z } from 'zod';
import { publicApi, KttError } from '@ktt/contracts';
import { inferLocaleFromText } from '@ktt/domain-communication';
import type { KyselyIdempotencyRepository } from '@ktt/db';
import type { Repositories } from '@ktt/db';
import type { ConversationUseCases } from '../bootstrap/conversation.ts';
import type { CommunicationUseCases } from '../bootstrap/communication.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { toConversationMessageData } from '../bootstrap/conversation-message.ts';
import { requireVisitor } from '../plugins/auth.ts';
import { envelope } from '../plugins/errors.ts';
import { idempotencyKeyOf } from '../plugins/guards.ts';
import { runIdempotent, sendIdempotentOutcome } from '../plugins/idempotency.ts';

export interface ConversationRouteDeps {
  conversation: ConversationUseCases;
  communication: CommunicationUseCases;
  repositories: Repositories;
  idempotency: KyselyIdempotencyRepository;
}

const conversationPathParams = z.object({ id: z.string().uuid() });

export async function registerConversationRoutes(app: AppFastify, deps: ConversationRouteDeps): Promise<void> {
  app.post(
    '/conversations',
    { schema: { body: publicApi.conversationCreateInputSchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const body = request.body as z.infer<typeof publicApi.conversationCreateInputSchema>;
      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'createConversation:' + visitorId, key: idempotencyKeyOf(request), request, body },
        async () => {
          const conversation = await deps.conversation.service.startConversation({
            visitorId,
            channel: body.channel,
            locale: body.locale,
          });
          return {
            status: 200,
            body: envelope(request, { conversationId: conversation.id, state: 'listening' as const }),
            resourceId: conversation.id,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.post(
    '/conversations/:id/messages',
    { schema: { params: conversationPathParams, body: publicApi.conversationMessageInputSchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as z.infer<typeof conversationPathParams>;
      const body = request.body as z.infer<typeof publicApi.conversationMessageInputSchema>;

      const conversation = await deps.conversation.service.getConversation(params.id);
      if (!conversation) throw new KttError('KTT_1003', '会话不存在', { conversationId: params.id });
      if (conversation.visitorId !== visitorId) {
        throw new KttError('KTT_1002', '无权访问该会话', { conversationId: params.id });
      }

      // 音频资产 → 复用 Task 19 转写结果（低置信度由编排层要求确认）。
      let text = body.text ?? null;
      let asrConfidence: number | undefined;
      if (!text && body.audioAssetId) {
        const asset = await deps.communication.transcription.getOwned(body.audioAssetId, visitorId);
        if (asset.transcript) {
          text = asset.transcript;
          asrConfidence = asset.confidence ?? undefined;
        }
      }

      const outcome = await runIdempotent(
        {
          repository: deps.idempotency,
          scope: 'conversationMessage:' + params.id,
          key: body.clientMessageId,
          request,
          body,
        },
        async () => {
          // 2026-10-12（所有者要求）：输出语言跟随**用户输入语言**。
          // 此前固定用 conversation.locale（会话创建时的界面语言，默认 zh-CN），导致说哈语/俄语
          // 却得到中文回复（文字与 TTS 同源）。此处按输入文本推断语种，取不到时才回退会话语言。
          const turnLocale = inferLocaleFromText(text ?? '') ?? conversation.locale;
          const result = await deps.conversation.service.handleTurn({
            conversationId: params.id,
            visitorId,
            clientMessageId: body.clientMessageId,
            locale: turnLocale,
            ...(text ? { text } : {}),
            ...(body.audioAssetId ? { audioAssetId: body.audioAssetId } : {}),
            ...(asrConfidence !== undefined ? { asrConfidence } : {}),
            ...(body.selectedChoiceId ? { selectedChoiceId: body.selectedChoiceId } : {}),
          });

          const recent = await deps.repositories.conversationMessages.listByConversation({
            conversationId: params.id,
            limit: 1,
          });
          const last = recent[recent.length - 1];
          const messageId = last ? last.id : result.conversationId;
          const createdAt = last ? last.createdAt : new Date();

          // §7.3 data 由共享映射产出（与 §7.9 assistant.text 结构化字段同源）。
          const data = toConversationMessageData({ result, messageId, createdAt });

          return {
            status: 200,
            body: envelope(request, {
              ...data,
              degraded: result.degraded,
              requiresTranscriptConfirmation: result.requiresTranscriptConfirmation,
            }),
            resourceId: messageId,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.get(
    '/conversations/:id',
    { schema: { params: conversationPathParams } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as z.infer<typeof conversationPathParams>;
      const conversation = await deps.conversation.service.getConversation(params.id);
      if (!conversation) throw new KttError('KTT_1003', '会话不存在', { conversationId: params.id });
      if (conversation.visitorId !== visitorId) {
        throw new KttError('KTT_1002', '无权访问该会话', { conversationId: params.id });
      }
      const messages = await deps.repositories.conversationMessages.listByConversation({
        conversationId: params.id,
        limit: 100,
      });
      return reply.send(
        envelope(request, {
          conversation: {
            conversationId: conversation.id,
            locale: conversation.locale,
            channel: conversation.channel,
            state: conversation.state,
            status: conversation.status,
            startedAt: conversation.startedAt.toISOString(),
            endedAt: conversation.endedAt ? conversation.endedAt.toISOString() : null,
          },
          messages: messages.map((message) => ({
            messageId: message.id,
            role: message.role,
            text: message.contentText,
            createdAt: message.createdAt.toISOString(),
          })),
        }),
      );
    },
  );
}
