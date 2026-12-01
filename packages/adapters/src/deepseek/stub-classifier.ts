/**
 * @ktt/adapters / deepseek / stub-classifier —— 本地确定性意图分类（测试 / 本地开发 / 离线降级基线）。
 *
 * 与真实实现同契约（IntentClassifierPort）；可用 failNext / respondNext 注入
 * 「模型不可用」「输出非法」两类故障，验证编排层的降级链路。
 */
import { INTENT_WHITELIST, isWhitelistedIntent, ruleClassify } from '@ktt/domain-conversation';
import type { ClassifierInput, Intent, IntentClassifierPort } from '@ktt/domain-conversation';
import { DeepSeekProviderError } from './errors.ts';

interface QueuedResponse {
  value: unknown;
}

function extractDate(text: string): string | null {
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return iso[0];
  const short = /(\d{1,2})\s*(?:月|-|\/)\s*(\d{1,2})/.exec(text);
  if (short && short[1] && short[2]) {
    return '2026-' + short[1].padStart(2, '0') + '-' + short[2].padStart(2, '0');
  }
  return null;
}

export class StubDeepSeekIntentClassifier implements IntentClassifierPort {
  readonly model = 'stub-intent';
  readonly calls: ClassifierInput[] = [];
  private failTimes = 0;
  private failError: DeepSeekProviderError | null = null;
  private readonly queued: QueuedResponse[] = [];

  /** 注入下一次调用的失败（times 次）。 */
  failNext(error: DeepSeekProviderError, times = 1): void {
    this.failTimes = times;
    this.failError = error;
  }

  /** 注入一次「非法/自定义」模型输出，验证严格 Schema 校验与降级。 */
  respondNext(value: unknown): void {
    this.queued.push({ value });
  }

  async classify(input: ClassifierInput): Promise<unknown> {
    this.calls.push(input);
    if (this.failTimes > 0 && this.failError) {
      this.failTimes -= 1;
      throw new DeepSeekProviderError(this.failError.code, this.failError.message, this.failError.details);
    }
    const queued = this.queued.shift();
    if (queued) return queued.value;

    const rules = ruleClassify({ text: input.text, locale: input.locale });
    const intent: Intent = rules.intent ?? 'human_help';
    const confidence = rules.intent ? rules.confidence : 0.2;
    const slots: Record<string, string | number | boolean | null> = {};
    if (intent === 'find_hotel' || intent === 'book_hotel') {
      const dates = input.text.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
      const first = dates[0] ?? extractDate(input.text) ?? null;
      const second = dates[1] ?? null;
      const contextCheckIn = input.context.slotValues.checkIn;
      if (first && second) {
        slots.checkIn = first;
        slots.checkOut = second;
      } else if (first && typeof contextCheckIn === 'string') {
        // 已入住日期 + 新一轮只给一个日期 → 视为退房日期（多轮补齐）。
        slots.checkIn = contextCheckIn;
        slots.checkOut = first;
      } else if (first) {
        slots.checkIn = first;
      }
      if (typeof contextCheckIn === 'string' && !slots.checkIn) slots.checkIn = contextCheckIn;
      if (typeof input.context.slotValues.checkOut === 'string' && !slots.checkOut) {
        slots.checkOut = input.context.slotValues.checkOut as string;
      }
      const rooms = /(\d+)\s*(?:间|room|номер|бөлме)/.exec(input.text);
      if (rooms && rooms[1]) slots.roomCount = Number(rooms[1]);
    }
    if (intent === 'track_order') {
      const order = /([A-Za-z0-9]{8,})/.exec(input.text);
      if (order && order[1]) slots.orderNo = order[1];
    }
    if (intent === 'search_product' || intent === 'translate_short_text') {
      slots[intent === 'search_product' ? 'query' : 'text'] = input.text;
    }
    if (intent === 'call_merchant' || intent === 'navigate_merchant') {
      slots.merchantRef = input.text;
    }
    return {
      intent: isWhitelistedIntent(intent) ? intent : INTENT_WHITELIST[9],
      confidence,
      slots,
      missingRequiredSlots: [],
      safety: rules.safety,
    };
  }
}
