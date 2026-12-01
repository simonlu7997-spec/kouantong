/**
 * @ktt/h5 / lib / voice-realtime —— 实时语音客户端（ARCH_SPEC §7.9 / Task 25）。
 *
 * 麦克风经 AudioWorklet 采集（非 ScriptProcessor），重采样为 16kHz/16bit/PCM/单声道后
 * 按 40ms（1280 bytes）二进制帧流式上传；接收 asr.partial/asr.final/assistant.text，
 * 并把 tts.audio 二进制块按 PCM 流式播放。任何失败都返回给调用方以便回退文字/快捷短语。
 */
import type { Locale } from '@ktt/i18n';
// P1-8：语音 WS 的事件名、错误码与帧 Schema 一律复用 @ktt/contracts（唯一事实来源），
// 客户端**不再**硬编码任何事件名字符串，接收帧先经共享 Zod Schema 运行时解析。
import {
  SPEECH_AUDIO_ENCODING,
  SPEECH_BITS_PER_SAMPLE,
  SPEECH_CHANNELS,
  SPEECH_ERROR_CODES,
  SPEECH_EVENTS,
  SPEECH_SAMPLE_RATE_HZ,
  speechServerEventSchema,
  type SpeechEndReason,
  type SpeechServerEvent,
} from '@ktt/contracts/speech';
import type { Choice, ConversationMessageData } from './api.ts';
import workletUrl from './pcm-capture-worklet.js?url';

export const REALTIME_SAMPLE_RATE_HZ = 16000;

/** 客户端 → 服务端事件名（来自共享契约，禁止本地字符串）。 */
export const REALTIME_CLIENT_EVENTS = {
  start: SPEECH_EVENTS.start,
  end: SPEECH_EVENTS.end,
} as const;

/**
 * 编译期穷尽性门（P1-8）：键为共享契约的服务端事件全集。
 * 契约新增/重命名服务端事件时此 Record 缺键 → typecheck 失败，强制客户端同步处理，
 * 消除「客户端继续编译、运行时静默失配」的协议漂移。
 */
export const REALTIME_HANDLED_SERVER_EVENTS: Record<SpeechServerEvent['event'], true> = {
  [SPEECH_EVENTS.ready]: true,
  [SPEECH_EVENTS.asrPartial]: true,
  [SPEECH_EVENTS.asrFinal]: true,
  [SPEECH_EVENTS.assistantText]: true,
  [SPEECH_EVENTS.ttsStart]: true,
  [SPEECH_EVENTS.ttsEnd]: true,
  [SPEECH_EVENTS.error]: true,
};

/** 客户端判定的错误码（与共享定义同一来源；禁止本地字面量）。 */
export const REALTIME_ERROR_CODES = {
  unavailable: SPEECH_ERROR_CODES.unavailable,
  upstreamInterrupted: SPEECH_ERROR_CODES.upstreamInterrupted,
} as const;

function isHandledServerEvent(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(REALTIME_HANDLED_SERVER_EVENTS, name);
}

/** 从任意帧中安全读取 event 名（仅用于诊断，绝不抛出）。 */
function readEventName(value: unknown): string {
  if (value !== null && typeof value === 'object') {
    const event = (value as { event?: unknown }).event;
    if (typeof event === 'string') return event;
  }
  return 'unknown';
}
const FRAME_SAMPLES = 640; // 40ms @16k
const FRAME_BYTES = FRAME_SAMPLES * 2;
/**
 * speech.ready 的等待上限。服务端在回 speech.ready 之前必须先建好上游 ASR 会话
 * （DashScope 实测 ~3s），因此旧的 1200ms 在真实链路上必然超时 → 静默回退 HTTP。
 * 这里给上游握手留足余量；超时只影响实时通道，录音/HTTP 兜底不受影响。
 */
export const DEFAULT_CONNECT_TIMEOUT_MS = 9000;

/**
 * 实时通道启动失败的结构化错误：code（失败原因）+ detail（失败步骤/socket 状态/URL）。
 * 绝不静默吞掉 —— 调用方必须把它写进 console 与 UI 诊断位。
 */
export class RealtimeVoiceStartError extends Error {
  readonly code: string;
  readonly detail: string;

  constructor(code: string, detail = '') {
    super(detail ? code + ' | ' + detail : code);
    this.name = 'RealtimeVoiceStartError';
    this.code = code;
    this.detail = detail;
  }
}

/** Sentry 式日志：开发者可在 console 一眼看出「哪一步」失败以及目标 URL。 */
function reportRealtimeFailure(error: RealtimeVoiceStartError): void {
  console.error('[ktt:voice-realtime] session.start failed', {
    code: error.code,
    detail: error.detail,
    url: safeRealtimeUrl(),
  });
}

/**
 * 非安全上下文（http/LAN IP）判定：麦克风与 AudioWorklet 在此环境被浏览器禁用，
 * 必须明确提示「需要 HTTPS」，绝不能把它误报成麦克风权限问题。
 */
export function isVoiceSecureContext(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext === true;
}

/** 实时通道能力探测结果：supported=false 时 reason 必为非空字符串（供 UI 写可见诊断）。 */
export interface RealtimeVoiceSupportProbe {
  supported: boolean;
  /** 判不支持的原因（supported=true 时为 null）。 */
  reason: string | null;
  /** 探测本身异常时的补充信息；此时按「可尝试」处理（supported 仍为 true）。 */
  probeError?: string;
}

/** 「判不支持」时写入诊断位的可见标签。UI 必须展示，绝不静默跳过实时路径。 */
export function realtimeUnsupportedDiag(reason: string): string {
  return 'realtime_unsupported:' + reason;
}

/**
 * 实时语音能力探测（实例级优先；**绝不因探测本身禁用实时路径**）。
 *
 * ⚠️ 回归根因（d5f49d5）：旧实现直接取 `window.AudioContext.prototype.audioWorklet`。
 * `audioWorklet` 是定义在 `BaseAudioContext.prototype` 上、带 brand check 的访问器，
 * 在原型对象上取值会抛 `TypeError: Illegal invocation`（真实 Chrome 实测），
 * 于是 `isRealtimeVoiceSupported()` 抛异常 → 实时路径被静默跳过 → 只剩 HTTP 兜底。
 *
 * 这里改用 `in` 运算符（**不触发**访问器）+ try/catch：优先在真实实例上探测，
 * 其次在原型链上探测；任何异常/不确定都视为「可尝试」（supported=true），
 * 交给真正的 start() 去给出结构化失败原因。
 *
 * @param context 可选：手势内预建的 AudioContext 实例（只读探测，无副作用）。
 */
export function probeRealtimeVoiceSupport(context?: AudioContext | null): RealtimeVoiceSupportProbe {
  if (typeof window === 'undefined') return { supported: false, reason: 'no_window' };
  if (typeof window.WebSocket === 'undefined') return { supported: false, reason: 'no_websocket' };
  if (typeof window.AudioContext === 'undefined') return { supported: false, reason: 'no_audiocontext' };
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return { supported: false, reason: 'no_getusermedia' };
  }
  // 非安全上下文（http/LAN）：getUserMedia/AudioWorklet 均不可用 → 硬门，明确提示需要 HTTPS。
  if (!isVoiceSecureContext()) return { supported: false, reason: 'insecure_context' };
  // 采集依赖 AudioWorklet（ScriptProcessor 已废弃）。用 `in` 探测（不触发访问器），
  // 优先真实实例、其次原型链；探测异常一律按「可尝试」处理。
  try {
    const holder: object | null = context ?? window.AudioContext.prototype;
    if (!holder || !('audioWorklet' in holder)) {
      return { supported: false, reason: 'audio_worklet_unavailable' };
    }
    if (typeof window.AudioWorkletNode === 'undefined') {
      return { supported: false, reason: 'audio_worklet_node_unavailable' };
    }
    return { supported: true, reason: null };
  } catch (error) {
    return {
      supported: true,
      reason: null,
      probeError: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * 布尔便捷封装（向后兼容）。**保证不抛出**：探测异常时返回 true（可尝试），
 * 避免调用方因探测本身而中断录音流程。
 */
export function isRealtimeVoiceSupported(context?: AudioContext | null): boolean {
  try {
    return probeRealtimeVoiceSupport(context).supported;
  } catch {
    return true;
  }
}

/**
 * iOS/Safari 只在「用户手势」内允许创建或恢复 AudioContext，否则会一直 suspended（录音无声/失败）。
 * 由 UI 在 pointerdown 的同步路径调用（VoiceButton → ChatPage.startRecording），真正启动采集时复用该实例。
 */
let primedAudioContext: AudioContext | null = null;

export function primeRealtimeAudio(): AudioContext | null {
  if (typeof window === 'undefined' || typeof window.AudioContext === 'undefined') return null;
  try {
    primedAudioContext ??= new window.AudioContext();
    if (primedAudioContext.state === 'suspended') void primedAudioContext.resume();
    return primedAudioContext;
  } catch (error) {
    // 不再静默（审查 P1-7）：手势内预建失败会退回普通创建路径，需在 console 可见。
    console.warn('[ktt:voice-realtime] primeRealtimeAudio failed; falling back to plain AudioContext', {
      reason: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** 取回手势内预建的上下文（一次性）；已被关闭或不存在则返回 null。 */
function takePrimedAudioContext(): AudioContext | null {
  const context = primedAudioContext;
  primedAudioContext = null;
  return context && context.state !== 'closed' ? context : null;
}

/** 握手使用同源 Cookie，令牌绝不进 Query String（§7.9）。 */
export function realtimeVoiceUrl(): string {
  const explicit = import.meta.env.VITE_VOICE_WS_URL as string | undefined;
  if (explicit) return explicit;
  const apiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
  if (apiBase.startsWith('http')) {
    return apiBase.replace(/^http/, 'ws') + '/api/v1/voice/realtime';
  }
  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1';
  return origin.replace(/^http/, 'ws') + '/api/v1/voice/realtime';
}

/** realtimeVoiceUrl 的容错版本（仅供诊断信息使用，绝不抛出）。 */
function safeRealtimeUrl(): string {
  try {
    return realtimeVoiceUrl();
  } catch (error) {
    console.warn('[ktt:voice-realtime] realtimeVoiceUrl() threw; using placeholder for diagnostics', {
      reason: error instanceof Error ? error.message : String(error),
    });
    return 'unknown';
  }
}

export interface RealtimeVoiceCallbacks {
  onPartial?: (text: string) => void;
  onAssistantText?: (text: string) => void;
  onError?: (code: string) => void;
  /**
   * 结构化客户端诊断（审查 P1-7）：协议漂移/帧解析失败/收尾异常等**非致命**失败必须可见
   * （UI 走既有 voice-diag 位）。绝不因诊断回调抛错而中断语音流程。
   */
  onDiagnostic?: (code: string, detail: string) => void;
}

/**
 * §7.9 结构化结果：字段与 §7.3 `POST /conversations/:id/messages` 响应同名同义（choices 最多 3）。
 * 存在时调用方直接渲染；缺省表示旧服务端 → 调用方按原 HTTP 路径降级。
 */
export interface RealtimeStructuredResult {
  conversationId: string;
  assistantMessage: ConversationMessageData['assistantMessage'];
  state: string;
  intent: string | null;
  missingSlots: string[];
  choices: Choice[];
  fallback: boolean;
}

export interface RealtimeVoiceResult {
  text: string;
  assistantText: string | null;
  /** 结构化结果；null 表示需走 HTTP 降级（旧服务端或连接在结构化结果返回前失败）。 */
  structured: RealtimeStructuredResult | null;
}

export interface RealtimeVoiceOptions {
  locale: Locale;
  conversationId?: string | null;
  connectTimeoutMs?: number;
  callbacks?: RealtimeVoiceCallbacks;
  /**
   * 复用调用方已有的 MediaStream（与 MediaRecorder 共享），避免第二次 getUserMedia：
   * 移动端重复获取麦克风会互相抢占/重复授权，且可能让 MediaRecorder 录到静音。
   * 传入时本会话**不拥有**该流，finishCapture 不会 stop 其 tracks。
   */
  mediaStream?: MediaStream;
}

/**
 * 抗混叠重采样：任意输入采样率 → 16kHz（Float32 输出，主线程再转 Int16）。
 *
 * 旧实现只做线性插值、**没有抗混叠滤波**：麦克风常见的 48kHz 输入降采样到 16kHz 时，
 * 7.2–8kHz 以上的能量会折叠回基带（混叠），直接劣化 ASR。这里先做截止 ≈7.2kHz 的
 * 窗函数 sinc 低通（Hamming，33 抽头），再按分数位置插值抽取，把混叠从源头压掉。
 */
export class PcmResampler {
  private readonly ratio: number;
  private readonly taps: Float32Array;
  private readonly half: number;
  private buffer = new Float32Array(8192);
  private length = 0;
  private position = 0;

  constructor(inputSampleRate: number) {
    this.ratio = inputSampleRate / REALTIME_SAMPLE_RATE_HZ;
    const tapCount = 33;
    this.half = (tapCount - 1) / 2;
    // 截止频率（归一化到输入采样率）：不超过 8kHz 奈奎斯特的 90%，上采样时近乎直通。
    const cutoff = Math.min(0.475, ((REALTIME_SAMPLE_RATE_HZ / 2) * 0.9) / inputSampleRate);
    const taps = new Float32Array(tapCount);
    let sum = 0;
    for (let index = 0; index < tapCount; index += 1) {
      const x = index - this.half;
      const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
      const window = 0.54 - 0.46 * Math.cos((2 * Math.PI * index) / (tapCount - 1));
      const value = sinc * window;
      taps[index] = value;
      sum += value;
    }
    for (let index = 0; index < tapCount; index += 1) taps[index] = (taps[index] as number) / sum;
    this.taps = taps;
    // FIR 需要 half 个历史样本才能出第一个输出：position 从 half 起，等价于丢掉开头 ~0.33ms。
    this.position = this.half;
  }

  private ensureCapacity(extra: number): void {
    if (this.length + extra <= this.buffer.length) return;
    let capacity = this.buffer.length;
    while (capacity < this.length + extra) capacity *= 2;
    const next = new Float32Array(capacity);
    next.set(this.buffer.subarray(0, this.length));
    this.buffer = next;
  }

  private dropConsumed(): void {
    const drop = Math.min(Math.floor(this.position - this.half), this.length);
    if (drop <= 0) return;
    this.buffer.copyWithin(0, drop, this.length);
    this.length -= drop;
    this.position -= drop;
  }

  push(input: Float32Array): Float32Array {
    this.ensureCapacity(input.length);
    this.buffer.set(input, this.length);
    this.length += input.length;
    const output: number[] = [];
    // FIR 需要 position±half 的样本：先满足下界（warm-up），再满足上界（look-ahead）。
    while (this.position - this.half >= 0 && this.position + this.half <= this.length - 2) {
      let acc = 0;
      for (let tap = 0; tap < this.taps.length; tap += 1) {
        const index = this.position - this.half + tap;
        const base = Math.floor(index);
        const fraction = index - base;
        const first = this.buffer[base] as number;
        const second = this.buffer[base + 1] as number;
        acc += (this.taps[tap] as number) * (first + (second - first) * fraction);
      }
      output.push(acc);
      this.position += this.ratio;
    }
    this.dropConsumed();
    return Float32Array.from(output);
  }
}

function floatToInt16(input: Float32Array): Int16Array {
  const output = new Int16Array(input.length);
  for (let index = 0; index < input.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, input[index] as number));
    output[index] = Math.round(sample < 0 ? sample * 32768 : sample * 32767);
  }
  return output;
}

export class RealtimeVoiceSession {
  private readonly options: RealtimeVoiceOptions;
  private socket: WebSocket | null = null;
  private audioContext: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private worklet: AudioWorkletNode | null = null;
  private resampler: PcmResampler | null = null;
  private pendingPcm: number[] = [];
  private ready = false;
  private closed = false;
  private finalText: string | null = null;
  private assistantText: string | null = null;
  private structured: RealtimeStructuredResult | null = null;
  private ttsSampleRate = 24000;
  private ttsActive = false;
  private ttsStartTime = 0;
  private nextPlayTime = 0;
  /** 是否收到过 tts.start（区分「本会话没有 TTS」与「TTS 尚未开始」）。 */
  private ttsSeen = false;
  /** 非播放态丢弃 TTS 帧是否已记录（避免刷屏）。 */
  private ttsFrameDropLogged = false;
  /** 调用方已请求「TTS 播完后释放会话」。 */
  private disposeRequested = false;
  /** TTS 未开始时的宽限计时器（上游慢时不至于长期占用会话）。 */
  private ttsGraceTimer: ReturnType<typeof setTimeout> | null = null;
  /** 播放尾音结束后的释放计时器。 */
  private disposeTimer: ReturnType<typeof setTimeout> | null = null;
  /** 采集流是否由本会话创建（false = 调用方共享的流，不得 stop 其 tracks）。 */
  private ownsCaptureStream = true;
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  private resolveStop: ((result: RealtimeVoiceResult) => void) | null = null;
  private readonly requestId = 'rt-' + Math.random().toString(36).slice(2, 10);
  /** 最近一次启动步骤（socket/capture/ready），用于失败诊断。 */
  private lastStep = 'idle';
  /** 最近一次 socket 关闭的 code/reason（1006=异常断开；1000=正常；1011/1008=服务端主动）。 */
  private closeCode: number | null = null;
  private closeReason = '';
  /**
   * 用户主动结束（松开语音按钮）。
   *
   * 上游建会话（DashScope 实测 ~2.5–5.5s）常慢于用户按压时长；若此时 dispose 会把握手
   * 期间的正常停止误报成 realtime_socket_closed（诊断串 socket=-1）。标记 stopping 后，
   * stop() 会保留 socket 等 speech.ready，start() 也不再把它当失败上报。
   */
  private stopping = false;
  /** speech.ready 等待闸门：stop() 在未就绪时 await 它，就绪后才能补发缓冲音频并结束。 */
  private readyGate: Promise<void> | null = null;

  constructor(options: RealtimeVoiceOptions) {
    this.options = options;
  }

  isReady(): boolean {
    return this.ready && !this.closed && this.socket?.readyState === WebSocket.OPEN;
  }

  /** 是否由用户松开按钮主动结束（用于区分正常收尾与真实失败）。 */
  isStopped(): boolean {
    return this.stopping;
  }

  /** 打开采集与上游会话；resolve 表示收到 speech.ready，可以开始说话。 */
  async start(): Promise<void> {
    const timeoutMs = this.options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.readyGate = readyPromise;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      this.lastStep = 'socket';
      this.openSocket();
      this.lastStep = 'capture';
      await this.openCapture();
      this.lastStep = 'ready';
      // 计时从「本地采集就绪、即将发 speech.start」开始：只约束上游握手，
      // 不误伤 getUserMedia/AudioWorklet 的本地耗时。
      timer = setTimeout(() => {
        this.failReady(new RealtimeVoiceStartError('realtime_connect_timeout', this.diagnostics()));
      }, timeoutMs);
      if (this.socket?.readyState === WebSocket.OPEN) this.sendStart();
      else this.socket?.addEventListener('open', () => this.sendStart(), { once: true });
      await readyPromise;
      this.beginStreaming();
    } catch (error) {
      this.dispose();
      const failure =
        error instanceof RealtimeVoiceStartError
          ? error
          : new RealtimeVoiceStartError(
              error instanceof Error ? error.message : 'realtime_start_failed',
              this.diagnostics(),
            );
      // 绝不静默吞掉：无论是否由用户松手触发，真实 failure code/detail 都要落 console。
      // （stopping 只影响调用方是否弹「语音不可用」提示，不影响诊断可见性。）
      reportRealtimeFailure(failure);
      throw failure;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** 失败诊断串：步骤 / socket 状态 / 目标 URL / 采集上下文，供 console 与 UI 展示。 */
  diagnostics(): string {
    const states = ['connecting', 'open', 'closing', 'closed'];
    const socketState = this.socket ? this.socket.readyState : -1;
    return [
      'step=' + this.lastStep,
      'socket=' + (states[socketState] ?? String(socketState)),
      // 关闭判据：1006 异常断开多为中间层/网络；1000 正常；1008/1011 服务端主动关。
      'closeCode=' + (this.closeCode === null ? 'none' : String(this.closeCode)),
      'closeReason=' + JSON.stringify(this.closeReason),
      'url=' + safeRealtimeUrl(),
      'secure=' + String(typeof window !== 'undefined' && window.isSecureContext),
      'mediaDevices=' + String(Boolean(typeof navigator !== 'undefined' && navigator.mediaDevices)),
    ].join(' ');
  }

  /**
   * 结束说话并等待 assistant.text（含结构化结果；TTS 继续在后台播放）。
   * asr.final 到达即停录音，但仅在 assistant.text（或 8s 兜底超时）后结算，以便原子拿到结构化结果。
   */
  async stop(): Promise<RealtimeVoiceResult> {
    // 用户松开按钮即视为「说完了」：立刻停掉麦克风采集（已缓冲的 PCM 保留在 pendingPcm），
    // 但**不**主动关闭 socket —— 上游 speech.ready 常慢于按压时长，此前这里 dispose()
    // 导致公网浏览器稳定报 realtime_socket_closed（诊断 socket=-1），语音链路被误判不可用。
    this.stopping = true;
    this.finishCapture();
    if (this.closed) return this.result();
    if (!this.ready) {
      // 等握手完成：就绪后 start() 会 flush 缓冲音频，本方法再发 speech.end 拿 asr.final。
      if (!this.readyGate) return this.result();
      try {
        await this.readyGate;
      } catch {
        return this.result();
      }
    }
    if (!this.ready || !this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return this.result();
    }
    this.flushFinal();
    return new Promise<RealtimeVoiceResult>((resolve) => {
      this.resolveStop = resolve;
      const fallback = setTimeout(() => {
        this.finishCapture();
        settle();
      }, 8000);
      this.onStopHook = () => {
        clearTimeout(fallback);
        this.finishCapture();
        settle();
      };
      const settle = (): void => {
        const resolveStop = this.resolveStop;
        this.resolveStop = null;
        resolveStop?.(this.result());
      };
      const endReason: SpeechEndReason = 'user_stop';
      this.socket?.send(
        JSON.stringify({ event: SPEECH_EVENTS.end, requestId: this.requestId, reason: endReason }),
      );
    });
  }

  private result(): RealtimeVoiceResult {
    return { text: this.finalText ?? '', assistantText: this.assistantText, structured: this.structured };
  }

  private onStopHook: (() => void) | null = null;

  /**
   * 请求「TTS 播放结束后」释放会话（关闭 socket 与 AudioContext）。
   *
   * ⚠️ 不可改为立即 dispose()：§7.9 主序列里 tts.start → tts.audio* → tts.end 全部发生在
   * assistant.text **之后**，而 stop() 在 assistant.text 时即 resolve。若在 stopRecording 的
   * finally 里立刻 dispose()，会 close 掉 AudioContext，后续二进制 TTS 帧被整体丢弃
   * —— 这正是「只有文字、听不到语音」的根因。
   *
   * 释放时机：收到 tts.end 后按剩余排程播放时长延迟释放；若上游始终未发 tts.start，
   * 则在 graceMs 宽限期后释放（不会永久占用会话）。
   */
  disposeAfterTts(graceMs = 15000): void {
    if (this.closed) return;
    this.disposeRequested = true;
    if (this.ttsSeen) return; // TTS 已在播放：交给 tts.end / socket close 调度。
    if (this.ttsGraceTimer) return;
    this.ttsGraceTimer = setTimeout(() => {
      this.ttsGraceTimer = null;
      this.dispose();
    }, graceMs);
  }

  /** 延迟释放：等最后一个排程音频块播完（+ 少量余量）再 close AudioContext，避免切尾音。 */
  private scheduleDispose(delayMs: number): void {
    if (this.disposeTimer !== null) return;
    this.disposeTimer = setTimeout(() => {
      this.disposeTimer = null;
      this.dispose();
    }, Math.max(0, delayMs));
  }

  cancel(): void {
    this.stopping = true;
    try {
      if (this.socket?.readyState === WebSocket.OPEN) {
        const endReason: SpeechEndReason = 'client_cancel';
        this.socket.send(
          JSON.stringify({ event: SPEECH_EVENTS.end, requestId: this.requestId, reason: endReason }),
        );
      }
    } catch (error) {
      // P1-7：取消帧发送失败不再静默。
      this.reportDiagnostic('realtime_cancel_send_failed', error instanceof Error ? error.message : String(error));
    }
    this.dispose();
  }

  private openSocket(): void {
    const socket = new WebSocket(realtimeVoiceUrl());
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    socket.addEventListener('message', (event) => this.onMessage(event));
    socket.addEventListener('error', () =>
      this.failReady(new RealtimeVoiceStartError('realtime_socket_error', this.diagnostics())),
    );
    socket.addEventListener('close', (event) => {
      this.closed = true;
      this.closeCode = event.code;
      this.closeReason = event.reason;
      if (this.ttsGraceTimer) {
        clearTimeout(this.ttsGraceTimer);
        this.ttsGraceTimer = null;
      }
      this.failReady(new RealtimeVoiceStartError('realtime_socket_closed', this.diagnostics()));
      this.onStopHook?.();
      // 服务端在 tts.end 后即关闭连接：若调用方已请求释放且仍有排程音频，等播完再收尾。
      if (this.disposeRequested) {
        const tailMs = this.audioContext
          ? Math.max(0, (this.nextPlayTime - this.audioContext.currentTime) * 1000)
          : 0;
        this.scheduleDispose(tailMs + 150);
      }
    });
  }

  private sendStart(): void {
    this.socket?.send(
      JSON.stringify({
        event: REALTIME_CLIENT_EVENTS.start,
        requestId: this.requestId,
        ...(this.options.conversationId ? { conversationId: this.options.conversationId } : {}),
        locale: this.options.locale,
        audio: {
          encoding: SPEECH_AUDIO_ENCODING,
          sampleRateHz: SPEECH_SAMPLE_RATE_HZ,
          bitsPerSample: SPEECH_BITS_PER_SAMPLE,
          channels: SPEECH_CHANNELS,
        },
        tts: { enabled: true, locale: this.options.locale },
      }),
    );
  }

  private async openCapture(): Promise<void> {
    const provided = this.options.mediaStream;
    const stream =
      provided ??
      (await navigator.mediaDevices.getUserMedia({
        // 单声道；回声消除 + 降噪 + 自动增益均显式开启（移动端浏览器默认开启，这里写死以固化契约）。
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      }));
    this.ownsCaptureStream = provided === undefined;
    if (this.stopping || this.closed) {
      if (this.ownsCaptureStream) stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    const ContextCtor = window.AudioContext;
    // 优先复用手势内预建的上下文；并兜底 resume（suspended 时 iOS 采集/播放不出声）。
    const audioContext = takePrimedAudioContext() ?? new ContextCtor();
    this.audioContext = audioContext;
    if (audioContext.state === 'suspended') await audioContext.resume();
    await audioContext.audioWorklet.addModule(workletUrl);
    if (this.stopping || this.closed) {
      if (this.ownsCaptureStream) stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
      return;
    }
    this.source = audioContext.createMediaStreamSource(stream);
    this.worklet = new AudioWorkletNode(audioContext, 'ktt-pcm-capture', { numberOfOutputs: 0 });
    this.resampler = new PcmResampler(audioContext.sampleRate);
    this.worklet.port.onmessage = (event: MessageEvent) => this.onAudioFrame(event.data as Float32Array);
    // 采集即连接：上游握手（speech.ready）期间的语音先缓冲，就绪后一次性补发，避免丢开头。
    this.source.connect(this.worklet);
  }

  private beginStreaming(): void {
    this.ready = true;
    // 采集在 openCapture 已连接；此刻把握手期间缓冲的音频一次性补齐发送。
    this.flushFrames();
    this.ttsStartTime = performance.now();
  }

  private onAudioFrame(frame: Float32Array): void {
    if (this.closed || !this.socket) return;
    const resampled = this.resampler?.push(frame);
    if (!resampled || resampled.length === 0) return;
    const samples = floatToInt16(resampled);
    for (let index = 0; index < samples.length; index += 1) this.pendingPcm.push(samples[index] as number);
    // 缓冲上限（约 20s @16k）：上游迟迟不就绪时防止无界增长。
    const maxSamples = REALTIME_SAMPLE_RATE_HZ * 20;
    if (this.pendingPcm.length > maxSamples) this.pendingPcm.splice(0, this.pendingPcm.length - maxSamples);
    if (this.ready) this.flushFrames();
  }

  /** 结束时补发不足 40ms 的尾音（零填充到整帧），避免丢掉最后几个音节。 */
  private flushFinal(): void {
    if (this.pendingPcm.length === 0) return;
    const remainder = this.pendingPcm.length % FRAME_SAMPLES;
    if (remainder !== 0) {
      for (let index = 0; index < FRAME_SAMPLES - remainder; index += 1) this.pendingPcm.push(0);
    }
    this.flushFrames();
  }

  private flushFrames(): void {
    while (this.pendingPcm.length >= FRAME_SAMPLES) {
      const frame = new Int16Array(FRAME_SAMPLES);
      for (let index = 0; index < FRAME_SAMPLES; index += 1) frame[index] = this.pendingPcm[index] as number;
      this.pendingPcm.splice(0, FRAME_SAMPLES);
      this.socket?.send(frame.buffer);
    }
  }

  private onMessage(event: MessageEvent): void {
    if (event.data instanceof ArrayBuffer) {
      this.onTtsAudio(new Int16Array(event.data));
      return;
    }
    const raw = typeof event.data === 'string' ? event.data : String(event.data);
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (error) {
      // P1-7：非法 JSON 帧不再静默丢弃（可观测）。
      this.reportDiagnostic(
        'realtime_frame_unparsable',
        'reason=' + (error instanceof Error ? error.message : String(error)) + ' head=' + raw.slice(0, 48),
      );
      return;
    }
    // P1-8：服务端帧先经共享 Zod Schema 运行时解析；失败记录事件类型（脱敏，不静默）。
    const parsed = speechServerEventSchema.safeParse(json);
    if (!parsed.success) {
      const eventName = readEventName(json);
      this.reportDiagnostic(
        'realtime_frame_invalid',
        'event=' + eventName + ' issues=' + String(parsed.error.issues.length),
      );
      // 兼容旧/部分帧：事件名属于共享契约时仍按既有分支处理（绝不静默丢弃）。
      if (!isHandledServerEvent(eventName)) return;
    }
    const payload = json as Record<string, unknown>;
    switch (payload.event) {
      case SPEECH_EVENTS.ready:
        this.resolveReady?.();
        this.resolveReady = null;
        this.rejectReady = null;
        break;
      case SPEECH_EVENTS.asrPartial:
        if (typeof payload.text === 'string') this.options.callbacks?.onPartial?.(payload.text);
        break;
      case SPEECH_EVENTS.asrFinal:
        if (typeof payload.text === 'string') this.finalText = payload.text;
        this.finishCapture();
        break;
      case SPEECH_EVENTS.assistantText:
        if (typeof payload.text === 'string') {
          this.assistantText = payload.text;
          this.options.callbacks?.onAssistantText?.(payload.text);
        }
        this.captureStructured(payload);
        this.onStopHook?.();
        break;
      case SPEECH_EVENTS.ttsStart:
        this.ttsSeen = true;
        this.ttsActive = true;
        if (this.ttsGraceTimer) {
          clearTimeout(this.ttsGraceTimer);
          this.ttsGraceTimer = null;
        }
        this.ttsSampleRate = typeof payload.sampleRateHz === 'number' ? payload.sampleRateHz : 24000;
        this.nextPlayTime = this.audioContext ? this.audioContext.currentTime : 0;
        break;
      case SPEECH_EVENTS.ttsEnd: {
        this.ttsActive = false;
        const tailMs = this.audioContext
          ? Math.max(0, (this.nextPlayTime - this.audioContext.currentTime) * 1000)
          : 0;
        if (this.disposeRequested) this.scheduleDispose(tailMs + 150);
        break;
      }
      case SPEECH_EVENTS.error: {
        const error = (payload.error ?? {}) as { code?: unknown };
        const code = typeof error.code === 'string' ? error.code : 'unknown';
        // 服务端 error 帧已通过 onError 上报（非静默）；此处补结构化 console 记录，不重复打扰 UI。
        this.reportDiagnostic('realtime_server_error', 'code=' + code, false);
        if (typeof error.code === 'string') this.options.callbacks?.onError?.(error.code);
        if (!this.ready) this.failReady(new RealtimeVoiceStartError('realtime_upstream_error', this.diagnostics()));
        if (payload.fatal === true) this.dispose();
        break;
      }
      default:
        // 契约外事件：可见诊断，绝不静默（协议漂移的可观测兜底）。
        this.reportDiagnostic('realtime_event_unknown', 'event=' + readEventName(json));
        break;
    }
  }

  /**
   * 结构化客户端诊断（P1-7）：始终写 console（可观测），并把协议级失败同步到 UI 诊断位
   * （既有 voice-diag）。notifyUi=false 时仅 console（服务端业务 error 帧已由 onError 上报）。
   * 绝不因诊断回调抛错而中断语音流程。
   */
  private reportDiagnostic(code: string, detail: string, notifyUi = true): void {
    console.error('[ktt:voice-realtime] ' + code, {
      detail,
      step: this.lastStep,
      socket: this.socket ? this.socket.readyState : -1,
      url: safeRealtimeUrl(),
    });
    if (!notifyUi) return;
    try {
      this.options.callbacks?.onDiagnostic?.(code, detail);
    } catch {
      /* 诊断回调异常不得影响语音流程 */
    }
  }

  /** 从 assistant.text 提取 §7.9 结构化字段；缺失（旧服务端）时不设置，调用方走 HTTP 降级。 */
  private captureStructured(payload: Record<string, unknown>): void {
    const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId : null;
    const assistantMessage = payload.assistantMessage as ConversationMessageData['assistantMessage'] | undefined;
    if (!conversationId || !assistantMessage || typeof assistantMessage.messageId !== 'string') return;
    if (typeof payload.state !== 'string') return;
    this.structured = {
      conversationId,
      assistantMessage,
      state: payload.state,
      intent: typeof payload.intent === 'string' ? payload.intent : null,
      missingSlots: Array.isArray(payload.missingSlots) ? (payload.missingSlots as string[]) : [],
      choices: Array.isArray(payload.choices) ? (payload.choices as Choice[]) : [],
      fallback: payload.fallback === true,
    };
  }

  private onTtsAudio(samples: Int16Array): void {
    if (!this.ttsActive || !this.audioContext || samples.length === 0) {
      // P1-7：TTS 帧在非播放态被丢弃不再静默（仅 console，避免收尾噪声打扰 UI）。
      if (samples.length > 0 && !this.ttsActive && !this.ttsFrameDropLogged) {
        this.ttsFrameDropLogged = true;
        this.reportDiagnostic('realtime_tts_frame_dropped', 'samples=' + String(samples.length), false);
      }
      return;
    }
    // iOS/Safari：上下文若被自动播放策略挂起，恢复后才能出声（手势内已 resume 过则此处为 no-op）。
    if (this.audioContext.state === 'suspended') void this.audioContext.resume();
    const buffer = this.audioContext.createBuffer(1, samples.length, this.ttsSampleRate);
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < samples.length; index += 1) {
      channel[index] = (samples[index] as number) / 32768;
    }
    const source = this.audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(this.audioContext.destination);
    const now = this.audioContext.currentTime;
    const startAt = Math.max(now, this.nextPlayTime || now);
    source.start(startAt);
    this.nextPlayTime = startAt + buffer.duration;
    void this.ttsStartTime;
  }

  private finishCapture(): void {
    try {
      this.worklet?.port.postMessage({ type: 'stop' });
      this.source?.disconnect();
    } catch (error) {
      // P1-7：采集收尾异常不再静默。
      this.reportDiagnostic('realtime_capture_stop_failed', error instanceof Error ? error.message : String(error));
    }
    // 共享流（与 MediaRecorder 共用）由调用方负责停止；本会话不得越权 stop。
    if (this.ownsCaptureStream) this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
  }

  private failReady(error: Error): void {
    const reject = this.rejectReady;
    this.rejectReady = null;
    this.resolveReady = null;
    reject?.(error);
  }

  dispose(): void {
    this.closed = true;
    if (this.ttsGraceTimer) {
      clearTimeout(this.ttsGraceTimer);
      this.ttsGraceTimer = null;
    }
    if (this.disposeTimer) {
      clearTimeout(this.disposeTimer);
      this.disposeTimer = null;
    }
    this.finishCapture();
    try {
      this.socket?.close();
    } catch (error) {
      // P1-7：socket 关闭异常不再静默。
      this.reportDiagnostic('realtime_socket_close_failed', error instanceof Error ? error.message : String(error));
    }
    this.socket = null;
    void this.audioContext?.close().catch(() => undefined);
    this.audioContext = null;
  }
}

export { FRAME_BYTES };
