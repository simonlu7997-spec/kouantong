/**
 * @ktt/db / repositories / hotel-profile —— 住宿政策档案（入住/退房、押金、宠物、儿童、加床）。
 * 与 merchants 分表：政策只对住宿类目有意义。
 */
import { toDate } from '../records.ts';
import type { DbExecutor } from './staff.ts';

export interface HotelProfileRecord {
  merchantId: string;
  checkInTime: string;
  checkOutTime: string;
  depositPolicyCode: 'none' | 'cash_at_hotel' | 'card_preauth' | 'unknown';
  petsPolicyCode: 'not_allowed' | 'allowed' | 'on_request' | 'unknown';
  childrenPolicyCode: 'free_under_6' | 'free_under_12' | 'on_request' | 'not_allowed' | 'unknown';
  extraBedAvailable: boolean;
  /** 详情页新增字段（ARCH_SPEC-detail-pages-v1 §2.3）。 */
  originDriveMinutes: number | null;
  parkingVehicleClass: 'car_only' | 'van' | 'trailer' | 'unknown';
  russianFrontdeskState: 'yes' | 'no' | 'partial' | 'unknown';
  hotWaterState: 'all_day' | 'limited' | 'unknown';
  /** 登记材料：仅护照 / 护照+签证 / 未知（此前在接口里硬编码 unknown）。 */
  registrationMaterialState: 'passport_only' | 'passport_with_visa' | 'unknown';
  depositRefundMode: 'original_route';
  updatedAt: Date | null;
  translations: Array<{
    locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
    parkingNote: string | null;
    depositNote: string | null;
  }>;
}

export interface HotelProfileWriteInput {
  merchantId: string;
  checkInTime?: string;
  checkOutTime?: string;
  depositPolicyCode?: HotelProfileRecord['depositPolicyCode'];
  petsPolicyCode?: HotelProfileRecord['petsPolicyCode'];
  childrenPolicyCode?: HotelProfileRecord['childrenPolicyCode'];
  extraBedAvailable?: boolean;
  /** 详情页字段（ARCH_SPEC-detail-pages-v1 §4.3）。 */
  originDriveMinutes?: number | null;
  parkingVehicleClass?: HotelProfileRecord['parkingVehicleClass'];
  russianFrontdeskState?: HotelProfileRecord['russianFrontdeskState'];
  hotWaterState?: HotelProfileRecord['hotWaterState'];
  translations?: Array<{
    locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
    parkingNote?: string | null;
    depositNote?: string | null;
  }>;
  updatedBy: string | null;
}

function mapProfile(row: {
  merchant_id: string;
  check_in_time: string;
  check_out_time: string;
  deposit_policy_code: HotelProfileRecord['depositPolicyCode'];
  pets_policy_code: HotelProfileRecord['petsPolicyCode'];
  children_policy_code: HotelProfileRecord['childrenPolicyCode'];
  extra_bed_available: boolean;
  origin_drive_minutes?: number | null;
  parking_vehicle_class?: string;
  russian_frontdesk_state?: string;
  hot_water_state?: string;
  registration_material_state?: string;
  deposit_refund_mode?: string;
  updated_at: Date | null;
}): Omit<HotelProfileRecord, 'translations'> {
  return {
    merchantId: row.merchant_id,
    checkInTime: row.check_in_time.slice(0, 5),
    checkOutTime: row.check_out_time.slice(0, 5),
    depositPolicyCode: row.deposit_policy_code,
    petsPolicyCode: row.pets_policy_code,
    childrenPolicyCode: row.children_policy_code,
    extraBedAvailable: row.extra_bed_available,
    originDriveMinutes:
      row.origin_drive_minutes === null || row.origin_drive_minutes === undefined
        ? null
        : Number(row.origin_drive_minutes),
    parkingVehicleClass: (row.parking_vehicle_class as HotelProfileRecord['parkingVehicleClass']) ?? 'unknown',
    russianFrontdeskState:
      (row.russian_frontdesk_state as HotelProfileRecord['russianFrontdeskState']) ?? 'unknown',
    hotWaterState: (row.hot_water_state as HotelProfileRecord['hotWaterState']) ?? 'unknown',
    registrationMaterialState:
      (row.registration_material_state as HotelProfileRecord['registrationMaterialState']) ?? 'unknown',
    depositRefundMode: 'original_route',
    updatedAt: toDate(row.updated_at),
  };
}

export class KyselyHotelProfileRepository {
  readonly db: DbExecutor;

  constructor(db: DbExecutor) {
    this.db = db;
  }

  async get(merchantId: string): Promise<HotelProfileRecord | null> {
    const row = await this.db
      .selectFrom('hotel_profiles')
      .selectAll()
      .where('merchant_id', '=', merchantId)
      .executeTakeFirst();
    if (!row) return null;
    const translations = await this.db
      .selectFrom('hotel_profile_translations')
      .selectAll()
      .where('merchant_id', '=', merchantId)
      .execute();
    return {
      ...mapProfile(row),
      translations: translations.map((entry) => ({
        locale: entry.locale as HotelProfileRecord['translations'][number]['locale'],
        parkingNote: entry.parking_note ?? null,
        depositNote: entry.deposit_note ?? null,
      })),
    };
  }

  async upsert(input: HotelProfileWriteInput): Promise<HotelProfileRecord> {
    const patch = {
      ...(input.checkInTime !== undefined ? { check_in_time: input.checkInTime } : {}),
      ...(input.checkOutTime !== undefined ? { check_out_time: input.checkOutTime } : {}),
      ...(input.depositPolicyCode !== undefined ? { deposit_policy_code: input.depositPolicyCode } : {}),
      ...(input.petsPolicyCode !== undefined ? { pets_policy_code: input.petsPolicyCode } : {}),
      ...(input.childrenPolicyCode !== undefined ? { children_policy_code: input.childrenPolicyCode } : {}),
      ...(input.extraBedAvailable !== undefined ? { extra_bed_available: input.extraBedAvailable } : {}),
      ...(input.originDriveMinutes !== undefined ? { origin_drive_minutes: input.originDriveMinutes } : {}),
      ...(input.parkingVehicleClass !== undefined ? { parking_vehicle_class: input.parkingVehicleClass } : {}),
      ...(input.russianFrontdeskState !== undefined ? { russian_frontdesk_state: input.russianFrontdeskState } : {}),
      ...(input.hotWaterState !== undefined ? { hot_water_state: input.hotWaterState } : {}),
      updated_by: input.updatedBy,
      updated_at: new Date(),
    };
    await this.db
      .insertInto('hotel_profiles')
      .values({ merchant_id: input.merchantId, ...patch } as never)
      .onConflict((oc) => oc.column('merchant_id').doUpdateSet(patch as never))
      .execute();

    for (const entry of input.translations ?? []) {
      const translationPatch = {
        ...(entry.parkingNote !== undefined ? { parking_note: entry.parkingNote } : {}),
        ...(entry.depositNote !== undefined ? { deposit_note: entry.depositNote } : {}),
      };
      await this.db
        .insertInto('hotel_profile_translations')
        .values({ merchant_id: input.merchantId, locale: entry.locale, ...translationPatch } as never)
        .onConflict((oc) => oc.columns(['merchant_id', 'locale']).doUpdateSet(translationPatch as never))
        .execute();
    }

    const result = await this.get(input.merchantId);
    if (!result) throw new Error('住宿档案写入后读取失败');
    return result;
  }
}
