/**
 * Task 31 —— H5 结果地图与高德导航（ARCH_SPEC §7.3 / §10.6 / §10.9）。
 * 覆盖：Key 缺失、SDK 加载失败/超时、缺坐标、marker↔列表去重、导航 URI 与
 * best-effort 线索不阻断导航、三语降级文案存在。测试全部使用 mock SDK，不访问真实高德网络。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { translate } from '@ktt/i18n';
import {
  AMAP_SDK_URL,
  buildAmapSdkUrl,
  loadAmapSdk,
  readAmapConfig,
  resetAmapLoaderForTests,
} from '../src/lib/amap.ts';
import {
  collectMapItems,
  dedupeByMerchant,
  isValidMapLocation,
  mapDegradationKey,
  resolveSelectedMerchantId,
} from '../src/lib/map-results.ts';
import { AMAP_NAVIGATION_BASE, buildAmapNavigationUri, buildNavigationLeadPayload, openAmapNavigation } from '../src/lib/navigation.ts';

const UUID_MERCHANT = '44444444-4444-4444-8444-444444444444';

beforeEach(() => {
  resetAmapLoaderForTests();
});

describe('高德 SDK 按需加载（§2.5 / §3）', () => {
  it('空 Key/安全码一律视为未配置', () => {
    expect(readAmapConfig({})).toEqual({ key: undefined, securityJsCode: undefined });
    expect(readAmapConfig({ VITE_AMAP_JS_KEY: '   ', VITE_AMAP_SECURITY_JS_CODE: '' })).toEqual({
      key: undefined,
      securityJsCode: undefined,
    });
    expect(readAmapConfig({ VITE_AMAP_JS_KEY: ' k ', VITE_AMAP_SECURITY_JS_CODE: ' s ' })).toEqual({
      key: 'k',
      securityJsCode: 's',
    });
  });

  it('使用官方 JS API 2.0 地址，key 经编码', () => {
    expect(AMAP_SDK_URL).toBe('https://webapi.amap.com/maps?v=2.0');
    expect(buildAmapSdkUrl('a b')).toBe(AMAP_SDK_URL + '&key=a%20b');
  });

  it('缺 Key 时不注入脚本、返回 missing_key（可见降级）', async () => {
    let injected = 0;
    const status = await loadAmapSdk({ key: undefined, injectScript: () => (injected += 1) });
    expect(status).toBe('missing_key');
    expect(injected).toBe(0);
    expect(mapDegradationKey(status)).toBe('map.unavailable');
  });

  it('SDK 就绪时返回 ready', async () => {
    const status = await loadAmapSdk({ key: 'demo-key', readSdk: () => true, injectScript: () => undefined });
    expect(status).toBe('ready');
    expect(mapDegradationKey(status)).toBeNull();
  });

  it('加载超时返回 timeout（不无限重试）', async () => {
    let clock = 0;
    const status = await loadAmapSdk({
      key: 'demo-key',
      timeoutMs: 100,
      injectScript: () => undefined,
      readSdk: () => false,
      now: () => clock,
      wait: async (ms) => {
        clock += ms;
      },
    });
    expect(status).toBe('timeout');
    expect(mapDegradationKey(status)).toBe('map.unavailable');
  });

  it('注入抛错时返回 error', async () => {
    const status = await loadAmapSdk({
      key: 'demo-key',
      injectScript: () => {
        throw new Error('blocked');
      },
      readSdk: () => false,
    });
    expect(status).toBe('error');
  });
});

describe('结果收集与 marker 联动（§7.3 / §10.6）', () => {
  it('只接受 hotel / merchant 且坐标有效的结果（排除购物候选与无效坐标）', () => {
    const items = collectMapItems([
      { id: 'r1', kind: 'hotel', name: '宾馆', merchantId: UUID_MERCHANT, location: { latitude: 44.2, longitude: 80.42, addressText: '路 1' } },
      { id: 'r2', kind: 'hotel', name: '无位置宾馆', merchantId: 'b', location: null },
      { id: 'r3', kind: 'shopping_quote', name: '商品', merchantId: 'c', location: { latitude: 44.2, longitude: 80.42, addressText: null } },
      { id: 'r4', kind: 'merchant', name: '餐厅', merchantId: 'd', location: { latitude: 200, longitude: 80, addressText: null } },
      { id: 'r5', kind: 'merchant', name: '休闲', merchantId: 'e', location: { latitude: 0, longitude: 0, addressText: null } },
    ]);
    expect(items.map((item) => item.id)).toEqual(['r1']);
    expect(items[0]?.merchantId).toBe(UUID_MERCHANT);
  });

  it('同一酒店多个房型只保留一个商家 marker', () => {
    const deduped = dedupeByMerchant([
      { id: 'room-1', merchantId: UUID_MERCHANT, name: '宾馆', latitude: 44.2, longitude: 80.42, addressText: null },
      { id: 'room-2', merchantId: UUID_MERCHANT, name: '宾馆', latitude: 44.2, longitude: 80.42, addressText: null },
      { id: 'room-3', merchantId: 'zzz', name: '另一家', latitude: 44.3, longitude: 80.5, addressText: null },
    ]);
    expect(deduped).toHaveLength(2);
    expect(deduped[0]?.id).toBe('room-1');
  });

  it('坐标有效性口径与契约一致（含 (0,0) 占位）', () => {
    expect(isValidMapLocation({ latitude: 44.2, longitude: 80.42, addressText: null })).toBe(true);
    expect(isValidMapLocation({ latitude: 0, longitude: 0, addressText: null })).toBe(false);
    expect(isValidMapLocation(null)).toBe(false);
    expect(isValidMapLocation({ latitude: 91, longitude: 80, addressText: null })).toBe(false);
  });
});

describe('高德通用导航 URI 与 best-effort 线索（§7.3）', () => {
  it('使用官方通用 URI（coordinate=gaode，不强制车辆类型）', () => {
    const name = '口岸示范宾馆';
    expect(buildAmapNavigationUri({ longitude: 80.4201, latitude: 44.2031, name })).toBe(
      AMAP_NAVIGATION_BASE +
        '?to=80.4201,44.2031,' +
        encodeURIComponent(name) +
        '&coordinate=gaode&callnative=1',
    );
  });

  it('线索负载为 leadType=navigation / sourceChannel=h5', () => {
    const payload = buildNavigationLeadPayload({
      merchantId: UUID_MERCHANT,
      name: '口岸示范宾馆',
      longitude: 80.4201,
      latitude: 44.2031,
      conversationId: null,
    });
    expect(payload.merchantId).toBe(UUID_MERCHANT);
    expect(payload.leadType).toBe('navigation');
    expect(payload.sourceChannel).toBe('h5');
    expect(payload.conversationId).toBeUndefined();
  });

  it('先同步触发线索、再立即打开导航；线索抛错不阻断导航', () => {
    const calls: string[] = [];
    const uri = openAmapNavigation(
      { merchantId: UUID_MERCHANT, name: 'A', longitude: 1, latitude: 2 },
      {
        open: (target) => calls.push('open:' + target),
        recordLead: () => {
          calls.push('lead');
          throw new Error('lead failed');
        },
      },
    );
    expect(calls[0]).toBe('lead');
    expect(calls[1]).toBe('open:' + uri);
  });

  it('线索请求 promise reject 时不 await、不阻断导航', () => {
    const calls: string[] = [];
    const uri = openAmapNavigation(
      { merchantId: UUID_MERCHANT, name: 'A', longitude: 1, latitude: 2 },
      {
        open: (target) => calls.push('open:' + target),
        recordLead: () => Promise.reject(new Error('network down')),
      },
    );
    expect(calls).toEqual(['open:' + uri]);
  });
});

describe('三语可见降级（§10.6 / §10.9）', () => {
  it('三语均提供地图降级与导航文案', () => {
    for (const locale of ['zh-CN', 'ru-RU', 'kk-KZ'] as const) {
      expect(translate(locale, 'map.unavailable')).not.toBe('map.unavailable');
      expect(translate(locale, 'map.navigate')).not.toBe('map.navigate');
      expect(translate(locale, 'map.title')).not.toBe('map.title');
      expect(translate(locale, 'map.loading')).not.toBe('map.loading');
    }
  });
});

describe('merchantId 边界与选中联动（§7.3）', () => {
  it('缺 merchantId / null / 空白时不上图，且不回退到结果项 id', () => {
    const items = collectMapItems([
      { id: 'room-1', kind: 'hotel', name: '缺商家', location: { latitude: 44.2, longitude: 80.42, addressText: null } },
      { id: 'room-2', kind: 'hotel', name: '空白商家', merchantId: '   ', location: { latitude: 44.2, longitude: 80.42, addressText: null } },
      { id: 'room-3', kind: 'hotel', name: 'null 商家', merchantId: null, location: { latitude: 44.2, longitude: 80.42, addressText: null } },
      { id: 'room-4', kind: 'merchant', name: '正常商家', merchantId: UUID_MERCHANT, location: { latitude: 44.2, longitude: 80.42, addressText: null } },
    ]);
    expect(items.map((item) => item.id)).toEqual(['room-4']);
    expect(items.map((item) => item.merchantId)).toEqual([UUID_MERCHANT]);
    expect(items.every((item) => item.merchantId !== item.id)).toBe(true);
  });

  it('同一酒店任意房型选中都解析到同一商家 marker（按 merchantId 联动）', () => {
    const items = [
      { id: 'room-1', merchantId: UUID_MERCHANT, name: '宾馆', latitude: 44.2, longitude: 80.42, addressText: null },
      { id: 'room-2', merchantId: UUID_MERCHANT, name: '宾馆', latitude: 44.2, longitude: 80.42, addressText: null },
      { id: 'room-9', merchantId: 'ffffffff-ffff-4fff-8fff-ffffffffffff', name: '另一家', latitude: 44.3, longitude: 80.5, addressText: null },
    ];
    expect(resolveSelectedMerchantId(items, 'room-2')).toBe(UUID_MERCHANT);
    expect(resolveSelectedMerchantId(items, 'room-1')).toBe(UUID_MERCHANT);
    expect(resolveSelectedMerchantId(items, UUID_MERCHANT)).toBe(UUID_MERCHANT);
    expect(resolveSelectedMerchantId(items, 'room-9')).toBe('ffffffff-ffff-4fff-8fff-ffffffffffff');
    expect(resolveSelectedMerchantId(items, null)).toBeNull();
    expect(resolveSelectedMerchantId(items, 'unknown')).toBeNull();
  });
});

describe('页面传全量候选 + 组件内 dedupe 的联动（回归缺口）', () => {
  it('全量 collectMapItems 结果先 dedupe 成 marker，再按第二个房型的 id 仍解析到同一商家', () => {
    const all = collectMapItems([
      { id: 'room-a1', kind: 'hotel', name: '边城宾馆', merchantId: UUID_MERCHANT, location: { latitude: 44.2031, longitude: 80.4201, addressText: null } },
      { id: 'room-a2', kind: 'hotel', name: '边城宾馆', merchantId: UUID_MERCHANT, location: { latitude: 44.2031, longitude: 80.4201, addressText: null } },
    ]);
    expect(all.map((item) => item.id)).toEqual(['room-a1', 'room-a2']);
    const markers = dedupeByMerchant(all);
    expect(markers).toHaveLength(1);
    // 关键：用全量列表解析第二个房型（markers 里已看不到它）也必须命中同一商家。
    expect(resolveSelectedMerchantId(all, 'room-a2')).toBe(UUID_MERCHANT);
    expect(resolveSelectedMerchantId(dedupeByMerchant(all), 'room-a2')).toBeNull();
  });
});
