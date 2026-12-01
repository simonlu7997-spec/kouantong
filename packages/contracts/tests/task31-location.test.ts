/**
 * Task 31 —— H5 地图位置契约（ARCH_SPEC §7.3「地图位置响应契约」）。
 * 只校验契约层：nullable location、有效坐标口径、非商家候选恒为 null。
 */
import { describe, expect, it } from 'vitest';
import { publicApi } from '../src/index.ts';

const UUID_MERCHANT = '44444444-4444-4444-8444-444444444444';
const UUID_ROOM = '55555555-5555-4555-8555-555555555555';

function hotelChoice(extra: Record<string, unknown> = {}) {
  return {
    merchantId: UUID_MERCHANT,
    merchantName: '口岸示范宾馆',
    roomTypeId: UUID_ROOM,
    roomTypeName: '标准双床房',
    nightlyPriceFen: 22800,
    roomAmountFen: 22800,
    depositFen: 10000,
    availableRooms: 3,
    capacity: 2,
    bedType: 'twin',
    distanceMeters: null,
    supportsKazakh: true,
    supportsRussian: true,
    parkingTags: ['free'],
    ...extra,
  };
}

describe('Task 31 地图位置契约（§7.3）', () => {
  it('hotel choice 缺省 location 为 null，且可承载有效 GCJ-02 坐标', () => {
    expect(publicApi.hotelChoiceSchema.parse(hotelChoice()).location).toBeNull();
    const parsed = publicApi.hotelChoiceSchema.parse(
      hotelChoice({ location: { latitude: 44.2031, longitude: 80.4201, addressText: '霍尔果斯市友谊路 1 号' } }),
    );
    expect(parsed.location).toEqual({ latitude: 44.2031, longitude: 80.4201, addressText: '霍尔果斯市友谊路 1 号' });
  });

  it('conversation choice 缺省 location / merchantId 为 null', () => {
    const parsed = publicApi.choiceSchema.parse({
      choiceId: 'choice-1',
      kind: 'shopping_quote',
      title: '商品报价',
      subtitle: null,
      priceFen: 1200,
      reason: 'normal',
    });
    expect(parsed.location).toBeNull();
    expect(parsed.merchantId).toBeNull();
  });

  it('conversation merchant choice 可承载位置与 merchantId（导航线索需要）', () => {
    const parsed = publicApi.choiceSchema.parse({
      choiceId: 'choice-2',
      kind: 'merchant',
      title: '口岸餐厅',
      subtitle: null,
      priceFen: null,
      reason: 'normal',
      location: { latitude: 44.2, longitude: 80.42, addressText: null },
      merchantId: UUID_MERCHANT,
    });
    expect(parsed.location).toEqual({ latitude: 44.2, longitude: 80.42, addressText: null });
    expect(parsed.merchantId).toBe(UUID_MERCHANT);
  });

  it('merchantLocationSchema 拒绝越界坐标', () => {
    expect(() =>
      publicApi.merchantLocationSchema.parse({ latitude: 91, longitude: 80, addressText: null }),
    ).toThrow();
    expect(() =>
      publicApi.merchantLocationSchema.parse({ latitude: 44, longitude: 181, addressText: null }),
    ).toThrow();
  });

  it('resolveMerchantLocation 只接受成对有效坐标（非 (0,0) 占位）', () => {
    expect(publicApi.resolveMerchantLocation({ latitude: 44.2, longitude: 80.42 })).toEqual({
      latitude: 44.2,
      longitude: 80.42,
      addressText: null,
    });
    expect(publicApi.resolveMerchantLocation({ latitude: null, longitude: 80.42 })).toBeNull();
    expect(publicApi.resolveMerchantLocation({ latitude: 44.2, longitude: null })).toBeNull();
    expect(publicApi.resolveMerchantLocation({ latitude: 0, longitude: 0 })).toBeNull();
    expect(publicApi.resolveMerchantLocation({ latitude: 95, longitude: 80 })).toBeNull();
    expect(publicApi.resolveMerchantLocation({ latitude: 44.2, longitude: 80.42, addressText: '   ' })).toEqual({
      latitude: 44.2,
      longitude: 80.42,
      addressText: null,
    });
  });
});
