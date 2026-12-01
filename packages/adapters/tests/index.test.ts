import { describe, expect, it } from 'vitest';

import { moduleDescription, moduleName } from '../src/index';

describe('@ktt/adapters scaffold', () => {
  it('exports its workspace name', () => {
    expect(moduleName).toBe('@ktt/adapters');
  });

  it('documents its responsibility', () => {
    expect(moduleDescription.length).toBeGreaterThan(0);
  });
});
