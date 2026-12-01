import { useState } from 'react';
import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { useNavigate } from 'react-router-dom';
import { apiFetch } from '../lib/api.ts';
import { useSession } from '../app/session.tsx';
import { defaultPathForRole } from '../lib/rbac.ts';
import type { Session } from '../lib/session.ts';

interface LoginData {
  accessToken: string;
  expiresIn: number;
  user: Session['user'];
}

export function LoginPage() {
  const { signIn } = useSession();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onFinish = async (values: { username: string; password: string; totpCode?: string }) => {
    setSubmitting(true);
    setError(null);
    try {
      const data = await apiFetch<LoginData>('/staff/auth/login', {
        method: 'POST',
        body: {
          username: values.username,
          password: values.password,
          ...(values.totpCode ? { totpCode: values.totpCode } : {}),
        },
      });
      signIn({
        accessToken: data.accessToken,
        expiresIn: data.expiresIn,
        user: data.user,
        savedAt: Date.now(),
      });
      navigate(defaultPathForRole(data.user.role), { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '登录失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ktt-admin-login" data-testid="login-page">
      <Card style={{ width: 380 }}>
        <Typography.Title level={3} style={{ marginTop: 0 }}>
          口岸通 · 后台登录
        </Typography.Title>
        {error ? <Alert data-testid="login-error" type="error" message={error} style={{ marginBottom: 16 }} /> : null}
        <Form layout="vertical" onFinish={onFinish} initialValues={{ username: '', password: '' }}>
          <Form.Item label="用户名" name="username" rules={[{ required: true, message: '请输入用户名' }]}>
            <Input data-testid="login-username" autoComplete="username" placeholder="admin / operator / hotel-demo-admin" />
          </Form.Item>
          <Form.Item label="密码" name="password" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password data-testid="login-password" autoComplete="current-password" />
          </Form.Item>
          <Form.Item
            label="TOTP 动态码（可选）"
            name="totpCode"
            rules={[{ pattern: /^\d{6}$/, message: '6 位数字' }]}
          >
            <Input data-testid="login-totp" inputMode="numeric" maxLength={6} placeholder="仅已启用二次验证的账号需填" />
          </Form.Item>
          <Button data-testid="login-submit" type="primary" htmlType="submit" block loading={submitting}>
            登录
          </Button>
        </Form>
        <div style={{ marginTop: 14, textAlign: 'center' }}>
          <Typography.Link data-testid="driver-entry-link" onClick={() => navigate('/driver/login')}>
            司机入口 →
          </Typography.Link>
        </div>
      </Card>
    </div>
  );
}
