import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      // 后台子路径构建（/admin/ 版）产物也必须忽略，否则会当源码扫出上千条错误。
      '**/dist-admin/**',
      '**/coverage/**',
      '**/.turbo/**',
      '**/artifacts/**',
      // logs/ 是 gitignored 的运行日志与一次性排查脚本，不参与代码检查。
      'logs/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // scripts/*.mjs 是 Playwright 一次性脚本：代码在当前 Node 进程里运行，但 page.evaluate
    // 回调体在浏览器上下文执行（用 document / getComputedStyle / location），故两类全局都要给。
    files: ['scripts/**/*.{js,mjs}'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
  },
  {
    files: ['**/*.{js,mjs,cjs,ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-console': 'off',
    },
  },
);
