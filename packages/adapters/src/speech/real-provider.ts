/**
 * @ktt/adapters / speech / real-provider —— 真实供应商适配（国内云 ASR/TTS；供应商待定）。
 *
 * 网络调用经可注入 SpeechHttpTransport（默认全局 fetch）；缺少 SPEECH_BASE_URL 或对应 KEY
 * 时构造函数即抛 SPEECH_CONFIG_INVALID —— 绝不伪造「已接通」。
 */
import { SpeechProviderError } from './errors.ts';
import type { AppLocale, SpeechProviderPort } from './types.ts';

export interface SpeechHttpTransport {
  postJson(url: string, body: unknown, headers: Record<string, string>): Promise<string>;
}

export interface RealSpeechProviderOptions {
  baseUrl: string;
  asrKey?: string | null;
  ttsKey?: string | null;
  timeoutMs?: number;
  transport?: SpeechHttpTransport;
}

function defaultTransport(): SpeechHttpTransport {
  return {
    async postJson(url, body, headers) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      return response.text();
    },
  };
}

function endpoint(baseUrl: string, path: string): string {
  return baseUrl.replace(/\/+$/, '') + path;
}

export class RealSpeechProvider implements SpeechProviderPort {
  readonly providerName = 'real' as const;
  readonly options: RealSpeechProviderOptions;
  private readonly transport: SpeechHttpTransport;

  constructor(options: RealSpeechProviderOptions) {
    const missing: string[] = [];
    if (!options.baseUrl) missing.push('SPEECH_BASE_URL');
    if (!options.asrKey && !options.ttsKey) {
      missing.push('SPEECH_ASR_APP_KEY 或 SPEECH_TTS_APP_KEY');
    }
    if (missing.length > 0) {
      throw new SpeechProviderError(
        'SPEECH_CONFIG_INVALID',
        'SPEECH_PROVIDER=real 但缺少必需配置：' + missing.join(', '),
        { missing },
      );
    }
    this.options = options;
    this.transport = options.transport ?? defaultTransport();
  }

  isAvailable(): boolean {
    return true;
  }

  async transcribe(input: { locale: AppLocale; audio: Buffer; mimeType: string }): Promise<{
    text: string;
    confidence: number;
  }> {
    if (!this.options.asrKey) {
      throw new SpeechProviderError('SPEECH_CONFIG_INVALID', '缺少 SPEECH_ASR_APP_KEY', {
        missing: ['SPEECH_ASR_APP_KEY'],
      });
    }
    let raw: string;
    try {
      raw = await this.transport.postJson(
        endpoint(this.options.baseUrl, '/asr'),
        {
          locale: input.locale,
          mimeType: input.mimeType,
          audioBase64: input.audio.toString('base64'),
        },
        { authorization: 'Bearer ' + this.options.asrKey, accept: 'application/json' },
      );
    } catch (error) {
      throw new SpeechProviderError('SPEECH_NETWORK_ERROR', '语音转写调用失败', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    return this.parseTranscription(raw);
  }

  async synthesize(input: { locale: AppLocale; text: string; voice?: string }): Promise<{
    audio: Buffer;
    mimeType: string;
  }> {
    if (!this.options.ttsKey) {
      throw new SpeechProviderError('SPEECH_CONFIG_INVALID', '缺少 SPEECH_TTS_APP_KEY', {
        missing: ['SPEECH_TTS_APP_KEY'],
      });
    }
    let raw: string;
    try {
      raw = await this.transport.postJson(
        endpoint(this.options.baseUrl, '/tts'),
        { locale: input.locale, text: input.text, voice: input.voice ?? null },
        { authorization: 'Bearer ' + this.options.ttsKey, accept: 'application/json' },
      );
    } catch (error) {
      throw new SpeechProviderError('SPEECH_NETWORK_ERROR', '语音合成调用失败', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    return this.parseSynthesis(raw);
  }

  private parseTranscription(raw: string): { text: string; confidence: number } {
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new SpeechProviderError('SPEECH_RESPONSE_ERROR', '语音转写响应不是合法 JSON');
    }
    const node = payload as { text?: unknown; confidence?: unknown };
    if (typeof node.text !== 'string') {
      throw new SpeechProviderError('SPEECH_RESPONSE_ERROR', '语音转写响应缺少 text');
    }
    const confidence = typeof node.confidence === 'number' ? node.confidence : 0;
    return { text: node.text, confidence };
  }

  private parseSynthesis(raw: string): { audio: Buffer; mimeType: string } {
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new SpeechProviderError('SPEECH_RESPONSE_ERROR', '语音合成响应不是合法 JSON');
    }
    const node = payload as { audioBase64?: unknown; mimeType?: unknown };
    if (typeof node.audioBase64 !== 'string' || typeof node.mimeType !== 'string') {
      throw new SpeechProviderError('SPEECH_RESPONSE_ERROR', '语音合成响应缺少 audioBase64/mimeType');
    }
    return { audio: Buffer.from(node.audioBase64, 'base64'), mimeType: node.mimeType };
  }
}
