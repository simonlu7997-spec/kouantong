/**
 * @ktt/domain-stay / application / room-type-service —— 房型与三语内容（ARCH_SPEC §6.2 hotel_room_types）
 * 说明：§7.4/§7.5 未定义房型的 HTTP 端点，故本服务只暴露领域能力（由运营/种子创建房型），
 * 商家侧仅通过 PUT /merchant/hotel/inventory 维护其房态。
 */
import { KttError } from '@ktt/contracts';
import type {
  ClockPort,
  RecordStatus,
  RoomTypeCreateInput,
  RoomTypeRecord,
  RoomTypeRepositoryPort,
  RoomTypeTranslation,
} from '../ports/index.ts';

export interface RoomTypeDeps {
  roomTypes: RoomTypeRepositoryPort;
  clock: ClockPort;
}

export interface RoomTypeWrite {
  code?: string;
  nameZh?: string;
  capacity?: number;
  bedType?: string | null;
  /** Phase 2：床位数（1-8）；缺省/null = 未录入。 */
  bedCount?: number | null;
  basePriceFen?: number;
  depositFen?: number;
  attributes?: Record<string, unknown>;
  status?: RecordStatus;
  translations: RoomTypeTranslation[];
}

function assertUniqueLocales(translations: Array<{ locale: string }>): void {
  const seen = new Set<string>();
  for (const translation of translations) {
    if (seen.has(translation.locale)) {
      throw new KttError('KTT_1000', '同一语言的内容重复提交', { locale: translation.locale });
    }
    seen.add(translation.locale);
  }
}

export class RoomTypeService {
  readonly deps: RoomTypeDeps;

  constructor(deps: RoomTypeDeps) {
    this.deps = deps;
  }

  async list(input: { merchantId: string; status?: RecordStatus }): Promise<RoomTypeRecord[]> {
    return this.deps.roomTypes.listByMerchant(input.merchantId, input.status ? { status: input.status } : {});
  }

  async get(input: { merchantId: string; roomTypeId: string }): Promise<RoomTypeRecord> {
    const roomType = await this.deps.roomTypes.findById(input.roomTypeId);
    if (!roomType) throw new KttError('KTT_1003', '房型不存在');
    if (roomType.merchantId !== input.merchantId) {
      throw new KttError('KTT_1002', '权限不足或资源不属于当前商家');
    }
    return roomType;
  }

  async create(input: { merchantId: string; data: RoomTypeWrite }): Promise<RoomTypeRecord> {
    if (!input.data.code || !input.data.nameZh || input.data.capacity === undefined || input.data.basePriceFen === undefined) {
      throw new KttError('KTT_1000', '房型缺少必填字段');
    }
    if (input.data.capacity < 1 || input.data.capacity > 20) {
      throw new KttError('KTT_1000', '房型容量必须在 1–20 之间', { capacity: input.data.capacity });
    }
    if (input.data.bedCount !== undefined && input.data.bedCount !== null) {
      if (!Number.isInteger(input.data.bedCount) || input.data.bedCount < 1 || input.data.bedCount > 8) {
        throw new KttError('KTT_1000', '床位数必须在 1–8 之间', { bedCount: input.data.bedCount });
      }
    }
    assertUniqueLocales(input.data.translations);
    const createInput: RoomTypeCreateInput = {
      merchantId: input.merchantId,
      code: input.data.code,
      nameZh: input.data.nameZh,
      capacity: input.data.capacity,
      bedType: input.data.bedType ?? null,
      bedCount: input.data.bedCount ?? null,
      basePriceFen: input.data.basePriceFen,
      depositFen: input.data.depositFen ?? 0,
      attributes: input.data.attributes ?? {},
      status: input.data.status ?? 'active',
      translations: input.data.translations,
    };
    return this.deps.roomTypes.create(createInput);
  }

  async archive(input: { merchantId: string; roomTypeId: string }): Promise<RoomTypeRecord> {
    await this.get(input);
    const archived = await this.deps.roomTypes.setStatus(input.roomTypeId, 'archived', this.deps.clock.now());
    if (!archived) throw new KttError('KTT_1003', '房型不存在');
    return archived;
  }
}
