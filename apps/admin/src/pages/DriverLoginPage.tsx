/**
 * @ktt/admin / pages / DriverLoginPage —— 司机入口登录。
 *
 * 司机是独立主体（服务端 Bearer role='driver'），与员工账号体系分离：
 * 用车辆账号 + 密码换取司机令牌，令牌只驻内存，刷新后需重新登录。
 * 边界：司机端只看到「已通过资质审核」的开放叫车单，不含派单/报价/车费。
 */
import { useState } from 'react';
import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { useNavigate } from 'react-router-dom';
import { driverFetch } from '../lib/driver-api.ts';
import { saveDriverSession } from '../lib/driver-session.ts';

interface DriverLoginData {
  vehicleId: string;
  accessToken: string;
  expiresAt: string;
}

export function DriverLoginPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onFinish = async (values: { account: string; password: string }) => {
    setSubmitting(true);
    setError(null);
    try {
      const data = await driverFetch<DriverLoginData>('/driver/auth/login', {
        method: 'POST',
        body: { account: values.account, password: values.password },
      });
      saveDriverSession({
        vehicleId: data.vehicleId,
        accessToken: data.accessToken,
        expiresAt: data.expiresAt,
        savedAt: Date.now(),
      });
      navigate('/driver/rides', { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '登录失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ktt-admin-login" data-testid="driver-login-page">
      <Card style={{ width: 380 }}>
        <Typography.Title level={3} style={{ marginTop: 0 }}>
          口岸通 · 司机入口
        </Typography.Title>
        <Typography.Paragraph type="secondary" style={{ marginTop: -8 }}>
          仅已通过资质审核的车辆可查看叫车单。
        </Typography.Paragraph>
        {error ? (
          <Alert data-testid="driver-login-error" type="error" message={error} style={{ marginBottom: 16 }} />
        ) : null}
        <Form layout="vertical" onFinish={onFinish} initialValues={{ account: '', password: '' }}>
          <Form.Item
            label="车辆账号"
            name="account"
            rules={[{ required: true, message: '请输入车辆账号' }, { min: 3, max: 64, message: '3-64 个字符' }]}
          >
            <Input data-testid="driver-account" autoComplete="username" placeholder="车牌号或运营方分配的账号" />
          </Form.Item>
          <Form.Item
            label="密码"
            name="password"
            rules={[{ required: true, message: '请输入密码' }, { min: 6, max: 128, message: '6-128 个字符' }]}
          >
            <Input.Password data-testid="driver-password" autoComplete="current-password" />
          </Form.Item>
          <Button data-testid="driver-login-submit" type="primary" htmlType="submit" block loading={submitting}>
            进入接单台
          </Button>
        </Form>
        <div style={{ marginTop: 14, textAlign: 'center' }}>
          <Typography.Link data-testid="driver-back-to-staff" onClick={() => navigate('/login')}>
            返回员工登录
          </Typography.Link>
        </div>
      </Card>
    </div>
  );
}
