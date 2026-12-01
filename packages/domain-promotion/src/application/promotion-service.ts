/**
 * @ktt/domain-promotion / application —— 推广服务（三语校验 + allowlist + 时间窗 + 审计）
 */
import type { PromotionPlacement, PromotionStatus, PromotionTargetType } from '@ktt/contracts';
import { isValidTimeWindow, isAllowedTarget, missingLocales } from '../domain/validation.ts';
import type { AuditPort, PromotionCampaignRow, PromotionRepositoryPort, PromotionTranslationRow } from '../ports/index.ts';

export class PromotionService {
  private readonly deps: { promotions: PromotionRepositoryPort; audit: AuditPort; clock: () => Date };

  constructor(deps: { promotions: PromotionRepositoryPort; audit: AuditPort; clock: () => Date }) {
    this.deps = deps;
  }

  /** 创建推广（草稿）；三语齐全 + 落地目标合法才允许，否则 KTT_2701 / KTT_2703。 */
  async create(
    input: {
      campaignCode: string;
      advertiserName: string;
      placement: PromotionPlacement;
      targetType: PromotionTargetType;
      targetValue: string;
      imageUrl: string | null;
      merchantId: string | null;
      sourcePlatformCode: string | null;
      priority: number;
      startsAt: Date;
      endsAt: Date;
      translations: PromotionTranslationRow[];
    },
    meta: { actorId: string; requestId: string; ipHash: string | null },
  ): Promise<PromotionCampaignRow> {
    const missing = missingLocales(input.translations);
    if (missing.length > 0) throw new PromotionError('KTT_2701', '缺少三语翻译：' + missing.join(', '));
    if (!isAllowedTarget(input.targetType, input.targetValue)) throw new PromotionError('KTT_2703', '落地目标不在允许列表');
    if (!isValidTimeWindow(input.startsAt, input.endsAt)) throw new PromotionError('KTT_1000', '时间窗不合法');

    const campaign = await this.deps.promotions.create({ ...input, createdBy: meta.actorId });
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: meta.actorId,
      action: 'admin.promotion.create',
      resourceType: 'promotion',
      resourceId: campaign.id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      beforeData: null,
      afterData: { campaignCode: campaign.campaignCode, placement: campaign.placement },
    });
    return campaign;
  }

  /** 更新（乐观锁）；同样校验三语/落地目标/时间窗。 */
  async patch(
    id: string,
    patch: {
      version: number;
      advertiserName?: string;
      placement?: PromotionPlacement;
      targetType?: PromotionTargetType;
      targetValue?: string;
      imageUrl?: string | null;
      merchantId?: string | null;
      sourcePlatformCode?: string | null;
      priority?: number;
      startsAt?: Date;
      endsAt?: Date;
      status?: PromotionStatus;
      translations?: PromotionTranslationRow[];
    },
    meta: { actorId: string; requestId: string; ipHash: string | null },
  ): Promise<PromotionCampaignRow> {
    const current = await this.deps.promotions.findById(id);
    if (!current) throw new PromotionError('KTT_1003', '推广不存在');
    if (patch.translations !== undefined) {
      const missing = missingLocales(patch.translations);
      if (missing.length > 0) throw new PromotionError('KTT_2701', '缺少三语翻译：' + missing.join(', '));
    }
    if (patch.targetType !== undefined && patch.targetValue !== undefined) {
      if (!isAllowedTarget(patch.targetType, patch.targetValue)) throw new PromotionError('KTT_2703', '落地目标不在允许列表');
    }
    if (patch.startsAt !== undefined && patch.endsAt !== undefined) {
      if (!isValidTimeWindow(patch.startsAt, patch.endsAt)) throw new PromotionError('KTT_1000', '时间窗不合法');
    }

    const dbPatch: Record<string, unknown> = {};
    if (patch.advertiserName !== undefined) dbPatch.advertiser_name = patch.advertiserName;
    if (patch.placement !== undefined) dbPatch.placement = patch.placement;
    if (patch.targetType !== undefined) dbPatch.target_type = patch.targetType;
    if (patch.targetValue !== undefined) dbPatch.target_value = patch.targetValue;
    if (patch.imageUrl !== undefined) dbPatch.image_url = patch.imageUrl;
    if (patch.merchantId !== undefined) dbPatch.merchant_id = patch.merchantId;
    if (patch.sourcePlatformCode !== undefined) dbPatch.source_platform_code = patch.sourcePlatformCode;
    if (patch.priority !== undefined) dbPatch.priority = patch.priority;
    if (patch.startsAt !== undefined) dbPatch.starts_at = patch.startsAt;
    if (patch.endsAt !== undefined) dbPatch.ends_at = patch.endsAt;
    if (patch.status !== undefined) dbPatch.status = patch.status;
    dbPatch.updated_by = meta.actorId;

    const updated = await this.deps.promotions.patch(id, patch.version, dbPatch, this.deps.clock());
    if (!updated) throw new PromotionError('KTT_2702', '推广版本冲突，请刷新后重试');
    if (patch.translations !== undefined) {
      await this.deps.promotions.replaceTranslations(id, patch.translations);
    }
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: meta.actorId,
      action: 'admin.promotion.update',
      resourceType: 'promotion',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      beforeData: { version: patch.version },
      afterData: { version: updated.version },
    });
    return updated;
  }

  /** 归档（软删除）。 */
  async archive(id: string, meta: { actorId: string; requestId: string; ipHash: string | null }): Promise<PromotionCampaignRow> {
    const archived = await this.deps.promotions.archive(id, this.deps.clock());
    if (!archived) throw new PromotionError('KTT_1003', '推广不存在或已归档');
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: meta.actorId,
      action: 'admin.promotion.archive',
      resourceType: 'promotion',
      resourceId: id,
      requestId: meta.requestId,
      ipHash: meta.ipHash,
      beforeData: { status: 'active' },
      afterData: { status: 'archived' },
    });
    return archived;
  }

  /** 公共查询：按投放位取生效推广（至多一条）。 */
  async activeForPlacement(placement: PromotionPlacement): Promise<Array<PromotionCampaignRow & { translations: PromotionTranslationRow[] }>> {
    return this.deps.promotions.listActiveByPlacement(placement, this.deps.clock());
  }

  async listAdmin(input: {
    status?: PromotionStatus;
    placement?: PromotionPlacement;
    from?: Date;
    to?: Date;
    cursor?: string | null;
    pageSize: number;
  }): Promise<{ items: PromotionCampaignRow[]; nextCursor: string | null }> {
    return this.deps.promotions.listAdmin(input);
  }
}

export class PromotionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'PromotionError';
  }
}
