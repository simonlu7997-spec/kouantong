#!/usr/bin/env node
/**
 * apps/admin/scripts/serve.mjs —— 零依赖静态服务器 + /api 反向代理。
 *
 * 用法：node scripts/serve.mjs --port 3402 [--dir dist] [--api http://127.0.0.1:3100]
 *  - SPA 回退：非文件路径一律返回 index.html（前端路由 /merchants 刷新可用）。
 *  - /api 与 /health 反代到 Fastify。
 *  - dist 尚未构建时返回占位 200，避免并行 E2E 项目因缺失产物而阻塞（构建后即为真实页面）。
 */
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function argValue(flag, fallback) {
  const index = process.argv.indexOf(flag);
  if (index === -1) return fallback;
  return process.argv[index + 1] ?? fallback;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(here, '..');
const port = Number(argValue('--port', '3402'));
const dir = path.resolve(rootDir, argValue('--dir', 'dist'));
const apiTarget = new URL(argValue('--api', 'http://127.0.0.1:3100'));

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

function proxy(req, res) {
  const headers = { ...req.headers, host: apiTarget.host };
  const upstream = http.request(
    { hostname: apiTarget.hostname, port: apiTarget.port, path: req.url, method: req.method, headers },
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

function serveStatic(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const decoded = decodeURIComponent(url.pathname);
  const candidate = path.join(dir, path.normalize(decoded).replace(/^(\.\.[/\\])+/, ''));
  const isFile = existsSync(candidate) && statSync(candidate).isFile();
  const target = isFile ? candidate : path.join(dir, 'index.html');
  if (!existsSync(target)) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body><h1>@ktt/admin</h1><p>dist 尚未构建，请先执行 pnpm --filter @ktt/admin build。</p></body></html>');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(target)] ?? 'application/octet-stream' });
  createReadStream(target).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = req.url ?? '/';
  if (url.startsWith('/api/') || url.startsWith('/health/')) {
    proxy(req, res);
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('method not allowed');
    return;
  }
  serveStatic(req, res);
});

server.listen(port, '127.0.0.1', () => {
  console.log('[admin-serve] http://127.0.0.1:' + String(port) + ' dir=' + dir + ' api=' + apiTarget.origin);
});
