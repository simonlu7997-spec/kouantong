import { describe, expect, it } from 'vitest';

import { moduleDescription, moduleName } from '../src/index';

describe('@ktt/domain-analytics scaffold', () => {
  it('exports its workspace name', () => {
    expect(moduleName).toBe('@ktt/domain-analytics');
  });

  it('documents its responsibility', () => {
    expect(moduleDescription.length).toBeGreaterThan(0);
  });
});
