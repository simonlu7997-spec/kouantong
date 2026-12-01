import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * H5 构建配置（ARCH_SPEC §3：React 19 + Vite 7）。产物在 dist/。
 *
 * base '/'（绝对）：H5 存在多段真实路由（如 /orders/:orderId）。用相对 './' 时，
 * 深链/刷新会把资源解析到 /orders/assets/*，被 SPA 回退成 index.html → 模块 MIME 错误整页白屏。
 * 与 apps/admin 的同类修复保持一致（后台 /merchant/* 早已用 '/'）。
 */
export default defineConfig({
  plugins: [react()],
  base: '/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    sourcemap: false,
    // AudioWorklet 处理器必须作为独立文件加载（data: URL 在 addModule 下不可靠）。
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        // 低端手机首屏优先：按需拆包，避免单块过大。
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom'],
          query: ['@tanstack/react-query'],
          i18n: ['i18next'],
        },
      },
    },
  },
});
