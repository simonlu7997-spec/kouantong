/**
 * 单元测试：埋点隐私净化、批量接收幂等、日聚合幂等与数据保留（Task 23）。
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  AnalyticsDailyAggregationService,
  AnalyticsIngestService,
  AnalyticsRetentionService,
  sanitizeProperties,
} from '../src/index.ts';
import type {
  AnalyticsDailyMetricRow,
  AnalyticsDailySnapshot,
  AnalyticsEventRepositoryPort,
  AnalyticsEventRow,
} from '../src/index.ts';

const ZERO_SNAPSHOT: AnalyticsDailySnapshot = {
  visitors: 0,
  sessions: 0,
  events: 0,
  merchantResultViews: 0,
  funnel: { conversation: 0, candidates: 0, order: 0, payment: 0 },
  orders: { hotel: 0, shopping: 0 },
  revenue: { gmvFen: 0, commissionFen: 0 },
};

class FakeEventRepository implements AnalyticsEventRepositoryPort {
  rows: AnalyticsEventRow[] = [];
  purged = 0;
  snapshot: AnalyticsDailySnapshot = ZERO_SNAPSHOT;

  async insertBatch(rows: AnalyticsEventRow[]): Promise<number> {
    const seen = new Set(this.rows.map((row) => row.eventId));
    let inserted = 0;
    for (const row of rows) {
      if (seen.has(row.eventId)) continue;
      seen.add(row.eventId);
      this.rows.push(row);
      inserted += 1;
    }
    return inserted;
  }

  async snapshotForDate(): Promise<AnalyticsDailySnapshot> {
    return this.snapshot;
  }

  async purgeEventsBefore(cutoff: Date): Promise<number> {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => row.occurredAt.getTime() >= cutoff.getTime());
    const removed = before - this.rows.length;
    this.purged += removed;
    return removed;
  }
}

class FakeMetricsRepository {
  rows = new Map<string, AnalyticsDailyMetricRow>();

  async upsertMany(rows: AnalyticsDailyMetricRow[]): Promise<void> {
    for (const row of rows) {
      this.rows.set(row.metricName, row);
    }
  }

  async listByDate(): Promise<AnalyticsDailyMetricRow[]> {
    return [...this.rows.values()];
  }
}

function eventInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventId: randomUUID(),
    sessionId: randomUUID(),
    eventName: 'conversation_started',
    occurredAt: '2026-10-09T10:00:00.000Z',
    ...overrides,
  };
}

describe('sanitizeProperties', () => {
  it('移除敏感键并脱敏手机号/证件号', () => {
    const result = sanitizeProperties({
      phone: '13800138000',
      password: 'x',
      note: 'call 13800138000',
      nested: { idCard: '110101199001011234', keep: 1 },
      keep: 'hotel',
      when: '2026-10-09',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.phone).toBeUndefined();
    expect(result.value.password).toBeUndefined();
    expect(result.value.note).toBe('call [redacted]');
    expect((result.value.nested as Record<string, unknown>).idCard).toBeUndefined();
    expect((result.value.nested as Record<string, unknown>).keep).toBe(1);
    expect(result.value.keep).toBe('hotel');
    expect(result.value.when).toBe('2026-10-09');
  });

  it('重构 v2：拒绝转写/自由文本/起终点/坐标', () => {
    const result = sanitizeProperties({
      transcript: '整段语音转写',
      message: '用户输入的自由文本',
      originText: '中哈合作中心北门',
      destinationText: '阿拉木图汽车站',
      latitude: 44.2031,
      longitude: 80.4201,
      keep: 'safe',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.transcript).toBeUndefined();
    expect(result.value.message).toBeUndefined();
    expect(result.value.originText).toBeUndefined();
    expect(result.value.destinationText).toBeUndefined();
    expect(result.value.latitude).toBeUndefined();
    expect(result.value.longitude).toBeUndefined();
    expect(result.value.keep).toBe('safe');
  });

  it('拒绝非对象与超大 payload', () => {
    expect(sanitizeProperties('nope').ok).toBe(false);
    expect(sanitizeProperties([]).ok).toBe(false);
    expect(sanitizeProperties({ blob: 'x'.repeat(5000) }).ok).toBe(false);
  });
});

describe('AnalyticsIngestService', () => {
  it('合法条目接收、非法拒绝、重复计入 duplicates', async () => {
    const events = new FakeEventRepository();
    const service = new AnalyticsIngestService({ events });
    const duplicateId = randomUUID();
    const result = await service.ingest({
      visitorId: randomUUID(),
      channel: 'h5',
      events: [
        eventInput({ eventId: duplicateId }),
        eventInput({ eventId: duplicateId }),
        eventInput({ eventId: 'bad' }),
        eventInput({ eventName: '' }),
      ],
    });
    expect(result).toEqual({ accepted: 1, duplicates: 1, rejected: 2 });
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]?.channel).toBe('h5');
  });
});

describe('AnalyticsDailyAggregationService', () => {
  it('幂等：重复聚合写入同一组指标', async () => {
    const source = new FakeEventRepository();
    const metrics = new FakeMetricsRepository();
    source.snapshot = {
      ...ZERO_SNAPSHOT,
      visitors: 3,
      sessions: 4,
      events: 10,
      merchantResultViews: 2,
      funnel: { conversation: 4, candidates: 3, order: 2, payment: 1 },
    };
    const service = new AnalyticsDailyAggregationService({ source, metrics });
    const first = await service.aggregate('2026-10-09');
    const snapshot = new Map(metrics.rows);
    const second = await service.aggregate('2026-10-09');
    expect(second).toEqual(first);
    expect(metrics.rows.size).toBe(first.metricCount);
    expect(metrics.rows.get('funnel_candidates')?.metricValue).toBe(3);
    expect(metrics.rows.get('sessions')?.metricValue).toBe(4);
    expect(snapshot.size).toBe(metrics.rows.size);
  });
});

describe('AnalyticsRetentionService', () => {
  it('删除超过保留期的明细', async () => {
    const source = new FakeEventRepository();
    source.rows = [
      {
        eventId: randomUUID(),
        visitorId: null,
        sessionId: randomUUID(),
        eventName: 'conversation_started',
        channel: 'h5',
        locale: null,
        merchantId: null,
        businessOrderId: null,
        properties: {},
        occurredAt: new Date('2024-01-01T00:00:00.000Z'),
      },
      {
        eventId: randomUUID(),
        visitorId: null,
        sessionId: randomUUID(),
        eventName: 'conversation_started',
        channel: 'h5',
        locale: null,
        merchantId: null,
        businessOrderId: null,
        properties: {},
        occurredAt: new Date('2026-10-01T00:00:00.000Z'),
      },
    ];
    const service = new AnalyticsRetentionService({ source, clock: { now: () => new Date('2026-10-09T00:00:00.000Z') } });
    const result = await service.purge();
    expect(result.purged).toBe(1);
    expect(source.rows).toHaveLength(1);
  });
});
