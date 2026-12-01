#!/usr/bin/env node
/**
 * scripts/smoke-speech-upstream.mts —— 真实上游 ASR 冒烟（防协议漂移，Task 25 事故回归）。
 *
 * 背景：既有测试全部用桩，没有一条真实上游握手断言，协议漂移（上游拒绝 session.update）
 * 无人发现。本脚本对真实 DashScope realtime 端点做**最小但真实**的握手 + 转写：
 *   1. openAsrSession 必须拿到 session.updated（否则判定失败）；
 *   2. 送一段真实中文语音后必须收到 input_audio_transcription.completed 且文本非空。
 *
 * 运行：pnpm smoke:speech
 * 凭据：从仓库根 .env 读取（DASHSCOPE_API_KEY），**绝不**写入被 git 跟踪的文件。
 * 无凭据（SPEECH_PROVIDER!=dashscope 或缺 key）时优雅跳过，退出码 0，不阻塞常规测试；
 * 有凭据时真跑，失败退出码 1（红）。
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRealtimeSpeechUpstream } from '../packages/adapters/src/speech/dashscope-realtime.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
/** 真实中文语音夹具：16kHz / 单声道 / s16le WAV（44 字节标准头），内容「你好，我想找一间宾馆，十月十号入住两个人。」 */
const AUDIO_FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'asr-zh-sample.wav');
const FRAME_BYTES = 1280; // 40ms @16kHz

export type SpeechSmokeStatus = 'pass' | 'fail' | 'skip';

export interface SpeechSmokeResult {
  status: SpeechSmokeStatus;
  reason: string;
  text?: string;
  events: string[];
}

function loadRootEnv(): void {
  const envFile = process.env.KTT_ENV_FILE ?? path.join(ROOT, '.env');
  if (existsSync(envFile) && typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(envFile);
    } catch {
      /* ignore: 缺 .env 时按无凭据处理 */
    }
  }
}

/** 执行一次真实上游握手 + 转写。失败抛错由调用方（脚本/测试）判红；无凭据返回 skip。 */
export async function runSpeechUpstreamSmoke(opts: { log?: (message: string) => void } = {}): Promise<SpeechSmokeResult> {
  const log = opts.log ?? ((message: string) => console.log(message));
  loadRootEnv();

  const apiKey = process.env.DASHSCOPE_API_KEY?.trim() ?? '';
  const provider = process.env.SPEECH_PROVIDER?.trim() ?? 'none';
  if (apiKey.length === 0 || provider !== 'dashscope') {
    log(
      '[smoke-speech] SKIP: 无真实 DashScope 凭据（SPEECH_PROVIDER=' +
        provider +
        ', DASHSCOPE_API_KEY=' +
        (apiKey.length > 0 ? 'set' : 'none') +
        '）—— 不阻塞常规测试',
    );
    return { status: 'skip', reason: 'no_dashscope_credential', events: [] };
  }
  if (!existsSync(AUDIO_FIXTURE)) {
    log('[smoke-speech] SKIP: 缺少音频夹具 ' + AUDIO_FIXTURE);
    return { status: 'skip', reason: 'no_fixture', events: [] };
  }

  const wav = readFileSync(AUDIO_FIXTURE);
  const pcm = wav.subarray(44); // 标准 44 字节 PCM 头
  const events: string[] = [];
  const model = process.env.DASHSCOPE_REALTIME_MODEL?.trim() || '(default qwen3.5-livetranslate-flash-realtime)';
  const upstream = createRealtimeSpeechUpstream({
    apiKey,
    wsBaseUrl: process.env.DASHSCOPE_WS_URL ?? null,
    realtimeModel: process.env.DASHSCOPE_REALTIME_MODEL ?? null,
    asrModel: process.env.DASHSCOPE_ASR_MODEL ?? null,
  });
  log('[smoke-speech] model=' + model + ' base=' + upstream.baseUrl + ' pcmBytes=' + String(pcm.length));

  let session;
  try {
    session = await upstream.openAsrSession({
      locale: 'zh-CN',
      events: {
        onPartial: (text) => events.push('asr.partial:' + text),
        onFinal: (text, locales) => events.push('asr.final:' + JSON.stringify({ text, locales })),
        onError: (error) => events.push('error:' + error.code + ':' + JSON.stringify(error.details ?? {})),
        onClose: (reason) => events.push('close:' + reason),
      },
    });
  } catch (error) {
    const code = (error as { code?: string }).code ?? '';
    const message = error instanceof Error ? error.message : String(error);
    const details = JSON.stringify((error as { details?: unknown }).details ?? {});
    log('[smoke-speech] FAIL: openAsrSession 未拿到 session.updated（会话被上游拒绝）: ' + code + ' ' + message + ' ' + details);
    return { status: 'fail', reason: 'handshake_rejected', events };
  }
  log('[smoke-speech] session.updated OK（上游接受 session.update）');

  let sent = 0;
  try {
    for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
      session.appendAudio(pcm.subarray(offset, offset + FRAME_BYTES));
      sent += 1;
      if (sent % 10 === 0) await new Promise((resolve) => setTimeout(resolve, 15));
    }
  } catch (error) {
    events.push('append_error:' + String(error));
  }
  log('[smoke-speech] sent ' + String(sent) + ' frames; finish()');
  try {
    await session.finish();
  } catch (error) {
    const code = (error as { code?: string }).code ?? '';
    const message = error instanceof Error ? error.message : String(error);
    log('[smoke-speech] finish error: ' + code + ' ' + message);
  } finally {
    try {
      session.abort();
    } catch {
      /* ignore */
    }
  }

  for (const line of events) log('  ' + line);
  const finalLine = [...events].reverse().find((line) => line.startsWith('asr.final:'));
  const finalText = finalLine
    ? ((JSON.parse(finalLine.slice('asr.final:'.length)) as { text?: string }).text ?? '')
    : '';
  if (finalText.trim().length === 0) {
    log('[smoke-speech] FAIL: 未收到 input_audio_transcription.completed 的非空文本');
    return { status: 'fail', reason: 'no_transcript', events };
  }
  log('[smoke-speech] PASS finalText=' + JSON.stringify(finalText));
  return { status: 'pass', reason: 'ok', text: finalText, events };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runSpeechUpstreamSmoke();
  process.exit(result.status === 'fail' ? 1 : 0);
}
