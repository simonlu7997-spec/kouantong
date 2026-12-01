/**
 * tests/deploy/deploy-units.test.ts —— 部署可复现静态验收（审查 P2-10）
 *
 * 断言版本化服务单元与安装器的可复现性：
 *   - 五个服务单元（api/h5/worker/tunnel/backup）模板齐备，且不硬编码任何机器绝对路径；
 *   - install-launchd.sh 能按声明顺序渲染出全部单元、替换所有占位符、生成绝对路径；
 *   - api 单元不内嵌消费者（WORKER_ENABLED=false），worker 单元独立进程并写入共享心跳；
 *   - verify-deploy.sh 覆盖端口/进程/心跳/日志目录/重启策略五类验收。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TEMPLATE_DIR = path.join(ROOT, 'infra/launchd/templates');
const ORDER = ['api', 'h5', 'worker', 'tunnel', 'backup'] as const;

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

describe('launchd 版本化服务单元（P2-10）', () => {
  it('五个服务单元模板齐备且不硬编码机器绝对路径', () => {
    for (const unit of ORDER) {
      const file = path.join(TEMPLATE_DIR, 'com.kouantong.' + unit + '.plist.tmpl');
      const content = read(file);
      expect(content).toContain('<string>com.kouantong.' + unit + '</string>');
      // 可复现性：模板只允许出现占位符，不得出现本机用户/安装路径。
      expect(content).not.toMatch(/\/Users\//);
      expect(content).not.toMatch(/\/opt\/homebrew\/node/);
    }
  });

  it('installer 按 api→h5→worker→tunnel→backup 渲染，替换全部占位符并生成绝对路径', () => {
    const output = execFileSync('bash', ['scripts/install-launchd.sh', '--print'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    const labels = [...output.matchAll(/===== (com\.kouantong\.[a-z0-9]+) =====/g)].map((match) => match[1]);
    expect(labels).toEqual(ORDER.map((unit) => 'com.kouantong.' + unit));
    expect(output).not.toContain('{{');
    expect(output).toContain(ROOT + '/apps/api');
    expect(output).toContain('<key>KeepAlive</key>');
    expect(output).toContain('<key>StartCalendarInterval</key>');
  });

  it('API 单元不内嵌消费者，独立 worker 单元承担消费并共享心跳文件', () => {
    const output = execFileSync('bash', ['scripts/install-launchd.sh', '--print'], { cwd: ROOT, encoding: 'utf8' });
    const blocks = output.split(/===== /).filter((block) => block.trim() !== '');
    const byLabel = new Map<string, string>();
    for (const block of blocks) {
      const label = block.slice(0, block.indexOf(' ====='));
      byLabel.set(label, block);
    }
    const api = byLabel.get('com.kouantong.api') ?? '';
    const worker = byLabel.get('com.kouantong.worker') ?? '';
    expect(api).toContain('<key>WORKER_ENABLED</key>\n        <string>false</string>');
    expect(api).toContain('worker-heartbeat.json');
    expect(worker).toContain('src/worker.ts');
    expect(worker).toContain('<key>WORKER_ENABLED</key>\n        <string>true</string>');
    expect(worker).toContain('worker-heartbeat.json');
  });

  it('verify-deploy.sh 覆盖端口/进程/心跳/日志目录/重启策略', () => {
    const script = read(path.join(ROOT, 'scripts/verify-deploy.sh'));
    expect(script).toContain('health/live');
    expect(script).toContain('launchctl print');
    expect(script).toContain('KeepAlive');
    expect(script).toContain('HEARTBEAT_FILE');
    expect(script).toContain('日志目录');
    expect(script).toContain('StartCalendarInterval');
  });
});
