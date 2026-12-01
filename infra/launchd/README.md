# infra/launchd —— 版本化服务单元（审查 P2-10）

服务单元的**唯一来源**是 `templates/*.plist.tmpl`；不再提交任何硬编码机器绝对路径的 plist。
绝对路径在安装时由 `scripts/install-launchd.sh` 渲染注入。

## 服务单元与启动顺序

| 顺序 | 单元 | 进程 | 说明 |
| --- | --- | --- | --- |
| 1 | `com.kouantong.api` | `node src/index.ts` | HTTP API；`WORKER_ENABLED=false`（不内嵌消费者） |
| 2 | `com.kouantong.h5` | `node scripts/serve.mjs` | H5 静态站点（:3401） |
| 3 | `com.kouantong.worker` | `node src/worker.ts` | **独立**后台任务消费者（无 HTTP 监听） |
| 4 | `com.kouantong.tunnel` | `bash scripts/run-tunnel.sh` | Cloudflare Tunnel（公网入口） |
| 5 | `com.kouantong.backup` | `bash scripts/backup-db.sh` | 每日 03:30 备份 + 每周恢复演练 |

API 与 worker 是**两个独立进程**，通过 `job_queue` 的 `FOR UPDATE SKIP LOCKED` 协作，
并经 `WORKER_HEARTBEAT_FILE`（默认 `logs/worker-heartbeat.json`）共享消费者心跳——
API 的就绪探针读取该文件，因此消费者独立部署时 `/health/ready` 仍反映真实状态。

## 安装与验收

```bash
# 渲染（不加载）到 ~/Library/LaunchAgents
bash scripts/install-launchd.sh
# 渲染并加载（按启动顺序 api → h5 → worker → tunnel → backup）
bash scripts/install-launchd.sh --load
# 仅查看渲染结果（校验占位符）
bash scripts/install-launchd.sh --print

# 一次性部署验收：端口 / 进程 / 心跳 / 日志目录 / 重启策略
bash scripts/verify-deploy.sh
```

隧道令牌不落库：`scripts/run-tunnel.sh` 从环境变量 `CLOUDFLARE_TUNNEL_TOKEN`
或 `CLOUDFLARE_TUNNEL_TOKEN_FILE`（默认 `.secrets/cloudflare-tunnel-token`，0600）读取。
