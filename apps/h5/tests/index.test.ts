import { describe, expect, it } from 'vitest';

import { H5_API_PATHS, H5_APP_NAME, H5_BUSINESS_CARDS, SUPPORTED_LOCALES } from '../src/index';

describe('@ktt/h5 scaffold', () => {
  it('exposes the app identity', () => {
    expect(H5_APP_NAME).toBe('kouantong-h5');
  });

  it('supports zh-CN / ru-RU / kk-KZ', () => {
    expect([...SUPPORTED_LOCALES]).toEqual(['zh-CN', 'ru-RU', 'kk-KZ']);
  });

  it('exposes the three business cards (hotel / shopping / food / leisure)', () => {
    expect(H5_BUSINESS_CARDS).toContain('hotel');
    expect(H5_BUSINESS_CARDS).toContain('shopping');
    expect(H5_BUSINESS_CARDS).toContain('food');
    expect(H5_BUSINESS_CARDS).toContain('leisure');
  });

  it('maps §7.3 conversations / voice / orders endpoints', () => {
    expect(H5_API_PATHS.conversations).toBe('/api/v1/conversations');
    expect(H5_API_PATHS.voiceTranscriptions).toBe('/api/v1/voice/transcriptions');
    expect(H5_API_PATHS.conversationMessages('abc')).toBe('/api/v1/conversations/abc/messages');
    expect(H5_API_PATHS.hotelOrder('abc')).toBe('/api/v1/hotel-orders/abc');
  });
});
