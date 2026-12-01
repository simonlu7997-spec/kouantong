/**
 * @ktt/api / testing / speech-gateway-harness —— 实时语音 WS 端点的测试夹具（Task 25）。
 *
 * 只用于测试：在最小 Fastify 实例上装配与生产一致的鉴权/错误映射/WS 升级链路，
 * 使集成测试可以真实走「HTTP 握手 → WS 升级 → 帧收发」而无需数据库。
 */
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import WebSocket from 'ws';
import { API_BASE_PATH } from '@ktt/contracts';
import type { SpeechRealtimeGatewayService } from '@ktt/domain-communication';
import { registerErrorHandler } from '../plugins/errors.ts';
import { registerAuthContext } from '../plugins/auth.ts';
import { registerRequestContext } from '../plugins/request-context.ts';
import { registerSpeechGatewayRoutes } from '../routes/speech-gateway.ts';
import type { AppFastify } from '../bootstrap/types.ts';

export interface SpeechGatewayTestServer {
  url: string;
  httpUrl: string;
  close(): Promise<void>;
}

export async function buildSpeechGatewayTestServer(input: {
  gateway: SpeechRealtimeGatewayService;
  accessTokenSecret: string;
  /** 访客 Cookie 签名密钥；缺省时用测试占位值，与生产一致的验签链路。 */
  visitorCookieSecret?: string;
}): Promise<SpeechGatewayTestServer> {
  const app = Fastify({ logger: false });
  registerRequestContext(app);
  registerErrorHandler(app);
  registerAuthContext(app, {
    accessTokenSecret: input.accessTokenSecret,
    visitorCookieSecret: input.visitorCookieSecret ?? 'test-visitor-cookie-secret-test-secret-32',
    cookieSecure: false,
  });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  await app.register(
    async (instance) => {
      await registerSpeechGatewayRoutes(instance as unknown as AppFastify, { gateway: input.gateway });
    },
    { prefix: API_BASE_PATH },
  );
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  const base = 'http://127.0.0.1:' + String(port);
  return {
    httpUrl: base + API_BASE_PATH + '/voice/realtime',
    url: base.replace('http://', 'ws://') + API_BASE_PATH + '/voice/realtime',
    close: () => app.close(),
  };
}

export interface SocketHandshake {
  status: number;
  body: string;
}

/** 发起一次握手；成功返回 socket，失败返回 HTTP 状态与响应体（§7.9 握手失败用 HTTP）。 */
export function openSpeechSocket(options: {
  url: string;
  cookie?: string;
  bearer?: string;
  query?: string;
}): Promise<{ socket: WebSocket | null; handshake: SocketHandshake | null }> {
  const target = options.query ? options.url + '?' + options.query : options.url;
  const headers: Record<string, string> = {};
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.bearer) headers.Authorization = 'Bearer ' + options.bearer;
  return new Promise((resolve) => {
    const socket = new WebSocket(target, { headers });
    socket.on('open', () => resolve({ socket, handshake: null }));
    socket.on('unexpected-response', (_request, response) => {
      let body = '';
      response.on('data', (chunk) => {
        body += chunk.toString();
      });
      response.on('end', () => resolve({ socket: null, handshake: { status: response.statusCode ?? 0, body } }));
    });
    socket.on('error', () => resolve({ socket: null, handshake: { status: 0, body: 'error' } }));
  });
}

export interface RecordedSocket {
  events: Array<Record<string, unknown>>;
  binary: Buffer[];
  waitFor(predicate: (events: Array<Record<string, unknown>>) => boolean, timeoutMs?: number): Promise<void>;
  waitForClose(timeoutMs?: number): Promise<number>;
  sendJson(value: unknown): void;
  sendBinary(value: Buffer): void;
  close(): void;
}

export function recordSocket(socket: WebSocket): RecordedSocket {
  const events: Array<Record<string, unknown>> = [];
  const binary: Buffer[] = [];
  let closeCode = -1;
  const listeners: Array<() => void> = [];
  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      binary.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
    } else {
      try {
        events.push(JSON.parse(Buffer.from(data as ArrayBuffer).toString('utf8')) as Record<string, unknown>);
      } catch {
        /* ignore */
      }
    }
    for (const listener of [...listeners]) listener();
  });
  socket.on('close', (code) => {
    closeCode = code;
    for (const listener of [...listeners]) listener();
  });
  return {
    events,
    binary,
    sendJson: (value) => socket.send(JSON.stringify(value)),
    sendBinary: (value) => socket.send(value),
    close: () => socket.close(),
    async waitFor(predicate, timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if (predicate(events)) return;
        if (Date.now() > deadline) throw new Error('waitFor timeout; events=' + JSON.stringify(events));
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    async waitForClose(timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs;
      while (closeCode < 0) {
        if (Date.now() > deadline) throw new Error('socket did not close');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      return closeCode;
    },
  };
}

export function eventNames(events: Array<Record<string, unknown>>): string[] {
  return events.map((event) => String(event.event));
}
