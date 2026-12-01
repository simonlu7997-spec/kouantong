import { scryptSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  decryptField,
  encryptField,
  generateOpaqueToken,
  generateTotpSecret,
  hashIdentity,
  hashPassword,
  normalizePhone,
  passwordNeedsRehash,
  sha256Hex,
  signAccessToken,
  totpCode,
  verifyAccessToken,
  verifyPassword,
  verifyTotp,
} from '../src/domain/crypto.ts';

/** 历史 scrypt 哈希（用于验证渐进迁移兼容路径）。 */
function legacyScryptHash(password: string): string {
  const salt = Buffer.from('0123456789abcdef', 'utf8');
  const derived = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return ['scrypt', 16384, 8, 1, salt.toString('base64'), derived.toString('base64')].join('$');
}

const KEY = 'dev-only-field-key-32-bytes-long!';
const SECRET = 'dev-only-access-secret-32-bytes!!';
const NOW = new Date('2026-10-08T04:00:00.000Z');

describe('敏感字段与身份哈希', () => {
  it('hashIdentity 是加盐 SHA-256（64 位十六进制，不可逆）', () => {
    const hash = hashIdentity('18900000000', 'pepper-16-chars!!');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain('18900000000');
    expect(hashIdentity('18900000000', 'pepper-16-chars!!')).toBe(hash);
    expect(hashIdentity('18900000000', 'other-pepper-16ch')).not.toBe(hash);
  });

  it('sha256Hex 稳定', () => {
    expect(sha256Hex('a')).toBe(sha256Hex('a'));
    expect(sha256Hex('a')).toHaveLength(64);
  });

  it('normalizePhone 识别国内与哈国号码', () => {
    expect(normalizePhone('189 0000 0000')).toEqual({ type: 'phone_cn', value: '18900000000' });
    expect(normalizePhone('+7 701 234 56 78')).toEqual({ type: 'phone_kz', value: '77012345678' });
    expect(normalizePhone('12345')).toBeNull();
  });

  it('AES-256-GCM 加解密往返，且篡改密文会被拒绝', () => {
    const plaintext = '+7 701 234 56 78';
    const ciphertext = encryptField(plaintext, KEY);
    expect(ciphertext).toBeInstanceOf(Buffer);
    expect(ciphertext.toString('utf8')).not.toContain('701');
    expect(decryptField(ciphertext, KEY)).toBe(plaintext);

    const tampered = Buffer.from(ciphertext);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
    expect(() => decryptField(tampered, KEY)).toThrow();
    expect(() => decryptField(ciphertext, 'another-key-of-32-characters!!!')).toThrow();
  });

  it('加密密钥不足 32 字符时拒绝执行', () => {
    expect(() => encryptField('x', 'short')).toThrow(/长度不足/);
  });
});

describe('口令哈希（Argon2id 基线 + scrypt 兼容）', () => {
  it('Argon2id：同口令不同盐且都能校验通过，格式符合基线', () => {
    const a = hashPassword('DevStaff!2026');
    const b = hashPassword('DevStaff!2026');
    expect(a).not.toBe(b);
    expect(a.startsWith('argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(verifyPassword('DevStaff!2026', a)).toBe(true);
    expect(verifyPassword('DevStaff!2026', b)).toBe(true);
    expect(verifyPassword('wrong-password', a)).toBe(false);
    expect(passwordNeedsRehash(a)).toBe(false);
  });

  it('历史 scrypt 哈希仍可校验，并标记为需要渐进重哈希', () => {
    const legacy = legacyScryptHash('DevStaff!2026');
    expect(legacy.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(verifyPassword('DevStaff!2026', legacy)).toBe(true);
    expect(verifyPassword('wrong-password', legacy)).toBe(false);
    expect(passwordNeedsRehash(legacy)).toBe(true);
  });

  it('畸形哈希返回 false 而非抛错', () => {
    expect(verifyPassword('x', 'not-a-hash')).toBe(false);
    expect(verifyPassword('x', 'scrypt$1$2$3$$')).toBe(false);
    expect(verifyPassword('x', 'argon2id$v=19$m=1,t=2,p=1$$')).toBe(false);
  });
});

describe('Access Token（HS256）', () => {
  it('签发后可校验，载荷完整', () => {
    const token = signAccessToken(
      { sub: 'staff-1', role: 'operator', merchantId: null, sid: 'sid-1' },
      SECRET,
      900,
      NOW,
    );
    const claims = verifyAccessToken(token, SECRET, new Date(NOW.getTime() + 1000));
    expect(claims?.sub).toBe('staff-1');
    expect(claims?.role).toBe('operator');
    expect(claims?.exp).toBe(Math.floor(NOW.getTime() / 1000) + 900);
  });

  it('过期、签名不符、结构错误一律返回 null', () => {
    const token = signAccessToken({ sub: 's', role: 'operator', merchantId: null, sid: 'x' }, SECRET, 900, NOW);
    expect(verifyAccessToken(token, SECRET, new Date(NOW.getTime() + 901_000))).toBeNull();
    expect(verifyAccessToken(token, 'another-secret-of-32-characters!!', NOW)).toBeNull();
    expect(verifyAccessToken('a.b', SECRET, NOW)).toBeNull();
    expect(verifyAccessToken(token + 'x', SECRET, NOW)).toBeNull();
  });

  it('generateOpaqueToken 每次不同且长度足够', () => {
    const a = generateOpaqueToken();
    const b = generateOpaqueToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(40);
  });
});

describe('TOTP（RFC 6238）', () => {
  it('base32 编解码往返', () => {
    const buffer = Buffer.from('hello-kouantong');
    expect(base32Decode(base32Encode(buffer)).toString('utf8')).toBe('hello-kouantong');
  });

  it('当前窗口与 ±1 窗口可通过，其他窗口拒绝', () => {
    const secret = generateTotpSecret();
    const code = totpCode(secret, NOW);
    expect(code).toMatch(/^\d{6}$/);
    expect(verifyTotp(secret, code, NOW)).toBe(true);
    expect(verifyTotp(secret, code, new Date(NOW.getTime() + 30_000))).toBe(true);
    expect(verifyTotp(secret, code, new Date(NOW.getTime() + 5 * 60_000))).toBe(false);
    expect(verifyTotp(secret, 'abcdef', NOW)).toBe(false);
  });
});
