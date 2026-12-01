/**
 * @ktt/admin / lib / base-path —— 后台部署子路径的唯一来源。
 *
 * 云端把后台挂在 /admin/ 下（Cloudflare Tunnel 直连 nginx，/admin/ → 静态目录），
 * 本地开发则挂在根路径。两者必须同时满足：
 *  - 资源路径：Vite 的 base（构建期由 VITE_ADMIN_BASE 注入）
 *  - 路由前缀：BrowserRouter 的 basename
 *  - 站内绝对跳转：window.open 等无法自动继承 basename 的地方
 *
 * 以前这三处靠手工补丁，容易漂移（顶栏「司机入口」曾跳到 H5 根路径）。
 */
const rawBase = import.meta.env.BASE_URL ?? '/';

/** 去掉末尾斜杠：'/' -> ''，'/admin/' -> '/admin'。 */
export const ADMIN_BASE = rawBase.replace(/\/$/, '');

/** React Router 的 basename：空串时回退 '/'。 */
export const ADMIN_BASENAME = ADMIN_BASE === '' ? '/' : ADMIN_BASE;

/** 拼接站内绝对路径：joinAdminPath('/driver/login') -> '/admin/driver/login'。 */
export function joinAdminPath(path: string): string {
  const normalized = path.startsWith('/') ? path : '/' + path;
  return ADMIN_BASE + normalized;
}
