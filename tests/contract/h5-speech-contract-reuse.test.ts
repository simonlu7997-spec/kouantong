/**
 * 契约复用断言（审查 P1-8）：H5 语音客户端必须复用 @ktt/contracts 的共享定义，
 * 不得本地重复手写事件名/错误码字符串，否则协议漂移会「客户端继续编译、运行时静默失配」。
 *
 * 断言（可回归）：
 *   1. 客户端导出的 客户端→服务端 事件名 === 共享 SPEECH_EVENTS（同一来源）；
 *   2. 客户端处理的服务端事件全集 === 由共享 speechServerEventSchema 联合推导的事件名集合；
 *   3. 客户端判定的错误码 === 共享 SPEECH_ERROR_CODES；
 *   4. 源码扫描：voice-realtime.ts / ChatPage.tsx 中不存在硬编码的语音事件名或 KTT_2601/2604 字面量。
 *
 * 另：类型层穷尽性门（REALTIME_HANDLED_SERVER_EVENTS: Record<SpeechServerEvent['event'], true>）
 * 在 pnpm typecheck 中强制「契约新增事件 → 客户端必须同步处理」。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SPEECH_ERROR_CODES,
  SPEECH_EVENTS,
  speechServerEventSchema,
} from '../../packages/contracts/src/speech/index.ts';
import {
  REALTIME_CLIENT_EVENTS,
  REALTIME_ERROR_CODES,
  REALTIME_HANDLED_SERVER_EVENTS,
} from '../../apps/h5/src/lib/voice-realtime.ts';

const H5_SRC = path.resolve(import.meta.dirname, '../../apps/h5/src');

/** 从共享联合 Schema 推导服务端事件名集合（唯一事实来源）。 */
function contractServerEvents(): string[] {
  const union = speechServerEventSchema as unknown as {
    options: Array<{ shape: { event: { value: string } } }>;
  };
  return union.options.map((option) => option.shape.event.value).sort();
}

describe('H5 语音客户端复用共享契约（P1-8）', () => {
  it('客户端→服务端事件名来自共享 SPEECH_EVENTS', () => {
    expect(REALTIME_CLIENT_EVENTS.start).toBe(SPEECH_EVENTS.start);
    expect(REALTIME_CLIENT_EVENTS.end).toBe(SPEECH_EVENTS.end);
  });

  it('处理的服务端事件全集 === 共享 Schema 推导的事件名（无遗漏/无多余）', () => {
    expect(Object.keys(REALTIME_HANDLED_SERVER_EVENTS).sort()).toEqual(contractServerEvents());
  });

  it('客户端判定错误码来自共享 SPEECH_ERROR_CODES', () => {
    expect(REALTIME_ERROR_CODES.unavailable).toBe(SPEECH_ERROR_CODES.unavailable);
    expect(REALTIME_ERROR_CODES.upstreamInterrupted).toBe(SPEECH_ERROR_CODES.upstreamInterrupted);
  });

  it('源码中不存在硬编码的语音事件名或 KTT_2601/2604 字面量', () => {
    const eventLiteral =
      /['"](speech\.(start|end|ready)|asr\.(partial|final)|assistant\.text|tts\.(start|end))['"]/;
    const codeLiteral = /['"]KTT_(2601|2604)['"]/;
    for (const file of ['lib/voice-realtime.ts', 'pages/ChatPage.tsx']) {
      const source = readFileSync(path.join(H5_SRC, file), 'utf8');
      expect(eventLiteral.test(source), file + ' 存在硬编码语音事件名').toBe(false);
      expect(codeLiteral.test(source), file + ' 存在硬编码语音错误码').toBe(false);
    }
  });
});
