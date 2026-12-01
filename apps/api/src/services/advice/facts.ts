/**
 * @ktt/api / services / advice / facts —— 三类目标的事实包生成（规则层，唯一事实来源）。
 *
 * 只接收已经载入的业务记录，不在这里查库；金额统一为分，展示层再格式化。
 * 未知值不进入 facts（不写 0、不写空串），缺失时效就不输出天数。
 */
import type {
  AdviceAudience,
  AdviceComparison,
  AdviceFact,
  AdviceFactPack,
  AdviceLocale,
  AdviceTargetType,
} from './types.ts';

const yuan = (fen: number): string => (fen / 100).toFixed(fen % 100 === 0 ? 0 : 1);

function pack(input: {
  type: AdviceTargetType;
  id: string;
  title: string;
  locale: AdviceLocale;
  audience: AdviceAudience;
  facts: AdviceFact[];
  comparisons: AdviceComparison[];
  allowedEntityIds: string[];
  fallbackText: string;
  now: Date;
}): AdviceFactPack {
  return {
    schemaVersion: 'advice-facts-v1',
    target: { type: input.type, id: input.id, title: input.title },
    locale: input.locale,
    generatedAt: input.now.toISOString(),
    freshness: [{ source: 'detail-projection', asOf: input.now.toISOString(), expiresAt: null }],
    audience: input.audience,
    facts: input.facts.slice(0, 40),
    comparisons: input.comparisons.slice(0, 10),
    allowedEntityIds: input.allowedEntityIds.slice(0, 8),
    fallbackTemplate: { templateId: input.type + '-rule-v1', variables: { text: input.fallbackText } },
  };
}

export interface MerchantFactInput {
  merchantId: string;
  title: string;
  locale: AdviceLocale;
  audience: AdviceAudience;
  offerings: Array<{ offeringId: string; name: string; priceFen: number | null }>;
  pricePerPersonFen?: number | null;
  openState?: 'open' | 'closed' | 'closing_soon' | 'unknown';
  now?: Date;
}

const MERCHANT_TEXT: Record<AdviceLocale, (count: number, perHead: string, party: number, names: string) => string> = {
  'zh-CN': (count, perHead, party, names) =>
    [`建议点 ${count} 道菜，人均约 ¥${perHead}（按 ${party} 人算）。`, names].filter(Boolean).join(' '),
  'ru-RU': (count, perHead, party, names) =>
    [`Рекомендуем ${count} блюда, около ¥${perHead} на человека (на ${party} человек).`, names].filter(Boolean).join(' '),
  'kk-KZ': (count, perHead, party, names) =>
    [`${count} тағам ұсынылады, адам басына шамамен ¥${perHead} (${party} адамға).`, names].filter(Boolean).join(' '),
};

export function buildMerchantFactPack(input: MerchantFactInput): AdviceFactPack {
  const now = input.now ?? new Date();
  const party = Math.min(20, Math.max(1, Math.round(input.audience.headcount ?? 2)));
  const priced = input.offerings
    .filter((item): item is { offeringId: string; name: string; priceFen: number } => item.priceFen !== null)
    .sort((left, right) => right.priceFen - left.priceFen);
  const picked = priced.slice(0, Math.min(3, Math.max(1, party)));
  const totalFen = picked.reduce((sum, item) => sum + item.priceFen, 0);
  const perHeadFen = Math.round(totalFen / Math.max(1, party));

  const facts: AdviceFact[] = [
    { factId: 'f-party', field: 'partySize', value: party, unit: 'person', source: 'request' },
    { factId: 'f-count', field: 'suggestedDishCount', value: picked.length, unit: 'count', source: 'rule' },
    { factId: 'f-total', field: 'suggestedTotalFen', value: totalFen, unit: 'fen', source: 'offering.priceFen' },
    { factId: 'f-per-head', field: 'perHeadFen', value: perHeadFen, unit: 'fen', source: 'rule' },
  ];
  picked.forEach((item, index) => {
    facts.push({
      factId: 'f-offer-' + (index + 1),
      field: 'offeringName',
      value: item.name,
      source: 'offering',
    });
  });
  if (input.pricePerPersonFen !== null && input.pricePerPersonFen !== undefined) {
    facts.push({ factId: 'f-price-per-person', field: 'pricePerPersonFen', value: input.pricePerPersonFen, unit: 'fen', source: 'detail-projection' });
  }
  if (input.openState && input.openState !== 'unknown') {
    facts.push({ factId: 'f-open', field: 'openState', value: input.openState, source: 'detail-projection' });
  }

  const comparisons: AdviceComparison[] = [];
  if (input.audience.budgetFen && input.audience.budgetFen > 0) {
    facts.push({ factId: 'f-budget', field: 'budgetFen', value: input.audience.budgetFen, unit: 'fen', source: 'request' });
    comparisons.push({
      comparisonId: 'c-budget',
      kind: perHeadFen <= input.audience.budgetFen ? 'within_budget' : 'over_budget',
      result: perHeadFen <= input.audience.budgetFen,
      factIds: ['f-per-head', 'f-budget'],
      labelCode: 'budget',
    });
  }

  const names = picked.slice(0, 3).map((item) => item.name).join(' · ');
  return pack({
    type: 'merchant',
    id: input.merchantId,
    title: input.title,
    locale: input.locale,
    audience: { ...input.audience, headcount: party },
    facts,
    comparisons,
    allowedEntityIds: picked.map((item) => item.offeringId),
    fallbackText: MERCHANT_TEXT[input.locale](picked.length, yuan(perHeadFen), party, names),
    now,
  });
}

export interface ProductFactInput {
  productId: string;
  title: string;
  locale: AdviceLocale;
  audience: AdviceAudience;
  quote: { goodsFen: number; freightFen: number; serviceFeeFen: number; totalFen: number; expiresAt: string };
  delivery: { daysMin: number | null; daysMax: number | null };
  skus: Array<{ skuId: string; label: string; priceFen: number }>;
  staticReason: string | null;
  now?: Date;
}

const PRODUCT_TEXT: Record<AdviceLocale, (title: string, total: string, days: string) => string> = {
  'zh-CN': (title, total, days) => `${title}：到手价 ¥${total}${days ? `，预计 ${days} 天送达` : '，时效待确认'}。`,
  'ru-RU': (title, total, days) => `${title}: итог ¥${total}${days ? `, доставка ${days} дн.` : ', срок уточняется'}.`,
  'kk-KZ': (title, total, days) => `${title}: жалпы ¥${total}${days ? `, ${days} күнде жеткізіледі` : ', мерзімі нақтыланады'}.`,
};

export function buildProductFactPack(input: ProductFactInput): AdviceFactPack {
  const now = input.now ?? new Date();
  const facts: AdviceFact[] = [
    { factId: 'f-goods', field: 'goodsFen', value: input.quote.goodsFen, unit: 'fen', source: 'productQuote' },
    { factId: 'f-freight', field: 'freightFen', value: input.quote.freightFen, unit: 'fen', source: 'productQuote' },
    { factId: 'f-service', field: 'serviceFeeFen', value: input.quote.serviceFeeFen, unit: 'fen', source: 'productQuote' },
    { factId: 'f-total', field: 'totalFen', value: input.quote.totalFen, unit: 'fen', source: 'productQuote', expiresAt: input.quote.expiresAt },
  ];
  if (input.delivery.daysMin !== null && input.delivery.daysMax !== null) {
    facts.push({ factId: 'f-days-min', field: 'deliveryDaysMin', value: input.delivery.daysMin, unit: 'day', source: 'detail-projection' });
    facts.push({ factId: 'f-days-max', field: 'deliveryDaysMax', value: input.delivery.daysMax, unit: 'day', source: 'detail-projection' });
  }
  input.skus.slice(0, 3).forEach((sku, index) => {
    facts.push({ factId: 'f-sku-' + (index + 1), field: 'skuLabel', value: sku.label, source: 'product_sku' });
    facts.push({ factId: 'f-sku-price-' + (index + 1), field: 'skuPriceFen', value: sku.priceFen, unit: 'fen', source: 'product_sku' });
  });

  const comparisons: AdviceComparison[] = [];
  if (input.audience.budgetFen && input.audience.budgetFen > 0) {
    facts.push({ factId: 'f-budget', field: 'budgetFen', value: input.audience.budgetFen, unit: 'fen', source: 'request' });
    comparisons.push({
      comparisonId: 'c-budget',
      kind: input.quote.totalFen <= input.audience.budgetFen ? 'within_budget' : 'over_budget',
      result: input.quote.totalFen <= input.audience.budgetFen,
      factIds: ['f-total', 'f-budget'],
      labelCode: 'budget',
    });
  }

  const days =
    input.delivery.daysMin !== null && input.delivery.daysMax !== null
      ? input.delivery.daysMin + '–' + input.delivery.daysMax
      : '';
  return pack({
    type: 'product',
    id: input.productId,
    title: input.title,
    locale: input.locale,
    audience: input.audience,
    facts,
    comparisons,
    allowedEntityIds: input.skus.map((sku) => sku.skuId),
    fallbackText: input.staticReason?.trim()
      ? input.staticReason.trim()
      : PRODUCT_TEXT[input.locale](input.title, yuan(input.quote.totalFen), days),
    now,
  });
}

export interface HotelFactInput {
  merchantId: string;
  title: string;
  locale: AdviceLocale;
  audience: AdviceAudience;
  roomTypes: Array<{ roomTypeId: string; name: string; priceFen: number; capacity: number }>;
  checkInTime: string | null;
  checkOutTime: string | null;
  depositFen: number | null;
  now?: Date;
}

const HOTEL_TEXT: Record<AdviceLocale, (guests: number, rooms: number, room: string, price: string) => string> = {
  'zh-CN': (guests, rooms, room, price) => `${guests} 人建议 ${rooms} 间「${room}」，${price} 元/晚起。`,
  'ru-RU': (guests, rooms, room, price) => `На ${guests} гостей: ${rooms} номер «${room}», от ¥${price} за ночь.`,
  'kk-KZ': (guests, rooms, room, price) => `${guests} қонаққа ${rooms} бөлме «${room}», түніне ¥${price}-дан.`,
};

export function buildHotelFactPack(input: HotelFactInput): AdviceFactPack {
  const now = input.now ?? new Date();
  const guests = Math.min(20, Math.max(1, Math.round(input.audience.guestCount ?? 2)));
  const candidates = input.roomTypes
    .filter((room) => room.priceFen >= 0)
    .map((room) => ({ ...room, capacity: Math.max(1, room.capacity) }));
  const fits = candidates.filter((room) => room.capacity >= guests).sort((left, right) => left.priceFen - right.priceFen);
  const chosen = fits[0] ?? [...candidates].sort((left, right) => right.capacity - left.capacity)[0] ?? null;
  const rooms = chosen ? (fits.length > 0 ? 1 : Math.ceil(guests / chosen.capacity)) : 0;

  const facts: AdviceFact[] = [
    { factId: 'f-guests', field: 'guestCount', value: guests, unit: 'person', source: 'request' },
    { factId: 'f-rooms', field: 'roomCount', value: rooms, unit: 'room', source: 'rule' },
  ];
  if (chosen) {
    facts.push({ factId: 'f-room-name', field: 'roomTypeName', value: chosen.name, source: 'roomType' });
    facts.push({ factId: 'f-room-price', field: 'roomPriceFen', value: chosen.priceFen, unit: 'fen', source: 'roomType' });
    facts.push({ factId: 'f-room-capacity', field: 'roomCapacity', value: chosen.capacity, unit: 'person', source: 'roomType' });
  }
  if (input.checkInTime) facts.push({ factId: 'f-checkin', field: 'checkInTime', value: input.checkInTime, unit: 'time', source: 'stayPolicy' });
  if (input.checkOutTime) facts.push({ factId: 'f-checkout', field: 'checkOutTime', value: input.checkOutTime, unit: 'time', source: 'stayPolicy' });
  if (input.depositFen !== null) facts.push({ factId: 'f-deposit', field: 'depositFen', value: input.depositFen, unit: 'fen', source: 'stayPolicy' });

  const comparisons: AdviceComparison[] = [];
  if (chosen) {
    comparisons.push({
      comparisonId: 'c-capacity',
      kind: 'capacity_fit',
      result: chosen.capacity >= guests,
      factIds: ['f-room-capacity', 'f-guests'],
      labelCode: 'capacity',
    });
  }
  if (input.audience.budgetFen && input.audience.budgetFen > 0 && chosen) {
    facts.push({ factId: 'f-budget', field: 'budgetFen', value: input.audience.budgetFen, unit: 'fen', source: 'request' });
    comparisons.push({
      comparisonId: 'c-budget',
      kind: chosen.priceFen <= input.audience.budgetFen ? 'within_budget' : 'over_budget',
      result: chosen.priceFen <= input.audience.budgetFen,
      factIds: ['f-room-price', 'f-budget'],
      labelCode: 'budget',
    });
  }

  return pack({
    type: 'hotel',
    id: input.merchantId,
    title: input.title,
    locale: input.locale,
    audience: { ...input.audience, guestCount: guests },
    facts,
    comparisons,
    allowedEntityIds: candidates.map((room) => room.roomTypeId),
    fallbackText: chosen
      ? HOTEL_TEXT[input.locale](guests, rooms, chosen.name, yuan(chosen.priceFen))
      : '',
    now,
  });
}
