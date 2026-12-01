/**
 * @ktt/domain-stay / application / rate-plan-service —— 商家价格方案维护（P0-16）。
 *
 * 约束：
 *  - 方案必须属于当前商家的房型，跨商家不可读写（KTT_1002）；
 *  - 只做销售条件（早餐/取消/支付方式/调整价/晚数限制），不碰库存数量；
 *  - 归档保留历史引用，不做物理删除。
 */
import { KttError } from '@ktt/contracts';
import type {
  ClockPort,
  RatePlanCreateInput,
  RatePlanMealType,
  RatePlanCancellationPolicy,
  RatePlanPaymentMode,
  RatePlanRecord,
  RatePlanPriceInput,
  RatePlanPriceRecord,
  RatePlanRepositoryPort,
  RatePlanTranslation,
  RatePlanUpdateInput,
  RoomTypeRepositoryPort,
} from '../ports/index.ts';

export interface RatePlanDeps {
  ratePlans: RatePlanRepositoryPort;
  roomTypes: RoomTypeRepositoryPort;
  clock: ClockPort;
}

export interface RatePlanWrite {
  roomTypeId: string;
  code: string;
  mealType?: RatePlanMealType;
  breakfastCount?: number;
  cancellationPolicyCode?: RatePlanCancellationPolicy;
  paymentMode?: RatePlanPaymentMode;
  priceAdjustmentFen?: number;
  minNights?: number;
  maxNights?: number | null;
  translations: RatePlanTranslation[];
}

export class RatePlanService {
  readonly deps: RatePlanDeps;

  constructor(deps: RatePlanDeps) {
    this.deps = deps;
  }

  async list(input: { merchantId: string; roomTypeId?: string }): Promise<RatePlanRecord[]> {
    if (input.roomTypeId) await this.requireOwnRoom(input.merchantId, input.roomTypeId);
    return this.deps.ratePlans.listByMerchant(input.merchantId, {
      ...(input.roomTypeId ? { roomTypeId: input.roomTypeId } : {}),
    });
  }

  async create(input: { merchantId: string } & RatePlanWrite): Promise<RatePlanRecord> {
    await this.requireOwnRoom(input.merchantId, input.roomTypeId);
    const payload: RatePlanCreateInput = {
      merchantId: input.merchantId,
      roomTypeId: input.roomTypeId,
      code: input.code,
      translations: input.translations,
      ...(input.mealType ? { mealType: input.mealType } : {}),
      ...(input.breakfastCount !== undefined ? { breakfastCount: input.breakfastCount } : {}),
      ...(input.cancellationPolicyCode ? { cancellationPolicyCode: input.cancellationPolicyCode } : {}),
      ...(input.paymentMode ? { paymentMode: input.paymentMode } : {}),
      ...(input.priceAdjustmentFen !== undefined ? { priceAdjustmentFen: input.priceAdjustmentFen } : {}),
      ...(input.minNights !== undefined ? { minNights: input.minNights } : {}),
      ...(input.maxNights !== undefined ? { maxNights: input.maxNights } : {}),
    };
    return this.deps.ratePlans.create(payload);
  }

  async update(input: {
    merchantId: string;
    id: string;
    patch: Omit<RatePlanUpdateInput, 'id'>;
  }): Promise<RatePlanRecord> {
    const plan = await this.deps.ratePlans.findById(input.id);
    if (!plan || plan.merchantId !== input.merchantId) {
      throw new KttError('KTT_1002', '权限不足或资源不属于当前商家', { ratePlanId: input.id });
    }
    const updated = await this.deps.ratePlans.update({ id: input.id, ...input.patch });
    if (!updated) throw new KttError('KTT_1003', '价格方案不存在');
    return updated;
  }

  async archive(input: { merchantId: string; id: string }): Promise<RatePlanRecord> {
    const plan = await this.deps.ratePlans.findById(input.id);
    if (!plan || plan.merchantId !== input.merchantId) {
      throw new KttError('KTT_1002', '权限不足或资源不属于当前商家', { ratePlanId: input.id });
    }
    const updated = await this.deps.ratePlans.update({
      id: input.id,
      status: 'archived',
    });
    if (!updated) throw new KttError('KTT_1003', '价格方案不存在');
    return updated;
  }

  /** 读取方案逐日覆盖（P2-02）。 */
  async prices(input: { merchantId: string; ratePlanId: string; from: string; to: string }): Promise<RatePlanPriceRecord[]> {
    await this.requireOwnPlan(input.merchantId, input.ratePlanId);
    return this.deps.ratePlans.listPrices({
      ratePlanId: input.ratePlanId,
      from: input.from,
      to: input.to,
    });
  }

  /** 写入方案逐日覆盖（P2-02）；单次 ≤31 天。 */
  async setPrices(input: {
    merchantId: string;
    ratePlanId: string;
    rows: RatePlanPriceInput[];
  }): Promise<RatePlanPriceRecord[]> {
    await this.requireOwnPlan(input.merchantId, input.ratePlanId);
    if (input.rows.length === 0) throw new KttError('KTT_1000', '至少提供 1 天');
    if (input.rows.length > 31) throw new KttError('KTT_1000', '单次最多维护 31 天');
    return this.deps.ratePlans.upsertPrices(input.ratePlanId, input.rows);
  }

  private async requireOwnPlan(merchantId: string, ratePlanId: string): Promise<RatePlanRecord> {
    const plan = await this.deps.ratePlans.findById(ratePlanId);
    if (!plan || plan.merchantId !== merchantId) {
      throw new KttError('KTT_1002', '权限不足或资源不属于当前商家', { ratePlanId });
    }
    return plan;
  }

  private async requireOwnRoom(merchantId: string, roomTypeId: string): Promise<void> {
    const room = await this.deps.roomTypes.findById(roomTypeId);
    if (!room) throw new KttError('KTT_1003', '房型不存在');
    if (room.merchantId !== merchantId) {
      throw new KttError('KTT_1002', '权限不足或资源不属于当前商家', { roomTypeId });
    }
  }
}
