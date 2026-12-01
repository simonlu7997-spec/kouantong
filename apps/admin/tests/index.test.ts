import { describe, expect, it } from 'vitest';

import { ADMIN_APP_NAME } from '../src/index';

describe('@ktt/admin scaffold', () => {
  it('exposes the app identity', () => {
    expect(ADMIN_APP_NAME).toBe('kouantong-admin');
  });
});
