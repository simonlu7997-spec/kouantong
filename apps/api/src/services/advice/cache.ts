/**
 * @ktt/api / services / advice / cache —— 建议结果缓存（键按设计文档 §6.1）。
 *
 * - 键含 factsHash / audienceBucket / promptVersion / model，事实或版本变化自然失效；
 * - single-flight：同一键并发只跑一次，防止详情页突发穿透；
 * - 只缓存派生文案，不缓存访客标识或原始 prompt。
 */
import { createHash } from 'node:crypto';
import type { AdviceAudience, AdviceFactPack, AdviceLocale, AdviceTargetType } from './types.ts';

export interface AdviceCacheOptions {
  ttlMs: number;
  maxEntries?: number;
  now?: () => number;
}

interface Entry {
  value: unknown;
  expiresAt: number;
}

export class AdviceCache {
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: AdviceCacheOptions) {
    this.ttlMs = options.ttlMs;
    this.maxEntries = options.maxEntries ?? 500;
    this.now = options.now ?? (() => Date.now());
  }

  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs = this.ttlMs): void {
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(key, { value, expiresAt: this.now() + ttlMs });
  }

  /** 同键合并：并发请求共用一个 Promise，失败不缓存。 */
  async run<T>(key: string, producer: () => Promise<T>): Promise<T> {
    const cached = this.get<T>(key);
    if (cached !== undefined) return cached;
    const existing = this.inflight.get(key);
    if (existing) return existing as Promise<T>;
    const task = producer()
      .then((value) => {
        this.set(key, value);
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, task);
    return task;
  }

  clear(): void {
    this.entries.clear();
  }
}

/** 稳定序列化：对象键排序，保证同事实得到同 hash。 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const record = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(record)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + stableStringify(record[key]))
      .join(',') +
    '}'
  );
}

/** 事实包 hash：覆盖事实、比较与来源有效期。 */
export function hashFactPack(pack: AdviceFactPack): string {
  const payload = {
    facts: pack.facts.map((fact) => ({
      id: fact.factId,
      field: fact.field,
      value: fact.value,
      unit: fact.unit ?? null,
      expiresAt: fact.expiresAt ?? null,
    })),
    comparisons: pack.comparisons.map((item) => ({
      id: item.comparisonId,
      kind: item.kind,
      result: item.result,
    })),
    freshness: pack.freshness,
    schemaVersion: pack.schemaVersion,
  };
  return createHash('sha256').update(stableStringify(payload)).digest('hex').slice(0, 16);
}

/** 受众离散化：只保留档位，不含 visitorId/IP。 */
export function audienceBucket(audience: AdviceAudience): string {
  const people = Math.min(20, Math.max(1, Math.round(audience.guestCount ?? audience.headcount ?? 2)));
  const budget = audience.budgetFen ?? null;
  const budgetBucket = budget === null ? 'any' : String(Math.min(10, Math.ceil(budget / 10000)) * 10000);
  const dates = [audience.checkIn ?? '', audience.checkOut ?? ''].join('_');
  const tags = [...audience.preferenceTags].sort().join(',');
  return [String(people), budgetBucket, dates, tags].join('|');
}

export function buildAdviceCacheKey(input: {
  targetType: AdviceTargetType;
  targetId: string;
  locale: AdviceLocale;
  factsHash: string;
  audienceBucket: string;
  promptVersion: string;
  model: string;
}): string {
  return [
    'advice:v1',
    input.targetType,
    input.targetId,
    input.locale,
    input.factsHash,
    input.audienceBucket,
    input.promptVersion,
    input.model,
  ].join(':');
}
