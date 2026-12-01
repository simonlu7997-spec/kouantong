#!/usr/bin/env node
/**
 * scripts/verify-real-speech.mts —— 真实语音统一验收入口（审查 P1-9）。
 *
 * 聚合两层「真实链路」验收，使它们在 CI 可跳过、在有依赖时必跑且失败即红：
 *   1. 真实上游 ASR 冒烟（等价 pnpm smoke:speech）：真实 DashScope 握手 + 转写；无凭据自动 SKIP；
 *   2. 公网/本机浏览器链路 E2E：假麦克风 + 真浏览器直连 WS，断言收到 speech.ready；
 *      本地链路需 API(:3100) 与 H5 静态产物；公网链路不可达时用例内 test.skip 优雅跳过。
 *
 * 用法：
 *   pnpm verify:real-speech
 *   KTT_SKIP_REAL_SPEECH=1 pnpm verify:real-speech   # CI 无真实依赖时整体跳过
 *
 * 退出码：0 全通过或按需跳过；1 存在真实依赖却失败（红）。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { runSpeechUpstreamSmoke } from './smoke-speech-upstream.mts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export interface RealSpeechStep {
  name: string;
  status: 'pass' | 'fail' | 'skip';
  detail: string;
}

export interface RealSpeechVerifyReport {
  status: 'pass' | 'fail' | 'skip';
  steps: RealSpeechStep[];
}

/** 真实浏览器链路用例标题（h5.spec.ts 内）。 */
export const REAL_LINK_GREP = '实时语音（真实链路）|实时语音（公网链路）';

export async function runRealSpeechVerification(opts: {
  skip?: boolean;
  log?: (message: string) => void;
} = {}): Promise<RealSpeechVerifyReport> {
  const log = opts.log ?? ((message: string) => console.log(message));
  const skip = opts.skip ?? process.env.KTT_SKIP_REAL_SPEECH === '1';
  if (skip) {
    log('[verify-real-speech] SKIP: KTT_SKIP_REAL_SPEECH=1（无真实依赖环境）');
    return { status: 'skip', steps: [{ name: 'all', status: 'skip', detail: 'KTT_SKIP_REAL_SPEECH=1' }] };
  }

  const steps: RealSpeechStep[] = [];

  // ── 步骤 1：真实上游 ASR 冒烟（无凭据自动 SKIP）──────────────────────────
  const smoke = await runSpeechUpstreamSmoke({ log });
  steps.push({
    name: 'upstream-smoke',
    status: smoke.status === 'pass' ? 'pass' : smoke.status === 'skip' ? 'skip' : 'fail',
    detail: smoke.reason + (smoke.text ? ' text=' + JSON.stringify(smoke.text) : ''),
  });

  // ── 步骤 2：真实浏览器链路 E2E（public 用例不可达时用例内跳过）───────────
  const e2e = spawnSync(
    'pnpm',
    ['exec', 'playwright', 'test', 'tests/e2e/h5.spec.ts', '--project=h5', '-g', REAL_LINK_GREP],
    { cwd: ROOT, stdio: 'inherit' },
  );
  const e2eStatus = e2e.status === 0 ? 'pass' : 'fail';
  steps.push({ name: 'browser-real-link', status: e2eStatus, detail: 'exit=' + String(e2e.status ?? -1) });

  const failed = steps.some((step) => step.status === 'fail');
  const status: RealSpeechVerifyReport['status'] = failed ? 'fail' : 'pass';
  log('[verify-real-speech] ' + (failed ? 'FAIL' : 'PASS') + ' steps=' + JSON.stringify(steps));
  return { status, steps };
}

if (process.argv[1] && import.meta.url === new URL('file://' + path.resolve(process.argv[1])).href) {
  const report = await runRealSpeechVerification();
  process.exit(report.status === 'fail' ? 1 : 0);
}
