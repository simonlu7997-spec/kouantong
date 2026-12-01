import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * 后台构建配置（ARCH_SPEC §3：React 19 + Vite + Ant Design 5）。
 * base './' 便于静态服务器/子路径部署；产物在 dist/。
 */
export default defineConfig({
  plugins: [react()],
  // 绝对 base：后台路由为多段路径（如 /merchant/inventory），相对 '.' 会把资源解析到
  // /merchant/assets/* 而被 SPA 回退成 index.html，导致整页白屏。
  // 子路径部署（云端 /admin/）由构建期环境变量注入；默认根路径（本地开发）。
  base: process.env.VITE_ADMIN_BASE ?? '/',
  build: {
    // 两种产物分目录，避免互相覆盖：
    //   dist        —— base '/'（本地 3402）
    //   dist-admin  —— base '/admin/'（云端子路径）
    outDir: process.env.VITE_ADMIN_OUTDIR ?? 'dist',
    emptyOutDir: true,
    target: 'es2020',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          antd: ['antd'],
          query: ['@tanstack/react-query'],
        },
      },
    },
  },
});
