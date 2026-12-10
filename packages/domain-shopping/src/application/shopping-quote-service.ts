/**
 * @ktt/domain-shopping / application / shopping-quote-service —— 分层检索候选与生成报价（ARCH_SPEC Task 15/16）。
 *
 * 与商品检索服务（Task 15 的 CatalogSearchService）对接：只经 CatalogSearchPort，不直接读商品池表。
 * 复用语义（§7.3）：同一请求版本 60 秒内复用既有报价；refresh 同样受该窗口限制（每分钟最多真正检索一次）。
 * 无候选时返回 KTT_2102；向量不可用时按关键词降级（searchMode=keyword），不报错。
 */
import { KttError } from '@ktt/contracts';
import { computeQuoteFees, SHOPPING_SERVICE_FEE_RATE } from '../domain/fees.ts';
import type {
  CatalogSearchPort,
  ClockPort,
  IdGeneratorPort,
  ShoppingQuoteRecord,
  ShoppingQuoteRepositoryPort,
  ShoppingRequestRecord,
  ShoppingRequestRepositoryPort,
  SearchMode,
  AuditRepositoryPort,
} from '../ports/index.ts';

/**
 * 报价刷新事务边界（P2-5）：清除旧报价 + 写入新报价 + 需求状态迁移必须原子完成，
 * 否则会出现「旧报价已删、新报价不存在」或不同批次报价混合（排名重复）。
 */
export interface ShoppingQuoteUnitOfWorkPort {
  run<T>(
    fn: (scope: { quotes: ShoppingQuoteRepositoryPort; requests: ShoppingRequestRepositoryPort }) => Promise<T>,
  ): Promise<T>;
}

export interface ShoppingQuoteServiceDeps {
  requests: ShoppingRequestRepositoryPort;
  quotes: ShoppingQuoteRepositoryPort;
  catalog: CatalogSearchPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  audit?: AuditRepositoryPort;
  /** 服务费率（numeric(6,5)，默认 5%）。 */
  serviceFeeRate?: number;
  /** 估算运费（分，默认 0，由履约商家下单时二次确认）。 */
  estimatedShippingFen?: number;
  /** 报价有效期（分钟，默认 30；过期返回 KTT_2101）。 */
  quoteTtlMinutes?: number;
  /** 事务边界；缺省就地执行（保持既有单元测试兼容）。 */
  uow?: ShoppingQuoteUnitOfWorkPort;
  /** 复用窗口（毫秒，默认 60_000）。 */
  reuseWindowMs?: number;
  /** 候选上限（§7.3 报价最多 5 条）。 */
  maxCandidates?: number;
}

export interface SearchQuotesCommand {
  visitorId: string;
  requestId: string;
  refresh: boolean;
}

export interface SearchQuotesResult {
  request: ShoppingRequestRecord;
  quotes: ShoppingQuoteRecord[];
  searchMode: SearchMode;
  reused: boolean;
}

export const DEFAULT_SERVICE_FEE_RATE = SHOPPING_SERVICE_FEE_RATE;
export const DEFAULT_QUOTE_TTL_MINUTES = 30;
export const DEFAULT_REUSE_WINDOW_MS = 60_000;
// 重构 v2 §7：候选上限统一收紧为 3（三选一），与契约 shoppingSearchDataSchema.max(3) 一致。
export const MAX_QUOTES = 3;

export class ShoppingQuoteService {
  readonly deps: ShoppingQuoteServiceDeps;

  constructor(deps: ShoppingQuoteServiceDeps) {
    this.deps = deps;
  }

  async search(command: SearchQuotesCommand): Promise<SearchQuotesResult> {
    const request = await this.deps.requests.findById(command.requestId);
    if (!request) throw new KttError('KTT_1003', '代搜需求不存在');
    if (request.visitorId !== command.visitorId) throw new KttError('KTT_1002', '资源不属于当前访客');
    if (request.status === 'cancelled' || request.status === 'closed') {
      throw new KttError('KTT_2003', '当前需求状态不允许检索', { status: request.status });
    }

    const now = this.deps.clock.now();
    const maxCandidates = Math.min(this.deps.maxCandidates ?? MAX_QUOTES, MAX_QUOTES);
    const existing = await this.deps.quotes.listByRequest(request.id);
    const latest = existing.reduce<Date | null>(
      (acc, quote) => (acc === null || quote.createdAt.getTime() > acc.getTime() ? quote.createdAt : acc),
      null,
    );
    const reuseWindow = this.deps.reuseWindowMs ?? DEFAULT_REUSE_WINDOW_MS;
    if (existing.length > 0 && latest !== null && now.getTime() - latest.getTime() < reuseWindow) {
      return {
        request,
        quotes: existing,
        searchMode: modeFromSnapshot(existing),
        reused: true,
      };
    }

    const query = (request.normalizedZh ?? '').trim() !== '' ? (request.normalizedZh as string) : request.originalText;
    const found = await this.deps.catalog.search({ query, locale: request.locale, limit: maxCandidates });
    if (found.items.length === 0) {
      throw new KttError('KTT_2102', '无可用商品候选', { query, mode: found.mode });
    }

    const rate = this.deps.serviceFeeRate ?? DEFAULT_SERVICE_FEE_RATE;
    const shipping = this.deps.estimatedShippingFen ?? 0;
    const ttl = this.deps.quoteTtlMinutes ?? DEFAULT_QUOTE_TTL_MINUTES;
    const expiresAt = new Date(now.getTime() + ttl * 60000);
    const candidates = found.items.slice(0, maxCandidates).map((item, index) => {
      const itemPriceFen = item.minPriceFen ?? item.maxPriceFen ?? 0;
      const fees = computeQuoteFees({ itemPriceFen, estimatedShippingFen: shipping, serviceFeeRate: rate });
      return {
        productId: item.productId,
        sourceSnapshot: {
          title: item.title,
          sourcePlatform: item.sourcePlatform,
          sourceUrl: item.sourceUrl,
          imageUrl: item.imageUrl,
          sellerName: item.sellerName,
          currency: item.currency,
          matchLayer: item.matchLayer,
          searchMode: found.mode,
        },
        itemPriceFen: fees.itemPriceFen,
        estimatedShippingFen: fees.estimatedShippingFen,
        serviceFeeRate: fees.serviceFeeRate,
        serviceFeeFen: fees.serviceFeeFen,
        totalFen: fees.totalFen,
        expiresAt,
        rank: index + 1,
      };
    });

    // P2-5：清除旧报价、写入新报价、迁移需求状态同一事务。
    const refreshed = await this.unitOfWork().run(async (scope) => {
      await scope.quotes.clearUnselected(request.id);
      const quotes = await scope.quotes.insertMany(request.id, candidates);
      const updated =
        (await scope.requests.updateStatus({
          id: request.id,
          fromStatuses: ['clarifying', 'searching', 'quoted'],
          status: 'quoted',
          at: now,
        })) ?? request;
      return { quotes, updated };
    });
    return { request: refreshed.updated, quotes: refreshed.quotes, searchMode: found.mode, reused: false };
  }

  /** 事务边界；缺省就地执行（保持既有单元测试兼容）。 */
  private unitOfWork(): ShoppingQuoteUnitOfWorkPort {
    return (
      this.deps.uow ?? {
        run: (fn) => fn({ quotes: this.deps.quotes, requests: this.deps.requests }),
      }
    );
  }
}

function modeFromSnapshot(quotes: ShoppingQuoteRecord[]): SearchMode {
  const snapshot = quotes[0]?.sourceSnapshot ?? {};
  const mode = snapshot.searchMode;
  if (mode === 'vector' || mode === 'keyword' || mode === 'official_api') return mode;
  return 'keyword';
}
