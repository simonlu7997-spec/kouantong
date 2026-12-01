/**
 * @ktt/admin / lib / driver-session —— 司机端会话存储。
 *
 * 安全口径与员工会话一致（审查 P3-2）：Bearer Access Token **只驻内存**，绝不写入 Web Storage，
 * 避免同源 XSS 直接读取。刷新页面后内存清空，司机需重新登录（司机无刷新 Cookie，不做静默续期）。
 *
 * 司机是**独立主体**（服务端 Bearer role='driver'），不属于员工 RBAC，故与 lib/session.ts 分离。
 */
export interface DriverSession {
  vehicleId: string;
  accessToken: string;
  expiresAt: string;
  savedAt: number;
}

let memory: DriverSession | null = null;

export function loadDriverSession(): DriverSession | null {
  return memory;
}

export function saveDriverSession(session: DriverSession): void {
  memory = session;
}

export function clearDriverSession(): void {
  memory = null;
}

export function getDriverToken(): string | null {
  return memory?.accessToken ?? null;
}

/** 令牌是否已过期（本地时钟粗判，服务端 401 仍是最终裁决）。 */
export function isDriverSessionExpired(session: DriverSession, now = Date.now()): boolean {
  const expiresAt = Date.parse(session.expiresAt);
  if (Number.isNaN(expiresAt)) return false;
  return expiresAt <= now;
}
