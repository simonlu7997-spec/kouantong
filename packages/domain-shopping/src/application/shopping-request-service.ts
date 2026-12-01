/**
 * @ktt/domain-shopping / application / shopping-request-service —— 代搜需求创建（ARCH_SPEC §7.3 Task 16）。
 * 需求落库后进入 searching（槽位完整）或 clarifying（待 Task 18 澄清），并生成唯一 request_no。
 */
import { KttError } from '@ktt/contracts';
import { generateRequestNo } from '../domain/ids.ts';
import type {
  AppLocale,
  AuditRepositoryPort,
  ClockPort,
  IdGeneratorPort,
  ShoppingRequestRecord,
  ShoppingRequestRepositoryPort,
  ShoppingRequestStatus,
} from '../ports/index.ts';

/** 会话归属校验端口（P2-15）：conversationId 必须属于当前访客。 */
export interface ConversationOwnershipPort {
  findById(id: string): Promise<{ visitorId: string } | null>;
}

export interface ShoppingRequestServiceDeps {
  requests: ShoppingRequestRepositoryPort;
  conversations: ConversationOwnershipPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
  audit?: AuditRepositoryPort;
}

export interface CreateShoppingRequestCommand {
  visitorId: string;
  locale: AppLocale;
  originalText: string;
  conversationId?: string | null;
  specifications?: Record<string, unknown>;
  budgetMinFen?: number | null;
  budgetMaxFen?: number | null;
  neededBy?: string | null;
  /** 三语归一化后的中文检索文本；缺省时用原始文本。 */
  normalizedZh?: string | null;
}

export interface CreateShoppingRequestResult {
  request: ShoppingRequestRecord;
  missingSlots: string[];
}

/** 币种/区间等必填槽位；首阶段仅 originalText 为必填（由 Schema 兜底）。 */
export function computeMissingSlots(input: {
  originalText: string;
  budgetMinFen?: number | null;
  budgetMaxFen?: number | null;
}): string[] {
  const missing: string[] = [];
  if (input.originalText.trim() === '') missing.push('originalText');
  if (
    input.budgetMinFen !== undefined &&
    input.budgetMinFen !== null &&
    input.budgetMaxFen !== undefined &&
    input.budgetMaxFen !== null &&
    input.budgetMinFen > input.budgetMaxFen
  ) {
    missing.push('budgetMaxFen');
  }
  return missing;
}

export class ShoppingRequestService {
  readonly deps: ShoppingRequestServiceDeps;

  constructor(deps: ShoppingRequestServiceDeps) {
    this.deps = deps;
  }

  async createRequest(command: CreateShoppingRequestCommand): Promise<CreateShoppingRequestResult> {
    if (command.conversationId) {
      // P2-15：外键只校验会话存在，不校验归属。
      const conversation = await this.deps.conversations.findById(command.conversationId);
      if (!conversation || conversation.visitorId !== command.visitorId) {
        throw new KttError('KTT_1003', '会话不存在或无权访问', { conversationId: command.conversationId });
      }
    }
    const missingSlots = computeMissingSlots({
      originalText: command.originalText,
      budgetMinFen: command.budgetMinFen ?? null,
      budgetMaxFen: command.budgetMaxFen ?? null,
    });
    if (missingSlots.length > 0) {
      throw new KttError('KTT_1000', '缺少必填信息', { missingSlots });
    }
    const now = this.deps.clock.now();
    const status: ShoppingRequestStatus = 'searching';
    const request = await this.deps.requests.create({
      requestNo: generateRequestNo(now, this.deps.ids.next()),
      visitorId: command.visitorId,
      conversationId: command.conversationId ?? null,
      locale: command.locale,
      originalText: command.originalText,
      normalizedZh: command.normalizedZh ?? null,
      specifications: command.specifications ?? {},
      budgetMinFen: command.budgetMinFen ?? null,
      budgetMaxFen: command.budgetMaxFen ?? null,
      neededBy: command.neededBy ?? null,
      status,
    });
    await this.deps.audit?.append({
      actorType: 'visitor',
      actorId: command.visitorId,
      action: 'shopping.request.create',
      resourceType: 'shopping_request',
      resourceId: request.id,
      requestId: null,
      ipHash: null,
      beforeData: null,
      afterData: { requestNo: request.requestNo, status },
    });
    return { request, missingSlots };
  }

  /**
   * 会话内确认专用：同一会话同一需求幂等 —— 已有该会话的需求时直接回读，绝不重复建单。
   * 会话写工具（Task 18 白名单）经此入口落成需求。
   */
  async createRequestFromConversation(
    command: CreateShoppingRequestCommand & { conversationId: string },
  ): Promise<CreateShoppingRequestResult & { reused: boolean }> {
    const existing = await this.deps.requests.findByConversationId(command.conversationId);
    if (existing) return { request: existing, missingSlots: [], reused: true };
    const created = await this.createRequest(command);
    return { ...created, reused: false };
  }

  /** 按访客列出需求（只读状态入口用）。 */
  async listRequestsForVisitor(input: {
    visitorId: string;
    cursor?: string | null;
    pageSize?: number;
  }): Promise<{ items: ShoppingRequestRecord[]; nextCursor: string | null }> {
    return this.deps.requests.listByVisitor(input);
  }

  /** 按访客读取需求；不存在或不属于该访客时按契约返回 1003/1002。 */
  async getRequestForVisitor(input: { visitorId: string; requestId: string }): Promise<ShoppingRequestRecord> {
    const request = await this.deps.requests.findById(input.requestId);
    if (!request) throw new KttError('KTT_1003', '代搜需求不存在');
    if (request.visitorId !== input.visitorId) throw new KttError('KTT_1002', '资源不属于当前访客');
    return request;
  }

}
