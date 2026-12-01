/**
 * @ktt/h5 / main —— 三语 H5 入口（React 19 + Vite 7 + React Router + TanStack Query）。
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import { GLOBAL_CSS } from '@ktt/ui';
import { App } from './App.tsx';
import './styles/design.css';
import './lib/i18n.ts';

/**
 * 2026-11-26：用 visualViewport.height 驱动外壳高度，替代纯 100dvh。
 *
 * 起因：小米（MIUI/HyperOS）的 WebView 对 dvh / safe-area 的口径与 AOSP 不一致，
 * 100dvh 会把系统栏也算进去 —— 底部 Tab 被顶到屏幕外、短页面多出空白；
 * 同一份页面在荣耀上正常。visualViewport.height 反映的是真实可见高度，跨 ROM 稳定。
 */
function syncAppHeight(): void {
  const viewport = window.visualViewport;
  const height = Math.round(viewport ? viewport.height : window.innerHeight);
  if (Number.isFinite(height) && height > 0) {
    document.documentElement.style.setProperty('--app-height', height + 'px');
  }
}
syncAppHeight();
window.addEventListener('resize', syncAppHeight);
window.addEventListener('orientationchange', syncAppHeight);
window.visualViewport?.addEventListener('resize', syncAppHeight);
window.visualViewport?.addEventListener('scroll', syncAppHeight);

const style = document.createElement('style');
style.setAttribute('data-ktt-ui', 'global');
style.textContent = GLOBAL_CSS;
document.head.appendChild(style);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

const container = document.getElementById('root');
if (!container) throw new Error('#root not found');

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
