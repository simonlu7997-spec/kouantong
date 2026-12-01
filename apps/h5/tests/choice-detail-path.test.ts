import { describe, expect, it } from 'vitest';
import { detailPathForChoice } from '../src/lib/choice-detail-path.ts';

describe('detailPathForChoice', () => {
  it('宾馆候选进酒店详情页', () => {
    expect(detailPathForChoice({ kind: 'hotel', merchantId: 'm-1' })).toBe('/hotels/m-1');
  });

  it('商户候选进商家详情页', () => {
    expect(detailPathForChoice({ kind: 'merchant', merchantId: 'm-2' })).toBe('/merchants/m-2');
  });

  it('商品候选进商品详情页', () => {
    expect(detailPathForChoice({ kind: 'shopping_quote', productId: 'p-9' })).toBe('/products/p-9');
  });

  it('缺 id 时返回 null，交给调用方回退', () => {
    expect(detailPathForChoice({ kind: 'hotel', merchantId: null })).toBeNull();
    expect(detailPathForChoice({ kind: 'merchant' })).toBeNull();
    expect(detailPathForChoice({ kind: 'shopping_quote', productId: '' })).toBeNull();
  });

  it('代搜报价没有商品 id 时不跳详情', () => {
    expect(detailPathForChoice({ kind: 'shopping_quote' })).toBeNull();
  });
});
