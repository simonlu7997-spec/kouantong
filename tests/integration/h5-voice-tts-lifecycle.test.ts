/**
 * 集成测试：H5 实时语音客户端 TTS 生命周期（ARCH_SPEC §7.9 / 回归守卫）。
 *
 * 复现并锁死「只有文字、听不到语音」的根因：
 *   §7.9 主序列里 tts.start → tts.audio* → tts.end 全在 assistant.text **之后**，
 *   而 stop() 在 assistant.text 时即 resolve。旧实现于 stopRecording 的 finally 里立刻
 *   dispose()（close AudioContext），把随后到达的 TTS 二进制帧整体丢弃。
 *
 * 断言（新契约）：
 *   - stop() resolve 后立即 disposeAfterTts()，AudioContext 仍保持开启；
 *   - 收到 tts.start + 二进制 PCM 时真实创建并 start 了 BufferSource；
 *   - tts.end 后按播放余量延迟释放会话（close AudioContext）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

class FakeWebSocket {
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  readyState = FakeWebSocket.OPEN;
  sent: unknown[] = [];
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  emitMessage(data: unknown): void {
    this.emit('message', { data });
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  readonly sampleRate = 48000;
  readonly destination = {};
  state: 'running' | 'suspended' | 'closed' = 'running';
  currentTime = 0;
  closed = false;
  startedSources = 0;
  readonly audioWorklet = { addModule: async (): Promise<void> => undefined };

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  async resume(): Promise<void> {
    this.state = 'running';
  }

  async close(): Promise<void> {
    this.closed = true;
    this.state = 'closed';
  }

  createBuffer(_channels: number, length: number, sampleRate: number) {
    return {
      duration: length / sampleRate,
      getChannelData: () => new Float32Array(length),
    };
  }

  createBufferSource() {
    return {
      buffer: null as unknown,
      connect: () => undefined,
      start: () => {
        this.startedSources += 1;
      },
    };
  }

  createMediaStreamSource() {
    return { connect: () => undefined, disconnect: () => undefined };
  }
}

class FakeAudioWorkletNode {
  readonly port = { onmessage: null as unknown, postMessage: () => undefined };
}

function fakeStream(): MediaStream {
  return { getTracks: () => [{ stop: () => undefined }] } as unknown as MediaStream;
}

async function loadSessionCtor() {
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.WebSocket = FakeWebSocket;
  globals.AudioContext = FakeAudioContext;
  globals.AudioWorkletNode = FakeAudioWorkletNode;
  const windowStub = {
    WebSocket: FakeWebSocket,
    AudioContext: FakeAudioContext,
    AudioWorkletNode: FakeAudioWorkletNode,
    isSecureContext: true,
    location: { origin: 'http://localhost' },
  };
  // Node 的 globalThis.navigator / window 是只读 getter：用 defineProperty 覆盖。
  for (const [key, value] of [
    ['window', windowStub],
    ['navigator', { mediaDevices: { getUserMedia: async () => fakeStream() } }],
  ] as const) {
    Object.defineProperty(globals, key, { value, configurable: true, writable: true });
  }
  const module = await import('../../apps/h5/src/lib/voice-realtime.ts');
  return module.RealtimeVoiceSession as new (options: Record<string, unknown>) => {
    start: () => Promise<void>;
    stop: () => Promise<unknown>;
    disposeAfterTts: (graceMs?: number) => void;
  };
}

describe('H5 实时语音客户端 TTS 生命周期（§7.9）', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    FakeAudioContext.instances = [];
    vi.useFakeTimers();
  });

  it('assistant.text 后不得立即关闭 AudioContext；tts.start→audio→tts.end 能真实播放并延迟释放', async () => {
    const RealtimeVoiceSession = await loadSessionCtor();
    const session = new RealtimeVoiceSession({ locale: 'zh-CN' });

    const startPromise = session.start();
    const socket = FakeWebSocket.instances[0] as FakeWebSocket;
    expect(socket).toBeDefined();
    socket.emitMessage(JSON.stringify({ event: 'speech.ready', sessionId: 's1' }));
    await startPromise;

    const stopPromise = session.stop();
    // 服务端在 assistant.text 里原子回传结构化结果；stop() 于此刻 resolve。
    socket.emitMessage(JSON.stringify({ event: 'assistant.text', text: '为您找到 3 家宾馆。' }));
    await stopPromise;

    // 调用方（ChatPage.finally）改为请求「TTS 播完后释放」，而非立即 dispose。
    session.disposeAfterTts(15000);
    const ctx = FakeAudioContext.instances[0] as FakeAudioContext;
    expect(ctx.closed).toBe(false);

    // TTS：文本帧边界 + 24kHz PCM 二进制帧。
    socket.emitMessage(JSON.stringify({ event: 'tts.start', sampleRateHz: 24000 }));
    const pcm = new Int16Array(240);
    socket.emitMessage(pcm.buffer);
    expect(ctx.startedSources).toBe(1);

    socket.emitMessage(JSON.stringify({ event: 'tts.end' }));
    expect(ctx.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ctx.closed).toBe(true);
  });

  it('上游始终不发 tts.start：宽限期后释放，不永久占用会话', async () => {
    const RealtimeVoiceSession = await loadSessionCtor();
    const session = new RealtimeVoiceSession({ locale: 'zh-CN' });

    const startPromise = session.start();
    const socket = FakeWebSocket.instances[0] as FakeWebSocket;
    socket.emitMessage(JSON.stringify({ event: 'speech.ready', sessionId: 's2' }));
    await startPromise;
    const stopPromise = session.stop();
    socket.emitMessage(JSON.stringify({ event: 'assistant.text', text: '文本兜底' }));
    await stopPromise;

    session.disposeAfterTts(15000);
    const ctx = FakeAudioContext.instances[0] as FakeAudioContext;
    await vi.advanceTimersByTimeAsync(15000);
    expect(ctx.closed).toBe(true);
  });
});
