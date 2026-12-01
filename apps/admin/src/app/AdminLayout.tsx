import { Button, Layout, Menu, Space, Tag, Typography } from 'antd';
import type { MenuProps } from 'antd';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useSession } from './session.tsx';
import { navForActor } from '../lib/rbac.ts';
import { useMerchantCategory } from '../lib/merchant-category.ts';
import { ROLE_LABEL } from '../lib/constants.ts';
import { joinAdminPath } from '../lib/base-path.ts';

const { Header, Sider, Content } = Layout;

export function AdminLayout() {
  const { user, signOut } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  // 钩子必须在早退前调用（rules of hooks）；内部对 user=null 有守卫。
  const merchantCategory = useMerchantCategory(user);
  if (!user) return null;

  const items: MenuProps['items'] = navForActor(user.role, merchantCategory).map((entry) => ({
    key: entry.path,
    label: entry.label,
    'data-testid': 'nav-' + entry.key,
  }));

  const selected = navForActor(user.role, merchantCategory)
    .filter((entry) => location.pathname.startsWith(entry.path))
    .map((entry) => entry.path);

  return (
    <Layout style={{ minHeight: '100vh' }} data-testid="admin-layout">
      <Sider theme="dark" width={216}>
        <div style={{ color: '#fff', padding: '16px 20px', fontWeight: 600, fontSize: 16 }}>口岸通 · 后台</div>
        <Menu
          theme="dark"
          mode="inline"
          data-testid="admin-nav"
          selectedKeys={selected.length > 0 ? selected : undefined}
          items={items}
          onClick={({ key }) => navigate(key)}
        />
      </Sider>
      <Layout>
        <Header style={{ background: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingInline: 24 }}>
          <Typography.Text strong>商家 / 运营管理后台</Typography.Text>
          <Space>
            <Button
              data-testid="driver-entry"
              size="small"
              onClick={() => window.open(joinAdminPath('/driver/login'), '_blank', 'noopener,noreferrer')}
            >
              司机入口
            </Button>
            <Tag color="blue">{ROLE_LABEL[user.role]}</Tag>
            <Typography.Text type="secondary">{user.displayName}</Typography.Text>
            <Button
              data-testid="logout"
              size="small"
              onClick={() => {
                signOut();
                navigate('/login');
              }}
            >
              退出
            </Button>
          </Space>
        </Header>
        <Content>
          <Outlet />
        </Content>
      </Layout>
    </Layout>
  );
}
