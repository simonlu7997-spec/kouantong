/**
 * C1：商家菜单/服务分类 —— API 集成测试。
 *
 * 覆盖：
 *   1) 创建 / 列表 / 改名 / 排序（同一商家内名称不区分大小写唯一）
 *   2) 归档为软删除：默认列表不含归档项；includeArchived=true 可见；重复归档幂等
 *   3) 服务项引用分类：写入/读回；引用不存在的分类 → 404（跨商家探测同理）
 *   4) RBAC 由 requireMerchantScope 兜底（未绑定商家 → 403），已由既有用例覆盖，此处不重复
 *
 * 直连真实数据库；数据自建自清。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRepositories } from '@ktt/db';
import { hashPassword, verifyPassword } from '@ktt/domain-identity';
import { buildServer } from '../src/bootstrap/server.ts';
import { createRuntime } from '../src/index.ts';
import { testEnv } from './test-env.ts';

const env = testEnv();
const runtime = createRuntime(env);
const repositories = createRepositories(runtime.context.db);

const STAFF = { username: 'hotel-demo-admin', password: 'DevStaff!2026' } as const;

let app: Awaited<ReturnType<typeof buildServer>>;
let token = '';
const categoryIds: string[] = [];
const offeringIds: string[] = [];

function auth(): Record<string, string> {
  return { authorization: 'Bearer ' + token };
}

async function ensureStaff(): Promise<void> {
  const existing = await repositories.staffUsers.findByUsername(STAFF.username);
  if (!existing) throw new Error('缺少 hotel-demo-admin，请先 pnpm db:seed');
  if (!verifyPassword(STAFF.password, existing.passwordHash)) {
    await repositories.staffUsers.updatePasswordHash(existing.id, hashPassword(STAFF.password), new Date());
  }
}

async function createCategory(nameZh: string, key: string) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/merchant/menu-categories',
    headers: { ...auth(), 'idempotency-key': key },
    payload: { nameZh },
  });
}

beforeAll(async () => {
  await ensureStaff();
  app = await buildServer({ env, context: runtime.context, identity: runtime.identity });
  await app.ready();
  const login = await app.inject({ method: 'POST', url: '/api/v1/staff/auth/login', payload: STAFF });
  expect(login.statusCode).toBe(200);
  token = login.json().data.accessToken as string;
});

afterAll(async () => {
  try {
    if (offeringIds.length > 0) {
      await runtime.context.pool.query('DELETE FROM merchant_offering_translations WHERE offering_id = ANY($1::uuid[])', [offeringIds]);
      await runtime.context.pool.query('DELETE FROM merchant_offerings WHERE id = ANY($1::uuid[])', [offeringIds]);
    }
    if (categoryIds.length > 0) {
      await runtime.context.pool.query('DELETE FROM merchant_menu_categories WHERE id = ANY($1::uuid[])', [categoryIds]);
    }
  } finally {
    await app?.close();
  }
});

describe('C1：菜单/服务分类', () => {
  it('创建分类并出现在列表中；同名（忽略大小写/空白）被拒', async () => {
    const name = '主食-' + Date.now().toString(36);
    const created = await createCategory(name, 'test-menu-category-' + Date.now() + '-a');
    expect(created.statusCode).toBe(200);
    const categoryId = created.json().data.category.categoryId as string;
    categoryIds.push(categoryId);

    const list = await app.inject({ method: 'GET', url: '/api/v1/merchant/menu-categories', headers: auth() });
    expect(list.statusCode).toBe(200);
    const items = list.json().data.items as Array<{ categoryId: string; nameZh: string }>;
    expect(items.some((item) => item.categoryId === categoryId)).toBe(true);

    const dup = await createCategory('  ' + name.toUpperCase() + '  ', 'test-menu-category-dup-' + Date.now());
    expect(dup.statusCode).toBe(400);
  });

  it('改名与排序生效', async () => {
    const name = '饮品-' + Date.now().toString(36);
    const created = await createCategory(name, 'test-menu-category-rename-' + Date.now());
    const categoryId = created.json().data.category.categoryId as string;
    categoryIds.push(categoryId);

    const renamed = await app.inject({
      method: 'PATCH',
      url: '/api/v1/merchant/menu-categories/' + categoryId,
      headers: auth(),
      payload: { nameZh: name + '-改', sortOrder: 5 },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().data.category.nameZh).toBe(name + '-改');
    expect(renamed.json().data.category.sortOrder).toBe(5);
  });

  it('归档为软删除：默认列表不可见，includeArchived 可见，重复归档幂等', async () => {
    const name = '临时-' + Date.now().toString(36);
    const created = await createCategory(name, 'test-menu-category-archive-' + Date.now());
    const categoryId = created.json().data.category.categoryId as string;
    categoryIds.push(categoryId);

    const first = await app.inject({ method: 'DELETE', url: '/api/v1/merchant/menu-categories/' + categoryId, headers: auth() });
    expect(first.statusCode).toBe(200);
    expect(first.json().data.category.status).toBe('archived');

    const second = await app.inject({ method: 'DELETE', url: '/api/v1/merchant/menu-categories/' + categoryId, headers: auth() });
    expect(second.statusCode).toBe(200);
    expect(second.json().data.category.status).toBe('archived');

    const list = await app.inject({ method: 'GET', url: '/api/v1/merchant/menu-categories', headers: auth() });
    expect((list.json().data.items as Array<{ categoryId: string }>).some((item) => item.categoryId === categoryId)).toBe(false);

    const withArchived = await app.inject({
      method: 'GET',
      url: '/api/v1/merchant/menu-categories?includeArchived=true',
      headers: auth(),
    });
    expect((withArchived.json().data.items as Array<{ categoryId: string }>).some((item) => item.categoryId === categoryId)).toBe(true);
  });

  it('服务项可引用分类并读回；引用不存在的分类返回 404', async () => {
    const name = '烤肉-' + Date.now().toString(36);
    const created = await createCategory(name, 'test-menu-category-offering-' + Date.now());
    const categoryId = created.json().data.category.categoryId as string;
    categoryIds.push(categoryId);

    const offering = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/offerings',
      headers: { ...auth(), 'idempotency-key': 'test-offering-with-category-' + Date.now() },
      payload: {
        type: 'menu_item',
        nameZh: '烤串',
        menuCategoryId: categoryId,
        attributes: {},
        translations: [{ locale: 'zh-CN', name: '烤串' }],
        status: 'active',
      },
    });
    expect(offering.statusCode).toBe(200);
    expect(offering.json().data.offering.menuCategoryId).toBe(categoryId);
    offeringIds.push(offering.json().data.offering.offeringId as string);

    const missing = await app.inject({
      method: 'POST',
      url: '/api/v1/merchant/offerings',
      headers: { ...auth(), 'idempotency-key': 'test-offering-missing-category-' + Date.now() },
      payload: {
        type: 'menu_item',
        nameZh: '幽灵菜品',
        menuCategoryId: '00000000-0000-4000-8000-000000000000',
        attributes: {},
        translations: [{ locale: 'zh-CN', name: '幽灵菜品' }],
        status: 'active',
      },
    });
    expect(missing.statusCode).toBe(404);
  });
});
