#!/usr/bin/env node
/**
 * apps/h5/scripts/serve.mjs —— 零依赖静态服务器 + /api 反向代理。
 *
 * 用法：node scripts/serve.mjs --port 3401 [--dir dist] [--api http://127.0.0.1:3100]
 *  - SPA 回退：非文件路径一律返回 index.html（前端路由 /orders/:id 可直接刷新）。
 *  - /api 与 /health 反代到 Fastify，保证同源 Cookie（kt_vid）与规避 CORS。
 *
 * 安全（P2-8）：
 *  - 畸形百分号编码返回 400，绝不抛出未捕获异常导致进程退出；
 *  - 静态路径 path.resolve 后校验仍在 dist 内，目录穿越返回 403；
 *  - 统一附加 CSP / X-Content-Type-Options / Referrer-Policy / Permissions-Policy。
 */
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(here, '..');

function argValue(flag, fallback) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return fallback;
  return process.argv[index + 1] ?? fallback;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

/**
 * 高德地图 JS API 2.0 是 ARCH_SPEC §2.5 为 H5 搜索结果地图明确批准的唯一外部地图 SDK。
 * CSP 必须放行其官方端点，否则浏览器会拒绝加载 SDK，地图将永久停留在降级状态：
 *   - SDK 主脚本：webapi.amap.com
 *   - 插件 CDN：jsapi-service.amap.com（WebGL 渲染器等按需插件）
 *   - 安全密钥初始化：restapi.amap.com（/v3/log/init，缺它则无底图数据）
 *   - 服务/数据：*.amap.com（restapi / vdata 等）
 *   - 瓦片与图层：*.autonavi.com（wprd* / webst* 等）
 * 仍保持 default-src 'self'，不放行任何境外 SDK/CDN，也不代理或缓存 SDK/瓦片。
 */
const AMAP_CSP = Object.freeze({
  // 三个脚本源缺一不可：只放行 webapi 时 SDK 能加载，但插件 CDN（WebGL 渲染器）
  // 与安全密钥初始化脚本仍被拦 → 底图瓦片一张都不请求（只剩 marker 与空白网格）。
  script: [
    'https://webapi.amap.com',
    'https://jsapi-service.amap.com',
    'https://restapi.amap.com',
  ],
  connect: ['https://*.amap.com', 'https://*.autonavi.com'],
  // 本地 http 调试时高德 marker 图与瓦片走 http（生产 https 页面由浏览器混内容策略兜底），
  // 只放 https 会把这些图片拦掉 → 地图出现但标记/瓦片缺失。
  img: ['https://*.amap.com', 'https://*.autonavi.com', 'http://*.amap.com', 'http://*.autonavi.com'],
});

/**
 * 安全响应头（P2-8）。CSP 允许同源脚本/样式、blob/data 媒体（实时语音与录音回放）、
 * 同源 ws/wss（/api 实时语音），以及上列高德官方端点；禁止 object/frame，
 * 收紧 base-uri 与 form-action。
 */
export function securityHeaders() {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    // 出行页需要浏览器定位（「我的位置」标记与附近车辆）；相机不接受、麦克风仅同源。
    // 之前写成 geolocation=() 会让浏览器直接返回 code=1，页面拿不到任何坐标。
    'permissions-policy': 'camera=(), geolocation=(self), microphone=(self)',
    'content-security-policy': [
      "default-src 'self'",
      // 'unsafe-inline' 是高德安全密钥（jsapi-service / restapi）工作所必需：SDK 用
      // javascript: 导航执行安全初始化代码，Chrome 明确要求 script-src 含 'unsafe-inline'
      // （hash/nonce 对 javascript: 导航不适用）。经所有者 2026-10-16 明确批准加入；
      // 其余保持收紧：default-src 'self'、不放行任何境外 SDK/CDN。
      // 'unsafe-eval' 同为高德 WebGL 渲染器必需：渲染器用 eval/new Function 编译着色器与
      // 模块代码，被 script-src 挡掉时会**静默失败**（不报 CSP 违规），渲染画布停在 0×0，
      // 表现为「只有 marker、没有底图、不能缩放」。实测二分：仅加 unsafe-inline → canvas 0×0；
      // 加 unsafe-eval → canvas 716×400（DPR2 下的 358×200）。经所有者 2026-10-16 批准。
      `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${AMAP_CSP.script.join(' ')}`,
      "style-src 'self' 'unsafe-inline'",
      // 本地预览：允许京东商品图等外部 https 图片（生产由 nginx 的 CSP 决定，需另行评估）。
      `img-src 'self' data: blob: https: ${AMAP_CSP.img.join(' ')}`,
      "media-src 'self' blob:",
      "font-src 'self' data:",
      `connect-src 'self' ws: wss: ${AMAP_CSP.connect.join(' ')}`,
      "worker-src 'self' blob:",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
    ].join('; '),
  };
}

/**
 * 将解码后的 pathname 解析到 baseDir 内；越界（目录穿越）返回 null。
 * 以 posix 归一化后拼到 baseDir，再用 path.relative 二次确认未逃逸。
 */
export function resolveWithinDir(baseDir, decodedPath) {
  const normalized = path.posix.normalize('/' + decodedPath);
  const candidate = path.resolve(baseDir, '.' + normalized);
  const relative = path.relative(baseDir, candidate);
  // 根路径（relative === ''）即 baseDir 本身，是合法的（会回退到 index.html）。
  if (relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return candidate;
}

/**
 * 缓存策略（根治「改完代码手机仍加载旧 bundle」）：
 *  - *.html（含 SPA 回退的 index.html）→ no-cache：每次都向服务端校验，绝不启发式长缓存。
 *  - /assets/* 等构建产物（Vite 内容哈希命名）→ 一年 immutable：内容变则文件名变。
 *  - 其它静态资源 → no-cache（安全默认，宁可多一次 304）。
 */
function cacheControlFor(decodedPath, target) {
  if (path.extname(target).toLowerCase() === '.html') return 'no-cache';
  if (decodedPath.startsWith('/assets/')) return 'public, max-age=31536000, immutable';
  return 'no-cache';
}

/** 构造静态服务器（导出以便测试；CLI 直跑时在下方监听固定端口）。 */
export function createStaticServer({ dir, apiTarget }) {
  const target = apiTarget instanceof URL ? apiTarget : new URL(apiTarget);

  function send(res, status, headers, body) {
    res.writeHead(status, { ...securityHeaders(), ...headers });
    res.end(body);
  }

  function proxy(req, res) {
    // API 已按 ARCH_SPEC §7.1 将业务接口挂载在 /api/v1 下（探针/webhook 除外），
    // 预览代理按原始路径转发，不再剥离前缀。
    const upstreamPath = req.url;
    const headers = { ...req.headers, host: target.host };
    const upstream = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: upstreamPath,
        method: req.method,
        headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { code: 'KTT_9000', message: 'api upstream unavailable' } }));
    });
    req.pipe(upstream);
  }

  /**
   * WebSocket 升级透传（§7.9 实时语音）：把 /api/ 下的 upgrade 请求原样转给 Fastify。
   * 保留原始 headers（含 Cookie kt_vid）与 Sec-WebSocket-Protocol，回写上游 101 响应并双向 pipe。
   * 仅 /api/ 路径转发；其它路径直接断开，避免静态服务器被当作开放代理。
   */
  function proxyUpgrade(req, socket, head) {
    const url = req.url ?? '/';
    if (!url.startsWith('/api/')) {
      socket.destroy();
      return;
    }
    const upstream = http.request({
      hostname: target.hostname,
      port: target.port,
      path: url,
      method: req.method,
      headers: { ...req.headers, host: target.host },
    });
    let finished = false;
    const cleanup = () => {
      if (finished) return;
      finished = true;
      upstream.destroy();
      if (!socket.destroyed) socket.destroy();
    };
    socket.on('error', cleanup);
    upstream.on('error', cleanup);
    upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
      upstreamSocket.on('error', cleanup);
      upstreamSocket.on('close', cleanup);
      socket.on('close', cleanup);
      // 回写 101 Switching Protocols；用 rawHeaders 保留重复响应头（如 Set-Cookie）。
      const lines = ['HTTP/1.1 ' + String(upstreamRes.statusCode) + ' ' + String(upstreamRes.statusMessage ?? '')];
      const raw = upstreamRes.rawHeaders;
      for (let index = 0; index < raw.length; index += 2) {
        lines.push(String(raw[index]) + ': ' + String(raw[index + 1]));
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n');
      if (upstreamHead && upstreamHead.length > 0) socket.write(upstreamHead);
      if (head && head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    });
    // 上游拒绝升级（如未认证 401）：按普通 HTTP 原样回传状态与响应体。
    upstream.on('response', (upstreamRes) => {
      const lines = ['HTTP/1.1 ' + String(upstreamRes.statusCode) + ' ' + String(upstreamRes.statusMessage ?? '')];
      const raw = upstreamRes.rawHeaders;
      for (let index = 0; index < raw.length; index += 2) {
        lines.push(String(raw[index]) + ': ' + String(raw[index + 1]));
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n');
      upstreamRes.pipe(socket);
    });
    upstream.end();
  }

  function serveStatic(req, res) {
    let decoded;
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      decoded = decodeURIComponent(url.pathname);
    } catch {
      // 畸形百分号编码（如 /%E0%A4%A）：返回 400，绝不抛出未捕获异常。
      send(res, 400, { 'content-type': 'text/plain; charset=utf-8' }, 'bad request');
      return;
    }
    const resolved = resolveWithinDir(dir, decoded);
    if (resolved === null) {
      send(res, 403, { 'content-type': 'text/plain; charset=utf-8' }, 'forbidden');
      return;
    }
    const isFile = existsSync(resolved) && statSync(resolved).isFile();
    const file = isFile ? resolved : path.join(dir, 'index.html');
    if (!existsSync(file)) {
      send(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'not found: ' + decoded);
      return;
    }
    res.writeHead(200, {
      ...securityHeaders(),
      'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': cacheControlFor(decoded, file),
    });
    createReadStream(file).pipe(res);
  }

  const server = http.createServer((req, res) => {
    const url = req.url ?? '/';
    if (url.startsWith('/api/') || url.startsWith('/health/')) {
      proxy(req, res);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, { 'content-type': 'text/plain; charset=utf-8' }, 'method not allowed');
      return;
    }
    serveStatic(req, res);
  });

  // 关键：没有 upgrade 监听时，WebSocket 升级请求会被当普通 HTTP 处理 → 握手永远失败（§7.9）。
  server.on('upgrade', (req, socket, head) => {
    proxyUpgrade(req, socket, head);
  });

  return server;
}

// 仅在直接执行（node scripts/serve.mjs）时监听；被 import 时不启动（便于测试）。
const isDirectRun =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  const port = Number(argValue('--port', '3401'));
  const dir = path.resolve(rootDir, argValue('--dir', 'dist'));
  const apiTarget = new URL(argValue('--api', 'http://127.0.0.1:3100'));
  const server = createStaticServer({ dir, apiTarget });
  server.listen(port, '127.0.0.1', () => {
    console.log('[h5-serve] http://127.0.0.1:' + String(port) + ' dir=' + dir + ' api=' + apiTarget.origin);
  });
}
