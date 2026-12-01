/**
 * 集成测试：H5 静态服务器（apps/h5/scripts/serve.mjs）的 WebSocket 升级透传。
 *
 * 背景（根因 A）：serve.mjs 过去只有 http.createServer 而没有 'upgrade' 监听，浏览器对
 * /api/v1/voice/realtime 的 WS 升级会被当普通 HTTP 处理，握手永远建立不起来。
 *
 * 覆盖：
 *  - 带有效 kt_vid Cookie → 经由代理拿到上游 101 Switching Protocols；
 *  - 无 Cookie → 上游鉴权拒绝，代理原样回传 HTTP 401（KTT_1001），而不是 404/502；
 *  - 非 /api 路径的 upgrade 不转发（直接断开）。
 *
 * 上游用与生产一致的 speech-gateway 测试夹具（真实 Fastify + @fastify/websocket + requireVisitor），
 * 只做握手，不发送音频帧。客户端用 Node 内置 http 发起真实升级请求（零新依赖）。
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SpeechRealtimeGatewayService,
  systemClock,
  type RealtimeSpeechUpstreamPort,
  type ReplyGeneratorPort,
} from '../../packages/domain-communication/src/index.ts';
import {
  buildSpeechGatewayTestServer,
  type SpeechGatewayTestServer,
} from '../../apps/api/src/testing/speech-gateway-harness.ts';
import { signVisitorCookie } from '../../packages/domain-identity/src/index.ts';

const ACCESS_TOKEN_SECRET = 'test-secret-test-secret-test-secret-32';
const VISITOR_COOKIE_SECRET = 'test-visitor-cookie-secret-test-secret-32';
const VISITOR_ID = '11111111-1111-4111-8111-111111111111';
const VISITOR_COOKIE = 'kt_vid=' + signVisitorCookie(VISITOR_ID, VISITOR_COOKIE_SECRET);
const REALTIME_PATH = '/api/v1/voice/realtime';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SERVE_SCRIPT = path.join(REPO_ROOT, 'apps/h5/scripts/serve.mjs');

/** 代理测试只在握手上验证，不触碰 ASR/TTS 上游。 */
const stubUpstream: RealtimeSpeechUpstreamPort = {
  providerName: 'stub',
  isAvailable: () => true,
  openAsrSession: () => Promise.reject(new Error('asr upstream not used in proxy handshake test')),
  openTtsSession: () => Promise.reject(new Error('tts upstream not used in proxy handshake test')),
};

const stubReplies: ReplyGeneratorPort = {
  async reply(input) {
    return { text: 'ok', locale: input.locale, fallback: false };
  },
};

interface UpgradeProbe {
  status: number;
  body: string;
  upgradeHeader: string | null;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitForPort(port: number, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const reachable = await new Promise<boolean>((resolve) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        socket.destroy();
        resolve(false);
      });
    });
    if (reachable) return;
    if (Date.now() > deadline) throw new Error('serve.mjs did not listen on 127.0.0.1:' + String(port));
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** 用 Node 内置 http 发起真实的 WebSocket 升级请求，返回状态码与响应头。 */
function probeUpgrade(port: number, requestPath: string, headers: Record<string, string> = {}): Promise<UpgradeProbe> {
  return new Promise((resolve) => {
    const request = http.request({
      hostname: '127.0.0.1',
      port,
      path: requestPath,
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        ...headers,
      },
    });
    request.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve({
        status: response.statusCode ?? 0,
        body: '',
        upgradeHeader: String(response.headers.upgrade ?? '') || null,
      });
    });
    request.on('response', (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body, upgradeHeader: null });
      });
    });
    request.on('error', () => resolve({ status: 0, body: 'socket error', upgradeHeader: null }));
    request.end();
  });
}

let upstreamServer: SpeechGatewayTestServer;
let proxy: ChildProcessWithoutNullStreams;
let proxyPort = 0;
let proxyLog = '';

beforeAll(async () => {
  upstreamServer = await buildSpeechGatewayTestServer({
    gateway: new SpeechRealtimeGatewayService({
      upstream: stubUpstream,
      replies: stubReplies,
      clock: systemClock,
      ids: { next: () => randomUUID() },
      sessionTtlSeconds: 30,
    }),
    accessTokenSecret: ACCESS_TOKEN_SECRET,
    visitorCookieSecret: VISITOR_COOKIE_SECRET,
  });
  // 夹具监听随机端口：从 httpUrl 反解端口，作为 serve.mjs 的 --api 目标。
  const upstreamPort = Number(new URL(upstreamServer.httpUrl).port);
  proxyPort = await freePort();
  proxy = spawn(
    process.execPath,
    [SERVE_SCRIPT, '--port', String(proxyPort), '--dir', 'dist', '--api', 'http://127.0.0.1:' + String(upstreamPort)],
    { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  proxy.stdout.on('data', (chunk: Buffer) => {
    proxyLog += chunk.toString('utf8');
  });
  proxy.stderr.on('data', (chunk: Buffer) => {
    proxyLog += chunk.toString('utf8');
  });
  await waitForPort(proxyPort);
});

afterAll(async () => {
  proxy.kill('SIGKILL');
  await upstreamServer.close();
});

describe('h5 serve.mjs WebSocket 升级透传（根因 A）', () => {
  it('带有效 kt_vid Cookie → 代理透传后握手成功（101）', { timeout: 15000 }, async () => {
    const probe = await probeUpgrade(proxyPort, REALTIME_PATH, { Cookie: VISITOR_COOKIE });
    expect(probe.status, 'proxy log: ' + proxyLog).toBe(101);
    expect(probe.upgradeHeader?.toLowerCase()).toBe('websocket');
  });

  it('无 Cookie → 上游鉴权拒绝，代理回传 401 KTT_1001（非 404/502）', { timeout: 15000 }, async () => {
    const probe = await probeUpgrade(proxyPort, REALTIME_PATH);
    expect(probe.status, 'proxy log: ' + proxyLog).toBe(401);
    expect(probe.body).toContain('KTT_1001');
  });

  it('非 /api 路径的 upgrade 不转发（连接被断开）', { timeout: 15000 }, async () => {
    const probe = await probeUpgrade(proxyPort, '/assets/app.js', { Cookie: VISITOR_COOKIE });
    expect(probe.status).toBe(0);
  });
});
