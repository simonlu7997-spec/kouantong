/**
 * @ktt/api / bootstrap/memory —— 记忆用例装配（ARCH_SPEC §7.3 / 任务 29 Memory Gate 2）。
 * 领域服务只依赖结构化 Port；@ktt/db 仓储以结构化类型满足（§4.3 规则 4）。
 */
import { ProfileMemoryService } from '@ktt/domain-conversation';
import { hasActiveProfileConsent } from '@ktt/domain-identity';
import type { Repositories } from '@ktt/db';

export interface MemoryUseCases {
  service: ProfileMemoryService;
}

export function buildMemoryUseCases(input: { repositories: Repositories }): MemoryUseCases {
  const service = new ProfileMemoryService({
    facts: input.repositories.profileMemoryFacts,
    summaries: input.repositories.conversationMemorySummaries,
    audit: input.repositories.auditLogs,
    // P2-13：读写入统一在服务层校验同意，不依赖调用方或撤回清理任务。
    consent: {
      async isActive(visitorId: string): Promise<boolean> {
        const visitor = await input.repositories.visitors.findById(visitorId);
        return visitor !== null && hasActiveProfileConsent(visitor);
      },
    },
  });
  return { service };
}
