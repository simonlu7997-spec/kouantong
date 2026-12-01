/**
 * @ktt/adapters / speech / factory —— 语音 Provider 选择（环境变量 SPEECH_PROVIDER）
 *
 *   - 'none'（默认）：未接入；可用性 false，调用方走文本/快捷短语兜底（不报错）。
 *   - 'stub'：本地可插拔实现，Gate C 默认；
 *   - 'real'：真实供应商，需 SPEECH_BASE_URL + ASR/TTS KEY，缺失即显式报错（不伪造「已接通」）。
 */
import { SpeechUnavailableError } from '@ktt/domain-communication';
import type { AppLocale, SpeechProviderPort } from './types.ts';
import { SpeechProviderError } from './errors.ts';
import { RealSpeechProvider, type SpeechHttpTransport } from './real-provider.ts';
import { DashScopeRealtimeSpeechUpstream, type DashScopeRealtimeOptions } from './dashscope-realtime.ts';
import { StubSpeechProvider } from './stub-provider.ts';

export type SpeechProviderMode = 'none' | 'stub' | 'real' | 'dashscope';

/** 未接入：显式不可用，任何调用都抛 KTT_2601（调用方据此走文本兜底）。 */
class DisabledSpeechProvider implements SpeechProviderPort {
  readonly providerName = 'none' as const;

  isAvailable(): boolean {
    return false;
  }

  async transcribe(_input: { locale: AppLocale; audio: Buffer; mimeType: string }): Promise<{
    text: string;
    confidence: number;
  }> {
    throw new SpeechUnavailableError('语音服务不可用，请改用文字');
  }

  async synthesize(_input: { locale: AppLocale; text: string; voice?: string }): Promise<{
    audio: Buffer;
    mimeType: string;
  }> {
    throw new SpeechUnavailableError('语音服务不可用，请改用文字');
  }
}

export interface SpeechProviderConfigInput {
  mode: SpeechProviderMode;
  baseUrl?: string | null;
  asrKey?: string | null;
  ttsKey?: string | null;
  timeoutMs?: number;
  /** dashscope 模式：DashScope 实时协议配置（缺 API Key 即抛 SPEECH_CONFIG_INVALID）。 */
  dashscope?: DashScopeRealtimeOptions | null;
}

/**
 * dashscope 模式的 SpeechPort 适配：
 *  - synthesize：走实时 TTS 会话，收集完整 PCM（HTTP /voice/syntheses 兼容）；
 *  - transcribe：缓冲式上传不适用于实时协议，显式抛 KTT_2601（由 TranscriptionService 转文本兜底）。
 */
class DashScopeSpeechProvider implements SpeechProviderPort {
  readonly providerName = 'dashscope' as const;
  private readonly upstream: DashScopeRealtimeSpeechUpstream;

  constructor(options: DashScopeRealtimeOptions) {
    this.upstream = new DashScopeRealtimeSpeechUpstream(options);
  }

  isAvailable(): boolean {
    return true;
  }

  async transcribe(_input: { locale: AppLocale; audio: Buffer; mimeType: string }): Promise<{
    text: string;
    confidence: number;
  }> {
    throw new SpeechUnavailableError('实时语音请使用 /api/v1/voice/realtime 通道', {
      hint: 'use_realtime_gateway',
    });
  }

  async synthesize(input: { locale: AppLocale; text: string; voice?: string }): Promise<{
    audio: Buffer;
    mimeType: string;
  }> {
    const session = await this.upstream.openTtsSession({
      locale: input.locale,
      ...(input.voice ? { voice: input.voice } : {}),
    });
    const chunks: Buffer[] = [];
    try {
      await session.synthesize(input.text, (chunk) => chunks.push(chunk));
    } finally {
      session.abort();
    }
    return { audio: Buffer.concat(chunks), mimeType: 'audio/L16;rate=24000;channels=1' };
  }
}

export interface SpeechProviderBundle {
  mode: SpeechProviderMode;
  provider: SpeechProviderPort;
  available: boolean;
}

export function createSpeechProvider(
  config: SpeechProviderConfigInput,
  deps: { transport?: SpeechHttpTransport } = {},
): SpeechProviderBundle {
  if (config.mode === 'real') {
    if (!config.baseUrl) {
      throw new SpeechProviderError(
        'SPEECH_CONFIG_INVALID',
        'SPEECH_PROVIDER=real 但缺少必需配置：SPEECH_BASE_URL',
        { missing: ['SPEECH_BASE_URL'] },
      );
    }
    const provider = new RealSpeechProvider({
      baseUrl: config.baseUrl,
      asrKey: config.asrKey ?? null,
      ttsKey: config.ttsKey ?? null,
      ...(deps.transport ? { transport: deps.transport } : {}),
    });
    return { mode: 'real', provider, available: true };
  }
  if (config.mode === 'dashscope') {
    if (!config.dashscope) {
      throw new SpeechProviderError(
        'SPEECH_CONFIG_INVALID',
        'SPEECH_PROVIDER=dashscope 但缺少必需配置：DASHSCOPE_API_KEY',
        { missing: ['DASHSCOPE_API_KEY'] },
      );
    }
    const provider = new DashScopeSpeechProvider(config.dashscope);
    return { mode: 'dashscope', provider, available: true };
  }
  if (config.mode === 'stub') {
    return { mode: 'stub', provider: new StubSpeechProvider(), available: true };
  }
  return { mode: 'none', provider: new DisabledSpeechProvider(), available: false };
}
