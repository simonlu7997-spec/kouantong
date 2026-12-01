/**
 * 测试库连接串派生：把 DATABASE_URL 的库名末段加 _test；
 * 显式 KTT_TEST_DATABASE_URL 优先。两边脚本共用，避免规则漂移。
 */
export function deriveTestDatabaseUrl(baseUrl: string, explicit?: string): string {
  if (explicit) return explicit;
  const url = new URL(baseUrl);
  const current = url.pathname.replace(/^\//, '');
  const target = current.endsWith('_test') ? current : current + '_test';
  url.pathname = '/' + target;
  return url.toString();
}
