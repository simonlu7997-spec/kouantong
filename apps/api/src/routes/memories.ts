/**
 * @ktt/api / routes/memories —— 访客记忆端点（ARCH_SPEC §7.3 / 任务 29 Memory Gate 2）。
 *
 * 传输层职责：Schema 校验、访客归属、幂等（Idempotency-Key）与 §7.3 data 形状映射。
 * 业务规则（来源追溯 / 冲突 / 纠正白名单 / 删除 / 撤回去标识化）位于 @ktt/domain-conversation。
 */
import { z } from 'zod';
import { publicApi } from '@ktt/contracts';
import type { KyselyIdempotencyRepository } from '@ktt/db';
import type { MemoryUseCases } from '../bootstrap/memory.ts';
import type { AppFastify } from '../bootstrap/types.ts';
import { requireVisitor } from '../plugins/auth.ts';
import { envelope } from '../plugins/errors.ts';
import { idempotencyKeyOf } from '../plugins/guards.ts';
import { runIdempotent, sendIdempotentOutcome } from '../plugins/idempotency.ts';

export interface MemoryRouteDeps {
  memory: MemoryUseCases;
  idempotency: KyselyIdempotencyRepository;
  /** 不可逆 IP 哈希（审计用）；未装配时审计写 null。 */
  hashIp?: (ip: string) => string;
}

const memoryPathParams = z.object({ id: z.string().uuid() });

export async function registerMemoryRoutes(app: AppFastify, deps: MemoryRouteDeps): Promise<void> {
  // GET 天然幂等；仅返回当前访客，且仓储/领域层已剥离内部提示文本。
  app.get(
    '/me/memories',
    { schema: { querystring: publicApi.memoriesQuerySchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const query = request.query as z.infer<typeof publicApi.memoriesQuerySchema>;
      const page = await deps.memory.service.list({
        visitorId,
        ...(query.type ? { type: query.type } : {}),
        ...(query.status ? { status: query.status } : {}),
        cursor: query.cursor ?? null,
        pageSize: query.pageSize,
      });
      return reply.send(envelope(request, { items: page.items, nextCursor: page.nextCursor }));
    },
  );

  app.patch(
    '/me/memories/:id',
    { schema: { params: memoryPathParams, body: publicApi.memoryCorrectInputSchema } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as z.infer<typeof memoryPathParams>;
      const body = request.body as z.infer<typeof publicApi.memoryCorrectInputSchema>;
      const outcome = await runIdempotent(
        {
          repository: deps.idempotency,
          scope: 'correctMemory:' + params.id + ':' + visitorId,
          key: idempotencyKeyOf(request),
          request,
          body,
        },
        async () => {
          const memory = await deps.memory.service.correct({
            visitorId,
            id: params.id,
            value: body.value,
            ...(body.locale ? { locale: body.locale } : {}),
            expectedUpdatedAt: body.expectedUpdatedAt,
            // 治理留痕：能追到“哪次请求/哪个来源 IP”，不只追到“谁”。
            requestId: request.requestId,
            ipHash: deps.hashIp ? deps.hashIp(request.ip) : null,
          });
          return { status: 200, body: envelope(request, { memory }), resourceId: memory.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );

  app.delete(
    '/me/memories/:id',
    { schema: { params: memoryPathParams } },
    async (request, reply) => {
      const visitorId = requireVisitor(request);
      const params = request.params as z.infer<typeof memoryPathParams>;
      const outcome = await runIdempotent(
        {
          repository: deps.idempotency,
          scope: 'deleteMemory:' + params.id + ':' + visitorId,
          key: idempotencyKeyOf(request),
          request,
          body: {},
        },
        async () => {
          const result = await deps.memory.service.remove({
            visitorId,
            id: params.id,
            requestId: request.requestId,
            ipHash: deps.hashIp ? deps.hashIp(request.ip) : null,
          });
          return { status: 200, body: envelope(request, result), resourceId: result.id };
        },
      );
      return sendIdempotentOutcome(reply, outcome);
    },
  );
}
