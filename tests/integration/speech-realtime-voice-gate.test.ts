/**
 * 回归测试：H5 实时语音「能力门控」不得静默禁用实时路径（d5f49d5 回归）。
 *
 * 根因（真实 Chrome 实测）：旧实现用 `window.AudioContext.prototype.audioWorklet` 做原型级硬判定，
 * 该访问器带 brand check，在原型对象上取值抛 `TypeError: Illegal invocation`，
 * 使 `isRealtimeVoiceSupported()` 抛异常 → ChatPage.startRecording 未捕获 → 实时路径被静默跳过，
 * 松手后只剩 HTTP 兜底并显示服务端「语音暂时不可用」文案。
 *
 * 断言：
 *  1. 旧式原型访问器抛异常时，探测不抛且按「可尝试」放行（supported=true）；
 *  2. 缺失 AudioWorkletNode / 非安全上下文 → 明确不支持且给出非空 reason（⇒ 生成可见诊断）；
 *  3. 探测整体抛错时，isRealtimeVoiceSupported() 仍返回 true（绝不静默禁用）；
 *  4. 共享 MediaStream 路径能起会话、不二次 getUserMedia、不 stop 调用方的 tracks。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  isRealtimeVoiceSupported,
  isVoiceSecureContext,
  probeRealtimeVoiceSupport,
  realtimeUnsupportedDiag,
  RealtimeVoiceSession,
} from '../../apps/h5/src/lib/voice-realtime.ts';

type AnyRecord = Record<string, unknown>;

/** 建一个带 brand check 的 AudioContext 假类：原型取值抛 Illegal invocation，实例自有属性正常。 */
function makeBrandCheckedAudioContext() {
  class FakeBrandedAudioContext {
    state = 'running';
    audioWorklet = { addModule: async () => undefined };
  }
  Object.defineProperty(FakeBrandedAudioContext.prototype, 'audioWorklet', {
    configurable: true,
    get() {
      throw new TypeError('Illegal invocation');
    },
  });
  return FakeBrandedAudioContext;
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state = 'running';
  sampleRate = 48000;
  currentTime = 0;
  destination = {};
  constructor() {
    FakeAudioContext.instances.push(this);
  }
  async resume(): Promise<void> {}
  async close(): Promise<void> {
    this.state = 'closed';
  }
  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }
  createBuffer(_channels: number, length: number) {
    return { getChannelData: () => new Float32Array(length), duration: 0 };
  }
  createBufferSource() {
    return { buffer: null, connect: vi.fn(), start: vi.fn() };
  }
}

class FakeAudioWorkletNode {
  port = { onmessage: null as unknown, postMessage: vi.fn() };
  connect = vi.fn();
  constructor(_context: unknown, _name: string, _options: unknown) {}
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  static CLOSED = 3;
  readyState = FakeWebSocket.OPEN;
  binaryType = 'arraybuffer';
  sent: unknown[] = [];
  private listeners: Record<string, Array<(event: unknown) => void>> = {};
  constructor(public readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  addEventListener(type: string, callback: (event: unknown) => void): void {
    (this.listeners[type] ??= []).push(callback);
  }
  send(data: unknown): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit('close', { code: 1000, reason: '' });
  }
  emit(type: string, event: unknown): void {
    for (const callback of this.listeners[type] ?? []) callback(event);
  }
}

// 与真实浏览器一致：audioWorklet 定义在原型链上（in 探测成立），而非实例自有属性。
Object.defineProperty(FakeAudioContext.prototype, 'audioWorklet', {
  configurable: true,
  get() {
    return { addModule: async () => undefined };
  },
});

function makeTrackedStream() {
  const track = { stopped: false, stop: () => { track.stopped = true; } };
  const stream = { getTracks: () => [track], track };
  return stream;
}

function installBrowser(options: AnyRecord = {}, getUserMedia?: ReturnType<typeof vi.fn>): AnyRecord {
  const stream = makeTrackedStream();
  const media = getUserMedia ?? vi.fn(async () => stream);
  const win: AnyRecord = {
    isSecureContext: true,
    WebSocket: FakeWebSocket,
    AudioContext: FakeAudioContext,
    AudioWorkletNode: FakeAudioWorkletNode,
    location: { origin: 'https://h5.example.test' },
    ...options,
  };
  // Node 26 的 globalThis.navigator 是只读 getter，必须用 vi.stubGlobal 覆盖。
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: media }, language: 'zh-CN' });
  vi.stubGlobal('WebSocket', win.WebSocket);
  vi.stubGlobal('AudioWorkletNode', win.AudioWorkletNode);
  return { stream, getUserMedia: media };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  FakeWebSocket.instances = [];
  FakeAudioContext.instances = [];
});

describe('实时语音能力门控（d5f49d5 回归）', () => {
  it('旧式原型访问器抛 Illegal invocation 时：探测不抛，且按「可尝试」放行', () => {
    const AudioContextCtor = makeBrandCheckedAudioContext();
    installBrowser({ AudioContext: AudioContextCtor });

    // 复现旧实现：原型级取值确实抛 Illegal invocation（这正是回归触发点）。
    expect(() => (AudioContextCtor.prototype as AnyRecord).audioWorklet).toThrow(/Illegal invocation/);

    // 新探测：不抛，且因「不确定」而放行（绝不静默禁用实时路径）。
    const probe = probeRealtimeVoiceSupport();
    expect(probe.supported).toBe(true);
    expect(probe.reason).toBeNull();
    expect(isRealtimeVoiceSupported()).toBe(true);

    // 实例级探测同样放行。
    const instance = new AudioContextCtor();
    expect(isRealtimeVoiceSupported(instance as unknown as AudioContext)).toBe(true);
  });

  it('缺失 AudioWorkletNode：明确不支持并给出可生成可见诊断的 reason', () => {
    installBrowser({ AudioWorkletNode: undefined });
    const probe = probeRealtimeVoiceSupport();
    expect(probe.supported).toBe(false);
    expect(probe.reason).toBe('audio_worklet_node_unavailable');
    const diag = realtimeUnsupportedDiag(probe.reason as string);
    expect(diag).toBe('realtime_unsupported:audio_worklet_node_unavailable');
    expect(isRealtimeVoiceSupported()).toBe(false);
  });

  it('非安全上下文：硬门保留，明确不支持（需 HTTPS）', () => {
    installBrowser({ isSecureContext: false });
    expect(isVoiceSecureContext()).toBe(false);
    const probe = probeRealtimeVoiceSupport();
    expect(probe.supported).toBe(false);
    expect(probe.reason).toBe('insecure_context');
    expect(realtimeUnsupportedDiag(probe.reason as string)).toContain('realtime_unsupported:');
  });

  it('探测整体抛错时：isRealtimeVoiceSupported 不抛且返回 true（绝不静默禁用）', () => {
    const throwingCtor = new Proxy(function noop() {}, {
      get(target, property, receiver) {
        if (property === 'prototype') throw new Error('probe boom');
        return Reflect.get(target, property, receiver);
      },
    });
    installBrowser({ AudioContext: throwingCtor });

    const probe = probeRealtimeVoiceSupport();
    expect(probe.supported).toBe(true);
    expect(probe.probeError).toBe('probe boom');
    expect(() => isRealtimeVoiceSupported()).not.toThrow();
    expect(isRealtimeVoiceSupported()).toBe(true);
  });

  it('共享 MediaStream：能起会话、不二次 getUserMedia、不 stop 调用方 tracks', async () => {
    const { stream, getUserMedia } = installBrowser();
    const session = new RealtimeVoiceSession({
      locale: 'zh-CN',
      mediaStream: stream as unknown as MediaStream,
    });

    const startPromise = session.start();
    const socket = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    expect(socket).toBeTruthy();

    await vi.waitFor(() => {
      expect(
        socket.sent.some((item) => typeof item === 'string' && String(item).includes('speech.start')),
      ).toBe(true);
    });

    socket.emit('message', { data: JSON.stringify({ event: 'speech.ready' }) });
    await startPromise;

    expect(session.isReady()).toBe(true);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(stream.track.stopped).toBe(false);

    session.dispose();
    expect(stream.track.stopped).toBe(false); // 调用方共享的流由调用方负责停止
  });
});
