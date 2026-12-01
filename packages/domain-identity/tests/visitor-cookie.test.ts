import { describe, expect, it } from 'vitest';
import { signVisitorCookie, verifyVisitorCookie, VISITOR_COOKIE_VERSION } from '../src/index.ts';

const SECRET = 'unit-test-visitor-cookie-secret-32bytes';
const VISITOR_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

describe('访客 Cookie（kt_vid）签名（审查 P1-4）', () => {
  it('签名 → 验签：返回同一 visitorId', () => {
    const cookie = signVisitorCookie(VISITOR_ID, SECRET);
    expect(cookie.startsWith(VISITOR_COOKIE_VERSION + '.')).toBe(true);
    expect(verifyVisitorCookie(cookie, SECRET)).toBe(VISITOR_ID);
  });

  it('裸 UUID（无签名）视为无会话', () => {
    expect(verifyVisitorCookie(VISITOR_ID, SECRET)).toBeNull();
  });

  it('篡改 visitorId 后签名不匹配 → 拒绝', () => {
    const cookie = signVisitorCookie(VISITOR_ID, SECRET);
    const parts = cookie.split('.');
    const tampered = VISITOR_COOKIE_VERSION + '.' + '00000000-0000-4000-8000-000000000000' + '.' + parts[2];
    expect(verifyVisitorCookie(tampered, SECRET)).toBeNull();
  });

  it('篡改签名 → 拒绝', () => {
    const cookie = signVisitorCookie(VISITOR_ID, SECRET);
    expect(verifyVisitorCookie(cookie.slice(0, -1) + (cookie.endsWith('A') ? 'B' : 'A'), SECRET)).toBeNull();
  });

  it('错误密钥 → 拒绝', () => {
    const cookie = signVisitorCookie(VISITOR_ID, SECRET);
    expect(verifyVisitorCookie(cookie, 'another-secret-another-secret-32b')).toBeNull();
  });

  it('版本不符或结构非法 → 拒绝', () => {
    expect(verifyVisitorCookie('v2.' + VISITOR_ID + '.sig', SECRET)).toBeNull();
    expect(verifyVisitorCookie('v1.not-a-uuid.sig', SECRET)).toBeNull();
    expect(verifyVisitorCookie('', SECRET)).toBeNull();
  });

  it('密钥缺失时拒绝签发（不产出无签名 Cookie）', () => {
    expect(() => signVisitorCookie(VISITOR_ID, '')).toThrow();
  });
});
