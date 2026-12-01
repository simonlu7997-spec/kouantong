import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { clearSession, loadPersistedUser, loadSession, saveSession } from '../lib/session.ts';
import { refreshAccessToken } from '../lib/api.ts';
import type { Session, SessionUser } from '../lib/session.ts';

interface SessionContextValue {
  session: Session | null;
  user: SessionUser | null;
  /** 启动静默刷新进行中：尚不能判定是否已登录，守卫应等待而非跳到登录页。 */
  restoring: boolean;
  signIn: (session: Session) => void;
  signOut: () => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(() => loadSession());
  // 页面刷新后内存会话为空：若历史持久化了非凭据档案，则凭 HttpOnly Refresh Cookie 静默换取
  // 新的 access token（审查 P3-2），据此恢复登录态，避免刷新页面被要求重新登录。
  const [restoring, setRestoring] = useState<boolean>(() => loadSession() === null && loadPersistedUser() !== null);

  useEffect(() => {
    if (!restoring) return;
    let cancelled = false;
    void (async () => {
      const refreshed = await refreshAccessToken();
      if (cancelled) return;
      if (refreshed) {
        setSession(loadSession());
      } else {
        // 刷新 Cookie 缺失/过期：清理档案，交由守卫跳转登录页。
        clearSession();
        setSession(null);
      }
      setRestoring(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [restoring]);

  const signIn = useCallback((next: Session) => {
    saveSession(next);
    setSession(next);
  }, []);
  const signOut = useCallback(() => {
    clearSession();
    setSession(null);
  }, []);
  const value = useMemo<SessionContextValue>(
    () => ({ session, user: session?.user ?? null, restoring, signIn, signOut }),
    [session, restoring, signIn, signOut],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (!context) throw new Error('useSession 必须在 SessionProvider 内使用');
  return context;
}
