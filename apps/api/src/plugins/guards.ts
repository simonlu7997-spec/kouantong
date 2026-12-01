/**
 * @ktt/api / plugins/guards —— 传输层鉴权守卫（ARCH_SPEC §7.4 / §10.7）
 * 权限判定复用 @ktt/domain-identity 的 RBAC 矩阵；服务端强制 merchant scope，前端隐藏不作为边界。
 */
import type { FastifyRequest } from 'fastify';
import { KttError, IDEMPOTENCY_HEADER } from '@ktt/contracts';
import { hasPermission, type ActorContext, type Permission } from '@ktt/domain-identity';
import { requireStaff } from './auth.ts';

export function requireStaffActor(request: FastifyRequest): ActorContext {
  return requireStaff(request);
}

export function requirePermission(request: FastifyRequest, permission: Permission): ActorContext {
  const actor = requireStaff(request);
  if (!hasPermission(actor, permission)) {
    throw new KttError('KTT_1002', '权限不足或资源不属于当前商家', { permission, role: actor.role });
  }
  return actor;
}

/** 商家后台路由：必须有绑定商家，且角色具备对应权限。 */
export function requireMerchantScope(
  request: FastifyRequest,
  permission: Permission,
): { actor: ActorContext; merchantId: string } {
  const actor = requirePermission(request, permission);
  if (actor.merchantId === null) {
    throw new KttError('KTT_1002', '当前账号未绑定商家', { role: actor.role });
  }
  return { actor, merchantId: actor.merchantId };
}

export function idempotencyKeyOf(request: FastifyRequest): string | undefined {
  const raw = request.headers[IDEMPOTENCY_HEADER.toLowerCase()];
  return Array.isArray(raw) ? raw[0] : raw;
}

export function cursorOf(request: FastifyRequest): string | null {
  const raw = (request.query as { cursor?: unknown } | undefined)?.cursor;
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}
