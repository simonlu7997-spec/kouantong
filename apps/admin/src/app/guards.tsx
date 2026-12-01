import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Result, Spin, Typography } from 'antd';
import { useSession } from './session.tsx';
import { hasPermission } from '../lib/rbac.ts';
import type { Permission } from '../lib/rbac.ts';

/** 启动静默刷新期间的占位：可访问（role=status + aria-live），避免闪跳登录页。 */
export function SessionRestoring() {
  return (
    <div className="ktt-admin-page" data-testid="session-restoring" role="status" aria-live="polite">
      <Spin />
      <Typography.Text type="secondary" style={{ marginLeft: 12 }}>
        正在恢复登录状态…
      </Typography.Text>
    </div>
  );
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, restoring } = useSession();
  const location = useLocation();
  if (restoring) return <SessionRestoring />;
  if (!user) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return <>{children}</>;
}

/**
 * 页面级权限守卫：前端隐藏不作为安全边界（服务端 requirePermission 仍会拒绝），
 * 这里用于阻止越权角色的直达路由并给出明确反馈。
 */
export function RequirePermission({ permission, children }: { permission: Permission; children: ReactNode }) {
  const { user, restoring } = useSession();
  if (restoring) return <SessionRestoring />;
  if (!user || !hasPermission(user.role, permission)) {
    return (
      <div data-testid="admin-forbidden" className="ktt-admin-page">
        <Result
          status="403"
          title="权限不足"
          subTitle="当前角色无权访问该功能；服务端 RBAC 同样会拒绝越权请求。"
        />
      </div>
    );
  }
  return <>{children}</>;
}
