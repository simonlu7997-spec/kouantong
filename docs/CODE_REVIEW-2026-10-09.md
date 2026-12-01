# 口岸通独立第三方代码审查报告

- 审查日期：2026-10-09（Asia/Shanghai）
- 审查角色：独立第三方代码审查员
- 冻结基线：`ARCH_SPEC.md` v1.0.6（2026-10-08）
- 审查方式：源码静态审查、契约/DDL 对比、测试命令、只读文件与运行产物检查
- 结论标记：**已实测验证**表示本次确实执行了命令或读取了实际产物；**静态推断**表示由代码路径推导，未在本环境完成在线复现

## 1. 执行摘要

当前代码库已经形成较清晰的分层、共享契约、参数化数据库访问和较丰富的单元/契约测试；冻结 DDL 与迁移主体一致，类型检查、契约测试、对话测试均通过。实时语音事故后的 9 秒握手窗口、结构化启动错误和 FIR 抗混叠重采样也已落到实现中。

但是，系统仍有一个会直接使核心业务后台流程失效的 **P0**：仓库只构造了 `JobWorker`，没有任何常驻进程或循环调用 `runOnce()`，而就绪探针把 `worker=unknown` 当作可用。由此，酒店占房超时、支付分账、目录翻译/同步、分析任务及音频清理均不会被消费，且监控会错误报告 ready。

此外，支付回调、订单状态、库存变更和任务入队分属多个提交点，存在不可自愈的崩溃窗口；访客 Cookie 实质是可重放的裸 UUID；员工刷新令牌路由与轮换存在功能和并发问题；隐私撤回、音频删除及降级可观测性没有满足冻结基线。这些问题在真实支付、公开 H5 和持续运行场景中具有较高风险。

### 1.1 总体评级

| 维度 | 结论 |
|---|---|
| 契约一致性 | **部分符合**：DDL 高度一致；接口存在访客会话、`openNow`、偏好幂等、密码算法、指标暴露等偏离 |
| 正确性 | **不满足上线要求**：后台任务不运行；支付/订单/库存存在跨提交崩溃窗口；刷新令牌轮换非原子 |
| 安全 | **需尽快整改**：访客身份可重放、种子超管默认口令、超管 TOTP 非强制、代理 IP/Cookie 部署语义不安全 |
| 健壮性 | **不足**：实时语音仍有静默吞错；队列无运行中任务回收；音频索引损坏会被静默重置 |
| 测试质量 | **结构较好但真实链路不足**：桩和契约覆盖丰富，真实浏览器/麦克风/上游/数据库验证仍未进入稳定 CI |
| 性能与资源 | **中等风险**：商家列表 N+1、过滤发生在分页后；音频和多类表缺少已落地的保留期清理 |
| 可维护性 | **中等**：共享契约存在客户端重复定义；outbox 已建但核心跨域流程未采用；部署配置硬编码本机路径 |
| 运维就绪 | **不满足**：worker 缺失、就绪检查失真、启动不拒绝迁移漂移、备份策略未实现每周四周保留 |

## 2. 仓库概览与测试结果

### 2.1 仓库规模

**已实测验证**：

```text
$ git rev-list --count HEAD
34

$ git ls-files | wc -l
570

$ git ls-files '*.ts' '*.tsx' '*.js' '*.mjs' | wc -l
387

$ git ls-files '*.ts' '*.tsx' '*.js' '*.mjs' | xargs wc -l | tail -1
51360 total
```

- 当前审查基于 34 个提交、570 个跟踪文件。
- TypeScript/TSX/JS/MJS 共 387 个文件，约 51,360 行。
- 契约注册表包含 61 条接口，生成的 OpenAPI 包含 57 个 path；差异主要来自同一路径的多方法与非 OpenAPI WebSocket/探针表达方式。

### 2.2 实际运行结果

| 命令 | 结果 | 输出摘要与判断 |
|---|---|---|
| `pnpm lint` | **失败** | 1 个错误：`tests/integration/speech-realtime-voice-gate.test.ts:26` 的 `g` 未使用 |
| `pnpm typecheck` | **通过** | Turbo 22/22 包任务成功，约 1.04 秒，20 个命中缓存 |
| `pnpm test` | **通过** | Turbo 22/22 包任务成功，约 3.78 秒；注意多数任务命中缓存 |
| `pnpm test:contract` | **通过** | 6 个测试文件、45 个测试全部通过 |
| `pnpm test:conversation` | **通过** | 5 个测试文件、83 个测试全部通过 |
| `pnpm contracts:check` | **通过** | 17 个包内测试通过；61 条契约、57 个 OpenAPI path、21/21 错误码覆盖 |
| `pnpm i18n:check` | **通过** | `zh-CN`、`ru-RU`、`kk-KZ` 各 126 个键，一致 |
| 定向语音客户端 Vitest | **通过** | `speech-realtime-voice-gate`、`h5-voice-tts-lifecycle` 共 2 文件、7 测试通过 |
| `pnpm test:integration` | **环境阻断** | 20 文件失败、3 文件通过；1 失败、10 通过、147 跳过。PostgreSQL 为 `connect EPERM 127.0.0.1:5432`，DashScope 为 `ENOTFOUND`，不能据此判定实现失败 |
| `pnpm test:e2e` | **环境阻断** | Playwright Web Server 启动时报 `listen EPERM 127.0.0.1:4301`，未进入测试主体 |
| `pnpm db:check` | **环境阻断** | `connect EPERM 127.0.0.1:5432`，未完成真实数据库校验 |
| `curl` 探测本机 3100/3401/3402/8081 | **环境阻断** | 当前审查沙箱无法访问宿主本地监听端口，不能作为服务下线证据 |

说明：集成、E2E、数据库和在线服务探测的失败均带有明确的沙箱网络/监听权限错误。本报告不把它们误报为项目缺陷；相关在线结论均标记为静态推断或待宿主环境复验。

### 2.3 DDL 基线核对

**已实测验证**：从 `ARCH_SPEC.md` 第 6 节抽取 SQL，与 `packages/db/migrations/202610081200_init.sql` 执行 `diff -u`。差异仅包括迁移文件头说明，以及 PostgreSQL 16 对生成列表达式要求 immutable 而引入的 `ktt_array_to_string_immutable()` 包装；表、列、约束、索引主体一致。此偏差已在迁移内明确登记，未发现擅自修改冻结 DDL 的证据。

## 3. 发现清单

## P0 — 必须修

### P0-1 后台任务消费者没有运行，且就绪探针掩盖故障

- **结论类型**：已实测代码检索；运行影响为静态推断。
- **位置**：
  - `packages/jobs/src/application/worker.ts:38`
  - `apps/api/src/bootstrap/stay.ts:45`
  - `apps/api/src/bootstrap/payment.ts:108`
  - `apps/api/src/bootstrap/analytics.ts:35`
  - `apps/api/src/bootstrap/catalog.ts:85`
  - `apps/api/src/index.ts:45`
  - `apps/api/src/routes/health.ts:29`
  - `packages/db/src/repositories/stay.ts:721`
  - `infra/launchd/com.kouantong.api.plist:5`
  - `infra/launchd/com.kouantong.h5.plist:5`
- **证据**：全仓库检索 `runOnce(` 仅找到 `JobWorker` 定义及测试，没有生产调用；四个 bootstrap 只创建 worker。`infra/launchd` 只有 API 和 H5，没有 `com.kouantong.worker`。API 启动未传 `workerState`，默认为 `unknown`；`/health/ready` 仅在 worker 为 `down` 时失败，因此 `unknown` 仍返回 200。
- **影响**：酒店未支付订单不会按时释放占房；支付分账不会执行；目录同步/翻译与分析任务积压；音频保留期删除无法运行。核心库存、资金和隐私义务同时失效，且现有探针无法报警。已被 claim 为 `running` 的任务也没有超时回收路径，进程崩溃后可能永久卡住。
- **具体修改建议**：
  1. 新建独立 worker 入口，注册所有领域 handler，以有限并发循环执行 `runOnce()`；实现 SIGTERM 优雅停机、轮询退避和任务耗时指标。
  2. 增加 `com.kouantong.worker` 或等效容器/进程编排单元，不要把 worker 隐式寄生在 API 请求进程。
  3. 对 `running` 且 `locked_at` 超时的任务做租约回收；重试使用指数退避加抖动，而不是固定 30 秒。
  4. worker 启动后写心跳；`/health/ready` 必须要求心跳新鲜且状态为 `ok`，`unknown` 应返回 503。
  5. 增加端到端验收：入队一个过期订单任务，断言 worker 消费、库存释放、任务成功和就绪状态联动。

## P1 — 尽快修

### P1-1 支付成功、业务订单、库存与分账任务不是原子流程

- **结论类型**：静态推断；当前支付宝为设计内 stub，但这是切换真实支付前的阻断项。
- **位置**：
  - `packages/domain-payment/src/application/payment-service.ts:344`
  - `packages/domain-payment/src/application/payment-service.ts:365`
  - `packages/domain-payment/src/application/payment-service.ts:371`
  - `packages/domain-stay/src/application/hotel-order-service.ts:103`
  - `packages/domain-stay/src/application/hotel-order-service.ts:134`
  - `packages/domain-stay/src/application/hotel-order-service.ts:177`
  - `packages/db/src/repositories/misc.ts:157`
- **证据**：支付回调先把 `payment_transactions` 更新为 `succeeded`，随后才调用 `settlement.markPaid()` 和 `jobs.enqueue()`；任一步骤异常后，重放通知会因支付已非 `created/pending` 而作为 duplicate 返回，无法补齐订单或分账。酒店创建先提交库存 hold，再创建订单并入队；支付确认先改订单，再确认售出库存。仓库已有 outbox repository，但核心流程没有使用。
- **影响**：可产生“支付成功但订单未支付”“订单已支付但库存仍 held”“订单存在但无过期任务”“分账永远未入队”等永久不一致。涉及资金和库存，人工修复成本高。
- **具体修改建议**：
  1. 将支付状态迁移、业务订单状态和 outbox 事件写入同一个 Kysely/数据库事务。
  2. worker 从 outbox 幂等投递分账；业务状态机应支持重复回调时检查并修复缺失步骤，而不是仅返回 duplicate。
  3. 酒店占房、订单创建、过期事件写入同一事务；支付确认与 held→sold 库存转换同事务完成。
  4. 增加故障注入测试：分别在状态更新后、订单更新后、入队前抛错，再重放通知并断言最终收敛。

### P1-2 支付意图并发可创建多个上游交易，且上游副作用先于本地持久化

- **结论类型**：静态推断；真实支付切换风险。
- **位置**：
  - `packages/domain-payment/src/application/payment-service.ts:160`
  - `packages/domain-payment/src/application/payment-service.ts:173`
  - `packages/domain-payment/src/application/payment-service.ts:211`
  - `packages/domain-payment/src/application/payment-service.ts:221`
  - `packages/db/migrations/202610081200_init.sql:400`
- **证据**：代码先查询业务订单是否有 active payment，再调用供应商 `createTrade()`，最后插入本地记录。数据库没有“同一业务订单只能有一个 active payment”的唯一约束；不同幂等键并发请求可同时通过查询。若供应商调用成功而本地插入失败，会留下孤儿交易。
- **影响**：用户可能看到多个可支付交易；供应商和本地账本不一致；后续通知匹配及退款处理复杂化。
- **具体修改建议**：按业务订单建立支付意图锁或独立 `payment_intents` 唯一槽位；先事务性预留本地 `creating` 记录，再调用上游，最后条件更新；对未知结果建立主动查询/补偿任务，并增加不同幂等键并发测试。

### P1-3 员工刷新令牌功能不可用且轮换可并发复用

- **结论类型**：静态推断。
- **位置**：
  - `apps/api/src/routes/auth.ts:115`
  - `packages/domain-identity/src/application/staff-auth.ts:121`
  - `packages/db/src/repositories/staff.ts:165`
  - `apps/admin/src/lib/session.ts:49`
- **证据**：刷新路由在读取 refresh Cookie 前先调用 `requireStaff(request)`，因此 access token 已过期时无法刷新。后台仅把 access token 写入 localStorage，未发现调用刷新接口的代码。轮换流程是“查询旧 token→插入新 token→撤销旧 token”，无事务、行锁或条件消费；两个并发刷新均可能成功。
- **影响**：后台 15 分钟左右即被迫重新登录；被窃取的 refresh token 存在并发重放窗口；令牌链可能分叉。
- **具体修改建议**：刷新路由只认证 HttpOnly refresh Cookie；用单事务和 `UPDATE ... WHERE revoked_at IS NULL RETURNING` 原子消费旧 token，再插入新 token；发现已使用 token 时撤销整条 token family；后台增加单飞刷新和 401 重试，access token 优先只保存在内存。

### P1-4 匿名访客身份是可重放的裸 UUID，并允许请求体指定他人身份

- **结论类型**：静态推断。
- **位置**：
  - `apps/api/src/routes/auth.ts:20`
  - `apps/api/src/routes/auth.ts:50`
  - `packages/domain-identity/src/application/anonymous-session.ts:41`
  - `apps/api/src/plugins/auth.ts:75`
- **证据**：`POST /sessions/anonymous` 接收 `existingVisitorId` 并优先于 Cookie；只要数据库存在该 UUID 就复用。鉴权中间件仅检查 `kt_vid` 字符串形状是否为 UUID，未校验 `visitor_identities` 中已存的哈希锚点。所谓锚点是对同一公开 UUID 的哈希，并未提供持有者证明。
- **影响**：一旦 visitor UUID 从日志、截图、接口响应、浏览器存储或其他渠道泄露，攻击者可接管对应会话、对话和订单归属。UUID 随机性只能降低枚举，不能防止重放。
- **具体修改建议**：移除请求体 `existingVisitorId`；Cookie 改为独立的高熵随机 session secret，仅在库中存哈希，或使用带轮换/版本的 HMAC 签名 Cookie；每次请求验证 secret/hash 与 visitor 绑定；对敏感操作增加短期会话和风险审计。

### P1-5 隐私同意撤回后仍写入并保留画像

- **结论类型**：静态推断；与 ARCH_SPEC §2.4 明确冲突。
- **位置**：
  - `apps/api/src/routes/auth.ts:77`
  - `packages/domain-identity/src/application/preferences.ts:45`
  - `packages/domain-identity/src/application/preferences.ts:52`
- **证据**：无论 `profileConsent` 为 true 或 false，服务都会继续 `profiles.upsert()` 写入路线、车型和价格偏好；未发现撤回后的去标识化任务。该写接口也未使用契约要求的 `Idempotency-Key` 处理器。
- **影响**：撤回同意不产生实际数据处理变化，可能违反项目自身隐私承诺；客户端重试还可能产生不可审计的重复状态更新。
- **具体修改建议**：当 consent=false 时拒绝新的画像字段、清空/去标识化已有画像并记录审计；将清理事件事务性写入 outbox；给偏好更新接入幂等插件，增加“撤回后不再存储”的数据库集成测试。

### P1-6 音频 24 小时删除义务没有运行，且索引错误会被静默当作空库

- **结论类型**：已实测运行产物 + 静态审查。
- **位置**：
  - `packages/domain-communication/src/jobs/audio-cleanup.ts:29`
  - `packages/domain-communication/src/jobs/audio-cleanup.ts:48`
  - `apps/api/src/bootstrap/communication.ts:145`
  - `packages/adapters/src/speech/audio-store.ts:179`
  - `packages/adapters/src/speech/audio-store.ts:209`
- **证据**：清理 handler 和调度函数存在，但 communication bootstrap 没有注册或调度它，且 P0 所述 worker 不运行。只读检查 `artifacts/audio/index.json` 得到 `total=41, active=41, expiredActive=1, deleted=0`，目录占用约 4.9 MB、数据文件 41 个。`load()` 捕获任何读取/JSON 错误后直接重置为空索引；`put()` 先写音频文件再更新索引，失败会产生孤儿文件。
- **影响**：包含个人语音的数据超过承诺期限留存；索引损坏会使文件失去可发现性和清理能力；长期运行会持续占用磁盘。
- **具体修改建议**：音频处理成功后立即删除原始音频；保留期仅作失败兜底。注册周期清理任务，并增加直接扫描 `data/` 的孤儿回收。索引解析失败必须报警并停止写入，不能静默归零；索引和文件写入使用可恢复的临时文件/事务式流程。增加“过期文件真实从磁盘消失”的测试与指标。

### P1-7 实时语音和 ASR 降级仍有静默吞错路径

- **结论类型**：静态审查。
- **位置**：
  - `apps/api/src/bootstrap/communication.ts:82`
  - `apps/api/src/bootstrap/communication.ts:125`
  - `packages/domain-communication/src/application/transcription-service.ts:102`
  - `packages/domain-communication/src/application/transcription-service.ts:122`
- **证据**：`createReplyGenerator()` 捕获全部异常后直接返回通用 fallback，没有日志、错误分类、请求/会话/供应商上下文或计数器。非实时 ASR 也捕获全部异常并返回 `asr_failed`，没有日志。数据库错误、契约错误、程序 bug 与预期上游不可用被合并。
- **影响**：会复现“用户看到兜底、线上无诊断”的事故模式；内部一致性问题可能被伪装成供应商降级，延长 MTTR。
- **具体修改建议**：仅对明确可降级的上游错误 fallback；内部错误继续抛出或返回独立错误码。结构化记录 `requestId/sessionId/conversationId/provider/stage/errorClass`，严禁记录音频和完整文本；增加 fallback 原因指标与告警阈值，并在测试中断言日志/指标而非只断言文案。

### P1-8 H5 未复用共享 WebSocket 契约，协议漂移风险仍然存在

- **结论类型**：静态审查。
- **位置**：
  - `packages/contracts/src/speech/index.ts:202`
  - `apps/h5/src/lib/voice-realtime.ts:8`
  - `apps/h5/src/lib/voice-realtime.ts:541`
  - `apps/h5/src/lib/voice-realtime.ts:646`
- **证据**：共享包明确提供 `SPEECH_EVENTS` 和 Zod server-event schema，但 H5 没有导入它们，而是本地硬编码事件名、消息结构和分支处理；接收帧也未用共享 Zod schema 做运行时解析。
- **影响**：供应商/服务端字段调整时，客户端可继续编译但运行时静默失配，属于近期“协议参数漂移”事故的同类隐患。
- **具体修改建议**：让 H5 直接导入浏览器安全的事件常量与 schema；所有 JSON 帧先 `safeParse`，解析失败记录事件类型、schema 版本与脱敏片段；为每个事件做共享契约 round-trip 测试，禁止重复字符串常量。

### P1-9 真实语音验证层仍不足，重采样器没有信号级回归测试

- **结论类型**：已实测测试结构与定向测试；真实链路本环境未运行。
- **位置**：
  - `playwright.config.ts:6`
  - `playwright.config.ts:35`
  - `tests/e2e/h5.spec.ts:294`
  - `tests/e2e/h5.spec.ts:381`
  - `apps/h5/src/lib/voice-realtime.ts:217`
  - `tests/integration/speech-realtime-voice-gate.test.ts:1`
- **证据**：Playwright 使用 fake media，WebSocket 测试通过 `page.routeWebSocket()` 自建桩；慢 ready 回归仅等待约 2.5 秒的桩。真实 DashScope smoke 依赖凭据并非稳定 CI gate，也没有覆盖浏览器采集→重采样→H5 代理→API→真实上游→TTS 的整链路。检索未发现 `PcmResampler` 的频谱、样本数或长时间漂移测试。
- **影响**：真实握手、真实浏览器音频格式、代理升级、上游协议和 DSP 回归仍可同时逃过 CI；近期五类事故中的第 1、3、4、5 类仍缺完整防线。
- **具体修改建议**：建立两层 gate：固定 WAV/虚拟声卡的真浏览器 E2E，以及每日/发布前真实上游 smoke。对 FIR 加入 48k→16k 正弦扫频测试，断言通带、阻带衰减、输出样本数和 10 分钟累计漂移；上游 smoke 必须断言 `session.update` 被接受并收到 ready/final/TTS，不只断言连接建立。

### P1-10 密码与高权限账号策略偏离冻结安全基线

- **结论类型**：静态审查。
- **位置**：
  - `packages/domain-identity/src/domain/crypto.ts:43`
  - `packages/domain-identity/src/application/staff-auth.ts:174`
  - `packages/db/seeds/seed.ts:14`
  - `packages/db/seeds/seed.ts:763`
  - `packages/db/scripts/migrate.ts:20`
- **证据**：ARCH_SPEC 要求 Argon2id，当前实现为 scrypt。`checkTotp()` 在没有 secret 时直接通过，因此 super_admin 并非强制 TOTP。种子默认口令为 `DevStaff!2026`，会创建 `admin` super_admin；`db:migrate --seed` 没有生产环境保护。
- **影响**：误在生产执行 seed 可创建已知口令超管；超管无需二次因子；密码迁移与基线不一致。后台不公网暴露降低暴露面，但不消除内网、隧道误配和凭据泄露风险。
- **具体修改建议**：生产环境硬拒绝 seed；种子密码必须显式提供且禁止默认值；生产不创建超管种子。迁移到参数明确的 Argon2id，并在登录成功时渐进重哈希旧 scrypt。对 super_admin 强制已绑定 TOTP，否则拒绝登录并进入受控绑定流程。

### P1-11 反向代理部署下 IP、限流和 Secure Cookie 语义错误

- **结论类型**：静态推断，基于当前 launchd/H5 代理拓扑。
- **位置**：
  - `apps/h5/scripts/serve.mjs:39`
  - `apps/api/src/bootstrap/server.ts:68`
  - `apps/api/src/bootstrap/server.ts:107`
  - `apps/api/src/plugins/request-context.ts:39`
  - `infra/launchd/com.kouantong.h5.plist:15`
- **证据**：H5 代理通过 localhost 访问 API；Fastify 设置 `trustProxy:false`，限流 key 使用 `request.ip`，因此 API 看到的请求来源趋向同一回环地址。Cookie 是否加 `Secure` 由 `API_PUBLIC_BASE_URL` 是否为 HTTPS 决定，而当前本地配置指向 `http://127.0.0.1:3100`，与外层 Cloudflare HTTPS 终止不一致。
- **影响**：所有公网用户可能共享全局限流桶并共享相同 IP 审计哈希，既可造成相互误限流，也削弱风控；公开 HTTPS 页面收到的身份/刷新 Cookie 可能缺少 Secure 属性。
- **具体修改建议**：只信任明确的本机代理 hop，并规范传递/覆盖 `X-Forwarded-For` 和 proto；限流采用可信客户端 IP 加访客/员工主体的组合键。Cookie 安全策略由部署模式显式配置并在生产强制 Secure、HttpOnly、SameSite；加入经过真实代理的集成测试。

### P1-12 支付宝通知的原始 JSON、商户必填项和币种校验不完整

- **结论类型**：静态审查；真实支付宝切换阻断项。
- **位置**：
  - `apps/api/src/routes/webhooks.ts:31`
  - `apps/api/src/routes/webhooks.ts:48`
  - `packages/adapters/src/alipay/notification.ts:91`
  - `packages/contracts/src/webhooks/index.ts:26`
  - `tests/contract/alipay-notification.test.ts:80`
- **证据**：仅 form parser 保留 raw body；JSON 请求在路由中通过 `JSON.stringify(request.body)` 重建，字节序列可能与签名原文不同。配置了 appId/sellerId 时，代码只在通知字段“存在且不匹配”时拒绝，缺失字段会通过。通知未验证 currency；测试覆盖不匹配，但未覆盖 app/seller 缺失和非 CNY。
- **影响**：真实 JSON 通知可能全部验签失败；缺少商户字段或币种异常的通知可能被接受，违反冻结基线“签名、App ID、商户、金额、币种、订单”全校验要求。
- **具体修改建议**：为所有支持的 webhook content-type 在解析器层保留原始字节；配置存在时要求 appId/sellerId 必须出现且相等；显式解析并要求 CNY；加入字段缺失、JSON 空白/键顺序、错误币种和重复通知的契约测试。

### P1-13 启动过程不执行冻结基线要求的关键依赖拒绝检查

- **结论类型**：静态审查。
- **位置**：
  - `apps/api/src/index.ts:45`
  - `apps/api/src/routes/health.ts:66`
- **证据**：API 构建后直接 `listen()`，迁移账本、DDL drift、pgvector 和 worker 只在请求 `/health/ready` 时检查；迁移检查仅确认账本非空，没有与迁移文件集合比较。`app.kttReady` 也未见赋值，`/metrics` 的 ready gauge 会一直为 0/假值。
- **影响**：服务可以在缺迁移、缺 vector 或 worker 不可用时对外接流量；探针与真实状态不一致，滚动部署和故障定位不可靠。
- **具体修改建议**：启动前执行严格的 migration 文件/账本比对、关键表与 vector 扩展检查；任何 pending/drift 直接退出。worker 采用独立心跳检查；统一由 readiness 状态源驱动 HTTP 和 Prometheus 指标。

## P2 — 应修

### P2-1 `/metrics` 无访问控制，且暴露策略偏离内网/令牌契约

- **结论类型**：静态审查。
- **位置**：`apps/api/src/routes/health.ts:37`
- **证据**：启用指标后任何可达请求均可读取；没有管理令牌、来源限制或独立监听地址。
- **影响**：当前指标内容较少，但未来加入队列、供应商、错误和业务指标后会扩大信息泄露面。
- **具体修改建议**：仅绑定内网/localhost 或要求独立 metrics token；在反向代理层拒绝公网 `/metrics`，并加入未授权 401/404 测试。

### P2-2 商家列表忽略 `openNow`，且存在 N+1 与分页后过滤

- **结论类型**：静态审查。
- **位置**：
  - `packages/contracts/src/public/index.ts:79`
  - `apps/api/src/routes/public-catalog.ts:19`
  - `packages/domain-merchant/src/application/merchant-query.ts:73`
  - `packages/domain-merchant/src/application/merchant-query.ts:138`
- **证据**：契约接受 `openNow`，路由未传给领域服务，服务输入也没有对应字段。服务先分页取商家，再在内存过滤 price/halal/parking；每个商家单独查询 translations，最多产生 1+N 查询。
- **影响**：客户端传 `openNow=true` 仍可能返回关门商家；页面可能少于 pageSize 且 nextCursor 语义失真；高 pageSize 时数据库往返增加。
- **具体修改建议**：在 repository SQL 中完成所有过滤和营业时间判断，再分页；批量 join/聚合所需 locale 翻译；加入过滤跨分页边界和查询次数测试。

### P2-3 金额 schema 未限制 JavaScript 安全整数

- **结论类型**：静态审查。
- **位置**：`packages/contracts/src/common/index.ts:22`
- **证据**：`fenSchema` 仅要求非负整数，没有 `Number.isSafeInteger`/最大值约束；数据库 bigint 在多处映射为 JavaScript Number。
- **影响**：极端或恶意金额可发生精度丢失、错误分账或数据库溢出。正常口岸消费金额触发概率低，但资金代码应防御。
- **具体修改建议**：统一使用安全整数上限和业务金额上限；数据库边界优先用 bigint/string，所有加减乘和 JSON 序列化建立统一 Money 类型与属性测试。

### P2-4 语音时长上限依赖客户端可选字段

- **结论类型**：静态审查。
- **位置**：`apps/api/src/routes/voice.ts:22`
- **证据**：`durationSeconds` 是 multipart 可选字段；缺失或伪造时服务仅受文件大小限制，未从音频容器/PCM 样本数验证真实时长。
- **影响**：压缩音频可绕过 60 秒约束，增加 ASR 成本、内存和处理时间，形成资源滥用面。
- **具体修改建议**：服务端解析音频头或用受限解码器计算时长；实时流按累计样本/墙钟双重限制；客户端字段仅作提示，不作可信依据。

### P2-5 根级验收脚本缺少安全、可访问性、包体与检索评测 gate

- **结论类型**：静态审查。
- **位置**：`package.json:12`
- **证据**：冻结基线引用的 `test:security`、`test:a11y`、`test:bundle-size`、`eval:retrieval` 不存在；`verify` 也不包含 E2E、数据库 check、真实语音 smoke 或备份恢复验证。
- **影响**：高风险项依赖人工记忆，发布前容易漏跑；“单元测试全绿”不能代表上线验收完成。
- **具体修改建议**：补齐命令并分层：PR gate 跑 lint/type/单元/契约/安全静态检查；受控集成环境跑数据库、E2E、真实上游 smoke；发布 gate 跑备份恢复、包体和关键 SLO 冒烟。

### P2-6 当前主分支 lint 不通过

- **结论类型**：已实测验证。
- **位置**：`tests/integration/speech-realtime-voice-gate.test.ts:26`
- **证据**：`pnpm lint` 报 `@typescript-eslint/no-unused-vars`，未使用常量 `g`。
- **影响**：根 `verify` 在第一步即失败，CI 信号失真，也会掩盖后续检查。
- **具体修改建议**：删除未使用变量或把它用于明确断言；将 lint 设为必过保护，并避免仅靠缓存报告测试成功。

### P2-7 队列重试与保留期清理机制不完整

- **结论类型**：静态审查。
- **位置**：
  - `packages/db/src/repositories/stay.ts:721`
  - `packages/db/src/repositories/stay.ts:759`
  - `packages/db/migrations/202610081200_init.sql:420`
- **证据**：失败任务固定 30 秒后重试，没有指数退避/抖动；无 stale-running reclaim。除分析聚合保留逻辑外，未发现 idempotency keys、过期 refresh token、outbox、对话 180 天、审计三年等周期删除任务。
- **影响**：供应商故障时形成同步重试风暴；崩溃任务永久卡住；数据库和磁盘长期增长。
- **具体修改建议**：实现租约、指数退避、dead-letter 告警；为所有带 `expires_at`/保留期的表建立可审计清理任务和批量上限，并监控年龄与行数。

### P2-8 H5 静态服务器可被畸形 URL 触发未捕获异常，且缺少安全响应头

- **结论类型**：静态推断。
- **位置**：`apps/h5/scripts/serve.mjs:132`
- **证据**：请求路径直接调用 `decodeURIComponent()`，没有 try/catch；畸形百分号编码会抛异常。静态响应只设置 content-type 和 cache-control，未设置 CSP、`X-Content-Type-Options`、Referrer-Policy、Permissions-Policy 等。
- **影响**：恶意 URL 可能造成请求处理异常，取决于 Node uncaught 行为可升级为进程退出；缺少浏览器侧纵深防御，后台 access token 又存于 localStorage，XSS 后果较重。
- **具体修改建议**：安全捕获 URL 解析错误并返回 400；统一添加安全头和严格 CSP；静态路径校验使用 `path.resolve` 后确认仍在 dist 根目录内；添加畸形 URL 与目录穿越测试。

### P2-9 备份脚本未实现“每周保留 4 周”，也无已验证调度证据

- **结论类型**：静态审查；本环境未执行恢复。
- **位置**：
  - `scripts/backup-db.sh:64`
  - `scripts/backup-db.sh:67`
  - `infra/launchd/.gitkeep:1`
- **证据**：脚本只删除 7 天前的所有备份，没有单独保留每周快照 4 周。恢复验证是可选 `--verify-restore`；未发现定时备份 launchd/cron 或最近恢复演练产物。
- **影响**：满足不了 ARCH_SPEC 的每日 7 天、每周 4 周策略；备份存在不等于 RPO/RTO 已验证。
- **具体修改建议**：区分 daily/weekly 目录或标签，保留 7 个日备和 4 个周备；调度每日执行并至少每周自动恢复到临时库；记录恢复耗时、表数、vector 扩展和业务校验结果并告警失败。

### P2-10 部署描述硬编码单机绝对路径，缺少 worker/后台/隧道的可重复声明

- **结论类型**：静态审查。
- **位置**：
  - `infra/launchd/com.kouantong.api.plist:9`
  - `infra/launchd/com.kouantong.api.plist:14`
  - `infra/launchd/com.kouantong.h5.plist:9`
- **证据**：plist 硬编码 `/opt/homebrew/bin/node` 和当前用户工作区绝对路径；仓库仅声明 API/H5，没有 worker、后台、Tunnel、备份任务的可复现服务定义。
- **影响**：换机、换用户或 Node 安装位置变化会失败；实际运行状态依赖机器外手工配置，审计与灾备困难。
- **具体修改建议**：用模板或安装脚本生成绝对路径，版本化全部服务单元和依赖顺序；提供一次性验收命令验证端口、进程、心跳、日志目录和重启策略。后台继续不公网暴露，这是正确的安全决策。

### P2-11 幂等并发等待窗口硬编码为 1 秒，慢外部调用会返回处理中错误

- **结论类型**：静态推断。
- **位置**：`apps/api/src/plugins/idempotency.ts:11`
- **证据**：并发同键请求最多轮询约 `40 × 25ms = 1s`；支付、AI 或供应商调用常超过此窗口，第二请求会得到 `KTT_1004`，而非在首请求完成后重放结果。
- **影响**：移动网络自动重试可能把正常慢请求表现为冲突/失败，属于“写死阈值与真实延迟不匹配”的同类风险。
- **具体修改建议**：按接口配置合理窗口；将 in-progress 状态明确映射为 202/Retry-After 或等待首请求完成；外部副作用采用本地预留+异步状态查询，避免长时间持有请求。

## P3 — 可选优化

### P3-1 订单号日期使用 UTC，上海时区凌晨会显示前一天

- **结论类型**：静态推断。
- **位置**：
  - `packages/domain-stay/src/domain/dates.ts:17`
  - `packages/domain-shopping/src/domain/ids.ts:6`
- **证据**：编号日期通过 `getUTCFullYear/getUTCMonth/getUTCDate` 生成，而业务所在地与当前部署时区为 Asia/Shanghai。
- **影响**：北京时间 00:00–07:59 创建的订单号日期可能是前一日，主要影响客服检索和运营认知，不影响数据库时间戳正确性。
- **具体修改建议**：明确编号日期的业务时区，使用 Temporal/可靠时区库生成 Asia/Shanghai 日期，并补跨午夜测试。

### P3-2 管理端 access token 持久化在 localStorage

- **结论类型**：静态审查。
- **位置**：`apps/admin/src/lib/session.ts:49`
- **证据**：完整 session JSON 写入 Web Storage。后台不公网暴露是有效缓解措施，但任意同源 XSS 仍可直接读取 token。
- **影响**：XSS 后凭据可被导出；与当前刷新机制缺陷叠加时，用户体验和安全均较差。
- **具体修改建议**：access token 仅保存在内存，refresh token 仅放 HttpOnly/Secure Cookie；增加 CSP、依赖审计和自动刷新。

## 4. 事故同类隐患专项结论

### 4.1 写死超时/阈值

- **已改善**：H5 实时语音 ready 等待已从事故中的 1200ms 调整为 `DEFAULT_CONNECT_TIMEOUT_MS=9000`，并有慢 ready 桩测试。
- **仍有风险**：幂等并发只等待 1 秒；队列固定 30 秒重试；这些阈值未按真实依赖延迟分层配置，也缺少生产分位数指标驱动。

### 4.2 catch 后静默回退

- **已改善**：客户端实时语音启动错误具有 code/detail，并要求输出 console/UI 诊断。
- **仍有风险**：服务端对话 reply generator 和 ASR 转写仍捕获全部异常后直接 fallback；音频索引读取/解析异常被当作空索引。

### 4.3 客户端与服务端契约漂移

- **已改善**：服务端使用共享 speech schema，契约包提供事件常量和错误码。
- **仍有风险**：H5 重复硬编码 WebSocket 事件和载荷，没有共享 schema 运行时验证；`openNow` 已在契约出现但实现未消费。

### 4.4 DSP 与帧连续性

- **已改善**：当前重采样器使用 33-tap Hamming-windowed sinc FIR，并维护跨块 buffer/position，不再是简单线性降采样。
- **仍有风险**：没有频谱、样本计数、长时间漂移和真实麦克风回归测试，算法修改后仍可能复发。

### 4.5 只在桩下通过的测试

- **结论**：风险仍高。H5 E2E 的媒体和 WebSocket 均为桩；真实 DashScope smoke、数据库集成和完整浏览器链路未成为稳定 gate。本次环境也未能完成真实依赖复验，因此发布前必须在宿主或受控 CI 环境补跑。

## 5. 各审查维度结论

### 5.1 契约一致性

- DDL 主体与冻结基线一致，immutable wrapper 偏差有明确说明。
- WebSocket 服务端契约集中，但 H5 未复用共享定义。
- `openNow`、偏好幂等、匿名会话身份恢复、Argon2id、metrics 暴露和启动拒绝策略存在偏离。
- 支付/商品/无 Key 语音 stub 属于设计内状态，本报告未把“仍为 stub”本身列为缺陷；只评估了真实切换风险。

### 5.2 正确性

- 库存仓储使用数据库行锁、条件更新和排序锁定，方向正确。
- 核心问题是 worker 不运行，以及支付、订单、库存、任务之间缺少同事务/outbox 收敛机制。
- 刷新令牌“单次使用”语义未被原子实现。
- 金额主要使用分整数计算，但 JS Number 与 bigint 边界缺少安全上限。

### 5.3 安全

- Fastify/Pino 对 Authorization、Cookie、密码、TOTP、电话、access/refresh token 做了日志脱敏。
- Kysely 查询以参数绑定为主，未发现直接拼接外部输入形成 SQL 注入的证据。
- 对话在持久化前执行 DLP，后台查看敏感对话有脱敏和审计逻辑。
- 主要缺口是裸 UUID 访客身份、种子超管、非强制 TOTP、代理 IP/Cookie 语义和 webhook 必填校验。

### 5.4 健壮性

- 错误码和 HTTP 契约覆盖较系统，契约测试通过。
- 降级链路可观测性不一致，服务端仍有静默 fallback。
- 队列缺租约回收，音频索引损坏处理不安全，24 小时清理未运行。

### 5.5 测试质量

- 单元、契约和对话测试数量与组织质量较好；支付签名、金额/商户不匹配、库存并发等均有测试意图。
- 本次契约测试 45/45、对话测试 83/83、定向语音客户端 7/7 通过。
- 主分支 lint 失败；真实数据库、E2E、上游和浏览器整链路缺少稳定 CI 证明。
- 缺少支付跨步骤故障注入、refresh 并发、访客冒用、隐私撤回、DSP 信号级、队列崩溃恢复等负例。

### 5.6 性能与资源

- 数据库有较完整的主键、外键和常用索引，库存锁使用 `SKIP LOCKED`/行锁的思路合理。
- 商家列表存在 N+1 和分页后过滤。
- 音频文件已出现过期未删除；多类保留期任务未落地，长期运行有磁盘/表膨胀风险。

### 5.7 可维护性

- monorepo 分层和端口/领域边界总体清楚，共享 contracts/i18n 是优点。
- H5 WebSocket 重复协议、outbox 未用于关键流程、部署依赖手工配置，增加跨模块漂移和恢复成本。
- 未发现需要立即删除的大规模死代码；但 worker 对象“构造却无人执行”是典型的表面完成、运行链路未闭合。

### 5.8 运维就绪

- 已有 live/ready/metrics、备份/恢复脚本和 launchd 基础文件。
- 但 ready 对 worker 失真，启动不拒绝 drift，metrics ready gauge 未接状态，worker 服务缺失。
- 备份脚本有 gzip、完成标记和 SHA-256 校验，这是良好基础；每周四周保留、自动调度和实际恢复演练证据仍缺失。

## 6. 已验证良好

- **DDL 对齐**：冻结 DDL 与首个迁移除已登记 PostgreSQL immutable wrapper 外一致。
- **共享契约**：`contracts:check` 通过，61 条接口、21/21 错误码已被检查；三语 i18n 键完全一致。
- **类型系统**：`pnpm typecheck` 22/22 包通过。
- **数据库安全**：核心访问使用 Kysely 参数绑定；库存 hold 使用数据库行锁和条件更新，避免简单超卖。
- **金额基础**：分账使用整数分并校验总和，未使用浮点元金额作为账本主值。
- **日志脱敏**：Authorization、Cookie、密码、TOTP、电话及令牌配置了 redact。
- **PII 处理**：联系人电话采用字段加密；对话 DLP 在持久化前执行；后台敏感查看路径有脱敏和审计。
- **支付验签基础**：RSA/RSA2 通知验签和金额/商户不匹配测试存在，契约测试通过；真实切换前仍需补齐本报告所列缺口。
- **语音事故修复基础**：客户端 ready 超时已改为 9 秒，启动失败有结构化诊断；重采样实现已加入抗混叠 FIR 和跨帧状态。
- **设计内限制处理正确**：支付宝、商品池和无 Key 语音 stub 未被误判为缺陷；后台 3402 不公网暴露也未被视为问题。
- **密钥卫生**：本地 `.env` 权限为 0600 且未被 Git 跟踪；本次未发现真实密钥提交入仓的证据。

## 7. 建议修复顺序

1. **先闭合 worker 运行链路与真实 readiness**：改动集中但收益最大，可同时恢复库存释放、分账、清理和分析任务，并让监控不再误报。
2. **把支付/订单/库存/outbox 做成可收敛事务**：资金与库存不一致的代价最高；应在真实支付宝接入前完成故障注入测试。
3. **修复身份边界**：先移除 `existingVisitorId` 冒用入口并改造访客 session secret，再修 refresh 路由与原子轮换；这些改动能直接缩小越权面。
4. **落实隐私删除与音频清理**：现有磁盘产物已经证明有过期音频；应与 worker 修复同步上线并增加报警。
5. **消除语音静默降级并统一 WS 契约**：成本相对低，能显著提高真实事故可诊断性，并降低再次漂移概率。
6. **建立真实依赖测试金字塔**：先加 DSP 信号级单测和跨步骤故障注入，再建设真浏览器/固定 WAV/真实上游发布 gate。
7. **补齐高权限与部署安全**：生产 seed 保护、超管 TOTP、Argon2id、可信代理、Secure Cookie、webhook 必填项应在公网规模扩大前完成。
8. **最后处理性能与运维完善项**：商家 N+1、保留期清理、备份周策略、部署模板和时区编号可在核心正确性修复后推进。

## 8. 需要在非沙箱环境补验的项目

以下内容本次因 `EPERM`/DNS 隔离未能完成，不能视为已验证：

1. `pnpm db:check` 连接真实 PostgreSQL，并核对迁移 drift、索引、约束和 pgvector。
2. `pnpm test:integration` 全量运行，尤其是库存 100 并发、支付幂等/分账/退款对账。
3. `pnpm test:e2e` 使用真实 H5 服务和浏览器执行。
4. 通过固定 WAV 或虚拟麦克风走完 H5→代理→API→DashScope ASR→对话→TTS 全链路。
5. 执行 `bash scripts/backup-db.sh --verify-restore` 并记录 RTO、表数、vector 和关键业务数据校验。
6. 在真实 Cloudflare Tunnel 后检查 `Set-Cookie`、客户端 IP、限流桶、CORS 和 WebSocket upgrade headers。

## 9. 最终结论

最严重的三个问题是：**后台 worker 根本没有生产运行入口且 readiness 仍报可用**、**支付/订单/库存/分账跨多个非原子提交点导致崩溃后无法自愈**、以及 **访客身份使用可重放裸 UUID 并允许请求体指定既有访客**；它们分别会造成核心异步业务全面停摆、资金与库存永久不一致、以及订单/对话归属被接管，建议第一优先修复 worker 与探针，因为它是当前已经确定会影响多条核心链路、且能以相对集中改动恢复系统基本正确性的单点问题。

## 处置台账（更新于 2026-10-10）

| 条目 | 状态 | commit |
|---|---|---|
| P0-1 | 已修 | `2c6e20a` |
| P1-1 / P1-2 / P1-12 | 已修 | `88b8414` |
| P1-3 / P1-10 | 已修 | `a03139f` |
| P1-4 | 已修 | `354a0fe` |
| P1-5 / P1-6 / P1-13 | 已修 | `d15afbb` |
| P1-7 / P1-8 / P1-9 | 已修 | `44aca80` |
| P1-11 | 已修 | `a696c7d` |
| P2-1 | 已修 | `b44aacf` + `4db76bb` |
| P2-2 | 已修 | `49b52c9` |
| P2-3 | 已修 | `c785557` |
| P2-4 | 已修 | `3318f61` |
| P2-5 | 已修（第一层零依赖静态规则保留；第二层 axe-core 真实浏览器扫描。**2026-10-10 第一批扩展**：规则集升至 WCAG 2.2（wcag22aa + 显式启用默认关闭的 target-size），纳入 admin 真实 UI 登录后 5 个表格密集页；新覆盖扫出的真实缺陷已修，白名单仍为空，0 violations） | `9867242` + `03c1a3f`（含 `1c3ad24`、`df05d86`）；扩展：`68b840b` + `6e96f26` |
| P2-6 | 已绿（P0 期修复） | `2c6e20a` |
| P2-7 | 已修 | `9f0054a` + `ef58722` + `1226ba2` |
| P2-7 子项（被非级联外键引用的对话处置） | 已修 = **归档**（不级联删除、不置空外键） | `eba78d4` |
| P2-8 | 已修 | `e9bf008` |
| P2-9 | 已修（方案 A：daily 7 + weekly 4 + launchd 调度 + 自动恢复演练） | `764b24d` |
| P2-10 | 已修（worker 独立进程 + 单元模板化 + 安装脚本 + 验收脚本） | `98ffd3a` |
| P2-11 | 已修 | `04ad5d4` |
| 附带：集成测试串行 | 已修（既有跨文件竞争） | `0df2ef0` |
| P3-1 | 已修（订单/业务单号日期段按 Asia/Shanghai） | `15862ae` |
| P3-2 | 已修（admin access token 迁出 localStorage → 内存 + HttpOnly 刷新 Cookie） | `e890c40` |

**遗留与前置条件**
- P2-5 的 a11y 已完成两层：**零依赖静态规则（PR gate）** + **axe-core 真实浏览器扫描（集成 gate）**；新增依赖仅 `axe-core@4.14.0`（锁定版本）。
  - 第一批（2026-10-10）：规则集升至 WCAG 2.2（wcag22aa + 显式启用默认关闭的 target-size），覆盖 admin 登录后 5 个表格密集页（`logs/task-2026-10-10T10-13-14.log`）。
  - **第二批（2026-10-12）已完成**：覆盖补齐到 admin 登录后 **12 页**（新增 `/dashboard`、`/dispatch` + 商家角色 5 页 `/merchant/profile|inventory|orders|dispatch|dashboard`）；H5 4 条路由第一批已全覆盖，无欠账。登录桩按用户名派生角色（`admin` → super_admin / `merchant` → merchant_admin + 商家归属），新增只读接口桩 7 条。
  - 第二批**新覆盖扫出 2 条真实违规**：① `/dashboard` 的 `aria-progressbar-name`（antd Progress 缺可访问名，**已修**，补 `aria-label`）；② `/merchant/inventory` 的 `aria-allowed-attr`（antd 5.29.3 Form.Item 注入的 `aria-required` 被 rc-select 14.16.8 同时摊到无角色容器上；输入框 `role="combobox"` 语义正确，属**第三方库缺陷**、应用层无解 → 在 `tests/a11y/axe-allowlist.ts` 加 **1 条限定豁免**（页面+规则+理由+跟进已写明））。
  - **第三批（2026-10-12）已完成**：纳入**写操作弹窗 / 抽屉** 6 个（`/merchants#新建商家`、`/merchants#编辑商家`、`/merchants#商家详情`、`/dispatch#指派履约商家`、`/orders#强力干预`、`/merchant/profile#新建 Offering`）—— 打开后扫描、**不提交**，接口全部由只读桩兜底；`/merchants/:id` 桩补 `merchant` 字段供详情抽屉使用。
  - 第三批扫出 2 条违规，与第二批**同一第三方根因**（required Select → 容器上的重复 `aria-required`），已按「**根因写一次 + 按受影响页面逐条登记**」的结构登记为共 **3 条具名豁免**（`/merchant/inventory`、`/merchants#新建商家`、`/merchant/profile#新建 Offering`），每条可独立移除。
  - 复跑结果：**24 passed**；白名单 3 条（同一第三方根因，按页面登记），其余 0 violations。
  - **第四批（2026-10-12）已完成**：纳入需**交互序列**才能到达的状态 —— 筛选空态（`/merchants` 关键字无结果）、错误态（接口 500 → `page-error`）、loading 态（响应延迟 → antd Spin）、二级确认浮层（`/merchants` 归档 Popconfirm、`/orders` 干预弹窗内 Popconfirm）。桩新增可注入行为（`failSuffix` / `delaySuffix` / `emptyQueryMarker`），全部只读、**不确认任何写操作**。
  - ⚠️ 本应用 admin 表格**全部 `pagination={false}` 且无 `sorter`**（游标式接口 + 无排序 UI）→ **不存在「分页 / 排序」可测状态**，未构造伪覆盖。
  - 第四批扫出 1 条**自研代码**真实缺陷：错误态提示 `.ant-typography-danger` 用 antd 默认危险色 `#ff4d4f`，白底仅 **3.26:1**（需 4.5:1）→ **已修**（主题 token `colorError` 改 red-7 `#cf1322`，白底 5.57:1）。
  - **上游核查（2026-10-12）**：`antd` 5.x 最新稳定版即 **5.29.3**（本项目所用；5.30 仅 alpha）→ 5.x 线无修复；`rc-select` 最新即 **14.16.8**（本项目所用）→ 未修；`antd@6.6.5` 已换用 `@rc-component/select@~1.10.1`，但其 `Select.js` 仍硬编码 `omitDomProps: OMIT_DOM_PROPS`（`OMIT_DOM_PROPS = ['inputValue']`），且 `antd 6` 的 FormItem 仍执行 `childProps['aria-required'] = 'true'` → **antd 6 同样未修**。结论：3 条豁免**暂无「升级即消除」路径**，保留并持续跟踪。
  - 最终复跑：**29 passed**；白名单 3 条（同一第三方根因），其余 0 violations。
  - **第五批（2026-10-12）已完成**：纳入剩余交互序列状态 —— 会话详情抽屉（`/conversations` 点行）、订单 Tabs 切换（代搜订单）、**表单校验报错态**（必填未填，只触发前端校验、不发请求）、长列表 40 行、H5 深链 loading 态与「订单不存在」（KTT_1003）。桩新增可注入行为（`failIncludes` / `delayIncludes` / `manyRows`）与 `/admin/conversations/:id` 详情桩。
  - 第五批扫出并修复 **2 条自研代码真实缺陷**：① 会话详情抽屉 Descriptions 标签文字 `colorTextTertiary`(默认 #707070) 在 #f1f1f1 底上仅 **4.38:1** → 主题补 `colorTextTertiary: '#5b6472'`（→5.30:1）；② 实心主按钮 hover 时 antd 会用「更浅的主色」（#0f6bff→#1b70f8），白字仅 **4.02:1** → 新增 `apps/admin/src/styles.css` 覆盖，将 hover/focus/focus-visible/active 统一压深（→5.17:1）。
  - **扫描口径澄清（重要，避免假违规）**：模态打开时背后内容既 inert、又被半透明遮罩压暗，整体扫描会把「压暗后的底色」当作对比度基准（实测把 4.60:1 读成 4.1:1）→ `scan()` 新增 `rootSelector`，模态类用例只扫 `.ant-modal-wrap` 子树；抽屉（无遮罩）仍整体扫描。
  - **白名单 4 条**（同一第三方根因，按受影响页面逐条登记）：`/merchant/inventory`、`/merchants#新建商家`、`/merchant/profile#新建 Offering`、`/merchants#校验报错态`。
  - **最终复跑：35 passed（0 failed）**；自研代码缺陷 **0 遗留**。
- `pnpm verify` 全链路（含 E2E / `smoke.sh`）需在**已加载服务单元且可跑 Playwright** 的环境执行。
- 本机尚未安装 worker / tunnel / backup 单元 → `scripts/verify-deploy.sh` 现为 9 ok / 4 fail（属预期）；安装：`bash scripts/install-launchd.sh --load`（隧道令牌先放 `.secrets/cloudflare-tunnel-token`）。

### 补充决策：P2-10 的 tunnel 单元（2026-10-10）

- **本机决策 = 不启用**（Simon 选 B）：由现有共享 config-file 隧道（com.cloudflared.tunnel / 138d05d2）满足，kouantong.pect-dapp.io → http://localhost:3401。
- 理由：避免同域名多 connector + ingress 不一致导致间歇 404（2026-07 曾发生）。
- 代码/模板保留可复现；详见 docs/operations.md 末尾附录。
