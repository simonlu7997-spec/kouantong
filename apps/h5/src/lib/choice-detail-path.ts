/**
 * @ktt/h5 / lib / choice-detail-path —— 聊天候选 → 详情页路径。
 *
 * 目标是「点结果就进详情页」：宾馆进酒店详情、商户进商家详情、商品进商品详情。
 * 只有在候选带可用 id 时才跳转；数据缺失时返回 null，由调用方回退旧行为，
 * 绝不拼一个空 id 的路径把用户带到 404。
 */
import type { Choice } from './api.ts';

export type ChoiceLike = Pick<Choice, 'kind'> & {
  merchantId?: string | null;
  productId?: string | null;
};

export function detailPathForChoice(choice: ChoiceLike): string | null {
  const merchantId = choice.merchantId ?? '';
  const productId = choice.productId ?? '';
  if (choice.kind === 'hotel' && merchantId.length > 0) return '/hotels/' + merchantId;
  if (choice.kind === 'merchant' && merchantId.length > 0) return '/merchants/' + merchantId;
  // 商品候选在接口层被规范化为 shopping_quote，商品 id 单独透出。
  if (choice.kind === 'shopping_quote' && productId.length > 0) return '/products/' + productId;
  return null;
}
