/**
 * @ktt/adapters / alipay / auth-provider —— 支付宝授权换取用户标识（ARCH_SPEC §7.3 POST /sessions/alipay）
 *
 * 甲方当前没有小程序 AppID / 支付宝商户号，因此默认走可插拔 stub：
 *   authCode -> 确定性伪 alipayUserId（同一 authCode 恒定，保证 /sessions/alipay 幂等 Upsert 可验证），
 *   绝不声称“已接通真实支付宝”。`ALIPAY_PROVIDER=real` 且配置齐全时，才调用开放平台
 *   `alipay.system.oauth.token`；缺 APP_ID/应用私钥时显式报错（不静默降级）。
 *
 * 与 stub-provider.ts 同样的原则：只替换“网络调用”，协议组装与错误映射按开放平台规则实现。
 */
import { createHash } from 'node:crypto';
import type { AlipayAuthPort } from '@ktt/domain-identity';
import { AlipayProviderError } from './errors.ts';
import type { AlipayHttpTransport } from './real-provider.ts';
import { canonicalizeParams, signContent } from './rsa2.ts';

export interface AlipayAuthIdentity {
  alipayUserId: string;
  phone?: string | null;
}

export interface StubAlipayAuthProviderOptions {
  /** 仅用于记录/调试；stub 不校验 AppID。 */
  appId?: string | null;
}

/** 无小程序 AppID 时的可插拔实现；同一 authCode 恒定映射到同一 userId。 */
export class StubAlipayAuthProvider implements AlipayAuthPort {
  readonly mode = 'stub' as const;
  readonly options: StubAlipayAuthProviderOptions;

  constructor(options: StubAlipayAuthProviderOptions = {}) {
    this.options = options;
  }

  async exchangeAuthCode(authCode: string): Promise<AlipayAuthIdentity> {
    const trimmed = authCode.trim();
    if (trimmed.length === 0) {
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', 'stub: authCode 为空');
    }
    // 显式失败探针：便于契约测试与联调验证 KTT_2501 分支，不参与正常流程。
    if (trimmed.startsWith('stub-fail:')) {
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', 'stub: 模拟支付宝授权失败', {
        authCode: trimmed,
      });
    }
    const digest = createHash('sha256').update(trimmed).digest('hex');
    return { alipayUserId: '2088' + digest.slice(0, 16), phone: null };
  }
}

export interface RealAlipayAuthProviderOptions {
  gatewayUrl: string;
  appId: string;
  privateKey: string;
  transport?: AlipayHttpTransport;
  now?: () => Date;
}

const SUCCESS_CODE = '10000';

function defaultTransport(): AlipayHttpTransport {
  return {
    async postForm(url, params) {
      const body = new URLSearchParams(params).toString();
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
        body,
      });
      return response.text();
    },
  };
}

function formatTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    ' ' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes()) +
    ':' +
    pad(date.getSeconds())
  );
}

/** 真实 openapi 实现（协议就绪、待商户号/AppID 接入；缺配置时由工厂拒绝）。 */
export class RealAlipayAuthProvider implements AlipayAuthPort {
  readonly mode = 'real' as const;
  readonly options: RealAlipayAuthProviderOptions;
  private readonly transport: AlipayHttpTransport;
  private readonly now: () => Date;

  constructor(options: RealAlipayAuthProviderOptions) {
    this.options = options;
    this.transport = options.transport ?? defaultTransport();
    this.now = options.now ?? (() => new Date());
  }

  async exchangeAuthCode(authCode: string): Promise<AlipayAuthIdentity> {
    const trimmed = authCode.trim();
    if (trimmed.length === 0) {
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', '支付宝授权失败：authCode 为空');
    }
    const params: Record<string, string> = {
      app_id: this.options.appId,
      method: 'alipay.system.oauth.token',
      grant_type: 'authorization_code',
      code: trimmed,
      charset: 'utf-8',
      sign_type: 'RSA2',
      timestamp: formatTimestamp(this.now()),
      version: '1.0',
    };
    params.sign = signContent(canonicalizeParams(params), this.options.privateKey, 'RSA2');

    let raw: string;
    try {
      raw = await this.transport.postForm(this.options.gatewayUrl, params);
    } catch (error) {
      throw new AlipayProviderError('ALIPAY_NETWORK_ERROR', '支付宝授权网关调用失败', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch (error) {
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', '支付宝授权响应不是合法 JSON', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    const errorNode = parsed.error_response;
    if (errorNode && typeof errorNode === 'object') {
      const node = errorNode as Record<string, unknown>;
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', String(node.sub_msg ?? node.msg ?? '支付宝授权失败'), {
        code: node.code,
        sub_code: node.sub_code,
      });
    }
    const node = parsed.alipay_system_oauth_token_response;
    if (!node || typeof node !== 'object') {
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', '支付宝授权响应缺少 alipay_system_oauth_token_response', {
        raw,
      });
    }
    const response = node as Record<string, unknown>;
    if (response.code !== undefined && response.code !== SUCCESS_CODE) {
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', String(response.sub_msg ?? response.msg ?? '支付宝授权失败'), {
        code: response.code,
        sub_code: response.sub_code,
      });
    }
    const alipayUserId = response.user_id ? String(response.user_id) : '';
    if (!alipayUserId) {
      throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', '支付宝授权响应缺少 user_id');
    }
    return { alipayUserId, phone: null };
  }
}

export type AlipayAuthProviderMode = 'stub' | 'real';

export interface AlipayAuthConfigInput {
  mode: AlipayAuthProviderMode;
  gatewayUrl: string;
  appId?: string | null;
  privateKey?: string | null;
}

export interface AlipayAuthProviderBundle {
  mode: AlipayAuthProviderMode;
  appId: string | null;
  provider: AlipayAuthPort;
}

export interface CreateAlipayAuthProviderDeps {
  transport?: AlipayHttpTransport;
  now?: () => Date;
}

/**
 * Provider 选择：`real` 缺 APP_ID/ALIPAY_PRIVATE_KEY 时抛 ALIPAY_CONFIG_INVALID（显式失败）；
 * `stub` 无凭证也能驱动完整授权->会话链路。
 */
export function createAlipayAuthProvider(
  config: AlipayAuthConfigInput,
  deps: CreateAlipayAuthProviderDeps = {},
): AlipayAuthProviderBundle {
  if (config.mode === 'real') {
    const missing: string[] = [];
    if (!config.appId) missing.push('ALIPAY_APP_ID');
    if (!config.privateKey) missing.push('ALIPAY_PRIVATE_KEY');
    if (missing.length > 0) {
      throw new AlipayProviderError(
        'ALIPAY_CONFIG_INVALID',
        'ALIPAY_PROVIDER=real 但缺少必需配置：' + missing.join(', '),
        { missing },
      );
    }
    const provider = new RealAlipayAuthProvider({
      gatewayUrl: config.gatewayUrl,
      appId: config.appId as string,
      privateKey: config.privateKey as string,
      ...(deps.transport ? { transport: deps.transport } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });
    return { mode: 'real', appId: config.appId ?? null, provider };
  }

  const provider = new StubAlipayAuthProvider({ appId: config.appId ?? null });
  return { mode: 'stub', appId: config.appId ?? null, provider };
}
