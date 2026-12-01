/**
 * P2-8：H5 静态服务器
 *  - 畸形百分号编码返回 400（不得抛出未捕获异常）；
 *  - 目录穿越不得返回 dist 之外的文件；
 *  - 统一附加 CSP / X-Content-Type-Options / Referrer-Policy / Permissions-Policy。
 */
import http from 'node:http';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createStaticServer, resolveWithinDir, securityHeaders } from '../scripts/serve.mjs';

const DIST_DIR = new URL('../dist', import.meta.url).pathname;

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

let server: http.Server;
let port = 0;

beforeAll(async () => {
  server = createStaticServer({ dir: DIST_DIR, apiTarget: new URL('http://127.0.0.1:9') });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (address && typeof address === 'object') port = address.port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function get(pathname: string): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'GET' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** 用原始 socket 发送非法请求行（Node http 客户端会拒绝部分畸形路径）。 */
function rawRequest(line: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(line + '\r\nHost: localhost\r\nConnection: close\r\n\r\n');
    });
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => (data += chunk));
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
  });
}

describe('畸形 URL（P2-8）', () => {
  it('非法百分号编码返回 400，进程不崩溃', async () => {
    const raw = await rawRequest('GET /%E0%A4%A HTTP/1.1');
    expect(raw.startsWith('HTTP/1.1 400')).toBe(true);
    // 服务器仍然存活：后续正常请求可用。
    const ok = await get('/');
    expect(ok.status).toBe(200);
  });
});

describe('目录穿越（P2-8）', () => {
  it('resolveWithinDir 将穿越路径夹在根目录内', () => {
    const resolved = resolveWithinDir('/srv/dist', '/../../etc/passwd');
    expect(resolved).not.toBeNull();
    expect(resolved?.startsWith('/srv/dist')).toBe(true);
  });

  it('HTTP 请求穿越路径不会返回 dist 之外的文件', async () => {
    const res = await get('/../../../../etc/passwd');
    expect(res.body).not.toContain('root:');
    // SPA 回退到 index.html，或安全拒绝；二者都不泄露系统文件。
    expect([200, 403, 404]).toContain(res.status);
    if (res.status === 200) expect(res.headers['content-type']).toContain('text/html');
  });
});

describe('安全响应头（P2-8）', () => {
  it('securityHeaders 含四个必需头与严格 CSP', () => {
    const headers = securityHeaders();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBeTruthy();
    expect(headers['permissions-policy']).toContain('microphone=(self)');
    const csp = headers['content-security-policy'] ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('CSP 放行已批准的高德官方端点，且不放行境外 SDK/CDN', () => {
    const csp = securityHeaders()['content-security-policy'] ?? '';
    // ARCH_SPEC §2.5：高德 JS API 2.0 是唯一批准的外部地图 SDK，CSP 必须放行其官方端点，
    // 否则浏览器拒绝加载 SDK，地图永久降级。
    // 高德安全密钥初始化以 javascript: 导航执行 → script-src 必须含 'unsafe-inline'
    // （所有者 2026-10-16 批准的取舍；只放宽这一条指令）。
    const scriptSrc = (csp.split('; ').find((d) => d.startsWith('script-src')) ?? '');
    expect(scriptSrc).toContain("'unsafe-inline'");
    // 高德 WebGL 渲染器需要 eval/new Function；缺它会静默失败并留下 0×0 画布（实测）。
    expect(scriptSrc).toContain("'unsafe-eval'");
    expect(scriptSrc).toContain('https://webapi.amap.com');
    // AMap 2.0 的插件 CDN（jsapi-service，WebGL 渲染器）与安全密钥初始化（restapi）
    // 同为必需脚本源：只放行 webapi 时地图只有 marker、没有底图瓦片。
    expect(csp).toContain('https://jsapi-service.amap.com');
    expect(csp).toContain('https://restapi.amap.com');
    expect(csp).toContain('https://*.amap.com');
    expect(csp).toContain('https://*.autonavi.com');
    // 仍不得放行任何境外脚本源。
    for (const forbidden of ['googleapis.com', 'gstatic.com', 'google-analytics.com', 'openstreetmap.org']) {
      expect(csp).not.toContain(forbidden);
    }
  });

  it('静态响应实际带上安全头', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBeTruthy();
    expect(res.headers['permissions-policy']).toBeTruthy();
    expect(res.headers['content-security-policy']).toBeTruthy();
  });
});
