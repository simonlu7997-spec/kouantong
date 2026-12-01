/**
 * @ktt/domain-stay / application / inventory-service —— 房态批量维护与并发占用（ARCH_SPEC Task 9 / §6.3 规则 1–2）
 * 并发占用完全依赖数据库层的行锁 + 条件更新（@ktt/db 的 InventoryRepositoryPort.hold），
 * 本服务只做范围校验与错误映射，不做应用层判断。
 */
import { KttError } from '@ktt/contracts';
import { isValidDateString } from '../domain/dates.ts';
import type {
  ClockPort,
  InventoryDayInput,
  InventoryRecord,
  InventoryRepositoryPort,
  RoomTypeRepositoryPort,
} from '../ports/index.ts';

export interface InventoryDeps {
  roomTypes: RoomTypeRepositoryPort;
  inventory: InventoryRepositoryPort;
  clock: ClockPort;
}

export class InventoryService {
  readonly deps: InventoryDeps;

  constructor(deps: InventoryDeps) {
    this.deps = deps;
  }

  private async requireRoomType(merchantId: string, roomTypeId: string) {
    const roomType = await this.deps.roomTypes.findById(roomTypeId);
    if (!roomType) throw new KttError('KTT_1003', '房型不存在');
    if (roomType.merchantId !== merchantId) {
      throw new KttError('KTT_1002', '权限不足或资源不属于当前商家', { roomTypeId });
    }
    return roomType;
  }

  async listRange(input: { merchantId: string; roomTypeId: string; from: string; to: string }): Promise<InventoryRecord[]> {
    await this.requireRoomType(input.merchantId, input.roomTypeId);
    return this.deps.inventory.listRange(input.roomTypeId, input.from, input.to);
  }

  /** PUT /merchant/hotel/inventory：逐日版本检查（§7.4）。 */
  async updateBatch(input: {
    merchantId: string;
    staffUserId: string | null;
    roomTypeId: string;
    dates: InventoryDayInput[];
  }): Promise<InventoryRecord[]> {
    await this.requireRoomType(input.merchantId, input.roomTypeId);
    if (input.dates.length === 0) throw new KttError('KTT_1000', '至少提供 1 天房态');
    if (input.dates.length > 31) throw new KttError('KTT_1000', '单次最多维护 31 天房态');
    const seen = new Set<string>();
    for (const day of input.dates) {
      if (!isValidDateString(day.date)) throw new KttError('KTT_1000', '日期格式必须为 YYYY-MM-DD', { date: day.date });
      if (seen.has(day.date)) throw new KttError('KTT_1000', '同一日期重复提交', { date: day.date });
      seen.add(day.date);
    }
    const result = await this.deps.inventory.upsertDays(
      input.roomTypeId,
      input.dates,
      input.staffUserId,
      this.deps.clock.now(),
    );
    if (!result.ok) {
      if (result.reason === 'version_conflict') {
        throw new KttError('KTT_1005', '资源版本冲突，请刷新后重试', {
          date: result.date,
          currentVersion: result.currentVersion,
        });
      }
      throw new KttError('KTT_1000', '房态数值非法：可用房 + 占用房不得超过总房量', { date: result.date });
    }
    return result.rows;
  }

  /** 库存占用（数据库层行锁 + 条件更新）；不足返回 KTT_2001。 */
  async hold(input: { roomTypeId: string; dates: string[]; roomCount: number }): Promise<InventoryRecord[]> {
    const result = await this.deps.inventory.hold(input.roomTypeId, input.dates, input.roomCount, this.deps.clock.now());
    if (!result.ok) {
      throw new KttError('KTT_2001', '房态不足', { dates: result.dates, reason: result.reason });
    }
    return result.rows;
  }

  /**
   * 释放占用（P2-3）：必须逐日全部命中。
   * 旧实现只返回更新行数、调用方普遍不校验，某一天 held_rooms 异常时会留下
   * 「部分释放」的库存，订单状态与逐日库存永久不一致。
   */
  async release(input: { roomTypeId: string; dates: string[]; roomCount: number }): Promise<number> {
    const updated = await this.deps.inventory.release(input.roomTypeId, input.dates, input.roomCount, this.deps.clock.now());
    this.assertAllDatesUpdated('释放', input.dates, updated);
    return updated;
  }

  /** 支付成功：held -> 已售（§6.3 规则 2）。同样要求逐日全部命中（P2-3）。 */
  async confirmSale(input: { roomTypeId: string; dates: string[]; roomCount: number }): Promise<number> {
    const updated = await this.deps.inventory.confirmSale(input.roomTypeId, input.dates, input.roomCount, this.deps.clock.now());
    this.assertAllDatesUpdated('确认售出', input.dates, updated);
    return updated;
  }

  /** 更新行数必须等于晚数；不足即抛出，让调用方所在事务整体回滚并报警。 */
  private assertAllDatesUpdated(action: string, dates: string[], updated: number): void {
    if (updated === dates.length) return;
    throw new KttError('KTT_2001', '房态' + action + '未覆盖全部日期，已回滚', {
      action,
      expected: dates.length,
      updated,
      dates,
    });
  }
}
