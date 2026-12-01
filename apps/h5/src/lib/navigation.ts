/**
 * @ktt/h5 / lib / navigation —— 高德官方通用导航 URI 与 best-effort 导航线索（§7.3 / Task 31）。
 *
 * 规则：
 *  - URI：https://uri.amap.com/navigation?to={lng},{lat},{encodedName}&coordinate=gaode&callnative=1
 *    （coordinate=gaode 表明坐标按 GCJ-02 解释；不强制车辆类型）。
 *  - 点击导航时先通过既有 POST /leads 尽力记录 leadType=navigation、sourceChannel=h5，
 *    但绝不等待该请求完成再打开导航；线索记录失败/抛错不得阻断跳转。
 *  - 无有效坐标不提供导航入口（由 collectMapItems 过滤保证）。
 */
import { apiFetch, newClientMessageId } from './api.ts';
import type { MapResultItem } from './map-results.ts';

export const AMAP_NAVIGATION_BASE = 'https://uri.amap.com/navigation';

export function buildAmapNavigationUri(input: { longitude: number; latitude: number; name: string }): string {
  const to = input.longitude + ',' + input.latitude + ',' + encodeURIComponent(input.name);
  return AMAP_NAVIGATION_BASE + '?to=' + to + '&coordinate=gaode&callnative=1';
}

export interface NavigationLeadPayload {
  merchantId: string;
  leadType: 'navigation';
  sourceChannel: 'h5';
  conversationId?: string;
  metadata: Record<string, unknown>;
}

export function buildNavigationLeadPayload(input: {
  merchantId: string;
  name: string;
  longitude: number;
  latitude: number;
  conversationId?: string | null;
}): NavigationLeadPayload {
  return {
    merchantId: input.merchantId,
    leadType: 'navigation',
    sourceChannel: 'h5',
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    // P1-3：不再把精确坐标交给服务端落库；导航链接由服务端用商家坐标生成 geo:。
    metadata: {
      provider: 'amap',
      destinationName: input.name,
    },
  };
}

export interface NavigationDeps {
  open: (uri: string) => void;
  recordLead: (payload: NavigationLeadPayload) => Promise<unknown> | void;
}

/**
 * 打开导航：先**同步触发**（不 await）线索写入，再立即跳转。
 * 线索成功/失败/抛错都不影响跳转（best-effort）。
 */
export function openAmapNavigation(
  input: { merchantId: string; name: string; longitude: number; latitude: number; conversationId?: string | null },
  deps: NavigationDeps,
): string {
  const uri = buildAmapNavigationUri(input);
  try {
    void Promise.resolve(deps.recordLead(buildNavigationLeadPayload(input))).catch(() => undefined);
  } catch {
    /* 线索记录失败不得阻断导航 */
  }
  deps.open(uri);
  return uri;
}

/** 页面默认依赖：真实 POST /leads（keepalive，best-effort）+ 高德 URI 跳转。 */
export function openNavigationForItem(item: MapResultItem, conversationId?: string | null): string {
  return openAmapNavigation(
    {
      merchantId: item.merchantId,
      name: item.name,
      longitude: item.longitude,
      latitude: item.latitude,
      ...(conversationId ? { conversationId } : {}),
    },
    {
      open: (uri) => {
        if (typeof window !== 'undefined') window.location.href = uri;
      },
      recordLead: (payload) =>
        apiFetch('/leads', {
          method: 'POST',
          headers: { 'Idempotency-Key': newClientMessageId() },
          body: payload,
          keepalive: true,
        }),
    },
  );
}
