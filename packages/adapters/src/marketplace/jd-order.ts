/**
 * @ktt/adapters / marketplace / jd-order —— 京东联盟订单行查询（返点对账）。
 *
 * 官方方法：jd.union.open.order.row.query
 * 硬约束：单次查询时间窗不得超过 1 小时（官方 453），由调用方负责切窗。
 * 金额：官方返回「元」，这里统一换算为「分」。
 */
import type { MarketplaceHttpTransport } from './real-provider.ts';
import {
  buildJdRequest,
  formatJdTimestamp,
  parseJdQueryResult,
  parseJdResponse,
} from './jd-protocol.ts';

export const JD_UNION_ORDER_ROW_METHOD = 'jd.union.open.order.row.query';

export interface JdUnionOrderRow {
  orderId: string;
  skuId: string;
  skuName: string | null;
  skuNum: number;
  validCode: number | null;
  orderTime: Date | null;
  finishTime: Date | null;
  payMonth: string | null;
  commissionRate: number | null;
  estimateCosPriceFen: number | null;
  estimateFeeFen: number | null;
  actualCosPriceFen: number | null;
  actualFeeFen: number | null;
  raw: Record<string, unknown>;
}

export interface RealJdUnionOrderOptions {
  gatewayUrl: string;
  appKey: string;
  appSecret: string;
  transport?: MarketplaceHttpTransport;
  now?: () => Date;
}

function toNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/** 官方金额是「元」的十进制字符串/数字，换算成分并四舍五入。 */
function toFen(value: unknown): number | null {
  const yuan = toNumber(value);
  return yuan === null ? null : Math.round(yuan * 100);
}

function toDate(value: unknown): Date | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const normalized = value.replace(' ', 'T') + (value.includes('T') ? '' : '+08:00');
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function mapJdOrderRow(node: Record<string, unknown>): JdUnionOrderRow {
  return {
    orderId: String(node.orderId ?? node.id ?? ''),
    skuId: String(node.skuId ?? ''),
    skuName: node.skuName ? String(node.skuName) : null,
    skuNum: Number(toNumber(node.skuNum) ?? 0),
    validCode: toNumber(node.validCode),
    orderTime: toDate(node.orderTime),
    finishTime: toDate(node.finishTime),
    payMonth: node.payMonth ? String(node.payMonth) : null,
    commissionRate: toNumber(node.commissionRate),
    estimateCosPriceFen: toFen(node.estimateCosPrice),
    estimateFeeFen: toFen(node.estimateFee),
    actualCosPriceFen: toFen(node.actualCosPrice ?? node.cosPrice),
    actualFeeFen: toFen(node.actualFee ?? node.fee),
    raw: node,
  };
}

function defaultTransport(): MarketplaceHttpTransport {
  return {
    async postForm(url: string, params: Record<string, string>): Promise<string> {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(params).toString(),
      });
      return response.text();
    },
  };
}

export class RealJdUnionOrderProvider {
  readonly options: RealJdUnionOrderOptions;
  private readonly transport: MarketplaceHttpTransport;
  private readonly now: () => Date;

  constructor(options: RealJdUnionOrderOptions) {
    this.options = options;
    this.transport = options.transport ?? defaultTransport();
    this.now = options.now ?? (() => new Date());
  }

  async fetchRows(input: {
    startTime: Date;
    endTime: Date;
    pageIndex?: number;
    pageSize?: number;
  }): Promise<{ rows: JdUnionOrderRow[]; total: number | null }> {
    const request = buildJdRequest({
      gatewayUrl: this.options.gatewayUrl,
      appKey: this.options.appKey,
      appSecret: this.options.appSecret,
      method: JD_UNION_ORDER_ROW_METHOD,
      bizParams: {
        orderReq: {
          pageIndex: input.pageIndex ?? 1,
          pageSize: input.pageSize ?? 20,
          // type=1：下单时间维度（与官方文档一致）
          type: 1,
          startTime: formatJdTimestamp(input.startTime),
          endTime: formatJdTimestamp(input.endTime),
        },
      },
      timestamp: this.now(),
    });
    const raw = await this.transport.postForm(request.url, request.params);
    const node = parseJdResponse(raw, JD_UNION_ORDER_ROW_METHOD);
    const result = parseJdQueryResult(node, JD_UNION_ORDER_ROW_METHOD);
    const list = Array.isArray(result.data) ? (result.data as Record<string, unknown>[]) : [];
    const total = toNumber(result.totalCount);
    return { rows: list.map(mapJdOrderRow), total };
  }
}
