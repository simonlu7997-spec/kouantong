# 口岸通 运维手册（Operations）

> 对应 ARCH_SPEC v1.0.6 §2 部署环境 / §5 目录 / §9 Task 24 / §10.8 部署与恢复验收。
> 本文档描述本机（macOS Apple Silicon）常驻服务的启停、日志、备份恢复与故障排查。

## 1. 运行拓扑

```text
司机浏览器
  └─ https://kouantong.pect-dapp.io          (Cloudflare Tunnel 独立子域，proxied)
        └─ Cloudflare Tunnel 138d05d2-...     (~/.cloudflared/config.yml)
              └─ http://127.0.0.1:3401        H5 静态服务（launchd: com.kouantong.h5）
                    └─ /api/* 反代 ──────────▶ http://127.0.0.1:3100  API（launchd: com.kouantong.api）
                                                      └─ PostgreSQL（Docker: kouantong-postgres，127.0.0.1:5432）
                                                      └─ BGE-M3 向量（Docker: kouantong-embedding，127.0.0.1:8081）

运营后台（仅本机，默认不公网暴露）：http://127.0.0.1:3402（launchd: com.kouantong.admin）
```

常驻服务上限 4 个（ARCH_SPEC §2.1）：`api`、`postgres`、`embedding-worker`、`cloudflared`。
H5、后台、小程序均为静态文件；H5 与运营后台分别由轻量 `apps/h5/scripts/serve.mjs`、`apps/admin/scripts/serve.mjs` 提供（均不算独立业务服务，只是静态托管进程）。

## 2. 端口清单

| 端口 | 服务 | 归属 | 公网暴露 |
|---|---|---|---|
| 3100 | API（Fastify） | launchd `com.kouantong.api` | 经 H5 反代（否，仅回环） |
| 3401 | H5 静态 + /api 反代 | launchd `com.kouantong.h5` | 是（kouantong.pect-dapp.io） |
| 3402 | 运营后台静态 | launchd `com.kouantong.admin` | 否（仅本机） |
| 5432 | PostgreSQL 16 + pgvector | Docker `kouantong-postgres` | 否（127.0.0.1） |
| 8081 | BGE-M3 向量服务 | Docker `kouantong-embedding` | 否（127.0.0.1） |
| 3200/3201/3300 | 旧「边小二」项目 | 既有 launchd | 既有域名，勿动 |
| 18789 | OpenClaw 网关 | launchd `ai.openclaw.gateway` | — |

## 3. 启动 / 停止 / 状态（launchd）

plist 源文件在 `infra/launchd/`，安装位置 `~/Library/LaunchAgents/`。

```bash
U=$(id -u)

# 安装（首次或更新模板后）：把 templates/*.tmpl 渲染到 ~/Library/LaunchAgents 并按序加载
# 顺序：api -> h5 -> admin -> worker -> tunnel -> backup
bash scripts/install-launchd.sh --load
# 只装某一个单元（例如新增/更新运营后台）：
bash scripts/install-launchd.sh --load --only admin

# 状态
launchctl print gui/$U/com.kouantong.api | grep -E 'state|pid|runs'
launchctl list | grep kouantong

# 重启（代码变更后）
launchctl kickstart -k gui/$U/com.kouantong.api
launchctl kickstart -k gui/$U/com.kouantong.h5
launchctl kickstart -k gui/$U/com.kouantong.admin

# 停止 / 卸载
launchctl bootout gui/$U/com.kouantong.api
launchctl bootout gui/$U/com.kouantong.h5
```

- `RunAtLoad=true` + `KeepAlive=true`：登录自启、进程崩溃自动拉起（已实测：kill -9 后自动重启，`runs` 递增）。
- 环境变量：API 通过 `loadProjectEnv()` 自动读取仓库根 `.env`（由 `pnpm-workspace.yaml` 定位仓库根）；密钥不入库。

## 4. 数据库与向量（Docker）

```bash
docker compose up -d postgres                 # 基础库（默认）
docker compose --profile embedding up -d       # 追加 BGE-M3 向量服务
docker compose ps
docker compose down
```

- 仅回环绑定：`127.0.0.1:5432`、`127.0.0.1:8081`；镜像 digest 固定。
- Windows/Mac 重启后 Docker Desktop 需运行；`restart: unless-stopped` 负责容器自恢复。

## 5. Cloudflare Tunnel 与子域

- 隧道 ID：`138d05d2-c65c-4cd5-badd-2d68546e9bfd`；配置 `~/.cloudflared/config.yml`；launchd `com.cloudflared.tunnel`。
- **全站共享**：同一隧道同时承载 `admin` / `bianxiaoer` / `aibianxiaoer` / `spark` / `kouantong`。修改 ingress 前后必须复验既有域名。
- DNS：`kouantong.pect-dapp.io` CNAME → `138d05d2-c65c-4cd5-badd-2d68546e9bfd.cfargotunnel.com`（proxied）。

改 ingress 的标准流程：

```bash
cp ~/.cloudflared/config.yml ~/.cloudflared/config.yml.bak-$(date +%Y%m%d-%H%M%S)   # 1) 先备份
# 2) 只新增/删除目标 hostname+service 两行，不动其它条目与 404 兜底
cloudflared tunnel ingress validate                                                   # 3) 必须 OK
launchctl kickstart -k gui/$(id -u)/com.cloudflared.tunnel                            # 4) 重启生效
for h in admin bianxiaoer aibianxiaoer spark kouantong; do   curl -s -o /dev/null -w "$h=%{http_code}\n" https://$h.pect-dapp.io; done          # 5) 逐个复验
```

> 若任一既有域名异常：立即 `cp ~/.cloudflared/config.yml.bak-<ts> ~/.cloudflared/config.yml` 并重启隧道回滚。

## 6. 日志位置

| 内容 | 路径 |
|---|---|
| API 服务日志 | `logs/api-launchd.log`（launchd 标准输出/错误） |
| H5 服务日志 | `logs/h5-launchd.log` |
| 各任务执行日志 | `logs/task-<YYYYmmdd-HHMMSS>.log` |
| 备份产物 | `artifacts/backup/kouantong-<ts>.sql.gz`（+ `.sha256`） |
| Docker 容器日志 | `docker compose logs -f postgres` |
| Tunnel 日志 | launchd `com.cloudflared.tunnel` 标准输出 |
| 腾讯云 API 应用日志 | 服务器 `/var/log/kouantong-api.log`（+ `.log.1` 轮转）。**启动失败的应用报错只在这里**，`journalctl` 只有 systemd 的 start/stop 行 |
| 腾讯云 API 单元 | `kouantong-api.service`（不是 `kouantong.service`） |

## 7. 备份与恢复（ARCH_SPEC §2.3，RPO ≤24h / RTO ≤4h）

```bash
# 备份 + 完整性校验（gzip -t + dump 完成标记 + SHA-256）
bash scripts/backup-db.sh

# 备份 + 恢复到临时库真验证（约束/扩展/表数量）
bash scripts/backup-db.sh --verify-restore

# 恢复：默认恢复到临时库 kouantong_restore_test（安全）
bash scripts/restore-db.sh --latest --target-db kouantong_restore_test

# 恢复生产库（显式、谨慎）：先停 API，再恢复
launchctl bootout gui/$(id -u)/com.kouantong.api
bash scripts/restore-db.sh --latest --target-db kouantong
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.kouantong.api.plist
```

- 默认备份目录 `artifacts/backup`（可用 `BACKUP_DIR` 覆盖）；保留 7 天（`BACKUP_RETAIN_DAYS`）。
- 备份为 `pg_dump` 逻辑备份（`--no-owner --no-privileges`），含全部表、索引与 pgvector 扩展创建语句。
- 建议每日 `backup-db.sh`、每周 `--verify-restore`（可挂 launchd/cron）。

## 8. 冒烟与一键验收

```bash
pnpm verify                                        # lint + typecheck + 全部测试
bash scripts/smoke.sh                              # API/H5/登录/真实对话/埋点
bash scripts/smoke.sh --public-url https://kouantong.pect-dapp.io
bash scripts/backup-db.sh --verify-restore         # 备份 + 恢复验证
bash scripts/verify.sh                             # 等价 pnpm verify（§10.8）
```

### 无障碍 gate（两层，P2-5）

```bash
pnpm test:a11y          # 两层：静态规则（PR gate）+ axe-core 真实浏览器（集成 gate）
pnpm test:a11y:static   # 第一层：零依赖静态规则（vitest，无浏览器）
pnpm test:a11y:browser  # 第二层：构建 h5/admin 产物后 Playwright + axe-core 真实浏览器扫描
```

- 规则集 tags = `wcag2a, wcag2aa, wcag22aa`（WCAG 2.1 A/AA + WCAG 2.2 AA；并显式启用 axe 默认关闭的 `target-size`，否则 WCAG 2.2 覆盖落空）。
- 阻断阈值 critical / serious / moderate = 0；豁免集中在 `tests/a11y/axe-allowlist.ts`（当前为空，零 ignore）。
- 覆盖：H5 `/`、`/hotel`、`/shopping`、`/orders/:id` + admin `/login` + admin 登录后 `/merchants`、`/orders`、`/products`、`/conversations`、`/audit-logs`。
- admin 登录后页面走真实 UI 登录；口令优先读环境变量 `KTT_A11Y_STAFF_PASSWORD`（缺省占位串，接口被桩拦截不做真实校验），不写明文凭据。

## 9. 故障排查

| 症状 | 排查与处理 |
|---|---|
| `kouantong.pect-dapp.io` 502 | 后端 :3401 未起：`launchctl list \| grep kouantong`；`launchctl kickstart -k gui/$(id -u)/com.kouantong.h5` |
| `/health/ready` 非 200 | 数据库/迁移异常：`docker compose ps`；查 `logs/api-launchd.log`；`pnpm db:check` |
| API 启动即退出 | 环境变量缺失（`KTT_ENV=production` 时关键密钥必填）或端口占用：`lsof -nP -iTCP:3100 -sTCP:LISTEN` |
| 全站子域 404 | 隧道 ingress 未含该 hostname 或隧道未重启：`cloudflared tunnel ingress validate` + kickstart |
| 微信/支付宝内置浏览器打不开 | 确认 HTTPS 与同源反代（H5 静态服务已把 /api 反代到 :3100，规避 CORS 与 Cookie 问题） |
| 磁盘紧张 | `docker system df`；清理旧备份与 `~/.openclaw/tmp`；项目运行资产预算 ≤12GB |
| ssh 报 `bind 192.168.1.10: Can't assign requested address`，且任何目标都被连到 192.168.1.11 | `~/.ssh/config` 结构腐蚀：`Host <name>` 被拼到 `Include ...` 同一行（缺换行），其后的 `HostName` / `BindAddress` 落进**全局段**，改写了所有主机的目标。修复：备份后重写配置，确保每个 `Host` 独占一行、`HostName` 在对应块内（2026-11-10 实际踩过，备份 `~/.ssh/config.bak-20261110-153624`） |

## 10. 安全提示

- 后台（:3402）默认不公网暴露；如需外网访问，先评审访问控制（短期 Access Token + RBAC + IP 白名单）。
- 禁止把真实密钥写入被 git 跟踪的文件；仅 `.env`（0600，已 gitignore）与 `config/.env.example`。

## 11. 腾讯云发布（bianxiaoer.net）

> **拓扑澄清（2026-11-06）**：`kouantong.pect-dapp.io` 是 **本机 Mac 的 Cloudflare 隧道**；
> 腾讯云（`49.233.222.91`）承载的是 **`bianxiaoer.net`**，nginx 把根路径指向 `/var/www/kouantong-h5`。
> 验证腾讯云版本必须打 `https://bianxiaoer.net/`，不要用 `kouantong.pect-dapp.io`（那是本机）。

### 11.1 发布步骤

```bash
# 1) 本地构建（后台必须用 subpath 版本，云端挂在 /admin/）
pnpm --filter @ktt/h5 build
pnpm build:admin:subpath

# 2) 只同步变更集到服务器暂存目录（整仓 rsync 易被中断，不推荐）
git diff --name-only <上次发布tag>..HEAD > /tmp/changed.txt
rsync -az --files-from=/tmp/changed.txt -e "ssh -i ~/.ssh/id_ed25519" ./ ubuntu@49.233.222.91:/opt/staging/kouantong-<tag>/
rsync -az apps/h5/dist/        ...:/opt/staging/kouantong-<tag>/apps/h5/dist/
rsync -az apps/admin/dist-admin/ ...:/opt/staging/kouantong-<tag>/apps/admin/dist-admin/

# 3) 切软链 + 重启 API + 自动同步静态（脚本内完成）
ssh ubuntu@49.233.222.91 'sudo /usr/local/bin/kouantong-release.sh deploy /opt/staging/kouantong-<tag> <tag>'
```

脚本位置：服务器 `/usr/local/bin/kouantong-release.sh`；版本化副本 `infra/kouantong-release.sh`（改动后两边同步）。

### 11.2 静态同步与权限（必须）

`sync_static_to` 会做四件事，缺一不可：

```
rsync -a --delete <release>/apps/h5/dist/          → /var/www/kouantong-h5
rsync -a --delete <release>/apps/admin/dist-admin/ → /var/www/kouantong-admin
chown -R www-data:www-data 两个目录
chmod -R a+rX 两个目录
```

**为什么必须改权限**：本地 `vite build` 产物的目录常见 `700`，`rsync -a` 原样保留，
nginx 以 `www-data` 运行读不到 → 整站 **403 Forbidden**（2026-11-06 实际踩过）。

单独重跑（幂等，软链切错后也可用）：

```bash
ssh ubuntu@49.233.222.91 'sudo /usr/local/bin/kouantong-release.sh sync-static'
```

### 11.3 回滚

```bash
ssh ubuntu@49.233.222.91 'sudo /usr/local/bin/kouantong-release.sh rollback [release]'
# 回滚同样会同步静态；若只切软链，静态会与新版本不匹配
```

### 11.4 发布后验证清单

```bash
curl -s -o /dev/null -w 'h5=%{http_code}\n'    https://bianxiaoer.net/
curl -s -o /dev/null -w 'admin=%{http_code}\n' https://bianxiaoer.net/admin/
# 功能验证：policy v2 的冲突确认（只有 on 模式才有）
#   1) 找宾馆 2026-12-01 入住 2026-12-03 退房  → awaiting_choice
#   2) 2026-12-02 入住                        → clarifying「您刚才把…改成了…」
```


### 11.5 迁移型发布顺序（2026-11-10 实测，必读）

新版本若带数据库迁移，**必须先应用迁移再切软链**：`assertStartupPrerequisites` 会拒绝带待应用迁移的
进程对外服务 → 健康检查失败 → 发布脚本**自动回滚**（线上保持旧版、不会断服，但本次部署会失败）。

```bash
# 0) 生产 .env 门槛（P1-8）：未接真实支付宝时必须显式放行，否则新版启动即失败
#    ALIPAY_PROVIDER=real  或  ALIPAY_ALLOW_STUB_IN_PRODUCTION=true

# 1) 迁移前重复数据检查（唯一索引会因历史重复行失败）
scp /tmp/dupcheck.sql tencent:/tmp/dupcheck.sql
ssh tencent 'DBURL=$(sudo grep -m1 "^DATABASE_URL=" /opt/kouantong/.env | cut -d= -f2-); psql "$DBURL" -f /tmp/dupcheck.sql'

# 2) 数据库备份
ssh tencent 'DBURL=$(sudo grep -m1 "^DATABASE_URL=" /opt/kouantong/.env | cut -d= -f2-); sudo mkdir -p /opt/backups && sudo pg_dump "$DBURL" | sudo tee /opt/backups/kouantong-pre-$(date +%Y%m%d-%H%M%S).sql > /dev/null'

# 3) 应用迁移（用**新 release** 的代码，幂等）
ssh tencent 'cd /opt/releases/kouantong/<tag>/packages/db && node scripts/migrate.ts'

# 4) 再发布；若同 tag 目录已存在，先删掉那次**从未切链**的失败版本
ssh tencent 'sudo rm -rf /opt/releases/kouantong/<tag>'
ssh tencent 'sudo /usr/local/bin/kouantong-release.sh deploy /opt/staging/kouantong-<tag> <tag>'
```

**过渡期现象（正常，不要慌）**：迁移已应用、软链未切时，**旧版**的 `/health/ready` 会返回 503 且
`migrations: "drift"`（账本条数多于旧版目录里的迁移文件数）。切链后立即恢复 `ok`；此时不要重启或回滚。

**`release exists: ...` 的处置**：发布脚本只在 release 目录不存在时才切链。上次发布若在健康检查
阶段回滚，目录会残留——先确认它不是线上版本（`readlink -f /opt/kouantong`），再删除并重发。

### 11.6 线上日志与单元名

- 单元：`kouantong-api.service`（`systemctl is-active kouantong-api`）
- 应用日志：`/var/log/kouantong-api.log`（+ `.log.1`）。**启动失败的应用报错只在这里**；
  `journalctl -u kouantong-api` 只有 systemd 的 start/stop 行，排查时别只看 journald。
- 静态目录：`/var/www/kouantong-h5`、`/var/www/kouantong-admin`

### 11.7 发布后核验：静态产物 hash 三处比对（2026-11-11 实测教训）

发布脚本会同步静态，但**批量 rsync 里的某一个 dist 可能静默漏掉**（实测：admin 同步成功、h5 没到）。
此时页面仍返回 200，只是前端还是旧版——不看 hash 很难发现。

核验四处必须一致（以 h5 为例，admin 换成 `apps/admin/dist-admin` 与 `/var/www/kouantong-admin`）：

```bash
cd <repo>
LOCAL=$(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' apps/h5/dist/index.html | head -1)
RELEASE=$(ssh tencent 'grep -o "assets/index-[A-Za-z0-9_-]*\.js" /opt/releases/kouantong/<tag>/apps/h5/dist/index.html | head -1')
WWW=$(ssh tencent 'sudo grep -o "assets/index-[A-Za-z0-9_-]*\.js" /var/www/kouantong-h5/index.html | head -1')
PUB=$(curl -s https://bianxiaoer.net/ | grep -o 'assets/index-[A-Za-z0-9_-]*\.js' | head -1)
```

排查顺序与处置：

1. **`WWW` 旧、`RELEASE` 新** → 静态没同步：`ssh tencent 'sudo /usr/local/bin/kouantong-release.sh sync-static'`
2. **`RELEASE` 也旧** → dist 没进 release：把本地 dist 直接 rsync 进 release 目录后再同步一次
   ```bash
   rsync -az apps/h5/dist/ tencent:/opt/releases/kouantong/<tag>/apps/h5/dist/
   ssh tencent 'sudo /usr/local/bin/kouantong-release.sh sync-static'
   ```
3. **三处都新、只有 `PUB` 旧** → Cloudflare 缓存了 html：带查询串复核（`?v=$(date +%s)`），或等 TTL / 在 CF 清缓存
4. **四处都新但页面仍旧** → 浏览器强刷；再看应用日志 `/var/log/kouantong-api.log`

为什么容易漏：多条 `rsync` 串在一行命令里时，某一行的失败会被 `tail` 吞掉、也不会中断脚本；
而发布后只看 HTTP 200 无法区分新旧前端。

> 附：`/opt/kouantong` 是软链，读 release 文件请用 `/opt/releases/kouantong/<tag>/...`；
> 写成 `/opt/releases/kouantong-<tag>`（少一级）时 grep 会静默返回空，很容易误判为「文件不存在」（实测踩过）。
### 11.8 两个已实测事故（2026-12-10，必读）

#### (1) Node 类型擦除不支持「需要转译」的 TS 语法

生产用 Node 26 **直接跑 .ts（类型擦除，不做语法转译）**。下面这类语法本地 `tsc` 能过，生产启动即崩：

```ts
// ❌ 报 ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX
constructor(private readonly db: Kysely<Database>) {}
export enum Foo { A = 'a' }
namespace N { export const x = 1; }
```

正确写法：

```ts
private readonly db: Kysely<Database>;
constructor(db: Kysely<Database>) {
  this.db = db;
}
// enum 用常量对象替代
const Foo = { a: 'a' } as const;
```

发布前自查（命中即改）：

```bash
grep -rn 'constructor(private\|constructor(public\|constructor(protected' packages apps --include='*.ts'
grep -rn '^export enum \|^enum ' packages apps --include='*.ts'
```

> 教训：类型检查通过 ≠ 生产可运行。新增模块发布前，用**生产同版本 node** 直接 import 一次。

#### (2) 迁移型发布失败回滚 → 迁移漂移导致旧版崩溃循环

现象：新版健康检查失败 → 发布脚本自动回滚到旧 release → 旧 release 目录没有新迁移文件，但 DB 账本已有该记录 →
`assertStartupPrerequisites` 判定「迁移漂移/缺失」→ 拒绝启动 → systemd 反复重启，`/health/ready` 返回 000，**线上中断**。

处置（A 最快恢复，B 根治）：

```bash
# A. 把新迁移文件补进回滚目标
OLD=$(readlink -f /opt/kouantong)
sudo cp /opt/staging/kouantong-<tag>/packages/db/migrations/<file>.sql $OLD/packages/db/migrations/
sudo chown ubuntu:ubuntu $OLD/packages/db/migrations/<file>.sql
sudo chmod 644 $OLD/packages/db/migrations/<file>.sql   # 必须 ubuntu 可读
sudo systemctl restart kouantong-api

# B. 修好代码后基于新 release 重建 staging 再发一次
```

**权限坑**：`sudo cp` 默认生成 `root:root 600`，服务用户读不到，报错会变成
`EACCES: permission denied, open '.../*.sql'`，症状仍显示「无法读取迁移账本/迁移缺失」，很容易误判为文件没复制成功。

预防：

1. 迁移型发布顺序固定为：备份 → 建 release（**不切链**）→ 在 release 目录跑迁移 → 切链 → 健康检查；
2. 发布前用生产同版本 node import 新增模块（catch 类型擦除问题）；
3. 回滚时同时把「新 release 比回滚目标多出的迁移文件」复制进回滚目标，并修正属主/权限。

### 11.9 手工回填商品必须同时补 product_translations（2026-12-10 事故，必读）

**现象**：商品详情页点「去代购」→ 前端提示「服务暂时不可用，请稍后重试或转人工客服」。
接口真实返回：

```
POST /api/v1/shopping/requests/{id}/search → 422
{"error":{"code":"KTT_2102","message":"无可用商品候选","details":{"mode":"keyword"}}}
```

**根因**：候选检索走 `product_translations`（按请求语言取标题）+ `products.status='active'`。
批量回填如果只写 `products`（title_zh / attributes / image_url），**没有写 zh-CN 译文行**，
关键词层与向量层都查不到候选，搜索必然 0 命中。

实测缺口：

```
本地：活跃商品 809，有 zh-CN 译文行 53   → 搜索 0 候选
生产：活跃商品 978，有 zh-CN 译文行 99   → 搜索 0 候选
```

**排查 SQL**

```sql
select count(*) as active,
       count(*) filter (where exists (
         select 1 from product_translations t
         where t.product_id = p.id and t.locale = 'zh-CN'
       )) as has_zh
from products p
where p.source_platform = 'jd' and p.status = 'active';
```

**修复**：为缺失的活跃商品补 zh-CN 译文行（title / keywords / content_hash）：

```bash
node logs/fix-missing-zh-translations.cjs      # 本地
# 生产：把脚本里的 pg 与 .env 路径改成 /opt/kouantong，在服务器上执行
```

**验证（三步都要 200）**

```bash
POST /api/v1/sessions/anonymous   {"locale":"zh-CN","channel":"h5"}
POST /api/v1/shopping/requests    {"locale":"zh-CN","originalText":"<商品词>"}   # Idempotency-Key ≥16 字符
POST /api/v1/shopping/requests/{id}/search   {"refresh":false}   # 期望 quotes ≥ 1
```

**规范（防复发）**

1. 任何**绕过 `CatalogSyncService`** 的批量写库（回填、修数据、迁移脚本），必须同时补
   `product_translations`（至少 zh-CN；有译文再补 ru-RU / kk-KZ）；
2. 回填后立刻跑上面的三步验证，不要只看 `products` 行数；
3. 每日 03:00 的正常同步走完整链路，不受此影响 —— 只有手工回填会踩。

## 附：tunnel 单元在本机的决策（2026-10-10，Simon 选 B）

- P2-10 交付的 infra/launchd/templates/com.kouantong.tunnel.plist.tmpl 与 scripts/run-tunnel.sh（token / dashboard 托管 ingress）**在本机不启用**。
- 原因：kouantong.pect-dapp.io 已由**共享 config-file 隧道**承载（com.cloudflared.tunnel + ~/.cloudflared/config.yml，隧道 138d05d2 → http://localhost:3401）。
  再起一个 ingress 不一致的 connector 会重演 2026-07 的「多 connector → 间歇 404」事故。
- 若将来要迁移到独立隧道：先在 Cloudflare 侧把该主机名 ingress 指向 http://localhost:3401（或切 DNS），
  再执行 bash scripts/install-launchd.sh --only tunnel --load（令牌放 .secrets/cloudflare-tunnel-token，0600，已在 .gitignore）。
- 代码与模板保留（可复现），只是本机不加载该单元。
