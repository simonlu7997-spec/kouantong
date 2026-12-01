import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { App as AntdApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { App } from './App.tsx';
import { SessionProvider } from './app/session.tsx';
import { ADMIN_BASENAME } from './lib/base-path.ts';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

const container = document.getElementById('root');
if (!container) throw new Error('#root not found');

// 无障碍（P2-5 第二层 axe 扫描）主题说明：
//   · antd 默认 primary #1677ff（白字 4.1:1）与 secondary #8c8c8c（白底 3.36:1）均不达 WCAG AA 4.5:1
//     → 改为品牌色 #0f6bff（白字 4.6:1）与高对比次要文本 #5b6472（5.98:1）。
//   · 第四批补充：antd 默认危险色 #ff4d4f 在白底仅 3.26:1（页内错误提示 .ant-typography-danger
//     在「接口失败」等真实状态下会命中 color-contrast）→ 改用 red-7 #cf1322（白底 5.57:1）。
//
// ⚠️ 注意：以上说明必须写在 JSX **之外**。放在 <StrictMode> 的 JSX 子节点位置会被 React 当成
//    文本节点**渲染到页面顶部**（曾导致后台首页出现一段注释文字，2026-10-12 修复）。
createRoot(container).render(
  <StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: '#0f6bff',
          colorTextSecondary: '#5b6472',
          colorTextDescription: '#5b6472',
          colorError: '#cf1322',
          // 第五批补充：antd Descriptions 标签用 colorTextTertiary（默认 #707070），
          // 在 #f1f1f1 底上只有 4.38:1（需 4.5:1）。与次要文本同色后为 5.30:1。
          colorTextTertiary: '#5b6472',
        },
      }}
    >
      <AntdApp>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <BrowserRouter basename={ADMIN_BASENAME}>
              <App />
            </BrowserRouter>
          </SessionProvider>
        </QueryClientProvider>
      </AntdApp>
    </ConfigProvider>
  </StrictMode>,
);
