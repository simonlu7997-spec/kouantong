import { describe, expect, it } from 'vitest';

import { EnvValidationError, parseEnv, redactEnv } from '../src/index';

describe('parseEnv', () => {
  it('applies documented defaults for an empty source', () => {
    const env = parseEnv({});
    expect(env.NODE_ENV).toBe('development');
    expect(env.KTT_ENV).toBe('local');
    expect(env.API_PORT).toBe(3100);
    expect(env.DATABASE_URL).toBe('postgres://127.0.0.1:5432/kouantong');
    expect(env.EMBEDDING_DIM).toBe(1024);
    expect(env.CONVERSATION_LOG_RETENTION_DAYS).toBe(180);
    expect(env.ALIPAY_SANDBOX).toBe(false);
    expect(env.METRICS_ENABLED).toBe(true);
  });

  it('coerces numbers and booleans from strings', () => {
    const env = parseEnv({ API_PORT: '3200', ALIPAY_SANDBOX: 'true', EMBEDDING_TOP_K: '5' });
    expect(env.API_PORT).toBe(3200);
    expect(env.ALIPAY_SANDBOX).toBe(true);
    expect(env.EMBEDDING_TOP_K).toBe(5);
  });

  it('treats empty strings as "not provided"', () => {
    const env = parseEnv({ API_PORT: '', DEEPSEEK_API_KEY: '', SPEECH_PROVIDER: '' });
    expect(env.API_PORT).toBe(3100);
    expect(env.DEEPSEEK_API_KEY).toBeUndefined();
    expect(env.SPEECH_PROVIDER).toBe('none');
  });

  it('rejects out-of-range or non-numeric ports with a readable error', () => {
    expect(() => parseEnv({ API_PORT: '70000' })).toThrow(EnvValidationError);
    try {
      parseEnv({ API_PORT: 'abc' });
      throw new Error('expected parseEnv to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      expect((error as EnvValidationError).issues.join(' ')).toContain('API_PORT');
    }
  });

  it('rejects malformed URLs', () => {
    expect(() => parseEnv({ DATABASE_URL: 'not-a-url' })).toThrow(EnvValidationError);
    expect(() => parseEnv({ API_PUBLIC_BASE_URL: 'ftp://example.com' })).toThrow(
      EnvValidationError,
    );
  });

  it('requires secrets when KTT_ENV=production', () => {
    expect(() => parseEnv({ KTT_ENV: 'production' })).toThrow(EnvValidationError);
    try {
      parseEnv({ KTT_ENV: 'production' });
    } catch (error) {
      const message = (error as EnvValidationError).message;
      expect(message).toContain('PHONE_HASH_PEPPER');
      expect(message).toContain('ALIPAY_PRIVATE_KEY');
    }
  });

  it('enforces minimum secret lengths', () => {
    expect(() => parseEnv({ PHONE_HASH_PEPPER: 'short' })).toThrow(EnvValidationError);
  });

  it('accepts a complete production configuration', () => {
    const env = parseEnv({
      NODE_ENV: 'production',
      KTT_ENV: 'production',
      PHONE_HASH_PEPPER: 'p'.repeat(32),
      FIELD_ENCRYPTION_KEY: 'k'.repeat(44),
      ACCESS_TOKEN_SECRET: 's'.repeat(48),
      DEEPSEEK_API_KEY: 'sk-placeholder',
      VISITOR_COOKIE_SECRET: 'v'.repeat(48),
      // P1-8：生产环境支付通道必须为 real。
      ALIPAY_PROVIDER: 'real',
      ALIPAY_APP_ID: '2021000000000000',
      ALIPAY_PRIVATE_KEY: 'placeholder-private-key',
      ALIPAY_PUBLIC_KEY: 'placeholder-public-key',
      ALIPAY_NOTIFY_URL: 'https://example.com/api/v1/webhooks/alipay',
    });
    expect(env.KTT_ENV).toBe('production');
    expect(env.API_PORT).toBe(3100);
  });

  it('P1-8 生产环境默认拒绝 stub 支付（避免静默"收款不落地"）', () => {
    const baseConfig = {
      NODE_ENV: 'production',
      KTT_ENV: 'production',
      PHONE_HASH_PEPPER: 'p'.repeat(32),
      FIELD_ENCRYPTION_KEY: 'k'.repeat(44),
      ACCESS_TOKEN_SECRET: 's'.repeat(48),
      DEEPSEEK_API_KEY: '***',
      VISITOR_COOKIE_SECRET: 'v'.repeat(48),
      ALIPAY_APP_ID: '2021000000000000',
      ALIPAY_PRIVATE_KEY: 'placeholder-private-key',
      ALIPAY_PUBLIC_KEY: 'placeholder-public-key',
      ALIPAY_NOTIFY_URL: 'https://example.com/api/v1/webhooks/alipay',
    };
    expect(() => parseEnv(baseConfig)).toThrow(/ALIPAY_PROVIDER=real/);
    const env = parseEnv({ ...baseConfig, ALIPAY_ALLOW_STUB_IN_PRODUCTION: 'true' });
    expect(env.ALIPAY_PROVIDER).toBe('stub');
  });
  it('P1-9 NODE_ENV 与 KTT_ENV 的生产语义必须一致', () => {
    const baseConfig = {
      PHONE_HASH_PEPPER: 'p'.repeat(32),
      FIELD_ENCRYPTION_KEY: 'k'.repeat(44),
      ACCESS_TOKEN_SECRET: 's'.repeat(48),
      VISITOR_COOKIE_SECRET: 'v'.repeat(48),
      ALIPAY_ALLOW_STUB_IN_PRODUCTION: 'true',
    };
    expect(() => parseEnv({ ...baseConfig, NODE_ENV: 'production', KTT_ENV: 'local' })).toThrow(/环境/);
    expect(() => parseEnv({ ...baseConfig, NODE_ENV: 'development', KTT_ENV: 'production' })).toThrow(/环境/);
    const local = parseEnv({ ...baseConfig, NODE_ENV: 'development', KTT_ENV: 'local' });
    expect(local.KTT_ENV).toBe('local');
  });
  it('redacts sensitive values for logging', () => {
    const env = parseEnv({ DEEPSEEK_API_KEY: 'sk-secret' });
    const redacted = redactEnv(env);
    expect(redacted.DEEPSEEK_API_KEY).toBe('[redacted]');
    expect(redacted.API_PORT).toBe('3100');
  });
});

describe('parseEnv —— 显式真实供应商/生产环境的关键依赖拒绝（审查 P1-13 / ARCH_SPEC §2.3）', () => {
  function issuesOf(source: Record<string, string | undefined>): string {
    try {
      parseEnv(source);
    } catch (error) {
      expect(error).toBeInstanceOf(EnvValidationError);
      return (error as EnvValidationError).issues.join(' ');
    }
    throw new Error('expected parseEnv to throw');
  }

  it('语音选真实（dashscope）但缺 Key：启动期拒绝并指明变量', () => {
    const issues = issuesOf({ SPEECH_PROVIDER: 'dashscope' });
    expect(issues).toContain('DASHSCOPE_API_KEY');
  });

  it('语音 dashscope + Key：通过', () => {
    const env = parseEnv({ SPEECH_PROVIDER: 'dashscope', DASHSCOPE_API_KEY: 'ds-key' });
    expect(env.SPEECH_PROVIDER).toBe('dashscope');
  });

  it('支付选真实（ALIPAY_PROVIDER=real）但缺配置：逐项拒绝', () => {
    const issues = issuesOf({ ALIPAY_PROVIDER: 'real' });
    expect(issues).toContain('ALIPAY_APP_ID');
    expect(issues).toContain('ALIPAY_PRIVATE_KEY');
    expect(issues).toContain('ALIPAY_PUBLIC_KEY');
    expect(issues).toContain('ALIPAY_NOTIFY_URL');
  });

  it('支付 real + 完整配置：通过', () => {
    const env = parseEnv({
      ALIPAY_PROVIDER: 'real',
      ALIPAY_APP_ID: '2021000000000000',
      ALIPAY_PRIVATE_KEY: 'placeholder-private-key',
      ALIPAY_PUBLIC_KEY: 'placeholder-public-key',
      ALIPAY_NOTIFY_URL: 'https://example.com/api/v1/webhooks/alipay',
    });
    expect(env.ALIPAY_PROVIDER).toBe('real');
  });

  it('对话编排/翻译选真实但缺 DeepSeek Key：拒绝', () => {
    expect(issuesOf({ DEEPSEEK_CHAT_PROVIDER: 'real' })).toContain('DEEPSEEK_API_KEY');
    expect(issuesOf({ DEEPSEEK_TRANSLATE_PROVIDER: 'real' })).toContain('DEEPSEEK_API_KEY');
  });

  it('官方商品 API 选真实但缺 AppKey/Secret：拒绝', () => {
    const issues = issuesOf({ MARKETPLACE_PROVIDER: 'real' });
    expect(issues).toContain('MARKETPLACE_1688_APP_KEY');
    expect(issues).toContain('MARKETPLACE_1688_APP_SECRET');
    expect(issues).toContain('MARKETPLACE_TAOBAO_APP_KEY');
    expect(issues).toContain('MARKETPLACE_TAOBAO_APP_SECRET');
  });

  it('官方商品 API real + 1688/淘宝独立凭据：通过', () => {
    const env = parseEnv({
      MARKETPLACE_PROVIDER: 'real',
      MARKETPLACE_1688_APP_KEY: '1688-key',
      MARKETPLACE_1688_APP_SECRET: '1688-secret',
      MARKETPLACE_TAOBAO_APP_KEY: 'taobao-key',
      MARKETPLACE_TAOBAO_APP_SECRET: 'taobao-secret',
    });
    expect(env.MARKETPLACE_PROVIDER).toBe('real');
    expect(env.MARKETPLACE_1688_APP_KEY).toBe('1688-key');
  });

  it('开发默认（无覆盖）不触发任何真实通道拒绝：可正常启动', () => {
    const env = parseEnv({});
    expect(env.SPEECH_PROVIDER).toBe('none');
    expect(env.ALIPAY_PROVIDER).toBe('stub');
    expect(env.DEEPSEEK_CHAT_PROVIDER).toBe('stub');
    expect(env.DEEPSEEK_TRANSLATE_PROVIDER).toBe('stub');
    expect(env.MARKETPLACE_PROVIDER).toBe('stub');
  });

  it('生产环境缺会话/加密/Cookie 签名密钥：逐项拒绝', () => {
    const issues = issuesOf({ KTT_ENV: 'production' });
    expect(issues).toContain('PHONE_HASH_PEPPER');
    expect(issues).toContain('FIELD_ENCRYPTION_KEY');
    expect(issues).toContain('ACCESS_TOKEN_SECRET');
    expect(issues).toContain('VISITOR_COOKIE_SECRET');
  });
});
