/**
 * @ktt/domain-lead / application / lead-service —— 电话/导航线索记录（ARCH_SPEC Task 17 / §7.3）。
 * 商家必须存在（active）；effective 按 §8 口径判定；返回可执行 actionUrl。
 */
import { KttError } from '@ktt/contracts';
import { buildActionUrl, determineEffective, sanitizeLeadMetadata, LeadMetadataError } from '../domain/lead.ts';
import type {
  ClockPort,
  IdGeneratorPort,
  LeadRecord,
  LeadRepositoryPort,
  LeadType,
  MerchantDirectoryPort,
  SourceChannel,
} from '../ports/index.ts';

/**
 * 会话归属校验端口（P2-15）：客户端传入的 conversationId 必须属于当前访客，
 * 否则可用他人会话 UUID 把自己的线索挂到别人会话上（污染后台关联与统计）。
 */
export interface ConversationOwnershipPort {
  findById(id: string): Promise<{ visitorId: string } | null>;
}

export interface LeadServiceDeps {
  leads: LeadRepositoryPort;
  merchants: MerchantDirectoryPort;
  conversations: ConversationOwnershipPort;
  clock: ClockPort;
  ids: IdGeneratorPort;
}

export interface RecordLeadCommand {
  visitorId: string;
  merchantId: string;
  conversationId?: string | null;
  leadType: LeadType;
  sourceChannel: SourceChannel;
  metadata?: Record<string, unknown>;
  durationSeconds?: number | null;
}

export interface RecordLeadResult {
  lead: LeadRecord;
  actionUrl: string | null;
}

export class LeadService {
  readonly deps: LeadServiceDeps;

  constructor(deps: LeadServiceDeps) {
    this.deps = deps;
  }

  /** POST /leads。 */
  async record(command: RecordLeadCommand): Promise<RecordLeadResult> {
    const merchant = await this.deps.merchants.findById(command.merchantId);
    if (!merchant || merchant.status !== 'active') {
      throw new KttError('KTT_1003', '商家不存在或未上线', { merchantId: command.merchantId });
    }
    if (command.conversationId) {
      // P2-15：数据库外键只保证会话存在，不保证属于本人。
      const conversation = await this.deps.conversations.findById(command.conversationId);
      if (!conversation || conversation.visitorId !== command.visitorId) {
        throw new KttError('KTT_1003', '会话不存在或无权访问', { conversationId: command.conversationId });
      }
    }
    // P1-3：按 leadType 白名单裁剪 metadata，拒绝任意 JSON 与敏感键。
    let metadata: Record<string, unknown>;
    try {
      metadata = sanitizeLeadMetadata({ leadType: command.leadType, metadata: command.metadata });
    } catch (error) {
      if (error instanceof LeadMetadataError) {
        throw new KttError('KTT_1000', error.message, {
          unknownKeys: error.unknownKeys,
          sensitiveKeys: error.sensitiveKeys,
        });
      }
      throw error;
    }
    const effective = determineEffective({
      leadType: command.leadType,
      durationSeconds: command.durationSeconds ?? null,
    });
    const lead = await this.deps.leads.create({
      visitorId: command.visitorId,
      merchantId: merchant.id,
      conversationId: command.conversationId ?? null,
      leadType: command.leadType,
      sourceChannel: command.sourceChannel,
      effective,
      durationSeconds: command.durationSeconds ?? null,
      metadata,
    });
    const actionUrl = buildActionUrl({ leadType: command.leadType, merchant, metadata });
    return { lead, actionUrl };
  }

  /** GET /merchant/leads 的可复用列表查询。 */
  listForMerchant(input: {
    merchantId: string;
    from?: Date;
    to?: Date;
    cursor?: string | null;
    pageSize?: number;
  }): Promise<{ items: LeadRecord[]; nextCursor: string | null }> {
    return this.deps.leads.listByMerchant(input);
  }
}
