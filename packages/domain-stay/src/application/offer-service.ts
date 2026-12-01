/**
 * @ktt/domain-stay / application / offer-service —— 房型 × 价格方案的可售投影。
 *
 * 依据 docs/ARCH_SPEC-hotel-booking-v2.md §4.4 / §4.5：
 *  - offer 只读、不占库存；库存真相永远是 hotel_room_inventory 的日行。
 *  - 逐晚价 = 日库存价 + 方案调整价；总价按逐晚聚合，不用单晚价反推。
 *  - 任一晚缺行、停售、余量不足或晚数不符合方案限制，则该方案不可售。
 */
import type {
  ClockPort,
  InventoryRepositoryPort,
  Locale,
  RatePlanCancellationPolicy,
  RatePlanPaymentMode,
  RatePlanRecord,
  RatePlanRepositoryPort,
  RoomTypeRecord,
  RoomTypeRepositoryPort,
} from '../ports/index.ts';
import { KttError } from '@ktt/contracts';
import { enumerateNights } from '../domain/dates.ts';

export interface OfferDeps {
  roomTypes: RoomTypeRepositoryPort;
  ratePlans: RatePlanRepositoryPort;
  inventory: InventoryRepositoryPort;
  clock: ClockPort;
}

export interface OfferNight {
  date: string;
  basePriceFen: number;
  adjustmentFen: number;
  priceFen: number;
}

export interface HotelOffer {
  merchantId: string;
  roomTypeId: string;
  roomTypeCode: string;
  roomTypeName: string;
  capacity: number;
  ratePlanId: string;
  ratePlanCode: string;
  ratePlanName: string;
  mealType: 'none' | 'breakfast';
  breakfastCount: number;
  cancellationPolicyCode: RatePlanCancellationPolicy;
  cancellationPolicySummary: string | null;
  paymentMode: RatePlanPaymentMode;
  nights: number;
  nightly: OfferNight[];
  /** 每间房的房费合计（已乘房间数）。 */
  roomAmountFen: number;
  /** 应付总额；押金默认到店收取，不计入在线应付。 */
  totalFen: number;
  availableRooms: number;
  /** 便于前端提示：仅剩几间时为 true。 */
  scarce: boolean;
}

export interface ListOffersInput {
  merchantId: string;
  checkIn: string;
  checkOut: string;
  roomCount: number;
  guestCount: number;
  locale: Locale;
  roomTypeId?: string;
}

const LOCALE_FALLBACK: Locale[] = ['zh-CN', 'ru-RU', 'kk-KZ'];
const SCARCE_THRESHOLD = 3;

function pickTranslation(plan: RatePlanRecord, locale: Locale): { name: string; summary: string | null } {
  for (const candidate of [locale, ...LOCALE_FALLBACK]) {
    const hit = plan.translations.find((item) => item.locale === candidate);
    if (hit) return { name: hit.name, summary: hit.cancellationSummary };
  }
  return { name: plan.code, summary: null };
}

function roomTypeName(roomType: RoomTypeRecord, locale: Locale): string {
  for (const candidate of [locale, ...LOCALE_FALLBACK]) {
    const hit = roomType.translations.find((item) => item.locale === candidate);
    if (hit) return hit.name;
  }
  return roomType.nameZh;
}

export class OfferService {
  readonly deps: OfferDeps;

  constructor(deps: OfferDeps) {
    this.deps = deps;
  }

  async listOffers(input: ListOffersInput): Promise<HotelOffer[]> {
    if (!Number.isInteger(input.roomCount) || input.roomCount < 1 || input.roomCount > 10) {
      throw new KttError('KTT_1000', '房间数必须为 1–10 的整数', { roomCount: input.roomCount });
    }
    if (!Number.isInteger(input.guestCount) || input.guestCount < 1) {
      throw new KttError('KTT_1000', '入住人数必须为正整数', { guestCount: input.guestCount });
    }

    const nights = enumerateNights(input.checkIn, input.checkOut);
    const nightCount = nights.length;

    const roomTypes = await this.deps.roomTypes.listByMerchant(input.merchantId, { status: 'active' });
    const candidates = input.roomTypeId
      ? roomTypes.filter((roomType) => roomType.id === input.roomTypeId)
      : roomTypes;

    const offers: HotelOffer[] = [];
    for (const roomType of candidates) {
      if (roomType.capacity * input.roomCount < input.guestCount) continue;

      const plans = await this.deps.ratePlans.listByRoomType(roomType.id, { status: 'active' });
      if (plans.length === 0) continue;

      const inventory = await this.deps.inventory.listRange(roomType.id, input.checkIn, input.checkOut);
      const byDate = new Map(inventory.map((row) => [row.inventoryDate, row]));

      for (const plan of plans) {
        if (nightCount < plan.minNights) continue;
        if (plan.maxNights !== null && nightCount > plan.maxNights) continue;

        // P2-02：逐日覆盖优先于方案默认调整价；任一晚 closed 即整方案不可售。
        const overrides = await this.deps.ratePlans.listPrices({
          ratePlanId: plan.id,
          from: input.checkIn,
          to: input.checkOut,
        });
        const overrideByDate = new Map(overrides.map((row) => [row.date, row]));

        const nightly: OfferNight[] = [];
        let availableRooms = Number.POSITIVE_INFINITY;
        let sellable = true;

        for (const date of nights) {
          const row = byDate.get(date);
          const override = overrideByDate.get(date);
          if (!row || row.closed || override?.closed || row.availableRooms < input.roomCount) {
            sellable = false;
            break;
          }
          const adjustmentFen = override ? override.adjustmentFen : plan.priceAdjustmentFen;
          const priceFen = row.priceFen + adjustmentFen;
          if (priceFen < 0) {
            sellable = false;
            break;
          }
          nightly.push({ date, basePriceFen: row.priceFen, adjustmentFen, priceFen });
          availableRooms = Math.min(availableRooms, row.availableRooms);
        }
        if (!sellable) continue;

        const perRoom = nightly.reduce((sum, night) => sum + night.priceFen, 0);
        const roomAmountFen = perRoom * input.roomCount;
        const translation = pickTranslation(plan, input.locale);

        offers.push({
          merchantId: roomType.merchantId,
          roomTypeId: roomType.id,
          roomTypeCode: roomType.code,
          roomTypeName: roomTypeName(roomType, input.locale),
          capacity: roomType.capacity,
          ratePlanId: plan.id,
          ratePlanCode: plan.code,
          ratePlanName: translation.name,
          mealType: plan.mealType,
          breakfastCount: plan.breakfastCount,
          cancellationPolicyCode: plan.cancellationPolicyCode,
          cancellationPolicySummary: translation.summary,
          paymentMode: plan.paymentMode,
          nights: nightCount,
          nightly,
          roomAmountFen,
          totalFen: roomAmountFen,
          availableRooms: Number.isFinite(availableRooms) ? availableRooms : 0,
          scarce: availableRooms <= SCARCE_THRESHOLD,
        });
      }
    }

    return offers.sort(
      (left, right) =>
        left.totalFen - right.totalFen ||
        left.roomTypeCode.localeCompare(right.roomTypeCode) ||
        left.ratePlanCode.localeCompare(right.ratePlanCode),
    );
  }
}
