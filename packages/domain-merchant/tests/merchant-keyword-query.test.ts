/**
 * Task 32 —— MerchantQueryService（C 端 GET /merchants）把可选 query 透传到仓储（§4.4 规则 7）。
 */
import { describe, expect, it } from 'vitest';
import { MerchantQueryService } from '../src/application/merchant-query.ts';
import type {
  MerchantListFilter,
  MerchantPage,
  MerchantRepositoryPort,
} from '../src/ports/index.ts';

class CapturingRepository {
  lastFilter: MerchantListFilter | null = null;
  list(filter: MerchantListFilter): Promise<MerchantPage> {
    this.lastFilter = filter;
    return Promise.resolve({ items: [], nextCursor: null });
  }
  listTranslationsFor(): Promise<Map<string, never[]>> {
    return Promise.resolve(new Map());
  }
}

function service(repo: CapturingRepository): MerchantQueryService {
  return new MerchantQueryService({
    merchants: repo as unknown as MerchantRepositoryPort,
    offerings: {} as never,
  });
}

describe('Task 32 MerchantQueryService 可选 query 透传', () => {
  it('非空 query 透传到仓储，并固定 status=active', async () => {
    const repo = new CapturingRepository();
    await service(repo).list({ category: 'hotel', locale: 'zh-CN', query: '  口岸  ' });
    expect(repo.lastFilter?.query).toBe('  口岸  ');
    expect(repo.lastFilter?.status).toBe('active');
    expect(repo.lastFilter?.category).toBe('hotel');
  });

  it('缺省 query 时保持既有全品类浏览（不注入过滤）', async () => {
    const repo = new CapturingRepository();
    await service(repo).list({ category: 'restaurant', locale: 'ru-RU' });
    expect(repo.lastFilter?.query).toBeUndefined();
  });
});
