/**
 * @ktt/domain-merchant / application / merchant-service —— 商家资料、三语内容与运营 CRUD（ARCH_SPEC §7.4 / §7.5）
 * 所有读写都以 merchantId 强制商家范围；乐观锁冲突返回 KTT_1005。
 */
import { KttError } from '@ktt/contracts';
import { assertMerchantMutable, assertUniqueLocales } from '../domain/catalog.ts';
import type {
  AuditRepositoryPort,
  ClockPort,
  ContactProtectorPort,
  MerchantCreateInput,
  MerchantPatchInput,
  MerchantRecord,
  MerchantRepositoryPort,
  MerchantTranslation,
  OfferingRepositoryPort,
  RecordStatus,
  StaffProvisioned,
  StaffProvisionerPort,
  SubscriptionRecord,
  SubscriptionRepositoryPort,
} from '../ports/index.ts';

export interface MerchantDeps {
  merchants: MerchantRepositoryPort;
  offerings: OfferingRepositoryPort;
  subscriptions: SubscriptionRepositoryPort;
  audit: AuditRepositoryPort;
  clock: ClockPort;
  staffProvisioner?: StaffProvisionerPort | null;
  contacts?: ContactProtectorPort | null;
}

export interface MerchantProfileView {
  merchant: MerchantRecord;
  translations: MerchantTranslation[];
  subscription: SubscriptionRecord | null;
}

export interface MerchantActorMeta {
  actorId: string;
  requestId: string | null;
  ipHash: string | null;
}

export interface MerchantProfilePatch {
  contactPhone?: string;
  businessHours?: Record<string, unknown>;
  featureTags?: string[];
  parkingTags?: string[];
  halal?: boolean;
  supportsKazakh?: boolean;
  supportsRussian?: boolean;
  priceBand?: 'budget' | 'mid' | 'premium' | null;
  translations?: MerchantTranslation[];
  version: number;
}

/**
 * 由三级类目编码的一级前缀派生旧枚举。
 *
 * merchants.category 是 NOT NULL 的 PG enum，短期无法移除；
 * 而商家库的展示与筛选已经全面使用 categoryCode。
 * 新一级类目里 retail / services / transport 在旧枚举中没有对应项，
 * 统一落到 shopping_fulfiller —— 这是有意的语义妥协，
 * 需要更精确区分时应扩展 enum 或彻底废弃该字段。
 */
export function legacyCategoryFromCode(
  code: string,
): 'hotel' | 'restaurant' | 'leisure' | 'shopping_fulfiller' {
  if (code === 'lodging' || code.startsWith('lodging.')) return 'hotel';
  if (code === 'food' || code.startsWith('food.')) return 'restaurant';
  if (code === 'leisure' || code.startsWith('leisure.')) return 'leisure';
  return 'shopping_fulfiller';
}

export interface AdminMerchantCreate {
  /** 旧枚举；新版调用方只传 categoryCode，由服务端派生。 */
  category?: MerchantCreateInput['category'];
  /** 三级类目编码（merchant_categories.code）。 */
  categoryCode?: string;
  legalName: string;
  displayName: string;
  addressText: string;
  longitude?: number | null;
  latitude?: number | null;
  priceBand?: 'budget' | 'mid' | 'premium' | null;
  contactPhone?: string;
  halal?: boolean;
  supportsKazakh?: boolean;
  supportsRussian?: boolean;
  parkingTags?: string[];
  featureTags?: string[];
  translations: MerchantTranslation[];
  initialStaff?: {
    username: string;
    password: string;
    displayName: string;
    role: 'merchant_staff' | 'merchant_admin' | 'operator' | 'super_admin';
  };
}

export interface AdminMerchantPatch {
  legalName?: string;
  displayName?: string;
  addressText?: string;
  categoryCode?: string;
  nameRu?: string | null;
  nameKk?: string | null;
  aliases?: string[];
  branchName?: string | null;
  province?: string | null;
  city?: string | null;
  district?: string | null;
  businessArea?: string | null;
  floor?: string | null;
  shopNo?: string | null;
  avgPriceFen?: number | null;
  acceptsAlipay?: boolean;
  acceptsWechat?: boolean;
  acceptsCash?: boolean;
  acceptsCard?: boolean;
  invoiceSupported?: boolean;
  reservationSupported?: boolean;
  introZh?: string | null;
  introRu?: string | null;
  introKk?: string | null;
  confidence?: number;
  longitude?: number | null;
  latitude?: number | null;
  priceBand?: 'budget' | 'mid' | 'premium' | null;
  contactPhone?: string;
  halal?: boolean;
  supportsKazakh?: boolean;
  supportsRussian?: boolean;
  parkingTags?: string[];
  featureTags?: string[];
  verificationStatus?: RecordStatus;
  status?: RecordStatus;
  translations?: MerchantTranslation[];
  version: number;
}

export class MerchantService {
  readonly deps: MerchantDeps;

  constructor(deps: MerchantDeps) {
    this.deps = deps;
  }

  private requireContacts(): ContactProtectorPort {
    if (!this.deps.contacts) throw new KttError('KTT_9000', '联系方式加密能力未装配');
    return this.deps.contacts;
  }

  private applyContact(protector: ContactProtectorPort, patch: MerchantPatchInput, phone: string): void {
    const protectedValue = protector.protect(phone);
    patch.contactPhoneCiphertext = protectedValue.ciphertext;
    patch.contactPhoneHash = protectedValue.hash;
  }

  /** GET /merchant/profile。 */
  async getProfile(input: { merchantId: string }): Promise<MerchantProfileView> {
    const merchant = await this.deps.merchants.findById(input.merchantId);
    if (!merchant || merchant.status === 'archived') throw new KttError('KTT_1003', '商家不存在');
    const [translations, subscription] = await Promise.all([
      this.deps.merchants.listTranslations(input.merchantId),
      this.deps.subscriptions.findActive(input.merchantId, this.deps.clock.now()),
    ]);
    return { merchant, translations, subscription };
  }

  /** PATCH /merchant/profile（乐观锁 version）。 */
  async updateProfile(
    input: { merchantId: string; patch: MerchantProfilePatch } & MerchantActorMeta,
  ): Promise<MerchantRecord> {
    const merchant = await this.deps.merchants.findById(input.merchantId);
    if (!merchant) throw new KttError('KTT_1003', '商家不存在');
    assertMerchantMutable(merchant.status);
    if (input.patch.translations) assertUniqueLocales(input.patch.translations);

    const patch: MerchantPatchInput = {};
    if (input.patch.businessHours !== undefined) patch.businessHours = input.patch.businessHours;
    if (input.patch.featureTags !== undefined) patch.featureTags = input.patch.featureTags;
    if (input.patch.parkingTags !== undefined) patch.parkingTags = input.patch.parkingTags;
    if (input.patch.halal !== undefined) patch.halal = input.patch.halal;
    if (input.patch.supportsKazakh !== undefined) patch.supportsKazakh = input.patch.supportsKazakh;
    if (input.patch.supportsRussian !== undefined) patch.supportsRussian = input.patch.supportsRussian;
    if (input.patch.priceBand !== undefined) patch.priceBand = input.patch.priceBand;
    if (input.patch.contactPhone !== undefined) {
      this.applyContact(this.requireContacts(), patch, input.patch.contactPhone);
    }

    const updated = await this.deps.merchants.updateOptimistic(
      input.merchantId,
      input.patch.version,
      patch,
      this.deps.clock.now(),
    );
    if (!updated) {
      const current = await this.deps.merchants.findById(input.merchantId);
      if (!current) throw new KttError('KTT_1003', '商家不存在');
      throw new KttError('KTT_1005', '资源版本冲突，请刷新后重试', { currentVersion: current.version });
    }
    if (input.patch.translations && input.patch.translations.length > 0) {
      await this.deps.merchants.upsertTranslations(input.merchantId, input.patch.translations);
    }
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: input.actorId,
      action: 'merchant.profile.update',
      resourceType: 'merchant',
      resourceId: input.merchantId,
      requestId: input.requestId,
      ipHash: input.ipHash,
      beforeData: { version: merchant.version, displayName: merchant.displayName, status: merchant.status },
      afterData: { version: updated.version, fields: Object.keys(patch) },
    });
    return updated;
  }

  /** POST /admin/merchants（可同时开通初始账号）。 */
  async createMerchant(
    input: { data: AdminMerchantCreate } & MerchantActorMeta,
  ): Promise<{ merchant: MerchantRecord; staffUser?: StaffProvisioned }> {
    assertUniqueLocales(input.data.translations);
    const categoryCode = input.data.categoryCode?.trim()
      ? input.data.categoryCode.trim()
      : undefined;
    const category =
      input.data.category ?? (categoryCode !== undefined ? legacyCategoryFromCode(categoryCode) : undefined);
    if (!category) {
      throw new KttError('KTT_1000', '必须提供 category 或 categoryCode', {});
    }
    const createInput: MerchantCreateInput = {
      category,
      categoryCode,
      legalName: input.data.legalName,
      displayName: input.data.displayName,
      addressText: input.data.addressText,
      longitude: input.data.longitude ?? null,
      latitude: input.data.latitude ?? null,
      priceBand: input.data.priceBand ?? null,
      halal: input.data.halal ?? false,
      supportsKazakh: input.data.supportsKazakh ?? false,
      supportsRussian: input.data.supportsRussian ?? false,
      parkingTags: input.data.parkingTags ?? [],
      featureTags: input.data.featureTags ?? [],
    };
    if (input.data.contactPhone !== undefined) {
      this.applyContact(this.requireContacts(), createInput, input.data.contactPhone);
    }
    // A 项：先确认管理员账号可用，再建商户。否则账号重名时会把商户建出来、账号却建不成，
    // 既留下半成品又会以 500 返回（实测 2026-11-11）。
    if (input.data.initialStaff) {
      if (!this.deps.staffProvisioner) throw new KttError('KTT_9000', '初始账号开通能力未装配');
      const taken = await this.deps.staffProvisioner.existsByUsername?.(input.data.initialStaff.username);
      if (taken === true) {
        throw new KttError('KTT_1000', '管理员账号已存在：' + input.data.initialStaff.username, {
          username: input.data.initialStaff.username,
        });
      }
    }
    const merchant = await this.deps.merchants.create(createInput);
    await this.deps.merchants.upsertTranslations(merchant.id, input.data.translations);

    let staffUser: StaffProvisioned | undefined;
    if (input.data.initialStaff) {
      if (!this.deps.staffProvisioner) throw new KttError('KTT_9000', '初始账号开通能力未装配');
      staffUser = await this.deps.staffProvisioner.createStaff({
        username: input.data.initialStaff.username,
        password: input.data.initialStaff.password,
        displayName: input.data.initialStaff.displayName,
        role: input.data.initialStaff.role,
        merchantId: merchant.id,
      });
    }
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: input.actorId,
      action: 'admin.merchant.create',
      resourceType: 'merchant',
      resourceId: merchant.id,
      requestId: input.requestId,
      ipHash: input.ipHash,
      beforeData: null,
      afterData: { category: merchant.category, status: merchant.status, staffUserId: staffUser?.staffUserId ?? null },
    });
    return staffUser ? { merchant, staffUser } : { merchant };
  }

  /** PATCH /admin/merchants/:id（审计前后值 + 乐观锁）。 */
  async patchMerchant(
    input: { merchantId: string; patch: AdminMerchantPatch } & MerchantActorMeta,
  ): Promise<MerchantRecord> {
    const merchant = await this.deps.merchants.findById(input.merchantId);
    if (!merchant) throw new KttError('KTT_1003', '商家不存在');
    if (merchant.status === 'archived') {
      // 归档商家只允许「恢复」：除 status / version 外不得携带其他字段。
      // 强制两步（先恢复、再改资料），避免运营改完内容却忘了把状态改回来，
      // 也可以让审计里的「恢复」动作干净可读。
      const extraFields = Object.entries(input.patch).filter(
        ([key, value]) => key !== 'status' && key !== 'version' && value !== undefined,
      );
      const isRestore =
        input.patch.status !== undefined && input.patch.status !== 'archived' && extraFields.length === 0;
      if (!isRestore) {
        throw new KttError('KTT_2003', '商家已归档，仅允许恢复为启用；如需修改资料请先恢复', {
          status: merchant.status,
        });
      }
    } else {
      assertMerchantMutable(merchant.status);
    }
    if (input.patch.translations) assertUniqueLocales(input.patch.translations);

    const patch: MerchantPatchInput = {};
    const keys: Array<keyof AdminMerchantPatch> = [
      'legalName',
      'displayName',
      'addressText',
      'longitude',
      'latitude',
      'priceBand',
      'halal',
      'supportsKazakh',
      'supportsRussian',
      'parkingTags',
      'featureTags',
      'verificationStatus',
      'status',
      'categoryCode',
      'nameRu',
      'nameKk',
      'aliases',
      'branchName',
      'province',
      'city',
      'district',
      'businessArea',
      'floor',
      'shopNo',
      'avgPriceFen',
      'acceptsAlipay',
      'acceptsWechat',
      'acceptsCash',
      'acceptsCard',
      'invoiceSupported',
      'reservationSupported',
      'introZh',
      'introRu',
      'introKk',
      'confidence',
    ];
    for (const key of keys) {
      const value = input.patch[key];
      if (value !== undefined) {
        (patch as Record<string, unknown>)[key] = value;
      }
    }
    if (input.patch.contactPhone !== undefined) {
      this.applyContact(this.requireContacts(), patch, input.patch.contactPhone);
    }

    const updated = await this.deps.merchants.updateOptimistic(
      input.merchantId,
      input.patch.version,
      patch,
      this.deps.clock.now(),
    );
    if (!updated) {
      const current = await this.deps.merchants.findById(input.merchantId);
      if (!current) throw new KttError('KTT_1003', '商家不存在');
      throw new KttError('KTT_1005', '资源版本冲突，请刷新后重试', { currentVersion: current.version });
    }
    if (input.patch.translations && input.patch.translations.length > 0) {
      await this.deps.merchants.upsertTranslations(input.merchantId, input.patch.translations);
    }
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: input.actorId,
      action: 'admin.merchant.update',
      resourceType: 'merchant',
      resourceId: input.merchantId,
      requestId: input.requestId,
      ipHash: input.ipHash,
      beforeData: { version: merchant.version, status: merchant.status, verificationStatus: merchant.verificationStatus },
      afterData: { version: updated.version, status: updated.status, verificationStatus: updated.verificationStatus },
    });
    return updated;
  }

  /** DELETE /admin/merchants/:id（软删除 archived；重复成功）。 */
  async archiveMerchant(
    input: { merchantId: string; reason: string } & MerchantActorMeta,
  ): Promise<MerchantRecord> {
    const merchant = await this.deps.merchants.findById(input.merchantId);
    if (!merchant) throw new KttError('KTT_1003', '商家不存在');
    if (merchant.status === 'archived') return merchant;
    const archived = await this.deps.merchants.archive(input.merchantId, this.deps.clock.now());
    if (!archived) throw new KttError('KTT_1003', '商家不存在');
    await this.deps.audit.append({
      actorType: 'staff',
      actorId: input.actorId,
      action: 'admin.merchant.archive',
      resourceType: 'merchant',
      resourceId: input.merchantId,
      requestId: input.requestId,
      ipHash: input.ipHash,
      beforeData: { status: merchant.status },
      afterData: { status: 'archived', reason: input.reason },
    });
    return archived;
  }
}
