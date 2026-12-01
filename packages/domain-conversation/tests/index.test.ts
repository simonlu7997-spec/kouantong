import { describe, expect, it } from 'vitest';

import { moduleDescription, moduleName } from '../src/index';

describe('@ktt/domain-conversation scaffold', () => {
  it('exports its workspace name', () => {
    expect(moduleName).toBe('@ktt/domain-conversation');
  });

  it('documents its responsibility', () => {
    expect(moduleDescription.length).toBeGreaterThan(0);
  });
});
