/**
 * @ktt/domain-merchant / application / offering-service —— 服务项/菜品三语 CRUD（ARCH_SPEC §7.4）
 */
import { KttError } from '@ktt/contracts';
import { assertMerchantMutable, assertUniqueLocales } from '../domain/catalog.ts';
import type {
  AuditRepositoryPort,
  ClockPort,
  MerchantRepositoryPort,
  OfferingPatchInput,
  OfferingRecord,
  OfferingRepositoryPort,
  OfferingTranslation,
  RecordStatus,
} from '../ports/index.ts';

export interface OfferingDeps {
  merchants: MerchantRepositoryPort;
  offerings: OfferingRepositoryPort;
  audit: AuditRepositoryPort;
  clock: ClockPort;
}

export interface OfferingActorMeta {
  actorId: string;
  requestId: string | null;
  ipHash: string | null;
}

export interface OfferingWrite {
  type: 'menu_item' | 'leisure_service' | 'hotel_service';
  nameZh: string;
  priceFen?: number | null;
  attributes?: Record<string, unknown>;
  translations: OfferingTranslation[];
  status?: RecordStatus;
  sortOrder?: number;
  /** C1：所属菜单/服务分类；null = 未分类。 */
  menuCategoryId?: string | null;
  version?: number;
}

export class OfferingService {
  readonly deps: OfferingDeps;

  constructor(deps: OfferingDeps) {
    this.deps = deps;
  }

  async list(input: { merchantId: string; status?: RecordStatus }): Promise<OfferingRecord[]> {
    return this.deps.offerings.listByMerchant(input.merchantId, input.status ? { status: input.status } : {});
  }

  private async assertMerchant(merchantId: string): Promise<void> {
    const merchant = await this.deps.merchants.findById(merchantId);
    if (!merchant) throw new KttError('KTT_1003', '商家不存在');
    assertMerchantMutable(merchant.status);
  }

  /** POST /merchant/offerings。 */
  async create(input: { merchantId: string; data: OfferingWrite } & OfferingActorMeta): Promise<OfferingRecord> {
    await this.assertMerchant(input.merchantId);
    assertUniqueLocales(input.data.translations);
    const created = await this.deps.offerings.create({
      merchantId: input.merchantId,
      offeringType: input.data.type,
      nameZh: input.data.nameZh,
      priceFen: input.data.priceFen ?? null,
      attributes: input.data.attributes ?? {},
      status: input.data.status ?? 'active',
      sortOrder: input.data.sortOrder ?? 0,
      // C1：菜单/服务分类（null = 未分类）；归属校验在路由层用 menuCategoryService.getOwned 完成。
      menuCategoryId: input.data.menuCategoryId ?? null,
      translations: input.data.translations,
    });
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: input.actorId,
      action: 'merchant.offering.create',
      resourceType: 'merchant_offering',
      resourceId: created.id,
      requestId: input.requestId,
      ipHash: input.ipHash,
      beforeData: null,
      afterData: { merchantId: input.merchantId, offeringType: created.offeringType, status: created.status },
    });
    return created;
  }

  /** PUT /merchant/offerings/:id（乐观锁；契约中 version 可选）。 */
  async update(
    input: { merchantId: string; offeringId: string; data: OfferingWrite } & OfferingActorMeta,
  ): Promise<OfferingRecord> {
    const offering = await this.deps.offerings.findById(input.offeringId);
    if (!offering) throw new KttError('KTT_1003', '服务项不存在');
    if (offering.merchantId !== input.merchantId) {
      throw new KttError('KTT_1002', '权限不足或资源不属于当前商家', { offeringId: input.offeringId });
    }
    if (input.data.translations) assertUniqueLocales(input.data.translations);
    const patch: OfferingPatchInput = {
      offeringType: input.data.type,
      nameZh: input.data.nameZh,
      attributes: input.data.attributes ?? {},
      translations: input.data.translations,
    };
    if (input.data.priceFen !== undefined) patch.priceFen = input.data.priceFen;
    if (input.data.status !== undefined) patch.status = input.data.status;
    if (input.data.sortOrder !== undefined) patch.sortOrder = input.data.sortOrder;
    if (input.data.menuCategoryId !== undefined) patch.menuCategoryId = input.data.menuCategoryId;

    const updated = await this.deps.offerings.updateOptimistic(
      input.offeringId,
      input.data.version ?? null,
      patch,
      this.deps.clock.now(),
    );
    if (!updated) {
      const current = await this.deps.offerings.findById(input.offeringId);
      if (!current) throw new KttError('KTT_1003', '服务项不存在');
      throw new KttError('KTT_1005', '资源版本冲突，请刷新后重试', { currentVersion: current.version });
    }
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: input.actorId,
      action: 'merchant.offering.update',
      resourceType: 'merchant_offering',
      resourceId: input.offeringId,
      requestId: input.requestId,
      ipHash: input.ipHash,
      beforeData: { version: offering.version, status: offering.status },
      afterData: { version: updated.version, status: updated.status },
    });
    return updated;
  }

  /**
   * DELETE /merchant/offerings/:id —— 软删除（status=archived）。
   * 只改状态不删行：历史订单、审计与三语内容仍需可追溯。
   * 已归档时重复调用直接成功（幂等），不报错。
   */
  async archive(
    input: { merchantId: string; offeringId: string } & OfferingActorMeta,
  ): Promise<OfferingRecord> {
    const offering = await this.deps.offerings.findById(input.offeringId);
    if (!offering) throw new KttError('KTT_1003', '服务项不存在');
    if (offering.merchantId !== input.merchantId) {
      throw new KttError('KTT_1002', '权限不足或资源不属于当前商家', { offeringId: input.offeringId });
    }
    if (offering.status === 'archived') return offering;
    const archived = await this.deps.offerings.updateOptimistic(
      input.offeringId,
      null,
      { status: 'archived' },
      this.deps.clock.now(),
    );
    if (!archived) throw new KttError('KTT_1003', '服务项不存在');
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: input.actorId,
      action: 'merchant.offering.archive',
      resourceType: 'merchant_offering',
      resourceId: input.offeringId,
      requestId: input.requestId,
      ipHash: input.ipHash,
      beforeData: { status: offering.status },
      afterData: { status: 'archived' },
    });
    return archived;
  }
}
