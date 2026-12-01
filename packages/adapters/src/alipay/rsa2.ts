/**
 * @ktt/adapters / alipay / rsa2 —— 支付宝 RSA2 签名与验签（node:crypto 原生实现，无第三方依赖）
 *
 * 支付宝开放平台规则：
 * - 组装待签名串：剔除 sign 与 sign_type，剔除空值，按参数名 ASCII 升序，以 k=v&k=v 拼接（值不做 URL 编码）。
 * - RSA2 = SHA256withRSA；RSA = SHA1withRSA。
 * - 异步通知验签使用“支付宝公钥”；API 请求签名使用“应用私钥”。
 */
import { createPrivateKey, createPublicKey, createSign, createVerify } from 'node:crypto';
import { AlipayProviderError } from './errors.ts';

export type AlipaySignType = 'RSA2' | 'RSA';

const ALGORITHM: Record<AlipaySignType, string> = {
  RSA2: 'RSA-SHA256',
  RSA: 'RSA-SHA1',
};

/** 允许单行配置里的 \\n 转义；缺少 PEM 头时按 base64 自动补全。 */
export function normalizePem(key: string, type: 'PRIVATE' | 'PUBLIC'): string {
  const value = key.trim().replace(/\\n/g, '\n');
  if (value.includes('-----BEGIN')) return value;
  const chunks = value.replace(/\s+/g, '').match(/.{1,64}/g) ?? [];
  const body = chunks.join('\n');
  const header = type === 'PRIVATE' ? 'PRIVATE KEY' : 'PUBLIC KEY';
  return '-----BEGIN ' + header + '-----\n' + body + '\n-----END ' + header + '-----';
}

function signAlgorithm(signType: AlipaySignType): string {
  return ALGORITHM[signType];
}

export function signContent(content: string, privateKey: string, signType: AlipaySignType = 'RSA2'): string {
  try {
    const signer = createSign(signAlgorithm(signType));
    signer.update(content, 'utf8');
    signer.end();
    return signer.sign(createPrivateKey(normalizePem(privateKey, 'PRIVATE'))).toString('base64');
  } catch (error) {
    throw new AlipayProviderError('ALIPAY_CONFIG_INVALID', '应用私钥无效，无法签名', {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

export function verifyContent(
  content: string,
  signatureBase64: string,
  publicKey: string,
  signType: AlipaySignType = 'RSA2',
): boolean {
  try {
    const verifier = createVerify(signAlgorithm(signType));
    verifier.update(content, 'utf8');
    verifier.end();
    return verifier.verify(createPublicKey(normalizePem(publicKey, 'PUBLIC')), Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

export type ParamMap = Record<string, string | undefined | null>;

/**
 * 构造支付宝待签名串：剔除 sign / sign_type / 空值，按键名 ASCII 升序拼接。
 * 注意：不使用 URL 编码（URLSearchParams 解析后的值已是解码值）。
 */
export function canonicalizeParams(params: ParamMap): string {
  return Object.keys(params)
    .filter((key) => key !== 'sign' && key !== 'sign_type')
    .filter((key) => {
      const value = params[key];
      return value !== undefined && value !== null && value !== '';
    })
    .sort()
    .map((key) => `${key}=${String(params[key])}`)
    .join('&');
}

/** 人民币元字符串 -> 分（整数，避免浮点误差；支付宝金额为两位小数字符串）。 */
export function yuanToFen(amount: string): number {
  const trimmed = amount.trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!match) {
    throw new AlipayProviderError('ALIPAY_RESPONSE_ERROR', '金额格式非法', { amount });
  }
  const whole = Number(match[1]);
  const fraction = (match[2] ?? '').padEnd(2, '0');
  return whole * 100 + Number(fraction);
}

/** 分 -> 人民币元字符串（两位小数）。 */
export function fenToYuan(amountFen: number): string {
  const whole = Math.floor(amountFen / 100);
  const fraction = amountFen % 100;
  return whole + '.' + String(fraction).padStart(2, '0');
}
