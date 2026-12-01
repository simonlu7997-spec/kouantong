/** 类型声明：零依赖 Node 脚本 scripts/serve.mjs（供测试导入；P2-8）。 */
import type { Server } from 'node:http';

export function securityHeaders(): Record<string, string>;
export function resolveWithinDir(baseDir: string, decodedPath: string): string | null;
export function createStaticServer(options: { dir: string; apiTarget: URL | string }): Server;
