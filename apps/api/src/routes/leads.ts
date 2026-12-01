/**
 * @ktt/api / routes/leads —— C 端电话/导航/意向线索（ARCH_SPEC §7.3 Task 17）。
 * 幂等：Idempotency-Key 优先；缺省时以请求体 SHA-256 作为去重键（client-event-id 语义）。
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { publicApi, uuidSchema } from '@ktt/contracts';
import type { KyselyIdempotencyRepository, Repositories } from '@ktt/db';
import { encryptField } from '@ktt/domain-identity';
import type { LeadUseCases } from '../bootstrap/lead.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { requireVisitor } from '../plugins/auth.ts';
import { envelope } from '../plugins/errors.ts';
import { idempotencyKeyOf } from '../plugins/guards.ts';
import { runIdempotent, sendIdempotentOutcome } from '../plugins/idempotency.ts';

export interface LeadRouteDeps {
  lead: LeadUseCases;
  idempotency: KyselyIdempotencyRepository;
  repositories: Repositories;
  /** PII 字段加密密钥（AES-256-GCM）；只用于联系方式，不落日志。 */
  fieldEncryptionKey: string;
}

export async function registerLeadRoutes(app: AppFastify, deps: LeadRouteDeps): Promise<void> {
  app.post('/leads', { schema: { body: publicApi.leadInputSchema } }, async (request, reply) => {
    const visitorId = requireVisitor(request);
    const body = request.body as z.infer<typeof publicApi.leadInputSchema>;
    // P0-5：缺省键必须绑定访客，避免不同访客相同 body 命中同一条全局记录。
    const key =
      idempotencyKeyOf(request) ?? createHash('sha256').update(visitorId + '\u0000' + JSON.stringify(body)).digest('hex');
    const outcome = await runIdempotent(
      { repository: deps.idempotency, scope: 'createLead:' + visitorId, key, request, body },
      async () => {
        const result = await deps.lead.leads.record({
          visitorId,
          merchantId: body.merchantId,
          ...(body.conversationId !== undefined ? { conversationId: body.conversationId } : {}),
          leadType: body.leadType,
          sourceChannel: body.sourceChannel,
          ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
        });
        return {
          status: 200,
          body: envelope(request, { leadId: result.lead.id, actionUrl: result.actionUrl }),
          resourceId: result.lead.id,
        };
      },
    );
    return sendIdempotentOutcome(reply, outcome);
  });

  /**
   * 商户咨询留资（ARCH_SPEC-detail-pages-v1 §3.2）。
   * 只建线索，不生成订单、不收款；联系方式加密存储且不回显。
   */
  app.post(
    '/merchants/:id/leads',
    {
      schema: {
        params: z.object({ id: uuidSchema }),
        body: publicApi.merchantLeadInputSchema,
      },
    },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as { id: string };
      const body = request.body as z.infer<typeof publicApi.merchantLeadInputSchema>;
      const key =
        idempotencyKeyOf(request) ??
        createHash('sha256').update(visitorId + '\u0000merchantLead\u0000' + JSON.stringify(body)).digest('hex');

      const outcome = await runIdempotent(
        { repository: deps.idempotency, scope: 'createMerchantLead:' + visitorId, key, request, body },
        async () => {
          const result = await deps.repositories.merchantDetailProfiles.createConsultationLead({
            merchantId: params.id,
            visitorId,
            headcount: body.headcount,
            budgetFen: body.budgetFen,
            preferenceTags: body.preferenceTags ?? [],
            contactPhoneCiphertext: body.contactPhone
              ? encryptField(body.contactPhone, deps.fieldEncryptionKey)
              : null,
            note: body.note ?? null,
            // 与产品留资一致：7 天未联系即失效，避免长期保存 PII。
            expiresAt: new Date(Date.now() + 7 * 86_400_000),
          });
          return {
            status: 200,
            body: envelope(request, {
              leadId: result.leadId,
              status: result.status,
              expiresAt: result.expiresAt.toISOString(),
            }),
            resourceId: result.leadId,
          };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );
}
