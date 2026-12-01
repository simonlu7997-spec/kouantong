/**
 * @ktt/api / bootstrap/conversation —— 对话编排用例装配（ARCH_SPEC Task 18/20 / §4.3 规则 6）。
 *
 * 本文件只做「接线」：把 @ktt/domain-conversation 的编排状态机、@ktt/adapters 的
 * 分类器，以及各领域 Application Service 暴露的只读检索能力，装配成工具白名单。
 * 业务判断全部在领域包内；此处不写 SQL、不做金额/库存决策。
 */
import type { Env } from '@ktt/config';
import type { Repositories } from '@ktt/db';
import {
  type ShadowDecisionRecord,
  type MerchantSearchShadowRecord,
  ConversationMemoryGate,
  ConversationMemoryService,
  ConversationService,
  ConversationToolRegistry,
  systemClock,
  isWithinArea,
  classifyLeisureTerm,
  type ChoiceCandidate,
  type ConversationMessageRepositoryPort,
  type ConversationRepositoryPort,
} from '@ktt/domain-conversation';
import {
  createDeepSeekClassifier,
  createEmbeddingProvider,
  createGroundedComposer,
  type DeepSeekChatMode,
} from '@ktt/adapters';
import type { MerchantUseCases } from './merchant.ts';
import type { StayUseCases } from './stay.ts';
import type { LeadUseCases } from './lead.ts';
import type { CatalogUseCases } from './catalog.ts';
import type { ShoppingUseCases } from './shopping.ts';
import type { RideUseCases } from './ride.ts';

export interface ConversationUseCases {
  service: ConversationService;
  tools: ConversationToolRegistry;
  /** 助手消息落库仓储：语音网关原子回传 §7.3 assistantMessage 时需要 messageId/createdAt。 */
  messages: ConversationMessageRepositoryPort;
  classifierMode: DeepSeekChatMode;
  classifierModel: string;
}

export interface BuildConversationInput {
  env: Env;
  repositories: Repositories;
  merchant: MerchantUseCases;
  stay: StayUseCases;
  lead: LeadUseCases;
  catalog: CatalogUseCases;
  shopping: ShoppingUseCases;
  /** v1.0.20：出行模块（对话入口发起/取消/查询叫车单）。 */
  ride: RideUseCases;
  /**
   * 记忆检索指标（任务 30 / Memory Gate 3）：L2 命中数写 domain-analytics。
   * 缺省时不记录，不影响对话主流程。
   */
  memoryMetrics?: { recordRetrieval(count: number): void };
  /**
   * §7.6 shadow：只记录脱敏决策结构（不含原文/坐标/手机号），
   * 未提供时不产生任何开销；记录失败不得影响主流程。
   */
  onShadowDecision?: (record: ShadowDecisionRecord) => void;
  /**
   * Phase 4：商户语义检索 shadow —— 只记录新旧路由差异（脱敏），不改变用户结果。
   * 未提供时零开销；记录失败不影响主流程。
   */
  onShadowMerchantSearch?: (record: MerchantSearchShadowRecord) => void;
  /** Phase 4 灰度：每轮解析当前生效千分比（按会话稳定分桶）。 */
  semanticSearchPermille?: () => number;
}

function localizedRoomTypeName(
  roomType: { nameZh: string; translations: ReadonlyArray<{ locale: string; name: string }> },
  locale: string,
): string {
  const translation =
    roomType.translations.find((entry) => entry.locale === locale) ??
    roomType.translations.find((entry) => entry.locale === 'zh-CN') ??
    roomType.translations[0];
  return translation?.name ?? roomType.nameZh;
}

/** Phase 2：把「、」连接的受控代码槽位拆回数组。 */
function splitSlotTerms(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return value
    .split('、')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** Phase 2：正整数槽位（床数/人数），非法值一律视为未填。 */
function asPositiveInt(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function asNonEmptyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function scoreFromPrice(priceFen: number | null): number {
  // 确定性排序：价格越低分越高（与 LLM 无关）。上限 1000 分。
  if (priceFen === null || priceFen <= 0) return 1;
  return Math.max(1, Math.round(1000 / (1 + priceFen / 10000)));
}

export function buildConversationUseCases(input: BuildConversationInput): ConversationUseCases {
  // 说明：shopping 仍保留在 ConversationBootstrapDeps 中（由 apps/api 装配），
  // 但对话层不再持有任何代搜写能力；代搜只允许从代搜页面显式触发。
  const { env, repositories, merchant, stay, lead, catalog, ride } = input;

  const classifierBundle = createDeepSeekClassifier({
    mode: env.DEEPSEEK_CHAT_PROVIDER,
    baseUrl: env.DEEPSEEK_BASE_URL,
    apiKey: env.DEEPSEEK_API_KEY ?? null,
    model: env.DEEPSEEK_CHAT_MODEL,
    timeoutMs: env.DEEPSEEK_TIMEOUT_MS,
  });

  const productSearch = catalog.createSearchService({ platform: '1688' });

  const tools = new ConversationToolRegistry();

  /**
   * v1.0.22：区域过滤必须覆盖「第 1 页之后」的候选。
   * 仓储契约不带地理条件（area 是半径判断，不下推 SQL），因此按游标翻页、边扫边过滤，
   * 最多扫描 AREA_SCAN_MAX 行或凑够 limit 条即停，避免全表扫描。
   */
  const AREA_SCAN_MAX = 200;
  async function collectWithinArea<T extends { latitude: number | null; longitude: number | null }>(
    fetchPage: (cursor: string | null) => Promise<{ items: T[]; nextCursor: string | null }>,
    area: string | null,
    limit: number,
  ): Promise<T[]> {
    const matched: T[] = [];
    let cursor: string | null = null;
    let scanned = 0;
    for (;;) {
      const page = await fetchPage(cursor);
      for (const item of page.items) {
        scanned += 1;
        if (area === null || isWithinArea(area, item.latitude, item.longitude)) {
          matched.push(item);
          if (matched.length >= limit) return matched;
        }
      }
      cursor = page.nextCursor;
      if (cursor === null || scanned >= AREA_SCAN_MAX) return matched;
    }
  }

  // —— 只读：住宿候选（宾馆卡片）———————————————————————————
  tools.register({
    name: 'hotel.search',
    kind: 'read',
    intents: ['find_hotel'],
    handler: async (turn): Promise<ChoiceCandidate[]> => {
      const locale = turn.locale;
      // §4.4：可选名称槽位透传到仓储（ILIKE 字面包含 + 译文 EXISTS）；缺省时不带 query，保持全品类浏览。
      const keyword = asNonEmptyText(turn.slots.query);
      // Task 34：area 已由编排层规范化为受控枚举 code 或 null；null 时不加任何区域过滤。
      const area = asNonEmptyText(turn.slots.area);
      const pageSize = 20;
      const fetchPage = (withKeyword: boolean) => (cursor: string | null) =>
        merchant.queryService.list({
          category: 'hotel' as const,
          locale,
          pageSize,
          ...(withKeyword && keyword !== null ? { query: keyword } : {}),
          ...(cursor !== null ? { cursor } : {}),
        });
      let items = await collectWithinArea(fetchPage(true), area, pageSize);
      // v1.0.19 / A2（与餐饮/休闲同款）：店名零命中不得死胡同。
      let nameMissTerm: string | null = null;
      if (keyword !== null && items.length === 0) {
        const fallback = await collectWithinArea(fetchPage(false), area, pageSize);
        if (fallback.length > 0) {
          items = fallback;
          nameMissTerm = keyword;
        }
      }
      // ── Phase 2：房型硬条件（床数/床型/容量/房型名）────────────────────
      // 无日期时只能声明「有这种房型」，绝不声明「有房」（§6.4）。
      const bedCount = asPositiveInt(turn.slots.bedCount);
      const bedType = asNonEmptyText(turn.slots.bedType);
      const capacityMin = asPositiveInt(turn.slots.capacityMin) ?? asPositiveInt(turn.slots.guestCount);
      const roomTypeName = asNonEmptyText(turn.slots.roomTypeName);
      const hasRoomRequirement =
        bedCount !== null || bedType !== null || capacityMin !== null || roomTypeName !== null;
      const matchedRoomTypes = new Map<string, { roomTypeId: string; bedCount: number | null; capacity: number }>();
      if (hasRoomRequirement) {
        for (const card of items) {
          const roomTypes = await stay.roomTypes.list({ merchantId: card.merchantId, status: 'active' });
          const hit = roomTypes.find((roomType) => {
            if (bedCount !== null && roomType.bedCount !== bedCount) return false;
            if (bedType !== null && roomType.bedType !== bedType) return false;
            if (capacityMin !== null && roomType.capacity < capacityMin) return false;
            if (roomTypeName !== null && !localizedRoomTypeName(roomType, locale).includes(roomTypeName)) {
              return false;
            }
            return true;
          });
          if (hit) {
            matchedRoomTypes.set(card.merchantId, {
              roomTypeId: hit.id,
              bedCount: hit.bedCount,
              capacity: hit.capacity,
            });
          }
        }
        items = items.filter((card) => matchedRoomTypes.has(card.merchantId));
      }
      return items
        .map((card) => ({
        id: card.merchantId,
        kind: 'hotel',
        title: card.displayName,
        subtitle: card.summary.length > 0 ? card.summary : card.addressText,
        score: card.subscriptionPlan ? 50 : 10,
        payload: {
          merchantId: card.merchantId,
          ...(matchedRoomTypes.has(card.merchantId)
            ? { matchedRoomTypeId: matchedRoomTypes.get(card.merchantId)!.roomTypeId }
            : {}),
          // Phase 2：可核验证据（房型条件来自 hotel_room_types，不是模型猜测）。
          matchEvidence: {
            matchedBy: [
              ...(keyword !== null && nameMissTerm === null ? ['merchant_name' as const] : []),
              ...(hasRoomRequirement ? ['attribute' as const] : []),
            ],
            matchedCategoryCodes: [],
            matchedOfferingTerms: [],
            verifiedAttributes: [
              ...(bedCount !== null
                ? [{ code: 'bed_count', value: bedCount, source: 'room_type' as const }]
                : []),
              ...(bedType !== null
                ? [{ code: 'bed_type', value: bedType, source: 'room_type' as const }]
                : []),
              ...(capacityMin !== null
                ? [{ code: 'capacity_min', value: capacityMin, source: 'room_type' as const }]
                : []),
            ],
          },
          addressText: card.addressText,
          latitude: card.latitude,
          longitude: card.longitude,
          priceBand: card.priceBand,
          supportsKazakh: card.supportsKazakh,
          supportsRussian: card.supportsRussian,
          parkingTags: card.parkingTags,
          ...(keyword !== null && nameMissTerm === null ? { keywordMatched: true } : {}),
          ...(nameMissTerm !== null ? { nameMiss: true, nameMissTerm } : {}),
        },
      }));
    },
  });

  // —— 只读：可订房型（book_hotel 的候选；id 即 roomTypeId）—————————
  tools.register({
    name: 'hotel.roomTypes.list',
    kind: 'read',
    intents: ['book_hotel'],
    handler: async (turn): Promise<ChoiceCandidate[]> => {
      const locale = turn.locale;
      const page = await merchant.queryService.list({ category: 'hotel', locale, pageSize: 20 });
      const candidates: ChoiceCandidate[] = [];
      for (const card of page.items) {
        const roomTypes = await stay.roomTypes.list({ merchantId: card.merchantId, status: 'active' });
        for (const roomType of roomTypes) {
          candidates.push({
            id: roomType.id,
            kind: 'hotel_room',
            title: card.displayName + ' · ' + localizedRoomTypeName(roomType, locale),
            subtitle: '¥' + (roomType.basePriceFen / 100).toFixed(2) + ' × ' + String(turn.slots.roomCount ?? 1) + ' 间',
            score: scoreFromPrice(roomType.basePriceFen),
            payload: {
              merchantId: roomType.merchantId,
              roomTypeId: roomType.id,
              nightlyPriceFen: roomType.basePriceFen,
              depositFen: roomType.depositFen,
              addressText: card.addressText,
              latitude: card.latitude,
              longitude: card.longitude,
            },
          });
        }
      }
      return candidates;
    },
  });

  // —— 只读：餐饮 / 休闲（线索检索，结构化卡片）———————————————
  const registerLeadSearch = (intent: 'find_food' | 'find_leisure', category: 'restaurant' | 'leisure') => {
    tools.register({
      name: intent + '.search',
      kind: 'read',
      intents: [intent],
      handler: async (turn): Promise<ChoiceCandidate[]> => {
        const locale = turn.locale;
        // §4.4：可选名称槽位透传到仓储；命中者标记 keywordMatched 作为编排层布尔资格门的确定性依据。
        const keyword = asNonEmptyText(turn.slots.query);
        const merchantName = asNonEmptyText(turn.slots.merchantName);
        const language = asNonEmptyText(turn.slots.language);
        // Phase 2：结构化语义（菜系/品类/项目/人数/包间）下推，而不是塞进 query 当店名。
        const offeringTerms = splitSlotTerms(turn.slots.offeringTerms);
        const categoryCodes = splitSlotTerms(turn.slots.categoryCodes);
        const featureTagsAny = splitSlotTerms(turn.slots.featureTagsAny);
        const partySize = asPositiveInt(turn.slots.partySize);
        const privateRoom = turn.slots.privateRoom === true;
        const baseQuery = {
          category,
          locale,
          pageSize: 20,
          ...(language === 'zh' || language === 'ru' || language === 'kk'
            ? { language: language as 'zh' | 'ru' | 'kk' }
            : {}),
        };
        let result = await lead.search.search({
          ...baseQuery,
          ...(keyword !== null ? { query: keyword } : {}),
          ...(merchantName !== null ? { merchantName } : {}),
          ...(categoryCodes.length > 0 ? { categoryCodes } : {}),
          ...(featureTagsAny.length > 0 ? { featureTagsAny } : {}),
          ...(offeringTerms.length > 0
            ? {
                offeringTerms,
                offeringType: (category === 'restaurant' ? 'menu_item' : 'leisure_service') as
                  | 'menu_item'
                  | 'leisure_service',
              }
            : {}),
          ...(partySize !== null ? { partySize } : {}),
          ...(privateRoom ? { privateRoom: true } : {}),
        });
        // v1.0.19 / A2：店名零命中不得死胡同 —— 回退同品类浏览，并标记以便编排层显式说明。
        let nameMissTerm: string | null = null;
        if (keyword !== null && result.items.length === 0) {
          const fallback = await lead.search.search(baseQuery);
          if (fallback.items.length > 0) {
            result = fallback;
            nameMissTerm = keyword;
          }
        }
        const area = asNonEmptyText(turn.slots.area);
        // Task 35：品类过滤（feature_tags），与区域过滤、名称关键词互不替代。
        const kind = asNonEmptyText(turn.slots.kind);
        return result.items
          .filter((item) => area === null || isWithinArea(area, item.latitude, item.longitude))
          .filter((item) => kind === null || item.featureTags.includes(kind))
          .map((item) => ({
          id: item.merchantId,
          kind: 'merchant',
          title: item.displayName,
          subtitle: item.summary.length > 0 ? item.summary : item.addressText,
          score: item.distanceMeters === null ? 10 : Math.max(1, 1000 - item.distanceMeters),
          payload: {
            merchantId: item.merchantId,
            category: item.category,
            addressText: item.addressText,
            priceBand: item.priceBand,
            latitude: item.latitude,
            longitude: item.longitude,
            ...(keyword !== null && nameMissTerm === null ? { keywordMatched: true } : {}),
            ...(nameMissTerm !== null ? { nameMiss: true, nameMissTerm } : {}),
            // Phase 2：命中理由交给表达层，模型不得自行补事实（§6.5）。
            matchEvidence: item.matchEvidence,
          },
        }));
      },
    });
  };
  registerLeadSearch('find_food', 'restaurant');
  registerLeadSearch('find_leisure', 'leisure');

  // —— 出行：叫车 / 取消 / 查询（ARCH_SPEC v1.0.20 §7.10）——————————————
  // 只做信息撮合：创建需求单后由资质车辆主动联系；不派单、不报价、不经手车费。
  const rideCandidate = (record: {
    id: string;
    originText: string;
    destinationText: string;
    status: string;
    expiresAt: Date;
  }): ChoiceCandidate => ({
    id: record.id,
    kind: 'ride_request',
    title: record.originText + ' → ' + record.destinationText,
    subtitle: record.status,
    score: 10,
    payload: {
      rideRequestId: record.id,
      status: record.status,
      expiresAt: record.expiresAt.toISOString(),
    },
  });

  tools.register({
    name: 'ride.request',
    kind: 'read',
    intents: ['request_ride'],
    handler: async (turn): Promise<ChoiceCandidate[]> => {
      const origin = asNonEmptyText(turn.slots.origin);
      const destination = asNonEmptyText(turn.slots.destination);
      if (origin === null || destination === null) return [];
      const rawCount = turn.slots.passengerCount;
      const parsedCount = typeof rawCount === 'number' ? rawCount : Number(rawCount ?? 1);
      const record = await ride.service.createRequest({
        visitorId: turn.visitorId,
        locale: turn.locale,
        originText: origin,
        destinationText: destination,
        passengerCount: Number.isFinite(parsedCount) ? parsedCount : 1,
        luggageNote: asNonEmptyText(turn.slots.luggageNote),
        originLat: typeof turn.slots.originLat === 'number' ? turn.slots.originLat : null,
        originLng: typeof turn.slots.originLng === 'number' ? turn.slots.originLng : null,
      });
      return [rideCandidate(record)];
    },
  });

  tools.register({
    name: 'ride.status',
    kind: 'read',
    intents: ['ride_status'],
    handler: async (turn): Promise<ChoiceCandidate[]> => {
      const active = await repositories.rideRequests.findActiveByVisitor(turn.visitorId);
      return active ? [rideCandidate(active)] : [];
    },
  });

  tools.register({
    name: 'ride.cancel',
    kind: 'read',
    intents: ['cancel_ride'],
    handler: async (turn): Promise<ChoiceCandidate[]> => {
      const active = await repositories.rideRequests.findActiveByVisitor(turn.visitorId);
      if (!active) return [];
      const cancelled = await ride.service.cancel({ requestId: active.id, visitorId: turn.visitorId });
      return [rideCandidate(cancelled)];
    },
  });

  // —— 只读：商品代搜（分层检索）———————————————————————————
  tools.register({
    name: 'product.search',
    kind: 'read',
    intents: ['search_product'],
    handler: async (turn): Promise<ChoiceCandidate[]> => {
      const locale = turn.locale;
      const query = typeof turn.slots.query === 'string' ? turn.slots.query : '';
      if (query.trim().length === 0) return [];
      // §4.4 规则 8 / §6.5：官方 API 兜底是否启用由装配时的授权、凭据、限流与功能开关决定，
      // 对话工具不得硬编码关闭；未装配官方 Provider 时检索服务安全返回本地结果或 no_result。
      const result = await productSearch.search({ query, locale, limit: 10 });
      return result.items.map((item) => ({
        id: item.productId,
        kind: 'product',
        title: item.title,
        subtitle: item.sellerName ?? item.sourcePlatform,
        score: Math.max(1, Math.round(item.score * 1000)),
        payload: {
          productId: item.productId,
          sourcePlatform: item.sourcePlatform,
          sourceUrl: item.sourceUrl,
          minPriceFen: item.minPriceFen,
          maxPriceFen: item.maxPriceFen,
        },
      }));
    },
  });

  // —— 只读：订单进度（本人订单号）———————————————————————————
  tools.register({
    name: 'order.track',
    kind: 'read',
    intents: ['track_order'],
    handler: async (turn): Promise<ChoiceCandidate[]> => {
      const orderNo = typeof turn.slots.orderNo === 'string' ? turn.slots.orderNo : '';
      if (orderNo.trim().length === 0) return [];
      const order = await repositories.hotelOrders.findByOrderNo(orderNo);
      if (!order || order.visitorId !== turn.visitorId) return [];
      return [
        {
          id: order.id,
          kind: 'hotel_order',
          title: '住宿订单 ' + order.orderNo,
          subtitle: order.status,
          score: 1,
          payload: {
            orderId: order.id,
            orderNo: order.orderNo,
            status: order.status,
            merchantId: order.merchantId,
          },
        },
      ];
    },
  });

  // —— 只读：按名字定位商家（电话 / 导航线索入口）———————————————
  const registerMerchantLookup = (intent: 'call_merchant' | 'navigate_merchant') => {
    tools.register({
      name: intent + '.lookup',
      kind: 'read',
      intents: [intent],
      handler: async (turn): Promise<ChoiceCandidate[]> => {
        const locale = turn.locale;
        const ref = typeof turn.slots.merchantRef === 'string' ? turn.slots.merchantRef : '';
        const candidates: ChoiceCandidate[] = [];
        for (const category of ['hotel', 'restaurant', 'leisure'] as const) {
          const page = await merchant.queryService.list({ category, locale, pageSize: 50 });
          for (const card of page.items) {
            if (ref.trim().length > 0 && !card.displayName.includes(ref.trim())) continue;
            candidates.push({
              id: card.merchantId,
              kind: 'merchant',
              title: card.displayName,
              subtitle: card.addressText,
              score: category === 'hotel' ? 20 : 10,
              payload: {
                merchantId: card.merchantId,
                category: card.category,
                addressText: card.addressText,
                latitude: card.latitude,
                longitude: card.longitude,
              },
            });
          }
        }
        return candidates;
      },
    });
  };
  registerMerchantLookup('call_merchant');
  registerMerchantLookup('navigate_merchant');



  // 任务 28 / Memory Gate 1：同意门控的 L0/L1 读取与价格带软排序；
  // L2 摘要表阶段 1 未迁移 → 仓储安全返回空集合（不阻断对话）。
  const memoryGate = new ConversationMemoryGate({
    visitors: repositories.visitors,
    profiles: repositories.profiles,
    summaries: repositories.conversationMemorySummaries,
    // 阶段 3 独立开关（§6.4）：默认关闭 → 不读 L2（阶段 1 行为）。
    summaryEnabled: env.MEMORY_SUMMARY_STAGE3_ENABLED,
    ...(input.memoryMetrics
      ? { onSummariesLoaded: (event) => input.memoryMetrics!.recordRetrieval(event.count) }
      : {}),
    now: () => systemClock.now(),
  });

  // Task 35：语义检索路由复用既有 BGE-M3 容器（构造期不发起网络请求）。
  const semanticEmbeddingProvider = createEmbeddingProvider({
    mode: 'http',
    baseUrl: env.EMBEDDING_BASE_URL,
    model: env.EMBEDDING_MODEL,
    dimensions: env.EMBEDDING_DIM,
  }).provider;

  // 智能层 v1 §6：Composer 默认 off（createGroundedComposer 在 off 时返回 null，不产生任何调用）。
  const composer = createGroundedComposer({
    mode: env.GROUNDED_COMPOSER_MODE,
    provider: env.DEEPSEEK_CHAT_PROVIDER,
    baseUrl: env.DEEPSEEK_BASE_URL,
    apiKey: env.DEEPSEEK_API_KEY ?? null,
    model: env.DEEPSEEK_COMPOSE_MODEL,
    timeoutMs: env.DEEPSEEK_COMPOSE_TIMEOUT_MS,
  });

  const service = new ConversationService({
    classifier: classifierBundle.classifier,
    semanticClassifier: (term, locale) => classifyLeisureTerm(term, locale, semanticEmbeddingProvider),
    tools,
    // @ktt/db 以结构化类型实现领域 Port；state 在库中为 string，此处按领域状态机收窄。
    conversations: repositories.conversations as unknown as ConversationRepositoryPort,
    messages: repositories.conversationMessages,
    intentEvents: repositories.intentEvents,
    clock: systemClock,
    ids: { next: () => crypto.randomUUID() },
    memory: new ConversationMemoryService({ messages: repositories.conversationMessages }),
    memoryPort: memoryGate,
    classifierModelName: classifierBundle.model,
    composer,
    composerMode: env.GROUNDED_COMPOSER_MODE,
    shadowSamplePermille: env.AI_SHADOW_SAMPLE_PERMILLE,
    policyMode: env.CONVERSATION_POLICY_V2_MODE,
    semanticSearchMode: env.MERCHANT_SEMANTIC_SEARCH_MODE,
    ...(input.semanticSearchPermille ? { semanticSearchPermille: input.semanticSearchPermille } : {}),
    ...(input.onShadowDecision ? { onShadowDecision: input.onShadowDecision } : {}),
    ...(input.onShadowMerchantSearch ? { onShadowMerchantSearch: input.onShadowMerchantSearch } : {}),
  });

  return {
    service,
    tools,
    messages: repositories.conversationMessages,
    classifierMode: classifierBundle.mode,
    classifierModel: classifierBundle.model,
  };
}
