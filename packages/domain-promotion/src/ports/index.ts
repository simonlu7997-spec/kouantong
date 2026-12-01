/**
 * @ktt/domain-promotion / ports —— 推广仓储端口（结构化，由 @ktt/db 实现）
 */
import type { PromotionPlacement, PromotionStatus, PromotionTargetType } from '@ktt/contracts';

export interface PromotionTranslationRow {
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  sponsorLabel: string;
  title: string;
  subtitle: string | null;
  ctaLabel: string;
}

export interface PromotionCampaignRow {
  id: string;
  campaignCode: string;
  advertiserName: string;
  placement: PromotionPlacement;
  status: PromotionStatus;
  targetType: PromotionTargetType;
  targetValue: string;
  imageUrl: string | null;
  merchantId: string | null;
  sourcePlatformCode: string | null;
  priority: number;
  startsAt: Date;
  endsAt: Date;
  version: number;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PromotionRepositoryPort {
  create(input: {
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
    createdBy: string;
    translations: PromotionTranslationRow[];
  }): Promise<PromotionCampaignRow>;
  findById(id: string): Promise<PromotionCampaignRow | null>;
  listTranslations(campaignId: string): Promise<PromotionTranslationRow[]>;
  listActiveByPlacement(placement: PromotionPlacement, now: Date): Promise<Array<PromotionCampaignRow & { translations: PromotionTranslationRow[] }>>;
  listAdmin(input: {
    status?: PromotionStatus;
    placement?: PromotionPlacement;
    from?: Date;
    to?: Date;
    cursor?: string | null;
    pageSize: number;
  }): Promise<{ items: PromotionCampaignRow[]; nextCursor: string | null }>;
  patch(id: string, expectedVersion: number, patch: Record<string, unknown>, at: Date): Promise<PromotionCampaignRow | null>;
  replaceTranslations(campaignId: string, translations: PromotionTranslationRow[]): Promise<void>;
  archive(id: string, at: Date): Promise<PromotionCampaignRow | null>;
}

export interface AuditPort {
  append(entry: {
    actorType: 'staff' | 'visitor' | 'system';
    actorId: string | null;
    action: string;
    resourceType: string;
    resourceId: string | null;
    requestId: string | null;
    ipHash: string | null;
    beforeData: unknown;
    afterData: unknown;
  }): Promise<void>;
}
