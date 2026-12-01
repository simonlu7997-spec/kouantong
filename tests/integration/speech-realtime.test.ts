/**
 * 集成测试：实时语音 WebSocket 网关（ARCH_SPEC §7.9 / Task 25）。
 *
 * 覆盖：
 *  - 正常主序列 start→ready→audio*→partial*→end→final→assistant.text→tts.start→audio*→tts.end（可注入假上游）；
 *  - 坏帧 → KTT_2602；顺序错乱/重复开始/结束后发帧 → KTT_2603；上游中断 → KTT_2604；
 *  - 语音失败（TTS/上游/LLM）必须保留文本兜底，不阻断核心旅程；
 *  - 鉴权：无 Cookie/Bearer → 拒绝（HTTP KTT_1001）；Query String 传令牌 → 拒绝（HTTP KTT_1000）；
 *    Cookie / 小程序 Bearer 放行；会话 TTL 超时清理。
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  RealtimeUpstreamError,
  SpeechRealtimeGatewayService,
  systemClock,
  type AsrUpstreamEvents,
  type AsrUpstreamSession,
  type RealtimeSpeechUpstreamPort,
  type ReplyGeneratorPort,
  type SpeechLocale,
  type TtsUpstreamSession,
} from '../../packages/domain-communication/src/index.ts';
import { SPEECH_EVENTS, SPEECH_ERROR_CODES } from '../../packages/contracts/src/index.ts';
import { signAccessToken, signVisitorCookie } from '../../packages/domain-identity/src/index.ts';
import { VISITOR_ROLE } from '../../apps/api/src/plugins/auth.ts';
import {
  buildSpeechGatewayTestServer,
  eventNames,
  openSpeechSocket,
  recordSocket,
  type SpeechGatewayTestServer,
} from '../../apps/api/src/testing/speech-gateway-harness.ts';

const ACCESS_TOKEN_SECRET = 'test-secret-test-secret-test-secret-32';
const VISITOR_COOKIE_SECRET = 'test-visitor-cookie-secret-test-secret-32';
const VISITOR_ID = '11111111-1111-4111-8111-111111111111';
const AUDIO_FRAME = Buffer.alloc(1280, 1);

class FakeAsrSession implements AsrUpstreamSession {
  readonly audio: Buffer[] = [];
  aborted = false;
  constructor(
    private readonly events: AsrUpstreamEvents,
    private readonly options: {
      finalText: string;
      locales: SpeechLocale[];
      failFinish?: boolean;
      errorAfterFirstFrame?: boolean;
    },
  ) {}

  appendAudio(pcm: Buffer): void {
    if (this.aborted) return;
    this.audio.push(pcm);
    if (this.audio.length === 1) this.events.onPartial(this.options.finalText.slice(0, 2), this.options.locales);
    if (this.options.errorAfterFirstFrame) {
      this.events.onError(new RealtimeUpstreamError('KTT_2604', '上游实时流中断', { fatal: true, retryable: true }));
    }
  }

  finish(): Promise<void> {
    if (this.options.failFinish) {
      return Promise.reject(new RealtimeUpstreamError('KTT_2604', '上游实时流中断', { fatal: true, retryable: true }));
    }
    this.events.onFinal(this.options.finalText, this.options.locales, 0.96);
    return Promise.resolve();
  }

  abort(): void {
    this.aborted = true;
  }
}

class FakeUpstream implements RealtimeSpeechUpstreamPort {
  readonly providerName = 'stub' as const;
  available = true;
  finalText = '找宾馆 十月十号入住两个人';
  locales: SpeechLocale[] = ['zh-CN'];
  failFinish = false;
  errorAfterFirstFrame = false;
  ttsFail = false;
  ttsChunks = 2;
  asr: FakeAsrSession | null = null;

  isAvailable(): boolean {
    return this.available;
  }

  async openAsrSession(input: { events: AsrUpstreamEvents }): Promise<AsrUpstreamSession> {
    const session = new FakeAsrSession(input.events, {
      finalText: this.finalText,
      locales: this.locales,
      ...(this.failFinish ? { failFinish: true } : {}),
      ...(this.errorAfterFirstFrame ? { errorAfterFirstFrame: true } : {}),
    });
    this.asr = session;
    return session;
  }

  async openTtsSession(): Promise<TtsUpstreamSession> {
    const chunks = this.ttsChunks;
    const fail = this.ttsFail;
    return {
      encoding: 'pcm_s16le',
      sampleRateHz: 24000,
      channels: 1,
      abort: () => undefined,
      synthesize: async (_text: string, onAudio: (chunk: Buffer) => void) => {
        if (fail) throw new RealtimeUpstreamError('KTT_2601', '语音服务不可用', { fatal: false, retryable: true });
        for (let index = 0; index < chunks; index += 1) onAudio(Buffer.alloc(480));
        return { durationMs: 20 };
      },
    };
  }
}

const replies: ReplyGeneratorPort = {
  async reply(input) {
    return { text: '为您找到 3 家宾馆，请选择。', locale: input.locale, fallback: false };
  },
};

const failingReplies: ReplyGeneratorPort = {
  async reply() {
    throw new Error('llm down');
  },
};

function makeGateway(upstream: RealtimeSpeechUpstreamPort, replyPort: ReplyGeneratorPort = replies, ttl = 30) {
  return new SpeechRealtimeGatewayService({
    upstream,
    replies: replyPort,
    clock: systemClock,
    ids: { next: () => randomUUID() },
    sessionTtlSeconds: ttl,
  });
}

let server: SpeechGatewayTestServer;

beforeAll(async () => {
  server = await buildSpeechGatewayTestServer({
    gateway: makeGateway(new FakeUpstream()),
    accessTokenSecret: ACCESS_TOKEN_SECRET,
    visitorCookieSecret: VISITOR_COOKIE_SECRET,
  });
});

afterAll(async () => {
  await server.close();
});

function startEvent(overrides: Record<string, unknown> = {}) {
  return {
    event: 'speech.start',
    requestId: 'req-' + randomUUID(),
    locale: 'zh-CN',
    audio: { encoding: 'pcm_s16le', sampleRateHz: 16000, bitsPerSample: 16, channels: 1 },
    tts: { enabled: true, locale: 'zh-CN' },
    ...overrides,
  };
}

const VISITOR_COOKIE = 'kt_vid=' + signVisitorCookie(VISITOR_ID, VISITOR_COOKIE_SECRET);

describe('实时语音网关（§7.9）', () => {
  it('主序列：ready→partial→final→assistant.text→tts.start/audio/end', { timeout: 15000 }, async () => {
    const { socket } = await openSpeechSocket({ url: server.url, cookie: VISITOR_COOKIE });
    expect(socket).not.toBeNull();
    const recorded = recordSocket(socket as never);
    recorded.sendJson(startEvent());
    await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
    recorded.sendBinary(AUDIO_FRAME);
    recorded.sendBinary(AUDIO_FRAME);
    await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.asrPartial));
    recorded.sendJson({ event: 'speech.end', requestId: 'req-end', reason: 'user_stop' });
    await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ttsEnd));
    await recorded.waitForClose();

    const names = eventNames(recorded.events);
    expect(names[0]).toBe(SPEECH_EVENTS.ready);
    expect(names).toContain(SPEECH_EVENTS.asrPartial);
    expect(names).toContain(SPEECH_EVENTS.asrFinal);
    expect(names).toContain(SPEECH_EVENTS.assistantText);
    expect(names).toContain(SPEECH_EVENTS.ttsStart);
    expect(names).toContain(SPEECH_EVENTS.ttsEnd);
    // 顺序：ready < partial < final < assistant.text < tts.start < tts.end
    expect(names.indexOf(SPEECH_EVENTS.asrFinal)).toBeGreaterThan(names.indexOf(SPEECH_EVENTS.asrPartial));
    expect(names.indexOf(SPEECH_EVENTS.assistantText)).toBeGreaterThan(names.indexOf(SPEECH_EVENTS.asrFinal));
    expect(names.indexOf(SPEECH_EVENTS.ttsStart)).toBeGreaterThan(names.indexOf(SPEECH_EVENTS.assistantText));
    expect(names.indexOf(SPEECH_EVENTS.ttsEnd)).toBeGreaterThan(names.indexOf(SPEECH_EVENTS.ttsStart));
    expect(recorded.binary.length).toBeGreaterThanOrEqual(2);

    const ready = recorded.events.find((event) => event.event === SPEECH_EVENTS.ready) as Record<string, unknown>;
    expect(ready.provider).toBe('stub');
    expect(ready.acceptedAudio).toMatchObject({ encoding: 'pcm_s16le', sampleRateHz: 16000, channels: 1 });
    const finalEvent = recorded.events.find((event) => event.event === SPEECH_EVENTS.asrFinal) as Record<string, unknown>;
    expect(finalEvent.text).toBe('找宾馆 十月十号入住两个人');
    expect(finalEvent.detectedLocales).toEqual(['zh-CN']);
    const assistant = recorded.events.find((event) => event.event === SPEECH_EVENTS.assistantText) as Record<string, unknown>;
    expect(assistant.text).toBe('为您找到 3 家宾馆，请选择。');
    expect(assistant.fallback).toBe(false);
  });

  it('坏帧（奇数字节/超长）→ KTT_2602，非致命', { timeout: 15000 }, async () => {
    const { socket } = await openSpeechSocket({ url: server.url, cookie: VISITOR_COOKIE });
    const recorded = recordSocket(socket as never);
    recorded.sendJson(startEvent());
    await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
    recorded.sendBinary(Buffer.alloc(3));
    await recorded.waitFor((events) =>
      events.some((event) => (event.error as Record<string, unknown> | undefined)?.code === SPEECH_ERROR_CODES.badFrame),
    );
    const error = recorded.events.find(
      (event) => (event.error as Record<string, unknown> | undefined)?.code === SPEECH_ERROR_CODES.badFrame,
    ) as Record<string, unknown>;
    expect(error.fatal).toBe(false);

    recorded.sendBinary(Buffer.alloc(4000));
    await recorded.waitFor((events) => events.filter((event) => event.event === SPEECH_EVENTS.error).length >= 2);
    recorded.close();
    await recorded.waitForClose();
  });

  it('顺序错乱：开始前发音频 → KTT_2603 致命', { timeout: 15000 }, async () => {
    const { socket } = await openSpeechSocket({ url: server.url, cookie: VISITOR_COOKIE });
    const recorded = recordSocket(socket as never);
    recorded.sendBinary(AUDIO_FRAME);
    await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.error));
    const error = recorded.events[0] as Record<string, unknown>;
    expect((error.error as Record<string, unknown>).code).toBe(SPEECH_ERROR_CODES.outOfOrder);
    expect(error.fatal).toBe(true);
    await recorded.waitForClose();
  });

  it('重复 speech.start → KTT_2603', { timeout: 15000 }, async () => {
    const { socket } = await openSpeechSocket({ url: server.url, cookie: VISITOR_COOKIE });
    const recorded = recordSocket(socket as never);
    recorded.sendJson(startEvent());
    await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
    recorded.sendJson(startEvent());
    await recorded.waitFor((events) =>
      events.some((event) => (event.error as Record<string, unknown> | undefined)?.code === SPEECH_ERROR_CODES.outOfOrder),
    );
    await recorded.waitForClose();
  });

  it('上游中断（finish 失败）→ KTT_2604 且保留文本兜底', { timeout: 15000 }, async () => {
    const upstream = new FakeUpstream();
    upstream.failFinish = true;
    const server2 = await buildSpeechGatewayTestServer({
      gateway: makeGateway(upstream),
      accessTokenSecret: ACCESS_TOKEN_SECRET,
      visitorCookieSecret: VISITOR_COOKIE_SECRET,
    });
    try {
      const { socket } = await openSpeechSocket({ url: server2.url, cookie: VISITOR_COOKIE });
      const recorded = recordSocket(socket as never);
      recorded.sendJson(startEvent());
      await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
      recorded.sendBinary(AUDIO_FRAME);
      recorded.sendJson({ event: 'speech.end', requestId: 'req-end', reason: 'user_stop' });
      await recorded.waitFor((events) =>
        events.some((event) => (event.error as Record<string, unknown> | undefined)?.code === SPEECH_ERROR_CODES.upstreamInterrupted),
      );
      const error = recorded.events.find(
        (event) => (event.error as Record<string, unknown> | undefined)?.code === SPEECH_ERROR_CODES.upstreamInterrupted,
      ) as Record<string, unknown>;
      expect(error.retryable).toBe(true);
      const details = (error.error as Record<string, unknown>).details as Record<string, unknown>;
      expect(Array.isArray(details.fallbackShortcuts)).toBe(true);
      expect(eventNames(recorded.events)).not.toContain(SPEECH_EVENTS.assistantText);
      await recorded.waitForClose();
    } finally {
      await server2.close();
    }
  });

  it('流中上游错误 → KTT_2604', { timeout: 15000 }, async () => {
    const upstream = new FakeUpstream();
    upstream.errorAfterFirstFrame = true;
    const server2 = await buildSpeechGatewayTestServer({
      gateway: makeGateway(upstream),
      accessTokenSecret: ACCESS_TOKEN_SECRET,
      visitorCookieSecret: VISITOR_COOKIE_SECRET,
    });
    try {
      const { socket } = await openSpeechSocket({ url: server2.url, cookie: VISITOR_COOKIE });
      const recorded = recordSocket(socket as never);
      recorded.sendJson(startEvent());
      await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
      recorded.sendBinary(AUDIO_FRAME);
      await recorded.waitFor((events) =>
        events.some((event) => (event.error as Record<string, unknown> | undefined)?.code === SPEECH_ERROR_CODES.upstreamInterrupted),
      );
      await recorded.waitForClose();
    } finally {
      await server2.close();
    }
  });

  it('TTS 失败：assistant.text 仍送达，错误非致命（文本兜底）', { timeout: 15000 }, async () => {
    const upstream = new FakeUpstream();
    upstream.ttsFail = true;
    const server2 = await buildSpeechGatewayTestServer({
      gateway: makeGateway(upstream),
      accessTokenSecret: ACCESS_TOKEN_SECRET,
      visitorCookieSecret: VISITOR_COOKIE_SECRET,
    });
    try {
      const { socket } = await openSpeechSocket({ url: server2.url, cookie: VISITOR_COOKIE });
      const recorded = recordSocket(socket as never);
      recorded.sendJson(startEvent());
      await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
      recorded.sendBinary(AUDIO_FRAME);
      recorded.sendJson({ event: 'speech.end', requestId: 'req-end', reason: 'user_stop' });
      await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ttsStart));
      await recorded.waitFor((events) =>
        events.some((event) => (event.error as Record<string, unknown> | undefined)?.code === SPEECH_ERROR_CODES.unavailable),
      );
      const names = eventNames(recorded.events);
      expect(names).toContain(SPEECH_EVENTS.assistantText);
      expect(names).not.toContain(SPEECH_EVENTS.ttsEnd);
      const error = recorded.events.find(
        (event) => (event.error as Record<string, unknown> | undefined)?.code === SPEECH_ERROR_CODES.unavailable,
      ) as Record<string, unknown>;
      expect(error.fatal).toBe(false);
      await recorded.waitForClose();
    } finally {
      await server2.close();
    }
  });

  it('LLM 失败：assistant.text fallback=true，文本兜底不阻断', { timeout: 15000 }, async () => {
    const server2 = await buildSpeechGatewayTestServer({
      gateway: makeGateway(new FakeUpstream(), failingReplies),
      accessTokenSecret: ACCESS_TOKEN_SECRET,
      visitorCookieSecret: VISITOR_COOKIE_SECRET,
    });
    try {
      const { socket } = await openSpeechSocket({ url: server2.url, cookie: VISITOR_COOKIE });
      const recorded = recordSocket(socket as never);
      recorded.sendJson(startEvent({ tts: { enabled: false } }));
      await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
      recorded.sendBinary(AUDIO_FRAME);
      recorded.sendJson({ event: 'speech.end', requestId: 'req-end', reason: 'user_stop' });
      await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.assistantText));
      const assistant = recorded.events.find((event) => event.event === SPEECH_EVENTS.assistantText) as Record<string, unknown>;
      expect(assistant.fallback).toBe(true);
      expect(String(assistant.text).length).toBeGreaterThan(0);
      expect(eventNames(recorded.events)).not.toContain(SPEECH_EVENTS.ttsStart);
      await recorded.waitForClose();
    } finally {
      await server2.close();
    }
  });

  it('client_cancel：中止会话，不触发 assistant.text/tts', { timeout: 15000 }, async () => {
    const { socket } = await openSpeechSocket({ url: server.url, cookie: VISITOR_COOKIE });
    const recorded = recordSocket(socket as never);
    recorded.sendJson(startEvent());
    await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
    recorded.sendBinary(AUDIO_FRAME);
    recorded.sendJson({ event: 'speech.end', requestId: 'req-end', reason: 'client_cancel' });
    await recorded.waitForClose();
    const names = eventNames(recorded.events);
    expect(names).not.toContain(SPEECH_EVENTS.asrFinal);
    expect(names).not.toContain(SPEECH_EVENTS.assistantText);
    expect(names).not.toContain(SPEECH_EVENTS.ttsStart);
  });

  it('会话 TTL 超时：中止并返回 KTT_2603（致命）', { timeout: 15000 }, async () => {
    const server2 = await buildSpeechGatewayTestServer({
      gateway: makeGateway(new FakeUpstream(), replies, 1),
      accessTokenSecret: ACCESS_TOKEN_SECRET,
      visitorCookieSecret: VISITOR_COOKIE_SECRET,
    });
    try {
      const { socket } = await openSpeechSocket({ url: server2.url, cookie: VISITOR_COOKIE });
      const recorded = recordSocket(socket as never);
      recorded.sendJson(startEvent());
      await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
      await recorded.waitFor(
        (events) => events.some((event) => event.event === SPEECH_EVENTS.error),
        12000,
      );
      const error = recorded.events.find((event) => event.event === SPEECH_EVENTS.error) as Record<string, unknown>;
      expect((error.error as Record<string, unknown>).code).toBe(SPEECH_ERROR_CODES.outOfOrder);
      expect(error.fatal).toBe(true);
      await recorded.waitForClose();
    } finally {
      await server2.close();
    }
  });
});

describe('实时语音鉴权（§7.9）', () => {
  it('无 Cookie/Bearer → HTTP 401 KTT_1001（拒绝升级）', { timeout: 15000 }, async () => {
    const { socket, handshake } = await openSpeechSocket({ url: server.url });
    expect(socket).toBeNull();
    expect(handshake?.status).toBe(401);
    expect(handshake?.body).toContain('KTT_1001');
  });

  it('Query String 传令牌 → HTTP 400 KTT_1000（必须被拒）', { timeout: 15000 }, async () => {
    const { socket, handshake } = await openSpeechSocket({ url: server.url, query: 'token=abc123' });
    expect(socket).toBeNull();
    expect(handshake?.status).toBe(400);
    expect(handshake?.body).toContain('KTT_1000');
  });

  it('小程序 Bearer 访客令牌 → 放行升级', { timeout: 15000 }, async () => {
    const token = signAccessToken(
      { sub: VISITOR_ID, role: VISITOR_ROLE, merchantId: null, sid: randomUUID() },
      ACCESS_TOKEN_SECRET,
      900,
      new Date(),
    );
    const { socket } = await openSpeechSocket({ url: server.url, bearer: token });
    expect(socket).not.toBeNull();
    const recorded = recordSocket(socket as never);
    recorded.sendJson(startEvent());
    await recorded.waitFor((events) => events.some((event) => event.event === SPEECH_EVENTS.ready));
    recorded.close();
    await recorded.waitForClose();
  });

  it('无效 Bearer 且无 Cookie → 拒绝', { timeout: 15000 }, async () => {
    const { socket, handshake } = await openSpeechSocket({ url: server.url, bearer: 'not-a-jwt' });
    expect(socket).toBeNull();
    expect(handshake?.status).toBe(401);
  });
});
