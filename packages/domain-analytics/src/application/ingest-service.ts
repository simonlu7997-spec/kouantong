/**
 * @ktt/domain-analytics / application / ingest-service —— 埋点批量接收（ARCH_SPEC §7.3 POST /events/batch）。
 *
 * 逐条幂等：event_id 唯一；非法/涉敏/超限条目计入 rejected，不阻断其余条目；重复 event_id 计入 duplicates。
 * channel 由传输层按鉴权上下文推导后传入（客户端入参不含 channel）。
 */
import { z } from 'zod';
import { BATCH_MAX_EVENTS, EVENT_NAME_MAX_LENGTH } from '../domain/event-names.ts';
import { sanitizeProperties } from '../domain/privacy.ts';
import type {
  AnalyticsChannel,
  AnalyticsEventRepositoryPort,
  AnalyticsEventRow,
  AnalyticsIngestResult,
} from '../ports/index.ts';

const uuidSchema = z.string().uuid();
const localeSchema = z.enum(['zh-CN', 'ru-RU', 'kk-KZ']);
const occurredAtSchema = z.string().datetime({ offset: true });

const eventSchema = z.object({
  eventId: uuidSchema,
  sessionId: uuidSchema,
  eventName: z.string().min(1).max(EVENT_NAME_MAX_LENGTH),
  occurredAt: occurredAtSchema,
  locale: localeSchema.optional(),
  merchantId: uuidSchema.optional(),
  businessOrderId: uuidSchema.optional(),
  properties: z.record(z.string(), z.unknown()).optional(),
});

export interface AnalyticsIngestDeps {
  events: AnalyticsEventRepositoryPort;
}

export interface AnalyticsIngestInput {
  visitorId: string | null;
  channel: AnalyticsChannel;
  events: unknown[];
}

export class AnalyticsIngestService {
  readonly deps: AnalyticsIngestDeps;

  constructor(deps: AnalyticsIngestDeps) {
    this.deps = deps;
  }

  async ingest(input: AnalyticsIngestInput): Promise<AnalyticsIngestResult> {
    const incoming = input.events.slice(0, BATCH_MAX_EVENTS);
    let rejected = 0;
    const rows: AnalyticsEventRow[] = [];
    for (const raw of incoming) {
      const parsed = eventSchema.safeParse(raw);
      if (!parsed.success) {
        rejected += 1;
        continue;
      }
      const sanitized = sanitizeProperties(parsed.data.properties);
      if (!sanitized.ok) {
        rejected += 1;
        continue;
      }
      rows.push({
        eventId: parsed.data.eventId,
        visitorId: input.visitorId,
        sessionId: parsed.data.sessionId,
        eventName: parsed.data.eventName,
        channel: input.channel,
        locale: parsed.data.locale ?? null,
        merchantId: parsed.data.merchantId ?? null,
        businessOrderId: parsed.data.businessOrderId ?? null,
        properties: sanitized.value,
        occurredAt: new Date(parsed.data.occurredAt),
      });
    }
    if (rows.length === 0) return { accepted: 0, duplicates: 0, rejected };
    const inserted = await this.deps.events.insertBatch(rows);
    return { accepted: inserted, duplicates: rows.length - inserted, rejected };
  }
}
