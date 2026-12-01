/**
 * Task 32 —— LeadSearchService 接受可选 query 并交给商家目录仓储（§4.4 规则 1/7）。
 */
import { describe, expect, it } from 'vitest';
import { LeadSearchService } from '../src/application/lead-search-service.ts';
import type { MerchantDirectoryPort } from '../src/ports/index.ts';

class CapturingDirectory {
  lastFilter: Record<string, unknown> | null = null;
  list(filter: Record<string, unknown>) {
    this.lastFilter = filter;
    return Promise.resolve({ items: [], nextCursor: null });
  }
  listTranslations() {
    return Promise.resolve([]);
  }
  findById() {
    return Promise.resolve(null);
  }
}

function service(dir: CapturingDirectory): LeadSearchService {
  return new LeadSearchService({ merchants: dir as unknown as MerchantDirectoryPort });
}

describe('Task 32 LeadSearchService 可选 query', () => {
  it('把 query 交给仓储，类别与 active 硬过滤保持不变', async () => {
    const dir = new CapturingDirectory();
    const result = await service(dir).search({ category: 'restaurant', locale: 'kk-KZ', query: 'Хоргос' });
    expect(dir.lastFilter?.query).toBe('Хоргос');
    expect(dir.lastFilter?.category).toBe('restaurant');
    expect(dir.lastFilter?.status).toBe('active');
    expect(result.items).toEqual([]);
    expect(result.locale).toBe('kk-KZ');
  });

  it('缺省 query 时不注入过滤键（向后兼容）', async () => {
    const dir = new CapturingDirectory();
    await service(dir).search({ category: 'leisure', locale: 'zh-CN' });
    expect('query' in (dir.lastFilter ?? {})).toBe(false);
  });
});
