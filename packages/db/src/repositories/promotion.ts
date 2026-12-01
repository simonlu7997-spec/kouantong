/**
 * @ktt/db / repositories / promotion —— 推广活动与三语翻译（ARCH_SPEC_redesign_v2 §6.1）
 */
import { sql } from 'kysely';
import type { PromotionPlacement, PromotionStatus, PromotionTargetType } from '../types.ts';
import type { DbExecutor } from './staff.ts';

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

export interface PromotionTranslationRow {
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  sponsorLabel: string;
  title: string;
  subtitle: string | null;
  ctaLabel: string;
}

export interface PromotionCreateInput {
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
}

export class KyselyPromotionRepository {
  readonly db: DbExecutor;
  constructor(db: DbExecutor) {
    this.db = db;
  }

  async create(input: PromotionCreateInput): Promise<PromotionCampaignRow> {
    const campaign = await this.db
      .insertInto('promotion_campaigns')
      .values({
        campaign_code: input.campaignCode,
        advertiser_name: input.advertiserName,
        placement: input.placement,
        status: 'draft',
        target_type: input.targetType,
        target_value: input.targetValue,
        image_url: input.imageUrl,
        merchant_id: input.merchantId,
        source_platform_code: input.sourcePlatformCode,
        priority: input.priority,
        starts_at: input.startsAt,
        ends_at: input.endsAt,
        created_by: input.createdBy,
        updated_by: input.createdBy,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    if (input.translations.length > 0) {
      await this.db
        .insertInto('promotion_translations')
        .values(input.translations.map((t) => ({
          campaign_id: campaign.id,
          locale: t.locale,
          sponsor_label: t.sponsorLabel,
          title: t.title,
          subtitle: t.subtitle,
          cta_label: t.ctaLabel,
        })))
        .execute();
    }
    return mapCampaign(campaign);
  }

  async findById(id: string): Promise<PromotionCampaignRow | null> {
    const row = await this.db
      .selectFrom('promotion_campaigns')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? mapCampaign(row) : null;
  }

  async listTranslations(campaignId: string): Promise<PromotionTranslationRow[]> {
    const rows = await this.db
      .selectFrom('promotion_translations')
      .selectAll()
      .where('campaign_id', '=', campaignId)
      .execute();
    return rows.map((r) => ({
      locale: r.locale,
      sponsorLabel: r.sponsor_label,
      title: r.title,
      subtitle: r.subtitle,
      ctaLabel: r.cta_label,
    }));
  }

  async listActiveByPlacement(placement: PromotionPlacement, now: Date): Promise<Array<PromotionCampaignRow & { translations: PromotionTranslationRow[] }>> {
    const row = await this.db
      .selectFrom('promotion_campaigns')
      .selectAll()
      .where('placement', '=', placement)
      .where('status', 'in', ['scheduled', 'active'])
      .where('starts_at', '<=', now)
      .where('ends_at', '>', now)
      .orderBy('priority', 'asc')
      .orderBy('updated_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!row) return [];
    return [{ ...mapCampaign(row), translations: await this.listTranslations(row.id) }];
  }

  async listAdmin(input: { status?: PromotionStatus; placement?: PromotionPlacement; from?: Date; to?: Date; cursor?: string | null; pageSize: number }): Promise<{ items: PromotionCampaignRow[]; nextCursor: string | null }> {
    let query = this.db
      .selectFrom('promotion_campaigns')
      .selectAll()
      .orderBy('updated_at', 'desc')
      .orderBy('id', 'desc')
      .limit(input.pageSize + 1);
    if (input.status !== undefined) query = query.where('status', '=', input.status);
    if (input.placement !== undefined) query = query.where('placement', '=', input.placement);
    if (input.from !== undefined) query = query.where('ends_at', '>=', input.from);
    if (input.to !== undefined) query = query.where('starts_at', '<=', input.to);
    if (input.cursor) {
      const at = decodeCursor(input.cursor);
      query = query.where(sql<boolean>`("promotion_campaigns"."updated_at", "promotion_campaigns"."id") < (${at}, ${decodeCursorId(input.cursor)})`);
    }
    const rows = await query.execute();
    const hasMore = rows.length > input.pageSize;
    const page = hasMore ? rows.slice(0, input.pageSize) : rows;
    const last = page[page.length - 1];
    return {
      items: page.map(mapCampaign),
      nextCursor: hasMore && last ? encodeCursor(last.updated_at, last.id) : null,
    };
  }

  async patch(id: string, expectedVersion: number, patch: Record<string, unknown>, at: Date): Promise<PromotionCampaignRow | null> {
    const values: Record<string, unknown> = { updated_at: at, ...patch };
    const row = await this.db
      .updateTable('promotion_campaigns')
      .set(values)
      .where('id', '=', id)
      .where('version', '=', expectedVersion)
      .returningAll()
      .executeTakeFirst();
    return row ? mapCampaign(row) : null;
  }

  async replaceTranslations(campaignId: string, translations: PromotionTranslationRow[]): Promise<void> {
    await this.db.deleteFrom('promotion_translations').where('campaign_id', '=', campaignId).execute();
    if (translations.length > 0) {
      await this.db
        .insertInto('promotion_translations')
        .values(translations.map((t) => ({
          campaign_id: campaignId,
          locale: t.locale,
          sponsor_label: t.sponsorLabel,
          title: t.title,
          subtitle: t.subtitle,
          cta_label: t.ctaLabel,
        })))
        .execute();
    }
  }

  async archive(id: string, at: Date): Promise<PromotionCampaignRow | null> {
    const row = await this.db
      .updateTable('promotion_campaigns')
      .set({ status: 'archived', updated_at: at })
      .where('id', '=', id)
      .where('status', '<>', 'archived')
      .returningAll()
      .executeTakeFirst();
    return row ? mapCampaign(row) : null;
  }
}

function mapCampaign(row: Record<string, unknown>): PromotionCampaignRow {
  return {
    id: row.id as string,
    campaignCode: row.campaign_code as string,
    advertiserName: row.advertiser_name as string,
    placement: row.placement as PromotionPlacement,
    status: row.status as PromotionStatus,
    targetType: row.target_type as PromotionTargetType,
    targetValue: row.target_value as string,
    imageUrl: row.image_url as string | null,
    merchantId: row.merchant_id as string | null,
    sourcePlatformCode: row.source_platform_code as string | null,
    priority: row.priority as number,
    startsAt: row.starts_at as Date,
    endsAt: row.ends_at as Date,
    version: row.version as number,
    createdBy: row.created_by as string | null,
    updatedBy: row.updated_by as string | null,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
  };
}

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(at.toISOString() + '|' + id).toString('base64url');
}
function decodeCursor(cursor: string): Date {
  return new Date(Buffer.from(cursor, 'base64url').toString('utf8').split('|')[0] ?? 0);
}
function decodeCursorId(cursor: string): string {
  return Buffer.from(cursor, 'base64url').toString('utf8').split('|')[1] ?? '';
}
