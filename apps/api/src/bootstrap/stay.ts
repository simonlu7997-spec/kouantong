/**
 * @ktt/api / bootstrap/stay —— 住宿用例装配（ARCH_SPEC §4.3 规则 3/5）
 * 超时释放 handler 注册到 @ktt/jobs 的 worker（队列领取为 FOR UPDATE SKIP LOCKED）。
 */
import type { Env } from '@ktt/config';
import { createRepositories, runInUnitOfWork, type Repositories } from '@ktt/db';
import { JobWorker } from '@ktt/jobs';
import {
  HOTEL_ORDER_AUTO_COMPLETE_JOB_TYPE,
  HOTEL_ORDER_CONFIRM_EXPIRE_JOB_TYPE,
  HOTEL_ORDER_EXPIRE_JOB_TYPE,
  HotelOrderService,
  InventoryService,
  OfferService,
  RatePlanService,
  ReviewService,
  RoomTypeService,
  createHotelOrderAutoCompleteHandler,
  createHotelOrderConfirmExpireHandler,
  createHotelOrderExpireHandler,
  systemClock,
} from '@ktt/domain-stay';

export interface StayUseCases {
  roomTypes: RoomTypeService;
  inventory: InventoryService;
  offers: OfferService;
  ratePlans: RatePlanService;
  reviews: ReviewService;
  orders: HotelOrderService;
  worker: JobWorker;
}

export function buildStayUseCases(input: { env: Env; repositories: Repositories }): StayUseCases {
  const { repositories } = input;
  const clock = systemClock;
  const roomTypes = new RoomTypeService({ roomTypes: repositories.roomTypes, clock });
  const inventory = new InventoryService({
    roomTypes: repositories.roomTypes,
    inventory: repositories.inventory,
    clock,
  });
  const offers = new OfferService({
    roomTypes: repositories.roomTypes,
    ratePlans: repositories.ratePlans,
    inventory: repositories.inventory,
    clock,
  });
  const ratePlans = new RatePlanService({
    ratePlans: repositories.ratePlans,
    roomTypes: repositories.roomTypes,
    clock,
  });
  const reviews = new ReviewService({
    reviews: repositories.hotelOrderReviews,
    orders: repositories.hotelOrders,
    clock,
  });
  const orders = new HotelOrderService({
    orders: repositories.hotelOrders,
    inventory,
    roomTypes: repositories.roomTypes,
    ratePlans: repositories.ratePlans,
    jobs: repositories.jobs,
    audit: repositories.auditLogs,
    clock,
    ids: { next: () => crypto.randomUUID() },
    // P1-1：占房 + 建单 + 过期任务入队同一事务。
    uow: {
      run: (fn) =>
        runInUnitOfWork(
          repositories.executor,
          (tx) => {
            const trxRepos = createRepositories(tx);
            const trxInventory = new InventoryService({
              roomTypes: trxRepos.roomTypes,
              inventory: trxRepos.inventory,
              clock,
            });
            return {
              orders: trxRepos.hotelOrders,
              inventory: trxInventory,
              jobs: trxRepos.jobs,
              audit: trxRepos.auditLogs,
            };
          },
          fn,
        ),
    },
  });
  const handlers: Record<string, ReturnType<typeof createHotelOrderExpireHandler>> = {
    [HOTEL_ORDER_EXPIRE_JOB_TYPE]: createHotelOrderExpireHandler(orders),
    [HOTEL_ORDER_CONFIRM_EXPIRE_JOB_TYPE]: createHotelOrderConfirmExpireHandler(orders),
    [HOTEL_ORDER_AUTO_COMPLETE_JOB_TYPE]: createHotelOrderAutoCompleteHandler(orders),
  };
  const worker = new JobWorker({
    queue: repositories.jobs,
    workerId: 'ktt-worker',
    handlers,
    clock,
  });
  return { roomTypes, inventory, offers, ratePlans, reviews, orders, worker };
}
