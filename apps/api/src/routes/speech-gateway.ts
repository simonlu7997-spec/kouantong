/**
 * @ktt/api / routes / speech-gateway —— 实时语音 WebSocket 端点（ARCH_SPEC §7.9 / Task 25）
 *
 * 传输边界（§4.1 #14）：本文件**只**负责 WebSocket 升级、requireVisitor 鉴权、帧收发与错误映射；
 * 会话状态、供应商切换、ASR/TTS 编排与超时清理由 @ktt/domain-communication 负责，
 * DashScope 协议细节只在 @ktt/adapters/src/speech。
 *
 * 鉴权（§7.9）：握手沿用 Secure Cookie kt_vid；小程序用 Authorization: Bearer <accessToken>；
 * 禁止通过 Query String 传递令牌 —— 命中即拒绝（KTT_1000），无身份则 HTTP KTT_1001。
 */
import type { WebSocket } from 'ws';
import { KttError, SPEECH_EVENTS, SPEECH_REALTIME_PATH, speechEndSchema, speechStartSchema } from '@ktt/contracts';
import type { SpeechRealtimeGatewayService, SpeechRealtimeSession } from '@ktt/domain-communication';
import { requireVisitor } from '../plugins/auth.ts';
import type { AppFastify } from '../bootstrap/types.ts';

/** 明确禁止的 Query String 令牌参数名（大小写敏感，覆盖常见别名）。 */
export const FORBIDDEN_TOKEN_QUERY_KEYS = [
  'token',
  'accessToken',
  'access_token',
  'apiKey',
  'api_key',
  'apikey',
  'ticket',
  'bearer',
  'auth',
  'authorization',
  'kt_vid',
] as const;

export interface SpeechGatewayRouteDeps {
  gateway: SpeechRealtimeGatewayService;
}

function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]);
  return Buffer.from(String(data), 'utf8');
}

export async function registerSpeechGatewayRoutes(
  app: AppFastify,
  deps: SpeechGatewayRouteDeps,
): Promise<void> {
  app.get(
    SPEECH_REALTIME_PATH,
    {
      websocket: true,
      onRequest: async (request) => {
        // 1) 禁止 Query String 传令牌（§7.9）。
        const query = (request.query ?? {}) as Record<string, unknown>;
        for (const key of FORBIDDEN_TOKEN_QUERY_KEYS) {
          const value = query[key];
          if (typeof value === 'string' && value.trim().length > 0) {
            throw new KttError('KTT_1000', '禁止通过 Query String 传递令牌，请使用 Cookie 或 Authorization 头', {
              param: key,
            });
          }
        }
        // 2) 复用 requireVisitor：Cookie kt_vid 或小程序 Bearer；失败 → HTTP KTT_1001（升级前）。
        requireVisitor(request);
      },
    },
    (socket, request) => {
      const visitorId = request.visitorId;
      if (!visitorId) {
        socket.close(4401, 'KTT_1001');
        return;
      }
      handleConnection(socket, visitorId, deps);
    },
  );
}

function handleConnection(socket: WebSocket, visitorId: string, deps: SpeechGatewayRouteDeps): void {
  let session: SpeechRealtimeSession | null = null;
  let requestId = 'unknown';
  let closed = false;

  const sendText = (event: Record<string, unknown>): void => {
    if (socket.readyState !== socket.OPEN) return;
    socket.send(JSON.stringify(event));
  };
  const client = {
    sendText,
    sendBinary: (chunk: Buffer): void => {
      if (socket.readyState !== socket.OPEN) return;
      socket.send(chunk);
    },
    close: (code = 1000, reason = ''): void => {
      if (closed) return;
      closed = true;
      try {
        socket.close(code, reason);
      } catch {
        /* ignore */
      }
    },
  };

  const emitTransportError = (
    code: string,
    message: string,
    options: { fatal: boolean; retryable: boolean; details?: Record<string, unknown> },
  ): void => {
    sendText({
      event: SPEECH_EVENTS.error,
      requestId,
      ...(session ? { sessionId: session.sessionId } : {}),
      error: { code, message, ...(options.details ? { details: options.details } : {}) },
      fatal: options.fatal,
      retryable: options.retryable,
    });
  };

  socket.on('message', (data: unknown, isBinary: boolean) => {
    if (isBinary) {
      if (!session) {
        emitTransportError('KTT_2603', '开始前不得发送音频帧', { fatal: true, retryable: false });
        client.close(1008, 'KTT_2603');
        return;
      }
      try {
        session.sendAudio(toBuffer(data));
      } catch {
        emitTransportError('KTT_2604', '上游实时流中断，请改用文字或重试', { fatal: true, retryable: true });
        session.abort('send_failed');
        client.close(1011, 'KTT_2604');
      }
      return;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(toBuffer(data).toString('utf8'));
    } catch {
      emitTransportError('KTT_1000', '文本帧必须是合法 UTF-8 JSON', { fatal: false, retryable: false });
      return;
    }
    const event = (payload as { event?: unknown }).event;

    if (event === SPEECH_EVENTS.start) {
      if (session) {
        emitTransportError('KTT_2603', '重复的 speech.start', { fatal: true, retryable: false });
        client.close(1008, 'KTT_2603');
        return;
      }
      const parsed = speechStartSchema.safeParse(payload);
      if (!parsed.success) {
        emitTransportError('KTT_1000', 'speech.start 校验失败', {
          fatal: true,
          retryable: false,
          details: { issues: parsed.error.issues.map((issue) => issue.path.join('.')) },
        });
        client.close(1008, 'KTT_1000');
        return;
      }
      requestId = parsed.data.requestId;
      void deps.gateway
        .openSession({ visitorId, client, start: parsed.data })
        .then((created) => {
          session = created;
        })
        .catch((error: unknown) => {
          const code = error instanceof KttError ? error.code : 'KTT_2601';
          emitTransportError(code, '语音服务不可用，请改用文字', { fatal: true, retryable: true });
          client.close(1011, code);
        });
      return;
    }

    if (event === SPEECH_EVENTS.end) {
      const parsed = speechEndSchema.safeParse(payload);
      if (!parsed.success) {
        emitTransportError('KTT_1000', 'speech.end 校验失败', { fatal: true, retryable: false });
        client.close(1008, 'KTT_1000');
        return;
      }
      if (!session) {
        emitTransportError('KTT_2603', '尚未开始即结束语音会话', { fatal: true, retryable: false });
        client.close(1008, 'KTT_2603');
        return;
      }
      if (parsed.data.requestId) requestId = parsed.data.requestId;
      void session.end(parsed.data.reason).catch(() => {
        emitTransportError('KTT_2604', '上游实时流中断，请改用文字或重试', {
          fatal: true,
          retryable: true,
        });
        client.close(1011, 'KTT_2604');
      });
      return;
    }

    emitTransportError('KTT_1000', '不支持的语音事件', { fatal: false, retryable: false });
  });

  socket.on('close', () => {
    closed = true;
    session?.abort('client_closed');
  });
  socket.on('error', () => {
    session?.abort('client_error');
  });
}
