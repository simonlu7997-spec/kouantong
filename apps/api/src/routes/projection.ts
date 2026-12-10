/**
 * @ktt/api / routes / projection —— 领域记录 -> 契约 data 投影（ARCH_SPEC §7.1 统一 envelope）
 * 传输层只做映射；业务判定在 packages/domain-*。
 */
import type { MerchantRecord, MerchantTranslation, OfferingRecord } from '@ktt/domain-merchant';
import type { HotelOrderRecord } from '@ktt/domain-stay';
import type {
  DispatchTaskRecord,
  ShoppingOrderRecord,
  ShoppingQuoteRecord,
  ShoppingRequestRecord,
} from '@ktt/domain-shopping';
import type { Locale } from '@ktt/contracts';

export interface MerchantCardView {
  merchantId: string;
  category: MerchantRecord['category'];
  displayName: string;
  summary: string;
  addressText: string;
  longitude: number | null;
  latitude: number | null;
  priceBand: MerchantRecord['priceBand'];
  supportsKazakh: boolean;
  supportsRussian: boolean;
  halal: boolean;
  parkingTags: string[];
  featureTags: string[];
  openNow: boolean | null;
  distanceMeters: number | null;
  subscriptionPlan: string | null;
}

function pickTranslation(translations: MerchantTranslation[], locale: Locale): MerchantTranslation | null {
  return (
    translations.find((item) => item.locale === locale) ??
    translations.find((item) => item.locale === 'zh-CN') ??
    translations[0] ??
    null
  );
}

export function merchantCardFrom(merchant: MerchantRecord, translations: MerchantTranslation[], locale: Locale = 'zh-CN'): MerchantCardView {
  const translation = pickTranslation(translations, locale);
  const openNow = typeof merchant.businessHours.openNow === 'boolean' ? merchant.businessHours.openNow : null;
  return {
    merchantId: merchant.id,
    category: merchant.category,
    displayName: translation?.displayName ?? merchant.displayName,
    summary: translation?.summary ?? '',
    addressText: translation?.addressText ?? merchant.addressText,
    longitude: merchant.longitude,
    latitude: merchant.latitude,
    priceBand: merchant.priceBand,
    supportsKazakh: merchant.supportsKazakh,
    supportsRussian: merchant.supportsRussian,
    halal: merchant.halal,
    parkingTags: merchant.parkingTags,
    featureTags: merchant.featureTags,
    openNow,
    distanceMeters: null,
    subscriptionPlan: null,
  };
}

export function merchantProfileMerchantFrom(
  merchant: MerchantRecord,
  translations: MerchantTranslation[],
): MerchantCardView & {
  legalName: string;
  verificationStatus: MerchantRecord['verificationStatus'];
  status: MerchantRecord['status'];
  contactPhoneMasked: string | null;
  version: number;
} {
  return {
    ...merchantCardFrom(merchant, translations),
    legalName: merchant.legalName,
    verificationStatus: merchant.verificationStatus,
    status: merchant.status,
    contactPhoneMasked: null,
    version: merchant.version,
  };
}

export function hotelOrderViewFrom(order: HotelOrderRecord) {
  return {
    orderId: order.id,
    orderNo: order.orderNo,
    merchantId: order.merchantId,
    roomTypeId: order.roomTypeId,
    checkIn: order.checkInDate,
    checkOut: order.checkOutDate,
    guestCount: order.guestCount,
    roomCount: order.roomCount,
    nightlyPriceFen: order.nightlyPriceFen,
    roomAmountFen: order.roomAmountFen,
    depositFen: order.depositFen,
    commissionFen: order.commissionFen,
    totalPayableFen: order.totalPayableFen,
    priceSnapshot: order.priceSnapshot,
    status: order.status,
    holdExpiresAt: order.holdExpiresAt ? order.holdExpiresAt.toISOString() : null,
    version: order.version,
    createdAt: order.createdAt.toISOString(),
  };
}

export function shoppingRequestViewFrom(request: ShoppingRequestRecord, missingSlots: string[] = []) {
  return { requestId: request.id, status: request.status, missingSlots };
}

export function shoppingRequestListViewFrom(request: ShoppingRequestRecord) {
  return {
    requestId: request.id,
    requestNo: request.requestNo,
    // 已建单的需求带上订单 id，前端列表可直接跳 /orders/:id?type=shopping
    orderId: request.orderId ?? null,
    status: request.status,
    summary: request.originalText,
    budgetMaxFen: request.budgetMaxFen,
    conversationId: request.conversationId,
    createdAt: request.createdAt.toISOString(),
  };
}

export function shoppingQuoteViewFrom(quote: ShoppingQuoteRecord) {
  const title = typeof quote.sourceSnapshot.title === 'string' ? quote.sourceSnapshot.title : '';
  return {
    quoteId: quote.id,
    productId: quote.productId,
    title,
    itemPriceFen: quote.itemPriceFen,
    estimatedShippingFen: quote.estimatedShippingFen,
    serviceFeeFen: quote.serviceFeeFen,
    totalFen: quote.totalFen,
    expiresAt: quote.expiresAt.toISOString(),
    rank: quote.rank,
  };
}

export function shoppingOrderViewFrom(order: ShoppingOrderRecord) {
  return {
    orderId: order.id,
    orderNo: order.orderNo,
    shoppingRequestId: order.shoppingRequestId,
    shoppingQuoteId: order.shoppingQuoteId,
    fulfillerMerchantId: order.fulfillerMerchantId,
    goodsAmountFen: order.goodsAmountFen,
    shippingAmountFen: order.shippingAmountFen,
    serviceFeeFen: order.serviceFeeFen,
    platformFeeFen: order.platformFeeFen,
    fulfillerFeeFen: order.fulfillerFeeFen,
    totalPayableFen: order.totalPayableFen,
    paymentMode: order.paymentMode,
    // 代购返点链路：联盟推广链接 + 是否已按链接成交。
    sourceUrl: order.sourceUrl,
    sourceLinkUsed: order.sourceLinkUsed,
    pickupCode: order.pickupCode,
    pickupRedeemedAt: order.pickupRedeemedAt ? order.pickupRedeemedAt.toISOString() : null,
    pickupRedeemedBy: order.pickupRedeemedBy,
    status: order.status,
    version: order.version,
    createdAt: order.createdAt.toISOString(),
  };
}

export function dispatchTaskViewFrom(task: DispatchTaskRecord) {
  return {
    dispatchTaskId: task.id,
    shoppingOrderId: task.shoppingOrderId,
    status: task.status,
    assignedMerchantId: task.assignedMerchantId,
    dueAt: task.dueAt ? task.dueAt.toISOString() : null,
    createdAt: task.createdAt.toISOString(),
  };
}

export function offeringViewFrom(offering: OfferingRecord, locale: Locale) {
  const translation =
    offering.translations.find((item) => item.locale === locale) ??
    offering.translations.find((item) => item.locale === 'zh-CN') ??
    null;
  return {
    offeringId: offering.id,
    offeringType: offering.offeringType,
    name: translation?.name ?? offering.nameZh,
    description: translation?.description ?? null,
    priceFen: offering.priceFen,
    attributes: offering.attributes,
    status: offering.status,
    sortOrder: offering.sortOrder,
    /** C1：所属菜单/服务分类（null = 未分类）。 */
    menuCategoryId: offering.menuCategoryId,
  };
}
