import { describe, expect, it } from 'vitest';

import { moduleDescription, moduleName } from '../src/index';

describe('@ktt/contracts scaffold', () => {
  it('exports its workspace name', () => {
    expect(moduleName).toBe('@ktt/contracts');
  });

  it('documents its responsibility', () => {
    expect(moduleDescription.length).toBeGreaterThan(0);
  });
});
