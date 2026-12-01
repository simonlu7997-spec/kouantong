/**
 * @ktt/domain-identity / domain / crypto —— 密码、敏感字段与令牌原语（ARCH_SPEC §2.4 / §6.3 规则 8）
 * 仅使用 node:crypto，不引入外部加密依赖；数据库只保存不可逆哈希与密文。
 */
import {
  argon2Sync,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

const AES_IV_BYTES = 12;
const AES_TAG_BYTES = 16;

/** SHA-256 十六进制（不可逆查询哈希；char(64) 列）。 */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** 身份哈希：sha256(normalized + pepper)，用于 user_identities.identity_hash。 */
export function hashIdentity(normalizedValue: string, pepper: string): string {
  return sha256Hex(normalizedValue + pepper);
}

/**
 * 手机号查询哈希（P1-4）：先规范化，再加 pepper 做不可逆哈希。
 *
 * 旧实现直接 sha256(原始字符串)：无 pepper、未规范化，
 * 库泄露后可对手机号空间离线爆破，且同一号码不同写法产生不同哈希。
 * 无法解析的输入返回 null（调用方应视为"未提供号码"）。
 */
export function hashPhoneWithPepper(raw: string, pepper: string): string | null {
  const normalized = normalizePhone(raw);
  if (!normalized) return null;
  return hashIdentity(normalized.value, pepper);
}

/** 手机号规范化（国内 11 位 / 哈国 +7 开头）。 */
export function normalizePhone(raw: string): { type: 'phone_cn' | 'phone_kz'; value: string } | null {
  const digits = raw.replace(/[^0-9+]/g, '');
  if (/^1[3-9]\d{9}$/.test(digits)) return { type: 'phone_cn', value: digits };
  const kz = digits.replace(/^\+?7/, '');
  if (/^7\d{9}$/.test(kz)) return { type: 'phone_kz', value: '7' + kz };
  return null;
}

// ── 口令哈希（ARCH_SPEC §2.4：密码使用 Argon2id）──────────────────────────
// Node ≥23 的 node:crypto 已内置 Argon2（无需第三方依赖）。参数按 OWASP 推荐：
// argon2id、memory = 19 MiB、iterations = 2、parallelism = 1、salt 16B、tag 32B。
// 存储格式（PHC 风格）：argon2id$v=19$m=<KiB>,t=<passes>,p=<parallelism>$<saltB64>$<hashB64>
const ARGON2_ALGORITHM = 'argon2id';
const ARGON2_VERSION = 19;
const ARGON2_MEMORY_KIB = 19456;
const ARGON2_PASSES = 2;
const ARGON2_PARALLELISM = 1;
const ARGON2_TAG_BYTES = 32;
const ARGON2_SALT_BYTES = 16;

/** Argon2id 口令哈希（基线算法）。 */
export function hashPassword(password: string): string {
  const salt = randomBytes(ARGON2_SALT_BYTES);
  const derived = argon2Sync(ARGON2_ALGORITHM, {
    message: Buffer.from(password, 'utf8'),
    nonce: salt,
    parallelism: ARGON2_PARALLELISM,
    tagLength: ARGON2_TAG_BYTES,
    memory: ARGON2_MEMORY_KIB,
    passes: ARGON2_PASSES,
  });
  const params = 'm=' + ARGON2_MEMORY_KIB + ',t=' + ARGON2_PASSES + ',p=' + ARGON2_PARALLELISM;
  return ['argon2id', 'v=' + ARGON2_VERSION, params, salt.toString('base64'), derived.toString('base64')].join('$');
}

/** 存储哈希是否需要按当前基线重哈希（历史 scrypt 哈希在下次登录成功后渐进升级）。 */
export function passwordNeedsRehash(stored: string): boolean {
  return stored.split('$')[0] !== ARGON2_ALGORITHM;
}

function verifyArgon2id(password: string, parts: string[]): boolean {
  if (parts.length !== 5) return false;
  const params = new Map<string, number>();
  for (const pair of (parts[2] ?? '').split(',')) {
    const [key, value] = pair.split('=');
    if (key) params.set(key, Number(value));
  }
  const memory = params.get('m');
  const passes = params.get('t');
  const parallelism = params.get('p');
  const salt = Buffer.from(parts[3] ?? '', 'base64');
  const expected = Buffer.from(parts[4] ?? '', 'base64');
  if (
    memory === undefined ||
    passes === undefined ||
    parallelism === undefined ||
    !Number.isFinite(memory) ||
    !Number.isFinite(passes) ||
    !Number.isFinite(parallelism) ||
    memory <= 0 ||
    passes <= 0 ||
    parallelism <= 0 ||
    salt.length === 0 ||
    expected.length === 0
  ) {
    return false;
  }
  try {
    const actual = argon2Sync(ARGON2_ALGORITHM, {
      message: Buffer.from(password, 'utf8'),
      nonce: salt,
      parallelism,
      tagLength: expected.length,
      memory,
      passes,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** 兼容校验历史 scrypt 哈希：格式 scrypt$N$r$p$saltB64$hashB64。 */
function verifyScrypt(password: string, parts: string[]): boolean {
  if (parts.length !== 6) return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4] ?? '', 'base64');
  const expected = Buffer.from(parts[5] ?? '', 'base64');
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p) || expected.length === 0) return false;
  try {
    const actual = scryptSync(password, salt, expected.length, { N: n, r, p });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** 校验口令：基线为 Argon2id；同时接受历史 scrypt 哈希以便渐进迁移。 */
export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  const scheme = parts[0];
  if (scheme === ARGON2_ALGORITHM) return verifyArgon2id(password, parts);
  if (scheme === 'scrypt') return verifyScrypt(password, parts);
  return false;
}

function deriveAesKey(keyMaterial: string): Buffer {
  if (keyMaterial.length < 32) {
    throw new Error('FIELD_ENCRYPTION_KEY 长度不足 32 字符，拒绝加密');
  }
  return createHash('sha256').update(keyMaterial, 'utf8').digest();
}

/** AES-256-GCM 加密：输出 iv || tag || ciphertext（bytea 列）。 */
export function encryptField(plaintext: string, keyMaterial: string): Buffer {
  const key = deriveAesKey(keyMaterial);
  const iv = randomBytes(AES_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]);
}

export function decryptField(payload: Buffer | Uint8Array, keyMaterial: string): string {
  const buffer = Buffer.from(payload);
  const key = deriveAesKey(keyMaterial);
  const iv = buffer.subarray(0, AES_IV_BYTES);
  const tag = buffer.subarray(AES_IV_BYTES, AES_IV_BYTES + AES_TAG_BYTES);
  const ciphertext = buffer.subarray(AES_IV_BYTES + AES_TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function base64UrlEncode(input: Buffer | string): string {
  const buffer = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

export interface AccessTokenClaims {
  sub: string;
  role: string;
  merchantId: string | null;
  sid: string;
  iat: number;
  exp: number;
}

/** 签发 HS256 JWT（管理端 Access Token）。 */
export function signAccessToken(
  claims: Omit<AccessTokenClaims, 'iat' | 'exp'>,
  secret: string,
  ttlSeconds: number,
  now: Date,
): string {
  const issuedAt = Math.floor(now.getTime() / 1000);
  const payload: AccessTokenClaims = { ...claims, iat: issuedAt, exp: issuedAt + ttlSeconds };
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64UrlEncode(JSON.stringify(payload));
  const signature = base64UrlEncode(createHmac('sha256', secret).update(header + '.' + body).digest());
  return header + '.' + body + '.' + signature;
}

/** 校验 HS256 JWT；签名或过期校验失败返回 null。 */
export function verifyAccessToken(token: string, secret: string, now: Date): AccessTokenClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const header = parts[0] ?? '';
  const body = parts[1] ?? '';
  const signature = parts[2] ?? '';
  const expected = base64UrlEncode(createHmac('sha256', secret).update(header + '.' + body).digest());
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) return null;
  try {
    const claims = JSON.parse(base64UrlDecode(body).toString('utf8')) as AccessTokenClaims;
    if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now.getTime()) return null;
    return claims;
  } catch {
    return null;
  }
}

/** 不透明刷新令牌（只存 sha256 哈希）。 */
export function generateOpaqueToken(): string {
  return base64UrlEncode(randomBytes(32));
}

export function newId(): string {
  return randomUUID();
}

// ── TOTP（RFC 6238，30 秒步长，6 位数字）──────────────────────────────────
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpCode(secret: string, at: Date, step = 30, digits = 6): string {
  const counter = Math.floor(at.getTime() / 1000 / step);
  const buffer = Buffer.alloc(8);
  buffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buffer.writeUInt32BE(counter % 0x100000000, 4);
  const digest = createHmac('sha1', base32Decode(secret)).update(buffer).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** 允许 ±1 个时间窗的容错。 */
export function verifyTotp(secret: string, code: string, at: Date, window = 1): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  for (let offset = -window; offset <= window; offset += 1) {
    const candidate = totpCode(secret, new Date(at.getTime() + offset * 30000));
    if (candidate === code) return true;
  }
  return false;
}
