/**
 * 商户类别钩子（A 项：/merchant/* 菜单与页面按类别裁剪）。
 *
 * 员工会话里只有 merchantId、没有类别，故登录后按需取一次 /merchant/profile 并缓存；
 * 取不到时返回 null —— 调用方应「不门控」（保持旧行为），避免网络抖动把菜单清空。
 */
import { useEffect, useState } from 'react';
import { apiFetch } from './api.ts';
import type { SessionUser } from './session.ts';

const cache = new Map<string, string | null>();

export function useMerchantCategory(user: SessionUser | null): string | null {
  const merchantId = user?.merchantId ?? null;
  const isMerchantRole = user?.role === 'merchant_admin' || user?.role === 'merchant_staff';
  const [category, setCategory] = useState<string | null>(() =>
    merchantId ? (cache.get(merchantId) ?? null) : null,
  );

  useEffect(() => {
    if (!isMerchantRole || !merchantId) {
      setCategory(null);
      return;
    }
    const cached = cache.get(merchantId);
    if (cached !== undefined) {
      setCategory(cached);
      return;
    }
    let cancelled = false;
    void apiFetch<{ merchant: { category: string } }>('/merchant/profile')
      .then((data) => {
        const next = data.merchant.category;
        cache.set(merchantId, next);
        if (!cancelled) setCategory(next);
      })
      .catch(() => {
        // 取不到就不做类别门控：宁可多显示一个菜单，也不要让商家看到空后台。
      });
    return () => {
      cancelled = true;
    };
  }, [isMerchantRole, merchantId]);

  return category;
}
