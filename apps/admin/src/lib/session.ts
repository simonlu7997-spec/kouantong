/**
 * 管理端会话存储（ARCH_SPEC §7.1 / §7.4：管理端 Bearer Access Token）。
 *
 * 安全口径（审查 P3-2）：access token 只驻内存，**绝不写入 Web Storage**，避免同源 XSS 直接读取。
 * 页面刷新后内存清空，由 HttpOnly + Secure + SameSite=Lax 的 Refresh Cookie 在启动流程静默换取
 * 新的 access token（见 app/session.tsx 与 lib/api.ts 的单飞刷新）。
 * Web Storage 仅持久化「非凭据」用户档案（员工 id / 用户名 / 显示名 / 角色 / 商家作用域），
 * 它本身不能访问任何受保护资源（服务端仍强制校验 Bearer Token 与 RBAC）。
 */
export type StaffRole = 'merchant_staff' | 'merchant_admin' | 'operator' | 'super_admin';

export interface SessionUser {
  staffUserId: string;
  username: string;
  displayName: string;
  role: StaffRole;
  merchantId: string | null;
}

export interface Session {
  accessToken: string;
  expiresIn: number;
  user: SessionUser;
  savedAt: number;
}

/** 仅持久化非凭据用户档案；键名不再承载任何令牌。 */
const PROFILE_KEY = 'ktt_admin_profile';
/** 早期版本曾把整段 session（含 access token）写入该键；升级后必须主动抹除。 */
const LEGACY_SESSION_KEY = 'ktt_admin_session';

let memory: Session | null = null;

function storage(): Storage | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

/** 抹除历史遗留的含令牌会话（一次性迁移卫生，幂等）。 */
function purgeLegacySessionKey(store: Storage | null): void {
  if (!store) return;
  try {
    store.removeItem(LEGACY_SESSION_KEY);
  } catch {
    /* ignore */
  }
}

/** 读取持久化的非凭据用户档案；无则返回 null。 */
export function loadPersistedUser(): SessionUser | null {
  const store = storage();
  if (!store) return null;
  purgeLegacySessionKey(store);
  try {
    const raw = store.getItem(PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SessionUser;
    if (!parsed || typeof parsed.staffUserId !== 'string' || typeof parsed.role !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 会话只存在于内存：刷新页面后返回 null（需靠静默刷新恢复）。 */
export function loadSession(): Session | null {
  return memory;
}

export function saveSession(session: Session): void {
  memory = session;
  const store = storage();
  purgeLegacySessionKey(store);
  if (!store) return;
  try {
    store.setItem(PROFILE_KEY, JSON.stringify(session.user));
  } catch {
    /* 忽略配额/隐私模式错误：内存会话仍可用 */
  }
}

export function clearSession(): void {
  memory = null;
  const store = storage();
  if (!store) return;
  try {
    store.removeItem(PROFILE_KEY);
  } catch {
    /* ignore */
  }
  purgeLegacySessionKey(store);
}

export function getAccessToken(): string | null {
  return memory?.accessToken ?? null;
}

/**
 * 刷新成功后原地更新访问令牌（保留用户与角色；刷新令牌由服务端 HttpOnly Cookie 管理）。
 * 页面刷新后内存为空，此时用持久化档案重建会话，实现「刷新页面不要求重新登录」的静默恢复。
 */
export function updateAccessToken(accessToken: string, expiresIn: number): void {
  const user = memory?.user ?? loadPersistedUser();
  if (!user) return;
  memory = { accessToken, expiresIn, user, savedAt: Date.now() };
}
