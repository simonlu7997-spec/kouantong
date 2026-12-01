/**
 * tests / 管理端会话存储 —— 审查 P3-2：access token 仅内存持有，不得落在 localStorage。
 * 覆盖：写会话不落 token、刷新后内存清空但档案留存、静默刷新重建、登出清理、旧键迁移。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installStorage, uninstallStorage } from './storage-helper.ts';
import { clearSession, getAccessToken, loadPersistedUser, loadSession, saveSession } from '../src/lib/session.ts';
import type { SessionUser } from '../src/lib/session.ts';

const USER: SessionUser = {
  staffUserId: '11111111-1111-4111-8111-111111111111',
  username: 'admin',
  displayName: 'admin',
  role: 'super_admin',
  merchantId: null,
};

function session(accessToken: string) {
  return { accessToken, expiresIn: 900, user: USER, savedAt: Date.now() };
}

describe('管理端会话存储（P3-2）', () => {
  beforeEach(() => {
    installStorage();
    clearSession();
  });
  afterEach(() => {
    clearSession();
    uninstallStorage();
  });

  it('保存会话后 access token 只在内存，localStorage 不含任何 token', () => {
    const store = installStorage();
    saveSession(session('super-secret-token'));

    expect(getAccessToken()).toBe('super-secret-token');
    expect(loadSession()?.user.username).toBe('admin');
    expect(JSON.stringify(store.dump())).not.toContain('super-secret-token');
    // 早期含令牌的旧键必须不存在。
    expect(store.getItem('ktt_admin_session')).toBeNull();
    // 仅持久化非凭据档案。
    expect(JSON.parse(store.getItem('ktt_admin_profile') as string).username).toBe('admin');
  });

  it('登出清空内存与持久化档案，并抹除历史遗留键', () => {
    const store = installStorage();
    store.setItem('ktt_admin_session', JSON.stringify(session('legacy-token')));
    saveSession(session('token-1'));
    clearSession();

    expect(getAccessToken()).toBeNull();
    expect(loadPersistedUser()).toBeNull();
    expect(store.getItem('ktt_admin_session')).toBeNull();
    expect(store.getItem('ktt_admin_profile')).toBeNull();
  });

  it('页面刷新（模块重新加载）后：内存为空、档案留存，静默刷新可重建会话', async () => {
    const store = installStorage();
    const first = await import('../src/lib/session.ts');
    first.saveSession(session('before-reload-token'));
    expect(first.getAccessToken()).toBe('before-reload-token');

    // 模拟整页刷新：模块状态重置。
    vi.resetModules();
    const second = await import('../src/lib/session.ts');
    expect(second.loadSession()).toBeNull();
    expect(second.getAccessToken()).toBeNull();
    expect(second.loadPersistedUser()?.username).toBe('admin');

    // 静默刷新成功：用持久化档案 + 新令牌重建内存会话。
    second.updateAccessToken('after-refresh-token', 900);
    expect(second.getAccessToken()).toBe('after-refresh-token');
    expect(second.loadSession()?.user.role).toBe('super_admin');
    // 新令牌同样不落盘。
    expect(JSON.stringify(store.dump())).not.toContain('after-refresh-token');
  });

  it('无持久化档案时刷新无法凭空重建会话（不得伪造登录态）', async () => {
    vi.resetModules();
    const mod = await import('../src/lib/session.ts');
    mod.updateAccessToken('orphan-token', 900);
    expect(mod.getAccessToken()).toBeNull();
    expect(mod.loadSession()).toBeNull();
  });
});
