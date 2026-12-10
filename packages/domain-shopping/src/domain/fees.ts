/**
 * @ktt/domain-shopping / domain / fees —— 报价与费用计算（ARCH_SPEC §6.3 规则 7）
 * 金额一律为人民币分 bigint（JS 侧用安全整数），费率 numeric(6,5)。
 * 「向下取整到分并将尾差归主商家/履约方」：service_fee = platform_fee + fulfiller_fee 必须精确成立（DB CHECK）。
 */

/** 代购服务费率：按商品价（不含运费）的 10% 收取。 */
export const SHOPPING_SERVICE_FEE_RATE = 0.1;

export interface QuoteFees {
  itemPriceFen: number;
  estimatedShippingFen: number;
  serviceFeeRate: number;
  serviceFeeFen: number;
  totalFen: number;
}

/** 报价：服务费 = floor(商品价 * 费率)（运费不计入服务费基数），总额 = 货款 + 运费 + 服务费。 */
export function computeQuoteFees(input: {
  itemPriceFen: number;
  estimatedShippingFen: number;
  serviceFeeRate: number;
}): QuoteFees {
  const serviceFeeFen = Math.floor(input.itemPriceFen * input.serviceFeeRate);
  return {
    itemPriceFen: input.itemPriceFen,
    estimatedShippingFen: input.estimatedShippingFen,
    serviceFeeRate: input.serviceFeeRate,
    serviceFeeFen,
    totalFen: input.itemPriceFen + input.estimatedShippingFen + serviceFeeFen,
  };
}

export interface OrderFeeSplit {
  serviceFeeFen: number;
  platformFeeFen: number;
  fulfillerFeeFen: number;
  totalPayableFen: number;
}

/**
 * 订单费用拆分：平台协调费 = floor(serviceFee * platformShare)；
 * 履约方费用 = serviceFee - platformFee（尾差归履约方，保证两者之和恒等于 serviceFee）。
 */
export function splitServiceFee(input: {
  goodsAmountFen: number;
  shippingAmountFen: number;
  serviceFeeFen: number;
  platformShare: number;
}): OrderFeeSplit {
  const platformFeeFen = Math.floor(input.serviceFeeFen * input.platformShare);
  const fulfillerFeeFen = input.serviceFeeFen - platformFeeFen;
  return {
    serviceFeeFen: input.serviceFeeFen,
    platformFeeFen,
    fulfillerFeeFen,
    totalPayableFen: input.goodsAmountFen + input.shippingAmountFen + input.serviceFeeFen,
  };
}
