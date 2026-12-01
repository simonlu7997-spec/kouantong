import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ENV_KEYS, envShape, parseEnv } from '../src/index';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE_PATH = path.resolve(here, '../../../config/.env.example');

function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    result[key] = line.slice(separator + 1).trim();
  }
  return result;
}

describe('config/.env.example', () => {
  const content = readFileSync(EXAMPLE_PATH, 'utf8');
  const parsed = parseDotEnv(content);

  it('documents every variable in the schema', () => {
    const missing = ENV_KEYS.filter((key) => !(key in parsed));
    expect(missing).toEqual([]);
  });

  it('contains no undocumented variables', () => {
    const known = new Set(Object.keys(envShape));
    const unknown = Object.keys(parsed).filter((key) => !known.has(key));
    expect(unknown).toEqual([]);
  });

  it('declares each variable at most once', () => {
    const seen = new Set<string>();
    const duplicates: string[] = [];
    for (const key of Object.keys(parsed)) {
      if (seen.has(key)) duplicates.push(key);
      seen.add(key);
    }
    expect(duplicates).toEqual([]);
  });

  it('is itself valid under development defaults', () => {
    const env = parseEnv(parsed);
    expect(env.NODE_ENV).toBe('development');
    expect(env.KTT_ENV).toBe('local');
    expect(env.API_PORT).toBe(3100);
  });
});
