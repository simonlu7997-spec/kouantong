import { describe, expect, it } from 'vitest';

import { API_DEFAULT_PORT, API_SERVICE_NAME, describeService } from '../src/index';

describe('@ktt/api scaffold', () => {
  it('exposes the service identity', () => {
    expect(API_SERVICE_NAME).toBe('kouantong-api');
  });

  it('uses the ARCH_SPEC default port 3100', () => {
    expect(API_DEFAULT_PORT).toBe(3100);
  });

  it('describes itself without throwing', () => {
    expect(describeService()).toContain('kouantong-api');
  });
});
