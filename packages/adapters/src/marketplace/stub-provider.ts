/**
 * @ktt/adapters / marketplace / stub-provider —— 无 App Key 时的可插拔本地实现
 * （ARCH_SPEC Task 12 前提：完整实现适配器边界 + 协议实现，真实网络调用经可注入 Transport）
 *
 * stub 只替换「官方 API 网络调用」：分页、增量水位、去重键、失败注入等同步语义都是真实可测的，
 * 绝不使用 return [] 之类的占位实现。stub 供本地开发与契约/集成测试使用。
 */
import type { MarketplaceProduct, MarketplacePort, SourcePlatform } from '@ktt/domain-catalog';
import { MarketplaceProviderError } from './errors.ts';
import { decodeCursor, encodeCursor } from './protocol.ts';

export interface StubMarketplaceOptions {
  platform: SourcePlatform;
  seed?: MarketplaceProduct[];
  now?: () => Date;
}

export interface StubCall {
  method: 'search' | 'fetchChanged';
  limit: number;
  cursor?: string;
  queryZh?: string;
}

export class StubMarketplaceProvider implements MarketplacePort {
  readonly platform: SourcePlatform;
  readonly calls: StubCall[] = [];
  private readonly items = new Map<string, MarketplaceProduct>();
  private readonly now: () => Date;
  private failTimes = 0;
  private failError: MarketplaceProviderError | null = null;

  constructor(options: StubMarketplaceOptions) {
    this.platform = options.platform;
    this.now = options.now ?? (() => new Date());
    for (const item of options.seed ?? []) this.addOrUpdate(item);
  }

  private key(sourceProductId: string): string {
    return this.platform + ':' + sourceProductId;
  }

  /** 模拟官方侧新增/变更商品（用于增量同步测试）。 */
  addOrUpdate(item: MarketplaceProduct): void {
    this.items.set(this.key(item.sourceProductId), {
      ...item,
      sourcePlatform: this.platform,
      sourceUpdatedAt: item.sourceUpdatedAt ?? this.now().toISOString(),
    });
  }

  /** 注入下一次调用的失败（times 次），用于验证失败不推进游标与任务重试语义。 */
  failNext(error: MarketplaceProviderError, times = 1): void {
    this.failTimes = times;
    this.failError = error;
  }

  private maybeFail(method: string): void {
    if (this.failTimes > 0 && this.failError) {
      this.failTimes -= 1;
      const error = this.failError;
      throw new MarketplaceProviderError(error.code, error.message, { ...error.details, method });
    }
  }

  private all(): MarketplaceProduct[] {
    return [...this.items.values()].sort((left, right) =>
      (left.sourceUpdatedAt ?? '') === (right.sourceUpdatedAt ?? '')
        ? left.sourceProductId.localeCompare(right.sourceProductId)
        : (left.sourceUpdatedAt ?? '').localeCompare(right.sourceUpdatedAt ?? ''),
    );
  }

  async search(input: {
    queryZh: string;
    categoryCode?: string;
    pageToken?: string;
    limit: number;
  }): Promise<{ items: MarketplaceProduct[]; nextPageToken?: string }> {
    this.maybeFail('search');
    this.calls.push({
      method: 'search',
      limit: input.limit,
      ...(input.pageToken ? { cursor: input.pageToken } : {}),
      queryZh: input.queryZh,
    });
    const query = input.queryZh.trim().toLowerCase();
    const matched = this.all().filter((item) => {
      if (input.categoryCode && item.categoryCode !== input.categoryCode) return false;
      if (query === '') return true;
      return item.titleZh.toLowerCase().includes(query);
    });
    const pageNo = parsePageToken(input.pageToken);
    const start = (pageNo - 1) * input.limit;
    const items = matched.slice(start, start + input.limit);
    const result: { items: MarketplaceProduct[]; nextPageToken?: string } = { items };
    if (start + input.limit < matched.length) result.nextPageToken = String(pageNo + 1);
    return result;
  }

  async fetchChanged(input: { cursor?: string; limit: number }): Promise<{ items: MarketplaceProduct[]; cursor?: string }> {
    this.maybeFail('fetchChanged');
    this.calls.push({ method: 'fetchChanged', limit: input.limit, ...(input.cursor ? { cursor: input.cursor } : {}) });
    const cursor = decodeCursor(input.cursor);
    // 水位为排他边界：仅返回「严格新于水位」的条目；水位仅在末页（窗口耗尽）时推进，
    // 因此跨页窗口内的条目不会因分页而丢失（ARCH_SPEC Task 12 游标语义）。
    const changed = this.all().filter((item) => {
      if (!cursor.watermark) return true;
      return (item.sourceUpdatedAt ?? '') > cursor.watermark;
    });
    const start = (cursor.pageNo - 1) * input.limit;
    const items = changed.slice(start, start + input.limit);
    if (start + input.limit < changed.length) {
      return { items, cursor: encodeCursor({ watermark: cursor.watermark, pageNo: cursor.pageNo + 1 }) };
    }
    const maxModified = changed
      .map((item) => item.sourceUpdatedAt ?? '')
      .filter((value) => value !== '')
      .sort()
      .pop();
    return { items, cursor: encodeCursor({ watermark: maxModified ?? cursor.watermark, pageNo: 1 }) };
  }
}

function parsePageToken(token?: string): number {
  if (!token) return 1;
  const parsed = Number(token);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new MarketplaceProviderError('MARKETPLACE_CURSOR_INVALID', '分页令牌非法', { token });
  }
  return parsed;
}
