# ARCH_SPEC.md — 口岸通 AI Native 口岸服务平台架构规约

> 状态：**冻结基线 v1.0.29**  
> 日期：2026-10-17  
> 适用仓库：`kouantong/`  
> 主需求依据：`docs/source-brief-driver-service.html`  
> 参考需求：`docs/source-brief-earlier.html`  
> 治理规则：本文件由架构层维护；执行层不得擅自改变模块边界、技术栈、数据库 Schema、接口语义或支付资金路径。发现冲突时停止编码，在 `logs/task-<时间戳>.log` 记录并上报。

---

## 1. 业务目标与背景

### 1.1 一句话目标

为入境霍尔果斯、日在境约 3,500 人的中亚货运司机提供三语（中文、俄语、哈萨克语）AI Native 口岸服务入口：司机通过说话或输入表达需求，平台完成意图识别、必要澄清、给出 3 个可执行选项并推进住宿、购物代搜、餐饮休闲的履约。

### 1.2 业务目标

1. **住宿现金流闭环**：H5 完成发现与咨询，支付宝小程序完成身份授权、下单与支付；资金由支付宝直接结算至宾馆商家并按签约规则分账给平台，平台不直接持有用户资金。
2. **购物代搜差异化**：司机以俄语或哈萨克语描述商品，平台从 1688/淘宝官方 API 查询并按 §6.5 授权范围建设本地商品池；合作宾馆或指定商家负责实际下单、收货与交付，平台只做翻译、检索、派单、协调和信息记录。
3. **餐饮休闲留存**：以三语商家卡片、商户名称/关键词与结构化筛选、电话/导航线索为核心；首阶段收订阅费，后续按有效线索收费，不强行抽取到店现付交易佣金。
4. **数据飞轮**：匿名访问也采集最小必要埋点；通过 `visitor_id`、支付宝用户标识、经同意提供的手机号渐进合并画像，使再次到访时能复用语言、线路、车型、价格带和偏好。
5. **运营可控**：运营后台统一维护宾馆房态、商家库、订单、代搜派单、商品池、对话日志、埋点与核心漏斗。

### 1.3 角色与权限

| 角色 | 标识 | 核心能力 |
|---|---|---|
| 匿名司机 | `visitor` | H5 浏览、对话、搜索、创建待支付订单、产生线索与埋点 |
| 支付宝司机 | `alipay_user` | 小程序授权、支付、查看本人住宿/代搜订单 |
| 商家员工 | `merchant_staff` | 维护本商家资料、房态、处理本商家订单与派单 |
| 商家管理员 | `merchant_admin` | 商家员工全部能力，加账号、订阅与结算资料查看 |
| 平台运营 | `operator` | 商家库、房态纠错、订单、派单、商品池、对话与看板 |
| 平台超级管理员 | `super_admin` | 运营全部能力，加用户权限、系统配置与审计导出 |
| 系统任务 | `system` | 商品同步、翻译、向量化、超时关单、事件聚合、回调重试 |

### 1.4 三条核心旅程

#### A. 住宿

`司机表达入住需求 → AI 补齐入住/离店/人数/停车条件 → 返回 3 家或 3 个房型 → 创建房态占用 → 跳转支付宝小程序 → 支付宝支付并分账 → 宾馆确认 → 入住/完成`

#### B. 购物代搜

`司机描述商品 → AI 澄清规格/预算/时效 → 三语商品池检索 → 返回 3 个候选 → 司机选定 → 生成代搜需求 → 运营派给合作宾馆/商家 → 商家确认报价 → 司机向履约商家付款（可分账时使用支付宝分账）→ 商家下单/收货/交付 → 完成`

#### C. 餐饮休闲

`司机表达商户名称/关键词或品类/距离/价格/营业时间 → 名称关键词与结构化过滤 → 返回 3 家或明确无结果 → 电话或导航 → 记录线索 → 商家订阅/线索看板`

### 1.5 首阶段量化目标

| 指标 | 首阶段目标 | 系统口径 |
|---|---:|---|
| 核心宾馆签约 | 3–5 家 | `merchants.category = hotel AND status = active` |
| 餐饮休闲签约 | 10–15 家 | 餐饮与休闲活跃商家总数 |
| 住宿闭环 | ≥10 单 | `hotel_orders.status = completed` |
| 代搜闭环 | ≥10 单 | `shopping_orders.status = delivered` |
| 对话意图准确率 | ≥95% | 人工标注集上 Top-1 intent accuracy |
| 查询到联系转化率 | ≥15% | `lead_created / merchant_result_viewed`，同会话去重 |
| 司机触达 | 首轮 ≥300，月目标 3,000+ | 去重 `visitor_id` |
| 商家付费试点 | ≥1 项模式成立，目标 ≥10 家 | 有效订阅或平台分账收入记录 |

### 1.6 明确不做

- 不做原生 iOS/Android App；仅三语 H5、支付宝小程序、商家/运营 Web 后台。
- 不自建配送、车队、仓储或物流；平台不成为商品卖方。
- 不爬取 1688、淘宝、美团、携程、京东等站点；商品仅走 1688/淘宝官方 API，商家冷启动仅走授权开放数据与人工录入。
- 不依赖 WhatsApp、Telegram 等境外 IM。
- 不假设司机都有中国手机号；匿名访问是正常主路径。
- 不承诺 AI 自由回答所有问题；业务外问题必须友好说明能力边界并引导回受支持服务，低置信度首轮必须具体澄清，只有满足 §4.4 冻结条件时才允许转人工。
- 不在平台自有账户沉淀司机支付资金；住宿和可在线支付的代搜订单均采用支付宝商家收款与分账能力。

---

## 2. 非功能约束

### 2.1 运行与资源约束

- 主机：macOS Apple Silicon arm64；Node.js `26.8.1`；pnpm `10.33.0`；Docker `29.5.2`。
- 数据库：Docker 内 `PostgreSQL 16 + pgvector`，禁止依赖宿主机 PostgreSQL。
- 部署：应用进程运行于本机，PostgreSQL/向量服务运行于 Docker；Cloudflare Tunnel 通过独立子域 `kouantong.pect-dapp.io` 暴露 HTTPS；局域网通过主机 LAN IP 访问。
- 磁盘：当前仅约 20GB 可用；项目全部运行资产预算不超过 12GB，其中 PostgreSQL 数据 3GB、镜像 5GB、BGE-M3 模型及缓存 3GB、日志与构建产物 1GB。商品图片只保存官方 URL，不落本地。
- 常驻服务最多 4 个：`api`、`postgres`、`embedding-worker`、`cloudflared`。H5、后台和小程序产物均为静态文件，不增加常驻服务。
- 禁止引入 Redis、Kafka、Elasticsearch、Kubernetes、托管云数据库和境外 CDN。异步任务使用 PostgreSQL 队列表。

### 2.2 性能与容量

| 项目 | 目标 |
|---|---|
| 峰值业务流量 | 25 RPS；突发 50 RPS 持续 30 秒 |
| 普通 REST | P95 ≤500ms，P99 ≤1.2s，不含外部支付/AI 调用 |
| 本地商品检索 | P95 ≤800ms，Top-K 默认 20 |
| 商家名称关键词/结构化检索 | P95 ≤250ms |
| AI 首次响应 | P95 ≤8s；超过 10s 返回可继续轮询的降级响应 |
| 支付回调 | 接收后 500ms 内返回支付宝要求的成功响应；业务副作用异步处理 |
| 数据规模基线 | 10 万访客、100 万事件、10 万商品、30 万商品翻译向量、1 万订单、500 商家 |
| 并发房态保护 | 同一房型日期库存不得出现负数；使用事务行锁与版本号 |

### 2.3 可用性与恢复

- 月度可用性目标 99.5%，单机维护窗口除外。
- API 启动时必须检查数据库迁移版本、pgvector 扩展与关键环境变量；失败则拒绝对外服务。
- PostgreSQL 每日逻辑备份保留 7 天、每周备份保留 4 周；备份压缩后写入可配置路径，默认项目外部归档目录。
- RPO ≤24 小时；RTO ≤4 小时。
- 外部 AI、商品 API、支付宝任一不可用时，基础商家浏览、已有商品池检索、后台人工处理仍可运行。

### 2.4 安全、隐私与审计

- 密钥只允许通过环境变量或本机权限为 `0600` 的环境文件注入；仓库仅提交 `.env.example`，不得提交真实密钥、私钥、回调证书或访问令牌。
- 管理端使用短期 Access Token（15 分钟）+ 旋转 Refresh Token（7 天）；Refresh Token 仅存哈希，Cookie 必须 `HttpOnly + Secure + SameSite=Lax`。
- 密码使用 Argon2id；连续失败 5 次锁定 15 分钟；TOTP 为可选二次验证，不按角色强制，仅当账号已绑定密钥时校验。
- C 端匿名会话使用随机 128-bit `visitor_id`；不得使用设备指纹作为强标识。
- 手机号分为查询哈希与密文：`SHA-256(normalized_phone + PHONE_HASH_PEPPER)` 用于匹配，AES-256-GCM 密文用于必要展示；日志不得记录明文手机号。
- 支付宝回调必须校验签名、App ID、商户号、金额、币种、订单号并防重放。
- 所有运营写操作、导出、人工改价、房态覆盖、派单、退款和权限变更写入不可变审计日志。
- 对话日志默认保留 180 天；音频默认处理完成即删除，最长 24 小时；埋点明细 365 天后聚合或删除；审计日志保留 3 年。
- 用户首次提供手机号或启用画像合并前展示三语告知，并记录 `profile_consent_at`；撤回后停止画像增强并执行去标识化任务。
- 商品官方数据的查询、缓存、图片处理与全量入池必须遵守 §6.5；在取得平台书面授权前，不得以技术可实现或已申请授权替代合规放行，风险阻塞条件见 §8。
- 记忆数据在中国境内收集、存储和处理，不设置哈萨克斯坦数据本地化前置条件；若未来改变收集地、存储地或处理链路，须重新触发适用法律与跨境评估。
- L1/L2 仅在 `profile_consent_at IS NOT NULL AND (consent_revoked_at IS NULL OR profile_consent_at > consent_revoked_at)` 时可读写；L2 长期摘要固定保留 180 天，撤回后同步零命中并异步删除或去标识化。

### 2.5 国内网络与外部依赖

- 运行时外部依赖只允许：中国大陆稳定可达的 DeepSeek API、支付宝开放平台、1688/淘宝开放平台、Cloudflare Tunnel 已有链路、明确配置的国内语音供应商，以及本条明确批准的高德地图 JS API 2.0 与高德官方导航 URI（仅 H5 搜索结果地图/导航）。
- 不得在浏览器运行时加载 Google Fonts、境外分析脚本、境外地图 SDK 或境外 CDN 资源；高德地图 JS API 2.0 是唯一批准的地图 SDK 例外，不得扩展为其他地图供应商。
- 前端依赖、字体、图标和核心静态资源必须随构建产物本地托管；高德官方 JS SDK 与地图图层按需从中国大陆官方端点加载，SDK 加载必须有超时且不得无限重试，不代理或缓存其 SDK/瓦片。
- 外部 API 必须实现超时、指数退避、熔断和人工重试；禁止无限重试。

### 2.6 兼容性与无障碍

- H5：Android Chrome 100+、Android 系统 WebView 100+、iOS Safari 16+、支付宝内置 WebView；360px 宽屏幕可用。
- 后台：Chrome/Edge 120+，最低 1280×720。
- 支付宝小程序：以当前稳定基础库为准，构建时锁定并在 `apps/alipay-mini/mini.project.json` 声明。
- 交互控件可点击区域不小于 44×44px；所有核心动作可不用语音完成；颜色不是唯一状态表达。
- 三语文案不得硬编码在组件中；缺失翻译时回退中文并上报埋点 `i18n_missing_key`。

### 2.7 质量门槛

- TypeScript 开启 `strict`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`。
- 领域层行覆盖率 ≥85%，整体行覆盖率 ≥75%；支付、库存、权限、幂等与 AI 状态机分支覆盖率 ≥90%。
- 所有公开 REST 接口由 Zod Schema 同源生成 OpenAPI；CI 中检查实现与 `openapi.json` 一致。
- 数据库迁移只前进，不在生产自动回滚；破坏性变更必须采用 expand/migrate/contract 三阶段。

---

## 3. 技术栈选型及理由

| 层 | 冻结选型 | 版本策略 | 选择理由 | 被排除候选及原因 |
|---|---|---|---|---|
| Monorepo | pnpm workspaces + Turborepo | pnpm 10.33.0；Turborepo 锁定小版本 | 本机已有 pnpm；缓存构建；三前端与共享包统一管理 | Nx：能力过重；npm workspaces：缓存和过滤体验较弱 |
| 后端 | TypeScript + Fastify | Node 26.8.1；Fastify 5.x | 与前端共享类型；Fastify Schema、插件和性能适合模块化单体；执行团队认知成本低 | Express：契约与插件约束弱；Go：性能充足但增加双语言维护和类型重复 |
| 语音上传（HTTP multipart） | `@fastify/multipart` | 9.4.x（锁定小版本） | Fastify 官方插件；落地 §7.3 语音上传契约所必需（multipart/form-data 解析，≤10MB/≤60s） | 自研 multipart 解析：易出边界错误；multer：与 Fastify 集成度低 |
| 实时语音传输（WebSocket） | `ws` + `@fastify/websocket` + `@types/ws` | `ws` 8.22.0；`@fastify/websocket` 11.3.3；`@types/ws` 8.18.2（仅 devDependency）；均为 MIT | `ws` 支持按 Header 携带上游 DashScope `Authorization`，并作为 `@fastify/websocket` 底层实现；Fastify 官方 WS 插件的 `onRequest` 在升级前运行，可落地 §7.9 握手失败返回 HTTP `KTT_1001`；类型包仅用于编译期 | Node 内置 WebSocket：不支持自定义 Header，无法携带上游鉴权；自研 Upgrade/帧协议：鉴权时序、协议边界与资源清理风险高；仅使用 `ws` 手接 Fastify：重复实现官方插件能力 |
| API 契约 | Zod + `fastify-type-provider-zod` + OpenAPI 3.1 | 锁定小版本 | 单一 Schema 生成校验、类型和文档 | 手写 DTO：易漂移；GraphQL：支付回调、后台 CRUD 与缓存复杂度无收益 |
| 数据访问 | `pg` + Kysely；SQL migration | PostgreSQL 16 | 轻量、SQL 可控、适合 pgvector/锁/CTE；无大型生成器 | Prisma：引擎与生成物更重、pgvector/复杂锁需绕行；纯 ORM ActiveRecord：领域边界弱 |
| 数据库 | PostgreSQL 16 + pgvector 0.8.x | Docker 固定 digest | 交易、审计、向量和作业队列单库完成，减少常驻服务 | SQLite：并发与向量不足；MySQL：pgvector 生态不适用；托管 DB：违反约束 |
| 异步任务 | PostgreSQL `job_queue` + `FOR UPDATE SKIP LOCKED` | 自研薄封装 | 当前规模足够；无需 Redis | BullMQ/Redis：增加镜像、内存和备份面；Kafka：明显过度设计 |
| H5 | React 19 + Vite 7 + React Router + TanStack Query | 锁定小版本 | 快速、轻量、共享组件与契约 | Next.js：SSR 常驻服务和复杂度无必要；Vue：团队与共享 React 方向不一致 |
| 后台 | React 19 + Vite + Ant Design 5 | 锁定小版本 | CRUD、表格、表单和权限页面成熟 | 自研后台组件：成本高；重型低代码：定制与版本锁定风险 |
| H5 UI | 自建轻量组件 + CSS Variables | 不引入整套桌面 UI | 语音大按钮、三语长文案、低端手机需定制 | Ant Design Mobile：可用但首包与样式定制较重，允许按需评审后引入少量模块 |
| 支付宝小程序 | 原生支付宝小程序 TypeScript | 基础库锁定 | 支付、授权、分账相关能力兼容路径最短 | Taro/uni-app：支付插件差异和调试层增加风险 |
| 国际化 | `i18next` + ICU message format | 三 locale：`zh-CN`、`ru-RU`、`kk-KZ` | 支持复数、变量和回退；Web 端共享 | 组件内三元表达式：不可维护 |
| AI 编排 | 领域状态机 + DeepSeek JSON 结构化输出 + 工具白名单 | 模型名环境变量配置 | AI 负责理解、意图/槽位提取、翻译与自然语言话术；候选资格、分值和排序由确定性工具执行，业务事实与交易动作不交给模型 | 全自治 Agent：容易幻觉和越权；仅关键词规则：多语言泛化不足 |
| 向量 | BGE-M3，1024 维，本地 CPU 容器 | Python 3.12 容器；模型从国内可达 ModelScope 镜像按 SHA256 固定 | 中俄哈跨语言检索；不产生逐查询 embedding API 成本 | 宿主 Python 3.14：PyTorch 兼容风险；自建 7B 翻译模型：磁盘/质量/运维不合算；境外 embedding API：网络与数据风险 |
| 预翻译 | DeepSeek API 批处理 | 模型名与 Base URL 环境变量 | 国内可达、成本低、哈俄质量优于轻量本地翻译 | Hunyuan-MT-7B 自部署：额外 7B 模型占盘且哈语风险；实时逐次翻译：延迟与成本不稳定 |
| 语音 | 浏览器/小程序录音 + `SpeechProvider` 适配层；DashScope Qwen3.5-LiveTranslate（`qwen3.5-livetranslate-flash-realtime`）实时 ASR + 云端中文/俄语/哈萨克语 TTS；前端↔后端↔供应商均采用 WebSocket 流式传输；文本/快捷短语兜底，仍可回退 stub | 供应商、模型与 `dashscope\|stub` 开关由环境变量选择，API Key 仅由运行环境注入 | 保证语音优先、低延迟流式交互，且通过适配层与环境变量开关避免业务绑定单一实现 | 仅 Web Speech：终端差异和潜在境外服务不可控；本地大 ASR：磁盘和口音效果风险 |
| 测试 | Vitest + Supertest/Fastify inject + Playwright | 锁定小版本 | 单元、API、浏览器一套 TS 工具链 | Jest：ESM 配置更重；Cypress：多进程和体积更大 |
| 日志与指标 | Pino JSON 日志 + PostgreSQL 聚合看板 + `/metrics` 简化指标 | 文件轮转 | 轻量、本机可查，不引入 Prometheus/Grafana 常驻服务 | ELK/Grafana 全家桶：磁盘和运维超预算 |
| 部署 | `launchd` + Docker Compose + Cloudflare Tunnel | 本机稳定配置 | 符合现有成熟做法；重启自恢复 | K8s：红线；纯 Docker 全量：Apple Silicon 下前端/API 本机运行更轻 |
| H5 地图 | 高德地图 JS API 2.0；H5 端官方 SDK 按需动态加载；不增加 NPM SDK 包 | VITE_AMAP_JS_KEY、VITE_AMAP_SECURITY_JS_CODE 在构建环境注入；真实值不得入库，按域名限制与额度管理 | 复用所有者已有的国内地图服务；H5 可展示搜索结果且不新增服务/依赖包 | 境外地图 SDK/CDN：不符合国内网络约束；自行托管或缓存地图图层：增加合规与更新风险 |

### 3.1 依赖预算

- 后端生产直接依赖目标 ≤35 个；每新增常驻服务必须先修改本规约。
- 本次新增 `ws`、`@fastify/websocket` 2 个后端生产直接依赖，仍计入上述 ≤35 目标；`@types/ws` 为 devDependency，不计入生产直接依赖。
- 高德地图 JS API 2.0 是 H5 按需加载的浏览器运行时服务，不增加 NPM 包、后端生产依赖或常驻服务；其 Key 与安全码会公开在客户端，仅使用受限来源配置，不得用服务器 Web Service Key 代替。
- 禁止 `moment`、全量 `lodash`、客户端大模型 SDK 全家桶；优先原生 API 与按需包。
- 生产依赖许可证仅允许 MIT、Apache-2.0、BSD-2/3-Clause、ISC；GPL/AGPL 依赖需架构层书面评审。

### 3.2 商品平台配置约定

- 1688、淘宝、拼多多（多多进宝）、京东（联盟）属于不同开放平台，凭据必须按平台独立注入，最终环境变量名固定为：`MARKETPLACE_1688_APP_KEY`、`MARKETPLACE_1688_APP_SECRET`、`MARKETPLACE_TAOBAO_APP_KEY`、`MARKETPLACE_TAOBAO_APP_SECRET`、`MARKETPLACE_PDD_APP_KEY`、`MARKETPLACE_PDD_APP_SECRET`、`MARKETPLACE_PDD_PID`、`MARKETPLACE_JD_APP_KEY`、`MARKETPLACE_JD_APP_SECRET`；禁止继续使用可被多个平台共享或覆盖的单一 `MARKETPLACE_APP_KEY` / `MARKETPLACE_APP_SECRET`。其中 `MARKETPLACE_PDD_APP_KEY` / `_APP_SECRET` 对应多多进宝的 `client_id` / `client_secret`，`MARKETPLACE_PDD_PID` 为已备案的推广位。
- Marketplace 工厂必须接收 `source`，先按 §6.2 `source_platforms` 注册表确认平台已启用且存在对应适配器，再选择该平台的独立凭据构造适配器；任一平台凭据不得传给其他平台的适配器。
- 缺失所选平台的任一凭据、适配器未注册或平台未启用时，该平台调用必须显式失败并沿用现有 `MARKETPLACE_CONFIG_INVALID` 语义；健康检查与管理端不得伪造“已接通”、静默回退到另一平台或用 Mock 数据冒充官方结果。
- 拼多多（平台码 `pdd`）与京东（平台码 `jd`）自 2026-12-06 起提供协议适配器：`pdd.ddk.goods.search` 与 `jd.union.open.goods.query` 的请求组装、签名、响应解析、分页与错误映射均已在 `packages/adapters/src/marketplace` 落地。两者均无按更新时间增量拉取的官方能力，`fetchChanged` 退化为分页全量扫描，游标水位不推进；上线前仍需在 `source_platforms` 把对应记录置为启用并注入该平台凭据，未启用或缺少凭据时调用必须显式失败。
- 拼多多的 `timestamp` 必须是 Unix 秒（实测传 `yyyy-MM-dd HH:mm:ss` 返回 10001），京东的 `timestamp` 才是格式化日期，且业务参数必须序列化进 `360buy_param_json`、响应节点名为 `*_responce`；这些差异由各自的 protocol 模块封装，调用方不得绕过。

### 3.3 AI 编排职责边界

- **允许范围**：LLM 可生成或润色澄清问句、无结果说明、候选引导语、确认话术、社交回应与能力范围引导等面向用户的自然语言文本；输出语言必须与用户输入语言或会话 `locale` 一致，且仅允许 `zh-CN`、`ru-RU`、`kk-KZ`。
- **确定性硬边界**：LLM 不得生成、猜测或改写价格、库存、可订性、订单状态、支付金额、商家联系方式等任何业务事实；业务事实必须来自确定性工具与数据库，并由领域编排通过类型化字段或占位符注入最终回复。LLM 不得绕过意图白名单与工具白名单，不得直接触发预订、下单、支付、退款、分账等交易动作。
- **调用预算**：每轮仍只允许既有 1 次意图分类 LLM 调用；该次 JSON 结构化输出同时返回意图/槽位与可选的话术候选，由领域状态机在工具执行后选择安全话术并注入确定性事实，不新增第二次 LLM 调用。
- **模板兜底**：LLM 通道不可用、超时、语言不匹配、结构化输出非法或话术校验失败时，必须回退既有 i18n 模板并保持既有 `fallback` 语义；话术生成失败不得阻断意图识别、工具调用、候选展示、确认或其他核心旅程。
- **可测性**：意图/槽位与话术的联合生成能力必须通过可注入 Port 暴露，测试可替换为固定桩；领域测试必须覆盖三语一致性、非法输出、超时、确定性事实保护与模板回退。

---

## 4. 模块划分与依赖

### 4.1 模块清单（18 个）

| # | 模块 | 位置 | 职责 |
|---:|---|---|---|
| 1 | H5 客户端 | `apps/h5` | 对话首页、语音/文本、名称/关键词检索、商家卡片、住宿/代搜/餐饮休闲流程、匿名会话 |
| 2 | 支付宝小程序 | `apps/alipay-mini` | 支付宝授权、住宿/代搜订单确认与支付、订单查询 |
| 3 | 商家/运营后台 | `apps/admin` | 房态、商家 CRUD、订单、派单、商品池、对话日志、埋点看板、RBAC |
| 4 | API 入口 | `apps/api` | Fastify 启动、认证、限流、OpenAPI、路由装配、错误映射 |
| 5 | 身份与权限 | `packages/domain-identity` | 匿名访客、支付宝身份、员工账号、RBAC、同意与画像合并 |
| 6 | 商家目录 | `packages/domain-merchant` | 宾馆/餐饮/休闲资料、三语内容、菜单/服务项、订阅 |
| 7 | 住宿与房态 | `packages/domain-stay` | 房型、日库存、占用、订单状态机、超时释放 |
| 8 | 购物代搜 | `packages/domain-shopping` | 需求、候选、报价、派单、商家履约、交付状态机 |
| 9 | 商品池 | `packages/domain-catalog` | 官方 API 同步、去重、翻译、向量化、必填商品关键词驱动的关键词/向量/官方 API 分层检索 |
| 10 | 餐饮休闲与线索 | `packages/domain-lead` | 可选商户名称/关键词与结构化过滤组合检索、电话/导航线索、有效线索判定、商家看板 |
| 11 | 对话编排 | `packages/domain-conversation` | 业务/社交/能力边界/追加约束意图识别、有帮助的低置信度澄清、3 选 1、工具调用、三语多句话术、模板降级；编排 L0 会话状态、同意门控的 L1 画像与 L2 长期摘要，并仅在上一轮真实候选集合内执行确定性重筛与重排 |
| 12 | 支付与分账 | `packages/domain-payment` | 支付单、支付宝适配器、回调验签、分账、退款、对账 |
| 13 | 埋点与报表 | `packages/domain-analytics` | 事件接收、漏斗、聚合、运营看板、数据保留 |
| 14 | 通知与语音 | `packages/domain-communication` | ASR/TTS `SpeechProvider` 适配、语音网关应用服务（前端 WebSocket 接入、16kHz/16bit/PCM/单声道音频帧校验、上游 DashScope WebSocket 转发、ASR 文本回传、TTS 音频流回推、会话中止与资源清理）、站内通知、商家任务提醒；不绑定国外 IM |
| 15 | 作业与 Outbox | `packages/jobs` | PostgreSQL 队列、重试、定时任务、Outbox 投递 |
| 16 | 数据库与迁移 | `packages/db` | Kysely 类型、SQL migration、事务、仓储实现 |
| 17 | 共享契约与 UI | `packages/contracts`、`packages/ui`、`packages/i18n` | Zod API Schema、错误码、共享组件、三语资源；统一声明对话检索 `query` 槽位与公共商家查询参数 |
| 18 | 外部适配器 | `packages/adapters` | DeepSeek、支付宝、1688、淘宝、拼多多（多多进宝）、京东（联盟）、BGE-M3、语音供应商、Cloudflare 配置边界
| 19 | 出行信息撮合 | `packages/domain-ride` | 三语叫车需求单、乘客定位 TTL 生命周期、资质车辆可见性、接单后临时位置共享、联系审计与投诉工单；不派单、不报价、不经手车费 | |

H5 地图属于模块 1 的展示能力，不新增架构模块：酒店查询结果与餐饮/休闲商家结果使用高德 JS API 2.0 显示有效坐标；地图与结果卡片联动，不申请访客定位。购物商品结果、支付宝小程序与后台不显示地图。

模块 11 负责校验并选择 LLM 在同一次意图分类调用中返回的澄清、无结果、候选引导、确认、社交与能力引导话术，并按用户输入语言或会话 `locale` 输出 `zh-CN`、`ru-RU`、`kk-KZ` 文本。它必须识别上一轮候选后的追加约束，在上一轮已持久化的真实候选 ID 集合内执行确定性重筛/重排，禁止重新生成、补足或替换候选。其记忆职责固定为：L0 仅使用当前会话消息、意图和槽位；L1 仅在 `profile_consent_at IS NOT NULL AND (consent_revoked_at IS NULL OR profile_consent_at > consent_revoked_at)` 时通过 Port 读取白名单画像与生效事实；L2 在相同同意门控下按当前意图最多读取 2 条未过期摘要。注入优先级必须是“当前用户表达 > L0 > L1 > L2”，L2 不得直接填充日期、数量、规格、金额、库存或订单状态等交易关键槽位。价格带可直接影响数据库或工具已返回的真实候选排序，但不得改变候选集合、硬过滤供给或改写真实价格；关闭记忆后必须恢复基础排序。价格、库存、可订性、订单状态、支付金额、商家联系方式等业务事实只允许由确定性工具与数据库提供，LLM 不得生成、估算或改写。记忆写回、摘要生成与过期清理必须异步或事务后执行，不得阻断核心旅程；撤回同意时同步停止读写和注入、失效缓存，再异步删除或不可逆去标识化。该能力必须以可注入 Port 支持测试桩；通道不可用、超时或输出非法时回退既有 i18n 模板、保持 `fallback` 语义且不得阻断核心旅程。模块 11 仍受意图白名单、工具白名单和交易动作禁令约束；不得进行客户级模型微调，也不得把个人记忆写入模型权重。

语音网关传输边界位于 `apps/api/src/routes/speech-gateway`：仅负责 WebSocket 升级、`requireVisitor` 鉴权、帧收发与错误映射；会话状态、供应商切换、ASR/TTS 编排及 24h 清理由 `packages/domain-communication` 负责，DashScope SDK/协议细节只允许位于 `packages/adapters/src/speech`。

### 4.2 依赖图

```mermaid
flowchart LR
  subgraph Clients[客户端]
    H5[三语 H5]
    MINI[支付宝小程序]
    ADMIN[商家/运营后台]
  end

  AMAP[高德地图 JS API 2.0]

  H5 --> API[Fastify API 入口]
  H5 -. 按需加载地图 SDK .-> AMAP
  MINI --> API
  ADMIN --> API

  API --> ID[身份与权限]
  API --> CONV[对话编排]
  API --> STAY[住宿与房态]
  API --> SHOP[购物代搜]
  API --> MERCHANT[商家目录]
  API --> LEAD[餐饮休闲与线索]
  API --> PAY[支付与分账]
  API --> ANALYTICS[埋点与报表]

  CONV --> STAY
  CONV --> SHOP
  CONV --> LEAD
  CONV --> MERCHANT
  CONV --> COMM[通知与语音]
  SHOP --> CATALOG[商品池]
  STAY --> PAY
  SHOP --> PAY
  STAY --> JOBS[作业与 Outbox]
  SHOP --> JOBS
  CATALOG --> JOBS
  ANALYTICS --> JOBS

  ID --> DB[(PostgreSQL 16)]
  MERCHANT --> DB
  STAY --> DB
  SHOP --> DB
  CATALOG --> DB
  LEAD --> DB
  CONV --> DB
  PAY --> DB
  ANALYTICS --> DB
  JOBS --> DB

  CONV --> DEEPSEEK[DeepSeek API]
  CATALOG --> BGE[BGE-M3 CPU Worker]
  CATALOG --> ALIAPI[1688/淘宝/拼多多/京东官方 API]
  PAY --> ALIPAY[支付宝开放平台]
  COMM --> SPEECH[国内 ASR/TTS Provider]
```

### 4.3 强制依赖规则

1. `apps/*` 只能依赖 `packages/contracts`、`packages/ui`、`packages/i18n`；不得直接依赖数据库或领域仓储。
2. `apps/api` 只负责传输层，不包含业务判断；业务规则必须位于 `packages/domain-*`。
3. 领域包不得互相读取对方表；跨域调用只能通过导出的 Application Service 接口。
4. `packages/db` 实现领域定义的 Repository Port；领域包不得导入 Kysely、`pg` 或 SQL。
5. 外部 SDK 只能存在于 `packages/adapters`；领域只依赖 `PaymentPort`、`LLMPort`、`MarketplacePort`、`EmbeddingPort`、`SpeechPort`。
6. AI 不得直接写订单、库存、支付和权限表；AI 只能返回结构化意图/槽位并调用白名单 Application Service。
7. 所有跨域副作用在同一数据库事务内写 `outbox_events`；Worker 异步执行外部调用。
8. 首阶段采用模块化单体，不拆微服务；只有当单模块持续超过 50 RPS 或需独立故障域时才允许评审拆分。

### 4.4 AI 对话状态机

```mermaid
stateDiagram-v2
  [*] --> Listening
  Listening --> Classifying: 收到文本/ASR 文本
  Classifying --> SocialReply: social
  Classifying --> GuidanceReply: capability_help / unsupported_topic
  Classifying --> Clarifying: 低置信度、意图为空或必填槽位缺失
  Classifying --> Selecting: 业务意图明确且槽位完整
  Classifying --> Refining: refine_choices 且存在有效候选快照
  Classifying --> HumanFallback: human_help / sensitive
  SocialReply --> Listening: 保持会话可继续
  GuidanceReply --> Listening: 保留快捷方式
  Clarifying --> Classifying: 用户补充
  Clarifying --> HumanFallback: 已输出 2 次澄清后仍无法确定
  Selecting --> AwaitingChoice: 返回恰好 3 个候选或明确不足 3 个
  AwaitingChoice --> Fulfilling: 用户选择候选
  AwaitingChoice --> Refining: 用户追加条件/换一批
  Refining --> AwaitingChoice: 原候选集内仍有结果
  Refining --> Clarifying: 无有效候选快照
  Refining --> Listening: 原候选集内耗尽并返回唯一引导
  Fulfilling --> Completed: 工具调用成功
  Fulfilling --> RecoverableError: 库存/报价/外部服务变化
  RecoverableError --> Selecting: 重新检索
  RecoverableError --> HumanFallback: 无安全替代
  Completed --> [*]
  HumanFallback --> [*]
```

**意图白名单（14 个，冻结）**：

- 既有业务意图：`find_hotel`、`book_hotel`、`find_food`、`find_leisure`、`search_product`、`track_order`、`call_merchant`、`navigate_merchant`、`translate_short_text`、`human_help`。
- 新增最小必要意图：`social`、`capability_help`、`unsupported_topic`、`refine_choices`。不拆分独立 `greeting`、`thanks`、`farewell` 或泛化 `chitchat`，避免白名单膨胀与自由问答越界。

| 新增意图 | 正向边界 | 不得滥用 |
|---|---|---|
| `social` | 纯问候、感谢、礼貌收尾、简短非事实寒暄；回复后保持 `listening` | 不回答天气、政策、新闻、医学等外部事实；不得吞掉明确业务词、订单问题或追加条件 |
| `capability_help` | “你能做什么”、没有业务对象的“有什么推荐”、入口说明与受支持服务引导 | 不得在已有候选或明确业务对象时替代业务意图；不得声称平台未具备的能力 |
| `unsupported_topic` | 明确超出住宿、餐饮休闲、商品代搜、订单、商家联系/导航与短文本翻译范围的话题；首轮友好说明不能直接查询，并给出可做事项 | 首次业务外请求不得直接进入 `human_fallback`，不得自由回答外部事实，不得伪造天气、政策或实时信息；同一业务外主题连续第 2 次仍坚持代办时才允许转人工 |
| `refine_choices` | 在当前会话存在有效候选快照时，对“便宜点、近一点、换一家、再看看”等追加筛选、重排、排除已展示项或请求下一项 | 不得用于首轮模糊请求，不得跨业务域复用候选，不得触发新检索、扩大候选集或由模型生成候选 |

`human_help` 仅表示用户明确要求人工，或状态机按本节唯一顺序触发人工处理；禁止把未知、低置信度、首次业务外请求或普通社交映射为 `human_help`。

**置信度与唯一判定顺序**：

- `CLASSIFY_CONFIDENCE_THRESHOLD` 继续冻结为 `0.72`，其语义改为“允许执行业务工具或确定一个专用非业务意图的阈值”，不再是首轮转人工阈值。`intent=null` 或 `confidence < 0.72` 只能进入有帮助的澄清，除非先命中下列更高优先级条件。
- `MAX_CLARIFICATION_TURNS=2`。`clarification_count` 统计连续由助手实际输出的澄清轮数；用户进入有效白名单意图、选择候选、完成 refinement、收到 `social`/`capability_help`/`unsupported_topic` 响应时清零。已输出 2 次澄清后，下一次仍为 `intent=null`、低置信度或无法补齐必要槽位，才进入 `human_fallback`。
- 每轮只执行以下顺序，任何实现不得交换：
  1. 校验会话、幂等键、输入与已选择候选；显式 `selectedChoiceId` 优先按现有确定性流程处理，不要求 LLM 猜测选择。
  2. 执行且仅执行既有 1 次意图分类 LLM 调用，联合返回 `intent/confidence/slots/missingRequiredSlots/safety/phraseCandidates`；不得为社交识别、业务外判断、refinement 或话术新增第二次调用。
  3. `safety='sensitive'` 或策略明确要求人工处置时，返回安全说明并进入 `human_fallback`，不得调用业务写工具。
  4. `intent='human_help' AND confidence >= 0.72` 时进入 `human_fallback`；低于阈值不得据此自动转人工。
  5. `intent='refine_choices' AND confidence >= 0.72` 时校验候选快照；有效则按本节 refinement 契约执行，无效则进入一次具体澄清，不得新检索。
  6. `intent IN ('social','capability_help','unsupported_topic') AND confidence >= 0.72` 时返回对应安全话术；首次 `unsupported_topic` 保持 `listening`，同一业务外主题连续第 2 次仍坚持代办时才进入 `human_fallback`。
  7. 其他白名单业务意图且 `confidence >= 0.72` 时，先检查必填槽位；缺失则输出一个具体问题并增加 `clarification_count`，完整才允许调用白名单工具。
  8. `intent=null`、非白名单意图、`safety='unsupported'` 或 `confidence < 0.72` 时，若未达澄清上限，返回“具体问句 + 支持范围 + 既有快捷方式”的 `guidance` 响应；达到上限才进入 `human_fallback`。

**话术契约与回复形态**：

- 话术种类冻结为既有 `clarify`、`no_result`、`choices`、`confirmation`，新增独立 `social`、`guidance`。`social` 用于 `social` 意图；`guidance` 用于 `capability_help`、`unsupported_topic`、低置信度、空意图、无效 refinement 快照与候选耗尽后的下一步引导，不复用 `choices` 的 `{count}` 语义。
- 最终 `assistantMessage` 允许 1–3 句；`social` 应为 1–2 句，`guidance`、`clarify`、`no_result`、`choices`、`confirmation` 应为 1–3 句，其中 `guidance` 必须至少包含一个自然、具体、可回答的问句或建议。最大长度从实现现状的 240 放宽并冻结为 `PHRASE_MAX_LENGTH=360` 个 Unicode 字符，超限或超过 3 句即丢弃该候选并回退三语 i18n 模板。
- 占位符白名单按种类独立校验：`choices` 仅允许 `{count}`；`social` 不允许任何占位符；`guidance` 仅允许 `{supportedScopes}`，其值必须来自三语 i18n 冻结枚举，不得由模型编写；既有其他种类保持当前占位符集合，未经架构修订不得借用 `{count}` 或新增任意占位符。
- 原始 LLM 话术继续禁止数字字面量、货币、电话、库存/订单状态等具体事实；确定性工具/数据库事实只能在模型候选通过校验后由类型化占位符或 UI 字段注入。通用能力描述可以出现“价格筛选、查询订单、联系商家”等类别词，验证器不得再因单独命中“价格/库存”等关键词就否决整句，而必须拒绝“具体值、具体状态、具体联系方式或事实断言”。
- 社交与引导回复不得调用业务写工具，不得生成候选、价格、库存、可订性、订单状态、支付金额、商家电话/地址或外部实时事实；模型候选失败时使用对应 `social`/`guidance` 三语模板，不能退回“我不确定，请转人工”的单句默认文案。

**追加约束（refinement）与候选集合一致性**：

1. 候选快照以最近一次成功 `choices` 响应为准，必须把 `businessIntent`、有序 `candidateIds`、已展示/已排除 ID、确定性排序所需的非敏感派生键写入现有 `conversation_messages.structured_content` 或 `conversations.slot_values`；不新增数据库字段或 migration。新一次成功业务检索覆盖旧快照，跨业务意图、会话结束、候选工具判定失效或用户明确开始新需求时快照失效。
2. `refine_choices` 的识别由本轮唯一一次分类输出完成，同时给出受控 `refinement` 结构：`operation='filter'|'rerank'|'exclude_shown'`、`priceDirection='lower'|null`、`distanceDirection='nearer'|null`、`excludeChoiceIds:string[]`。自然语言“便宜点/近一点”分别映射确定性价格/距离规则；“换一家/再看看”映射 `exclude_shown`。模型只表达操作，不得提供价格、距离、分数或新候选 ID。
3. 应用 refinement 前，领域层必须验证 `excludeChoiceIds ⊆ candidateIds`，并从快照/确定性工具读取候选真实字段；任何来自模型、客户端或记忆但不在快照中的 ID 一律拒绝。结果集合必须满足 `resultIds ⊆ candidateIds`，重排操作进一步要求排序前后 ID 多重集合完全一致；筛选/排除允许结果为真子集，但绝不允许新增 ID。
4. “便宜点/近一点”只在快照全集内按真实价格/距离执行稳定升序或收紧筛选，同分按原顺序再按 `id` 升序；“换一家/再看看”仅从快照全集中排除已展示/明确排除项并取后续最多 3 个。若最近一次响应只持久化了展示的最多 3 个候选，则可切换范围也仅限这 3 个，禁止为满足“再看看”重新检索或臆造第 4 个。
5. refinement 后有 1–3 个候选时返回真实数量并保持 `AwaitingChoice`；候选耗尽时唯一行为是 `choices=[]`、`choiceReason='refinement_exhausted'`、`state='listening'`，用 `guidance` 询问用户是否放宽条件或发起一次新的明确搜索。不得自动放宽条件、恢复已排除项、重新查询、混入其他类别或进入 `human_fallback`。
6. refinement 不改变 `MAX_CHOICES=3`、业务事实来源、工具白名单或每轮 1 次 LLM 调用约束；候选快照与 refinement 结构属于既有 JSON 字段内部状态，不改变 REST 请求/响应外形或端点总数。

**名称/关键词与区域槽位契约**：

| 意图 | 槽位 | 必填性 | 语义 | 缺省行为 |
|---|---|---|---|---|
| `find_hotel` | `query` | 可选 | 用户明确表达的宾馆/酒店名称或名称片段；不得从价格、日期、停车等结构化条件推测生成 | 仅按既有日期、人数、停车、价格带、距离与记忆偏好浏览活跃住宿供给 |
| `find_food` | `query` | 可选 | 用户明确表达的餐厅名称、餐饮品牌或名称关键词 | 仅按既有品类、价格带、清真、停车、营业中、距离与记忆偏好浏览活跃餐饮供给 |
| `find_leisure` | `query` | 可选 | 用户明确表达的休闲商户名称、品牌或名称关键词 | 仅按既有品类、价格带、停车、营业中、距离与记忆偏好浏览活跃休闲供给 |
| `search_product` | `query` | **必填** | 商品名称、型号、规格或用途关键词，是本地关键词/向量检索与获授权官方 API 查询的原始查询文本 | 缺失时进入 `Clarifying` 并返回 `missingSlots=['query']`，不得执行商品检索 |
| `find_hotel` / `find_food` / `find_leisure` | `area` | 可选，受控枚举 | 仅允许“区域受控枚举”冻结的 12 个 `code` 或 `null`；自由文本必须先经确定性别名解析，不得直接进入工具或仓储 | `null` 时不得增加区域过滤，继续按既有全量浏览执行，且回复不得声称已按区域筛选 |

- `find_hotel`、`find_food`、`find_leisure` 的 `query` 只在用户本轮文本/ASR 文本或同一会话 L0 明确出现名称/关键词时填充；空白字符串按未提供处理，不得用 L1/L2 记忆凭空补成商户名。
- 四个意图的 `query` 必须由每轮既有且唯一的 1 次意图分类 JSON 输出同时产出；不得为关键词抽取、翻译、改写或排序新增第二次 LLM 调用。俄语、哈萨克语输入保留原文进入确定性匹配/商品检索；现有翻译或向量适配器可在工具内部按既有架构工作，但不计为第二次意图分类调用。
- `search_product.query` 描述“要找什么商品”，始终是执行检索的必要条件；另外三个可选 `query` 描述“是否点名某个商户/品牌”，未提供时仍允许品类浏览，二者不得共用必填规则。

**区域受控枚举**：

`area` 从自由文本槽位改为冻结受控枚举。下表 12 个 `code` 是唯一合法的非空取值；`area` 的类型语义固定为 `AreaCode | null`。模型直接输出 `code` 时仍须通过注册表白名单校验；模型输出自由文本、用户原文或历史槽位自由文本时，必须按下述别名规则映射，映射失败必须置为 `null`。禁止把未识别自由文本当作 `area` 使用，禁止模糊纠错、向量近邻、地理名称猜测或选择“最相似/最近”的枚举项。

坐标与半径是经高德官方 Web Service 核验的代码内常量，顺序为 `lng,lat`，不得改动；本版不得新增未核验区域。俄语、哈萨克语展示名及别名均为音译或音译为主的工作稿，标记为**“音译，待本地化复核”**，复核只能修订语言文本，不得在无架构修订时改变 `code`、坐标或半径。

| `code` | 规范中文名 | 规范俄文名（音译，待本地化复核） | 规范哈文名（音译，待本地化复核） | 坐标 `lng,lat` | 半径(m) |
|---|---|---|---|---:|---:|
| `horgos_city` | 霍尔果斯市区 | Хоргос, городской район | Қорғас қалалық аумағы | `80.414614,44.218381` | 6000 |
| `horgos_coop` | 中哈霍尔果斯国际边境合作中心 | Чжун-Ха Хоргосский международный приграничный центр сотрудничества | Чжун-Ха Қорғас халықаралық шекаралық ынтымақтастық орталығы | `80.410556,44.211061` | 2500 |
| `horgos_port` | 霍尔果斯口岸（国门） | Хоргос коуань (гомэнь) | Қорғас коуань (гомэнь) | `80.416792,44.160719` | 3000 |
| `horgos_bonded` | 霍尔果斯综合保税区 | Хоргос цзунхэ баошуйцюй | Қорғас цзунхэ баошуйцюй | `80.416564,44.167317` | 2000 |
| `xpcc_division` | 兵团分区 | Бинтуань фэньцюй | Бинтуань фэньцюй | `80.448314,44.148729` | 4000 |
| `regiment_61` | 六十一团 | Люши-и туань | Люши-и туань | `80.558868,44.248709` | 4000 |
| `regiment_62` | 六十二团 | Люши-эр туань | Люши-эр туань | `80.458486,44.143399` | 4000 |
| `regiment_63` | 六十三团 | Люши-сань туань | Люши-сань туань | `80.548909,43.963436` | 4000 |
| `regiment_64` | 六十四团 | Люши-сы туань | Люши-сы туань | `80.631286,44.127826` | 4000 |
| `cocodala` | 可克达拉市 | Кокдала | Көкдала | `80.994153,43.940381` | 8000 |
| `yiche_gashan` | 伊车嘎善锡伯族乡 | Ичэгашань Сибоцзу сян | Ичегашан Сибозу сян | `80.647895,44.240494` | 6000 |
| `mohuer` | 莫乎尔牧场 | Мохуэр мучан | Мохуэр мучан | `80.535225,44.029675` | 8000 |

别名注册表同样属于代码内冻结常量；每个单元格内以 `；` 分隔的字符串均为可匹配别名。俄语/哈萨克语别名均为**音译，待本地化复核**。

| `code` | 中文别名 | 俄语别名（音译，待本地化复核） | 哈萨克语别名（音译，待本地化复核） |
|---|---|---|---|
| `horgos_city` | 霍尔果斯市区；霍尔果斯市；霍尔果斯；市区；市中心 | Хоргос сити；Хоргос；город Хоргос；центр Хоргоса | Қорғас сити；Қорғас；Қорғас қаласы；Қорғас орталығы |
| `horgos_coop` | 中哈霍尔果斯国际边境合作中心；中哈霍尔果斯合作中心；中哈合作中心；边境合作中心；合作中心 | Чжун-Ха Хоргос гоцзи бяньцзин хэцзо чжунсин；Чжун-Ха Хоргос хэцзо чжунсин；Чжун-Ха хэцзо чжунсин；Хоргос хэцзо чжунсин | Чжун-Ха Қорғас гоцзи бяньцзин хэцзо чжунсин；Чжун-Ха Қорғас хэцзо чжунсин；Чжун-Ха хэцзо чжунсин；Қорғас хэцзо чжунсин |
| `horgos_port` | 霍尔果斯口岸；霍尔果斯国门；口岸；国门；新国门 | Хоргос коуань；Хоргос гомэнь；коуань；гомэнь；синь гомэнь | Қорғас коуань；Қорғас гомэнь；коуань；гомэнь；синь гомэнь |
| `horgos_bonded` | 霍尔果斯综合保税区；综合保税区；霍尔果斯保税区；保税区 | Хоргос цзунхэ баошуйцюй；цзунхэ баошуйцюй；Хоргос баошуйцюй；баошуйцюй | Қорғас цзунхэ баошуйцюй；цзунхэ баошуйцюй；Қорғас баошуйцюй；баошуйцюй |
| `xpcc_division` | 兵团分区；经济开发区兵团分区；霍尔果斯经济开发区兵团分区；经开区兵团分区 | Бинтуань фэньцюй；цзинцзи кайфацюй бинтуань фэньцюй；Хоргос цзинкайцюй бинтуань фэньцюй | Бинтуань фэньцюй；цзинцзи кайфацюй бинтуань фэньцюй；Қорғас цзинкайцюй бинтуань фэньцюй |
| `regiment_61` | 六十一团；61团；农四师六十一团；农四师61团 | Люши-и туань；61 туань；Нунсыши Люши-и туань | Люши-и туань；61 туань；Нунсыши Люши-и туань |
| `regiment_62` | 六十二团；62团；农四师六十二团；农四师62团 | Люши-эр туань；62 туань；Нунсыши Люши-эр туань | Люши-эр туань；62 туань；Нунсыши Люши-эр туань |
| `regiment_63` | 六十三团；63团；农四师六十三团；农四师63团 | Люши-сань туань；63 туань；Нунсыши Люши-сань туань | Люши-сань туань；63 туань；Нунсыши Люши-сань туань |
| `regiment_64` | 六十四团；64团；农四师六十四团；农四师64团 | Люши-сы туань；64 туань；Нунсыши Люши-сы туань | Люши-сы туань；64 туань；Нунсыши Люши-сы туань |
| `cocodala` | 可克达拉市；可克达拉 | Кокдала сити；Кокдала；город Кокдала | Көкдала сити；Көкдала；Көкдала қаласы |
| `yiche_gashan` | 伊车嘎善锡伯族乡；伊车嘎善；锡伯族乡 | Ичэгашань Сибоцзу сян；Ичэгашань；Сибоцзу сян | Ичегашан Сибозу сян；Ичегашан；Сибозу сян |
| `mohuer` | 莫乎尔牧场；莫乎尔 | Мохуэр мучан；Мохуэр | Мохуэр мучан；Мохуэр |

**确定性解析、过滤与回显规则**：

1. 不新增 LLM 调用。每轮仍只使用既有一次分类调用；领域代码对“当前用户文本 + 模型 `slots.area` 值”执行同一别名解析器。构造匹配语料时用户文本在前、`slots.area` 在后；分别执行 Unicode 大小写折叠并移除全部 Unicode 空白字符，禁止分词模型、机器翻译、模糊匹配或模型二次判断。
2. 收集所有完整子串命中后，唯一决策顺序为：先取规范化后字符数最长的别名；仍并列时取在上述规范化语料中起始位置更靠前者。注册表必须拒绝“规范化后完全相同但映射到不同 `code`”的别名配置，使解析结果可由代码完全复现。若没有命中，或模型给出不在 12 项白名单内的 `code`，结果必须为 `area=null`，不得猜测最近似区域。
3. `area` 解析为非空 `code` 后，商户候选必须以注册表参考点和半径执行确定性 haversine 硬过滤：地球半径固定为 `6_371_000m`，保留 `distanceMeters <= radiusMeters` 的候选，半径外候选不得进入后续评分、排序或 3 选 1。参考点与商户经纬度必须使用同一既有坐标系；不得通过新增地址字段或自由文本反查替代该判定。
4. `area=null` 时不得添加任何区域过滤，按既有全量浏览、其他结构化条件、关键词资格和确定性排序执行；响应、日志和埋点均不得假装已经按用户未识别的区域文本筛选。区域条件不得改变 `MAX_CHOICES=3`、真实候选不足语义或事实边界。
5. `no_result` 的“已理解条件”中，`area` 只允许回显注册表规范名：`zh-CN` 使用规范中文名，`ru-RU`/`kk-KZ` 使用对应规范俄文名/规范哈文名；不得回显用户原始自由文本、模型原始槽位值或未识别文本。`area=null` 不得显示为已理解区域条件。
6. 坐标、半径、规范名与别名均为代码内常量，不入库。本版不新增 REST 端点、数据库字段、migration 或第二次 LLM 调用，不改变既有 3 选 1、工具白名单和业务事实边界。
7. **明确排除**：都拉塔口岸因高德查询无结果、坐标未核验，本版不纳入枚举；未来完成官方核验并经架构修订后方可补充，严禁使用推测坐标或临时别名绕过枚举冻结。

**商户名称匹配、无结果与确定性排序**：

1. 适用范围固定为 `find_hotel`、`find_food`、`find_leisure` 以及 §7.3 `GET /merchants` 的可选 `query`。服务端先执行 Unicode 首尾空白裁剪；非空 `query` 使用 PostgreSQL `ILIKE` 的大小写不敏感包含匹配，并将用户输入中的 `%`、`_` 与转义字符按字面量转义，禁止把用户输入解释为 SQL 通配模式。中文按字面包含匹配；俄文、哈文按数据库现有 Unicode collation 的大小写折叠后包含匹配；本版不做拼音、拉丁转写、词干化、模糊纠错或跨语言机器翻译扩展。
2. 命中字段固定为 `merchants.display_name`、`merchants.legal_name`，以及 `merchant_translations` 中任一 `zh-CN`、`ru-RU`、`kk-KZ` 行的 `display_name`；译文匹配用 `EXISTS`/等价去重查询，单一商户即使多语言同时命中也只能进入候选一次。地址、摘要、菜单、服务项与标签不属于本次名称关键词命中字段。
3. 商户检索只允许 `merchants.status='active'`，并与类别及既有结构化硬过滤取交集。非空 `query` 是候选资格硬条件：关键词命中集合绝对优先于未命中集合，未命中商户不得用于补足 3 个；若命中集合为 0，唯一行为是 `no_result` 兜底，不得静默降级为全品类推荐。`query` 缺省时才执行原有全品类浏览。
4. 排序顺序唯一固定为：结构化硬过滤与关键词资格 → 既有确定性业务分数降序 → 同分按候选 `id` 升序。命中集合内继续沿用现有距离、价格带和经同意的记忆偏好权重；住宿的 `subscriptionPlan` 加分仅能参与命中集合内部的既有业务分数，不能使未命中住宿越过命中住宿。关键词是否命中是布尔资格/最高优先级，不按字段、语言或出现次数生成可变相关性分值。
5. 所有距离、价格带、记忆偏好、订阅与商品相关性分值必须由代码、数据库或既有确定性检索服务生成；LLM 不得生成、补写或改写候选分值。`presentChoices` 继续执行 `MAX_CHOICES=3`：候选不超过 3 个，供给充足时恰好 3 个，1–2 个时明确供给不足，0 个时 `no_result`。
6. 数据库实现复用现有商家仓储 `ILIKE` 包含匹配并扩展译文表命中，不新增 `pg_trgm`、全文检索扩展或索引。理由：首阶段活跃宾馆 3–5 家、餐饮休闲 10–15 家，且 `%query%` 前导通配无法利用普通 B-tree；当前规模下新增 GIN/GiST trigram 索引的 migration、写放大与运维成本无收益。因此本版数据库 migration 影响为**无**；仅当活跃商户规模与实测慢查询达到后续容量门槛时另行提案。
7. 本版不新增 REST 端点、不新增数据库字段、不改变端点总数；仅给现有 `GET /merchants` 增加向后兼容的可选 `query` 参数，并扩展既有对话槽位与仓储查询。`POST /conversations/:id/messages` 的请求/响应外形保持不变，`query` 属于内部意图槽位。
8. 商品代搜无需新增槽位、字段或检索架构：`search_product.query` 已是必填且 `packages/domain-catalog` 已提供关键词 + 向量 + 官方 API 分层检索。本次只要求对话工具不得硬编码关闭既有官方 API 兜底，应按 §6.5 的授权、凭据、限流与功能开关决定 `allowOfficialFallback`；无授权/无凭据时仍安全返回本地结果或 `no_result`。`products` 表为空属于数据接入/运营冷启动问题，不通过放宽匹配或伪造商品解决，也不构成新增数据库 Schema 的理由。

**语义检索路由（v1.0.18，替代 v1.0.15「非空 query 一律硬资格」的单一路径）**：

用户说法千变万化（「洗脚」「修脚」「足道」都指向足疗类商户），单靠商户名 `ILIKE` 硬匹配会在换词时必然零命中。本版引入确定性语义路由：由模型完成意图与槽位，由**向量相似度**完成「店名 / 品类 / 判不出」的确定性判定，二者职责不得互换。

| 判定 | 判定依据 | 检索方式 | 零结果行为 |
|---|---|---|---|
| 店名 `merchant_name` | 模型给出的 `query` 槽位非空，且该短语与品类标签最高相似度 < `τ_cat` | 沿用 `query` 的 `ILIKE` 硬过滤 | 明确说明「没有叫 X 的商户」，并在有近似品类时给出该品类结果 |
| 品类 `category_term` | 与品类标签向量最高相似度 ≥ `τ_cat` | 按 `feature_tags` 过滤（休闲品类见下表） | 明确说明该品类当前无商户，不得编造、不得降级为全品类 |
| 判不出 `unclear` | 两者均低于阈值 | 不加任何名称或品类过滤 | 返回 `guidance` 澄清问句 + 快捷方式 |

- **向量口径**：复用既有 BGE-M3 1024 维 `EmbeddingPort`（§3 向量）。本版只对**品类标签**建向量：每个品类把各语言同义词拼接为一个文本后嵌入，进程内缓存（进程生命周期内有效，标签表变更需重启）。店名判定不依赖向量，仍由模型槽位与 `ILIKE` 决定。**不新增数据库表、字段或 migration**。
- **休闲品类枚举（首版冻结）**：`foot_massage`（足疗/足道/足浴/洗脚/修脚/泡脚/按摩脚）、`massage`（按摩/推拿/养生馆）、`bathhouse`（洗浴/澡堂/浴场）、`sauna`（汗蒸/桑拿）、`billiards`（台球/桌球）。词表用于生成品类标签向量，同时作为 embedding 不可用时的确定性降级词典。
- **阈值**：只用 `τ_cat`，初始值 `0.72`，必须在 Task 35 验收中用固定样本集标定并以实测值回写本节。品类命中时**优先于店名路径**（品类过滤更宽松，不会误杀真实供给）。
- **降级**：embedding 服务不可用、超时（150ms）或返回非法向量时，退化为同义词词典的确定性匹配，结果必须标记 `degraded=true` 并在 `fallback` 语义中体现；词典未命中则判为 `unclear`。**绝不因为 embedding 故障而阻断对话**。
- **禁止**：不得由 LLM 直接给出「这是店名还是品类」的结论或相似度分值；`query`、品类 code、阈值比较必须由代码确定性产出。LLM 仍受每轮 1 次调用预算约束。
- **零命中不得静默补足**：v1.0.15 的「未命中不得用于补足 3 个」在**店名**路径继续有效；**品类**路径按其自身供给返回，1–2 个即如实说明供给不足；两种路径都必须显式告知用户实际采用了哪种解释。

**检索槽位语义（v1.0.19）**：

1. **`query`（商户名）采用「命中即硬过滤，零命中即回退浏览」**：有命中时只返回命中项（硬资格不变）；零命中时**不得返回空结果死胡同**，必须回退到同类别（含其它结构化过滤）浏览，并在回复中**显式说明**「没有叫《X》的商户，以下是符合条件的其它选择」。描述性短语（语言、清真、停车、价格、位置等属性词）不得当作 `query`；无法确认为商户名时置 `null`。
2. **新增 `language` 槽位**（可选，取值 `zh` | `ru` | `kk`）：`ru` → `merchants.supports_russian`；`kk` → `supports_kazakh`；`zh` 不施加过滤（默认支持）。语言属于属性过滤，**不得进入 `query`**。确定性抽取：文本含「俄语/俄文/по-русски」→ ru；「哈萨克语/哈语/қазақша」→ kk；「中文/汉语」→ zh。
3. **槽位黏性分级**：
   - **跨轮保留**：`checkIn`、`checkOut`、`roomCount`、`guestCount`、`area`、`halal`、`parkingTag`、`priceMaxFen`。
   - **每轮重置**（本轮未再提及即清除）：`query`、`kind`、`cuisine`、`language`。理由：这些是文本派生条件，跨轮沿用会造成"上一句的误抽污染后续所有检索"。
   - 支持显式取消：「不限清真了」→ `halal=false`；「不限区域」→ `area=null`。
4. 以上语义只改变槽位与检索行为，不新增 REST 端点、DB 字段或第二次 LLM 调用；3 选 1、事实边界与端点总数不变。

**出行（ride）业务边界（v1.0.20）**：

- **产品定位**：信息撮合。平台只发布乘客需求单，由具备营运资质的车辆主动联系乘客；**不派单、不排序分配、不报价、不设计价规则、不经手车费**。
- **意图**：新增 `request_ride`（发起叫车）、`cancel_ride`（取消）、`ride_status`（查询进度），白名单 14 → 17。
- **槽位**：`request_ride` 必填 `origin`、`destination`；可选 `passengerCount`、`luggageNote`、`originLat`/`originLng`（仅在乘客授权定位时填充）。`cancel_ride`/`ride_status` 取当前会话活动单，无需用户提供 id。
- **TTL**：叫车单有效期 **12 分钟**（`RIDE_REQUEST_TTL_MS` 可配置）。到期由作业自动置 `expired`。
- **位置生命周期**：乘客精确位置仅在 `open`/`contacted` 状态、且未过期时对验证车辆可见；单进入 `closed`/`cancelled`/`expired` 时**立即置空坐标**。分析侧只保留约 500m 网格的降精度坐标。
- **资质门禁**：`qualification_status != 'verified'` 的车辆**不可见任何叫车单**，也不得调用司机侧接口。
- **司机端认证**：车辆账号 + 密码（后台开通），与会话/员工身份体系隔离，不得升级为员工角色。
- **司机位置**：采用「接单后临时共享」——司机在联系/接受某单后主动开启共享，仅**该单乘客**可见，TTL 30 分钟，单关闭即停止；平台不采集全量车队轨迹。
- **投诉**：乘客与司机均可对某单提交投诉，进入后台工单流转；平台不做裁决以外的自动赔付。

**编排伪代码**：

```ts
type Locale = 'zh-CN' | 'ru-RU' | 'kk-KZ';
type IntentResult = {
  intent: Intent | null;
  confidence: number;
  slots: Record<string, string | number | boolean | null>;
  missingRequiredSlots: string[];
  safety: 'ok' | 'unsupported' | 'sensitive';
  refinement?: {
    operation: 'filter' | 'rerank' | 'exclude_shown';
    priceDirection: 'lower' | null;
    distanceDirection: 'nearer' | null;
    excludeChoiceIds: string[];
  };
};

async function handleTurn(command: ConversationTurnCommand): Promise<ConversationTurnResult> {
  const normalized = normalizeInput(command);
  if (command.selectedChoiceId) return fulfillSelectedChoice(command);
  const classified = await intentClassifier.classifyJson(normalized);
  if (classified.safety === 'sensitive') return humanFallbackWithSafeMessage();
  if (classified.intent === 'human_help' && classified.confidence >= 0.72) return humanFallback();
  if (classified.intent === 'refine_choices' && classified.confidence >= 0.72) {
    return refineWithinPersistedCandidateSnapshot(classified.refinement);
  }
  if (isNonBusinessIntent(classified.intent) && classified.confidence >= 0.72) {
    return respondWithoutBusinessFacts(classified);
  }
  if (!isExecutableBusinessIntent(classified.intent) || classified.confidence < 0.72) {
    return clarifyOrFallbackAtLimit(classified, { maxClarificationTurns: 2 });
  }
  if (classified.missingRequiredSlots.length > 0) {
    return clarifyOrFallbackAtLimit(classified, { maxClarificationTurns: 2 });
  }
  const candidates = await toolRegistry.executeReadOnly(classified.intent, classified.slots);
  const eligible = applyKeywordEligibility(candidates, classified.intent, classified.slots.query);
  if (eligible.length === 0) return noResultFallback();
  const ranked = deterministicRank(eligible, command.profile);
  return presentChoicesAndPersistSnapshot(ranked.slice(0, 3));
}
```

---

## 5. 目录结构

```text
kouantong/
├── apps/
│   ├── api/
│   │   ├── src/{bootstrap,plugins,routes,middleware}/
│   │   └── tests/
│   ├── h5/
│   │   ├── src/{app,pages,features,components,lib}/
│   │   └── tests/
│   ├── admin/
│   │   ├── src/{app,pages,features,components,lib}/
│   │   └── tests/
│   └── alipay-mini/
│       ├── miniprogram/{pages,components,services,i18n}/
│       └── tests/
├── packages/
│   ├── contracts/src/{common,public,merchant,admin,webhooks}/
│   ├── db/{src,migrations,seeds}/
│   ├── domain-identity/src/{application,domain,ports}/
│   ├── domain-merchant/src/{application,domain,ports}/
│   ├── domain-stay/src/{application,domain,ports}/
│   ├── domain-shopping/src/{application,domain,ports}/
│   ├── domain-catalog/src/{application,domain,ports}/
│   ├── domain-lead/src/{application,domain,ports}/
│   ├── domain-conversation/src/{application,domain,ports}/
│   ├── domain-payment/src/{application,domain,ports}/
│   ├── domain-analytics/src/{application,domain,ports}/
│   ├── domain-communication/src/{application,domain,ports}/
│   ├── adapters/src/{deepseek,alipay,marketplace,embedding,speech}/
│   ├── jobs/src/{worker,handlers,schedules}/
│   ├── ui/src/
│   ├── i18n/src/locales/{zh-CN,ru-RU,kk-KZ}/
│   ├── config/src/
│   └── testing/src/
├── infra/
│   ├── docker/{postgres,embedding}/
│   ├── cloudflared/
│   ├── launchd/
│   └── backup/
├── scripts/
│   ├── dev.sh
│   ├── verify.sh
│   ├── smoke.sh
│   ├── backup-db.sh
│   └── restore-db.sh
├── docs/
│   ├── source-brief-driver-service.html
│   ├── source-brief-earlier.html
│   ├── openapi.json
│   ├── operations.md
│   ├── payment-reconciliation.md
│   └── privacy-retention.md
├── config/.env.example
├── logs/task-<时间戳>.log
├── tests/{contract,integration,e2e,fixtures}/
├── docker-compose.yml
├── pnpm-workspace.yaml
├── turbo.json
├── package.json
├── README.md
└── ARCH_SPEC.md
```

命名规则：领域文件使用 `kebab-case.ts`；类型/类使用 `PascalCase`；函数/变量使用 `camelCase`；数据库使用 `snake_case`；API JSON 使用 `camelCase`；ID 均为 UUID，不在客户端暴露自增序号。

---

## 6. 数据模型与 Schema

### 6.1 数据关系摘要

- `visitors` 是 C 端统一主体；`user_identities` 保存匿名 Cookie、支付宝和手机号等可合并锚点。
- `user_profiles` 是 L1 当前生效快照；`profile_memory_facts` 保存画像来源、冲突、置信度和过期状态；`conversation_memory_summaries` 保存最长 180 天的 L2 最小必要摘要。
- `merchants` 统一承载宾馆、餐饮、休闲和代搜履约商；三语内容放 `merchant_translations`。
- 宾馆库存按 `hotel_room_inventory(room_type_id, inventory_date)` 管理；创建订单时写 `held_rooms`，支付/取消后转为已售或释放。
- 商品源记录放 `products`，三语文本与 1024 维向量放 `product_translations`；每个商品每种语言一行。
- `hotel_orders`、`shopping_orders` 与 `payment_transactions` 解耦；同一业务订单允许多次支付尝试，但最多一个成功支付。
- `outbox_events` 保障事务内事件；`job_queue` 承载可重试任务。
- L1/L2 均按 `visitors` 的同意时间门控；撤回后事实值删除或不可逆去标识化、摘要删除，历史业务记录按各自法定或运营期限独立保留且不得再派生个人记忆。

### 6.2 可执行 PostgreSQL DDL

以下 DDL 是首个 migration 的逻辑内容，可直接由 `psql -v ON_ERROR_STOP=1` 执行：

```sql
BEGIN;

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE app_locale AS ENUM ('zh-CN', 'ru-RU', 'kk-KZ');
CREATE TYPE staff_role AS ENUM ('merchant_staff', 'merchant_admin', 'operator', 'super_admin');
CREATE TYPE merchant_category AS ENUM ('hotel', 'restaurant', 'leisure', 'shopping_fulfiller');
CREATE TYPE record_status AS ENUM ('draft', 'pending_review', 'active', 'suspended', 'archived');
CREATE TYPE conversation_status AS ENUM ('active', 'completed', 'human_fallback', 'expired');
CREATE TYPE message_role AS ENUM ('user', 'assistant', 'tool', 'system');
CREATE TYPE hotel_order_status AS ENUM ('pending_inventory', 'pending_payment', 'paid', 'merchant_confirmed', 'checked_in', 'completed', 'cancelled', 'refund_pending', 'refunded', 'expired');
CREATE TYPE shopping_request_status AS ENUM ('clarifying', 'searching', 'quoted', 'selected', 'dispatched', 'closed', 'cancelled');
CREATE TYPE shopping_order_status AS ENUM ('pending_quote', 'pending_payment', 'paid', 'merchant_ordering', 'shipped_to_merchant', 'received_by_merchant', 'ready_for_pickup', 'delivered', 'cancelled', 'refund_pending', 'refunded');
CREATE TYPE dispatch_status AS ENUM ('pending', 'assigned', 'accepted', 'rejected', 'in_progress', 'completed', 'cancelled');
CREATE TYPE payment_status AS ENUM ('created', 'pending', 'succeeded', 'failed', 'closed', 'refund_pending', 'refunded');
CREATE TYPE payment_purpose AS ENUM ('hotel_room', 'shopping_goods_service');
CREATE TYPE split_status AS ENUM ('pending', 'processing', 'succeeded', 'failed', 'reversed');
CREATE TYPE lead_type AS ENUM ('phone', 'navigation', 'booking_interest', 'product_interest');
CREATE TYPE job_status AS ENUM ('queued', 'running', 'succeeded', 'failed', 'dead');

CREATE TABLE visitors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  preferred_locale app_locale NOT NULL DEFAULT 'ru-RU',
  profile_consent_at timestamptz,
  consent_revoked_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id uuid NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  identity_type text NOT NULL CHECK (identity_type IN ('visitor_cookie', 'alipay_user_id', 'phone_cn', 'phone_kz')),
  identity_hash char(64) NOT NULL,
  identity_ciphertext bytea,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (identity_type, identity_hash)
);
CREATE INDEX idx_user_identities_visitor ON user_identities(visitor_id);

CREATE TABLE user_profiles (
  visitor_id uuid PRIMARY KEY REFERENCES visitors(id) ON DELETE CASCADE,
  route_text text,
  vehicle_type text,
  price_band text CHECK (price_band IS NULL OR price_band IN ('budget', 'mid', 'premium')),
  visit_frequency text,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid,
  username citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role staff_role NOT NULL,
  display_name text NOT NULL,
  totp_secret_ciphertext bytea,
  failed_login_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  status record_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_user_id uuid NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  token_hash char(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  replaced_by_id uuid REFERENCES staff_refresh_tokens(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE merchants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category merchant_category NOT NULL,
  legal_name text NOT NULL,
  display_name text NOT NULL,
  contact_phone_ciphertext bytea,
  contact_phone_hash char(64),
  address_text text NOT NULL,
  longitude numeric(10,7),
  latitude numeric(10,7),
  price_band text CHECK (price_band IS NULL OR price_band IN ('budget', 'mid', 'premium')),
  supports_kazakh boolean NOT NULL DEFAULT false,
  supports_russian boolean NOT NULL DEFAULT false,
  halal boolean NOT NULL DEFAULT false,
  parking_tags text[] NOT NULL DEFAULT '{}',
  business_hours jsonb NOT NULL DEFAULT '{}'::jsonb,
  feature_tags text[] NOT NULL DEFAULT '{}',
  alipay_account_ref text,
  verification_status record_status NOT NULL DEFAULT 'pending_review',
  status record_status NOT NULL DEFAULT 'draft',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((longitude IS NULL AND latitude IS NULL) OR (longitude BETWEEN -180 AND 180 AND latitude BETWEEN -90 AND 90))
);
ALTER TABLE staff_users ADD CONSTRAINT fk_staff_merchant FOREIGN KEY (merchant_id) REFERENCES merchants(id) ON DELETE SET NULL;
CREATE INDEX idx_merchants_category_status ON merchants(category, status);
CREATE INDEX idx_merchants_tags ON merchants USING gin(feature_tags);

CREATE TABLE merchant_translations (
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  locale app_locale NOT NULL,
  display_name text NOT NULL,
  summary text NOT NULL,
  address_text text NOT NULL,
  notices text,
  PRIMARY KEY (merchant_id, locale)
);

CREATE TABLE merchant_offerings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  offering_type text NOT NULL CHECK (offering_type IN ('menu_item', 'leisure_service', 'hotel_service')),
  name_zh text NOT NULL,
  price_fen bigint CHECK (price_fen IS NULL OR price_fen >= 0),
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  status record_status NOT NULL DEFAULT 'active',
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_merchant_offerings_merchant ON merchant_offerings(merchant_id, status);

CREATE TABLE merchant_offering_translations (
  offering_id uuid NOT NULL REFERENCES merchant_offerings(id) ON DELETE CASCADE,
  locale app_locale NOT NULL,
  name text NOT NULL,
  description text,
  PRIMARY KEY (offering_id, locale)
);

CREATE TABLE merchant_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  plan_code text NOT NULL CHECK (plan_code IN ('basic_99', 'priority_199', 'premium_299')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  amount_fen bigint NOT NULL CHECK (amount_fen >= 0),
  status text NOT NULL CHECK (status IN ('pending', 'active', 'expired', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX idx_merchant_subscriptions_active ON merchant_subscriptions(merchant_id, ends_at DESC);

CREATE TABLE hotel_room_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  code text NOT NULL,
  name_zh text NOT NULL,
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 20),
  bed_type text,
  base_price_fen bigint NOT NULL CHECK (base_price_fen >= 0),
  deposit_fen bigint NOT NULL DEFAULT 0 CHECK (deposit_fen >= 0),
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  status record_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, code)
);

CREATE TABLE hotel_room_type_translations (
  room_type_id uuid NOT NULL REFERENCES hotel_room_types(id) ON DELETE CASCADE,
  locale app_locale NOT NULL,
  name text NOT NULL,
  description text,
  PRIMARY KEY (room_type_id, locale)
);

CREATE TABLE hotel_room_inventory (
  room_type_id uuid NOT NULL REFERENCES hotel_room_types(id) ON DELETE CASCADE,
  inventory_date date NOT NULL,
  total_rooms integer NOT NULL CHECK (total_rooms >= 0),
  available_rooms integer NOT NULL CHECK (available_rooms >= 0),
  held_rooms integer NOT NULL DEFAULT 0 CHECK (held_rooms >= 0),
  price_fen bigint NOT NULL CHECK (price_fen >= 0),
  version integer NOT NULL DEFAULT 1,
  updated_by uuid REFERENCES staff_users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_type_id, inventory_date),
  CHECK (available_rooms + held_rooms <= total_rooms)
);
CREATE INDEX idx_inventory_date_available ON hotel_room_inventory(inventory_date, available_rooms);

CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id uuid NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('h5', 'alipay_mini', 'admin_assist')),
  locale app_locale NOT NULL,
  current_intent text,
  state text NOT NULL DEFAULT 'listening',
  slot_values jsonb NOT NULL DEFAULT '{}'::jsonb,
  clarification_count integer NOT NULL DEFAULT 0,
  status conversation_status NOT NULL DEFAULT 'active',
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_conversations_visitor ON conversations(visitor_id, started_at DESC);

CREATE TABLE conversation_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role message_role NOT NULL,
  locale app_locale NOT NULL,
  content_text text NOT NULL,
  structured_content jsonb NOT NULL DEFAULT '{}'::jsonb,
  model_name text,
  prompt_tokens integer,
  completion_tokens integer,
  latency_ms integer,
  confidence numeric(5,4),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_messages_conversation ON conversation_messages(conversation_id, created_at);

CREATE TABLE profile_memory_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id uuid NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  fact_key text NOT NULL CHECK (fact_key IN (
    'route', 'vehicle_type', 'price_band', 'hotel_preference',
    'shopping_preference', 'dining_preference', 'communication_preference'
  )),
  fact_value jsonb,
  value_locale app_locale,
  normalized_hash char(64),
  source_type text NOT NULL CHECK (source_type IN (
    'preferences_api', 'explicit_message', 'completed_order',
    'behavior_inference', 'operator_correction'
  )),
  source_message_id uuid REFERENCES conversation_messages(id) ON DELETE SET NULL,
  source_entity_type text,
  source_entity_id uuid,
  confidence numeric(5,4) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  status text NOT NULL DEFAULT 'active' CHECK (
    status IN ('candidate', 'active', 'superseded', 'disputed', 'deleted')
  ),
  observed_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  expires_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'deleted'
    OR (source_type = 'explicit_message' AND source_message_id IS NOT NULL)
    OR source_type <> 'explicit_message'),
  CHECK ((status = 'deleted' AND fact_value IS NULL AND normalized_hash IS NULL
      AND source_message_id IS NULL AND source_entity_type IS NULL
      AND source_entity_id IS NULL AND deleted_at IS NOT NULL)
    OR (status <> 'deleted' AND fact_value IS NOT NULL AND normalized_hash IS NOT NULL
      AND deleted_at IS NULL)),
  CHECK (expires_at IS NULL OR expires_at > observed_at)
);
CREATE UNIQUE INDEX idx_profile_memory_fact_active
  ON profile_memory_facts(visitor_id, fact_key, normalized_hash)
  WHERE status IN ('candidate', 'active');
CREATE INDEX idx_profile_memory_fact_lookup
  ON profile_memory_facts(visitor_id, fact_key, status, expires_at);
CREATE INDEX idx_profile_memory_fact_source_message
  ON profile_memory_facts(source_message_id)
  WHERE source_message_id IS NOT NULL;

CREATE TABLE conversation_memory_summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id uuid NOT NULL REFERENCES visitors(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  summary_locale app_locale NOT NULL,
  summary_text text,
  summary_structured jsonb NOT NULL DEFAULT '{}'::jsonb,
  intent_tags text[] NOT NULL DEFAULT ARRAY[]::text[],
  source_last_message_id uuid REFERENCES conversation_messages(id) ON DELETE SET NULL,
  source_message_count integer NOT NULL CHECK (source_message_count > 0),
  model_name text,
  prompt_tokens integer CHECK (prompt_tokens IS NULL OR prompt_tokens >= 0),
  completion_tokens integer CHECK (completion_tokens IS NULL OR completion_tokens >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (
    status IN ('active', 'superseded', 'deleted')
  ),
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '180 days'),
  CHECK ((status = 'deleted' AND summary_text IS NULL
      AND summary_structured = '{}'::jsonb AND cardinality(intent_tags) = 0
      AND source_last_message_id IS NULL AND deleted_at IS NOT NULL)
    OR (status <> 'deleted' AND summary_text IS NOT NULL AND deleted_at IS NULL)),
  CHECK (expires_at = created_at + interval '180 days')
);
CREATE UNIQUE INDEX idx_conversation_memory_summary_conversation
  ON conversation_memory_summaries(conversation_id);
CREATE INDEX idx_conversation_memory_summary_lookup
  ON conversation_memory_summaries(visitor_id, status, expires_at DESC);
CREATE INDEX idx_conversation_memory_summary_tags
  ON conversation_memory_summaries USING gin(intent_tags);

CREATE TABLE intent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id uuid REFERENCES conversation_messages(id) ON DELETE SET NULL,
  intent text NOT NULL,
  confidence numeric(5,4) NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  slots jsonb NOT NULL DEFAULT '{}'::jsonb,
  outcome text NOT NULL CHECK (outcome IN ('clarify', 'choices', 'fulfilled', 'fallback', 'no_result')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE hotel_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no text NOT NULL UNIQUE,
  visitor_id uuid NOT NULL REFERENCES visitors(id),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  room_type_id uuid NOT NULL REFERENCES hotel_room_types(id),
  check_in_date date NOT NULL,
  check_out_date date NOT NULL,
  guest_count integer NOT NULL CHECK (guest_count BETWEEN 1 AND 20),
  room_count integer NOT NULL CHECK (room_count BETWEEN 1 AND 10),
  nightly_price_fen bigint NOT NULL CHECK (nightly_price_fen >= 0),
  room_amount_fen bigint NOT NULL CHECK (room_amount_fen >= 0),
  deposit_fen bigint NOT NULL DEFAULT 0 CHECK (deposit_fen >= 0),
  commission_rate numeric(6,5) NOT NULL CHECK (commission_rate BETWEEN 0 AND 1),
  commission_fen bigint NOT NULL CHECK (commission_fen >= 0),
  total_payable_fen bigint NOT NULL CHECK (total_payable_fen >= 0),
  status hotel_order_status NOT NULL,
  hold_expires_at timestamptz,
  contact_name text,
  contact_phone_ciphertext bytea,
  special_requests text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (check_out_date > check_in_date)
);
CREATE INDEX idx_hotel_orders_visitor ON hotel_orders(visitor_id, created_at DESC);
CREATE INDEX idx_hotel_orders_merchant ON hotel_orders(merchant_id, status, created_at DESC);

CREATE TABLE product_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid REFERENCES product_categories(id),
  code text NOT NULL UNIQUE,
  name_zh text NOT NULL,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE source_platforms (
  code text PRIMARY KEY CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,31}$'),
  display_name text NOT NULL,
  adapter_key text NOT NULL UNIQUE,
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO source_platforms (code, display_name, adapter_key, enabled) VALUES
  ('1688', '1688', '1688', true),
  ('taobao', '淘宝', 'taobao', true),
  ('pdd', '拼多多', 'pdd', false),
  ('jd', '京东', 'jd', false);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_platform text NOT NULL REFERENCES source_platforms(code),
  source_product_id text NOT NULL,
  category_id uuid REFERENCES product_categories(id),
  title_zh text NOT NULL,
  source_url text NOT NULL,
  image_url text,
  min_price_fen bigint CHECK (min_price_fen IS NULL OR min_price_fen >= 0),
  max_price_fen bigint CHECK (max_price_fen IS NULL OR max_price_fen >= min_price_fen),
  currency char(3) NOT NULL DEFAULT 'CNY',
  seller_name text,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_updated_at timestamptz,
  last_synced_at timestamptz NOT NULL DEFAULT now(),
  status record_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_platform, source_product_id)
);
CREATE INDEX idx_products_category_status ON products(category_id, status);

-- PostgreSQL 16 的 array_to_string(anyarray, text) 为 STABLE，而生成列表达式要求 IMMUTABLE，因此使用不可变包装函数。
CREATE FUNCTION ktt_array_to_string_immutable(arr text[], sep text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $ktt$ SELECT array_to_string(arr, sep) $ktt$;

CREATE TABLE product_translations (
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  locale app_locale NOT NULL,
  title text NOT NULL,
  description text,
  keywords text[] NOT NULL DEFAULT '{}',
  embedding vector(1024),
  embedding_model text,
  translation_model text,
  content_hash char(64) NOT NULL,
  search_document tsvector GENERATED ALWAYS AS (
    to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(description, '') || ' ' || ktt_array_to_string_immutable(keywords, ' '))
  ) STORED,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, locale)
);
CREATE INDEX idx_product_translation_fts ON product_translations USING gin(search_document);
CREATE INDEX idx_product_embedding_zh ON product_translations USING hnsw (embedding vector_cosine_ops) WHERE locale = 'zh-CN' AND embedding IS NOT NULL;
CREATE INDEX idx_product_embedding_ru ON product_translations USING hnsw (embedding vector_cosine_ops) WHERE locale = 'ru-RU' AND embedding IS NOT NULL;
CREATE INDEX idx_product_embedding_kk ON product_translations USING hnsw (embedding vector_cosine_ops) WHERE locale = 'kk-KZ' AND embedding IS NOT NULL;

CREATE TABLE shopping_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_no text NOT NULL UNIQUE,
  visitor_id uuid NOT NULL REFERENCES visitors(id),
  conversation_id uuid REFERENCES conversations(id),
  locale app_locale NOT NULL,
  original_text text NOT NULL,
  normalized_zh text,
  specifications jsonb NOT NULL DEFAULT '{}'::jsonb,
  budget_min_fen bigint CHECK (budget_min_fen IS NULL OR budget_min_fen >= 0),
  budget_max_fen bigint CHECK (budget_max_fen IS NULL OR budget_max_fen >= budget_min_fen),
  needed_by date,
  status shopping_request_status NOT NULL DEFAULT 'clarifying',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shopping_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shopping_request_id uuid NOT NULL REFERENCES shopping_requests(id) ON DELETE CASCADE,
  product_id uuid REFERENCES products(id),
  source_snapshot jsonb NOT NULL,
  item_price_fen bigint NOT NULL CHECK (item_price_fen >= 0),
  estimated_shipping_fen bigint NOT NULL DEFAULT 0 CHECK (estimated_shipping_fen >= 0),
  service_fee_rate numeric(6,5) NOT NULL CHECK (service_fee_rate BETWEEN 0 AND 1),
  service_fee_fen bigint NOT NULL CHECK (service_fee_fen >= 0),
  total_fen bigint NOT NULL CHECK (total_fen >= 0),
  expires_at timestamptz NOT NULL,
  rank integer NOT NULL CHECK (rank > 0),
  selected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_shopping_quotes_request ON shopping_quotes(shopping_request_id, rank);

CREATE TABLE shopping_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no text NOT NULL UNIQUE,
  shopping_request_id uuid NOT NULL UNIQUE REFERENCES shopping_requests(id),
  shopping_quote_id uuid NOT NULL REFERENCES shopping_quotes(id),
  visitor_id uuid NOT NULL REFERENCES visitors(id),
  fulfiller_merchant_id uuid REFERENCES merchants(id),
  goods_amount_fen bigint NOT NULL CHECK (goods_amount_fen >= 0),
  shipping_amount_fen bigint NOT NULL DEFAULT 0 CHECK (shipping_amount_fen >= 0),
  service_fee_fen bigint NOT NULL CHECK (service_fee_fen >= 0),
  platform_fee_fen bigint NOT NULL CHECK (platform_fee_fen >= 0),
  fulfiller_fee_fen bigint NOT NULL CHECK (fulfiller_fee_fen >= 0),
  total_payable_fen bigint NOT NULL CHECK (total_payable_fen >= 0),
  payment_mode text NOT NULL CHECK (payment_mode IN ('alipay_split', 'merchant_direct')),
  external_purchase_no text,
  status shopping_order_status NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (platform_fee_fen + fulfiller_fee_fen = service_fee_fen)
);
CREATE INDEX idx_shopping_orders_visitor ON shopping_orders(visitor_id, created_at DESC);

CREATE TABLE dispatch_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shopping_order_id uuid NOT NULL REFERENCES shopping_orders(id) ON DELETE CASCADE,
  assigned_merchant_id uuid REFERENCES merchants(id),
  assigned_staff_user_id uuid REFERENCES staff_users(id),
  status dispatch_status NOT NULL DEFAULT 'pending',
  rejection_reason text,
  due_at timestamptz,
  accepted_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_dispatch_status ON dispatch_tasks(status, due_at);

CREATE TABLE payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_no text NOT NULL UNIQUE,
  purpose payment_purpose NOT NULL,
  business_order_id uuid NOT NULL,
  payer_visitor_id uuid NOT NULL REFERENCES visitors(id),
  payee_merchant_id uuid NOT NULL REFERENCES merchants(id),
  provider text NOT NULL CHECK (provider = 'alipay'),
  provider_trade_no text UNIQUE,
  amount_fen bigint NOT NULL CHECK (amount_fen >= 0),
  currency char(3) NOT NULL DEFAULT 'CNY',
  status payment_status NOT NULL DEFAULT 'created',
  idempotency_key text NOT NULL UNIQUE,
  provider_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_payment_business_order ON payment_transactions(purpose, business_order_id);

CREATE TABLE payment_splits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_transaction_id uuid NOT NULL REFERENCES payment_transactions(id) ON DELETE CASCADE,
  recipient_type text NOT NULL CHECK (recipient_type IN ('merchant', 'platform', 'fulfiller')),
  recipient_account_ref text NOT NULL,
  amount_fen bigint NOT NULL CHECK (amount_fen >= 0),
  status split_status NOT NULL DEFAULT 'pending',
  provider_split_no text UNIQUE,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visitor_id uuid NOT NULL REFERENCES visitors(id),
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  conversation_id uuid REFERENCES conversations(id),
  lead_type lead_type NOT NULL,
  source_channel text NOT NULL CHECK (source_channel IN ('h5', 'alipay_mini', 'admin_assist')),
  effective boolean,
  duration_seconds integer CHECK (duration_seconds IS NULL OR duration_seconds >= 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_leads_merchant_created ON leads(merchant_id, created_at DESC);

CREATE TABLE analytics_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL UNIQUE,
  visitor_id uuid REFERENCES visitors(id) ON DELETE SET NULL,
  session_id uuid NOT NULL,
  event_name text NOT NULL,
  channel text NOT NULL,
  locale app_locale,
  merchant_id uuid REFERENCES merchants(id) ON DELETE SET NULL,
  business_order_id uuid,
  properties jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_analytics_name_time ON analytics_events(event_name, occurred_at DESC);
CREATE INDEX idx_analytics_visitor_time ON analytics_events(visitor_id, occurred_at DESC);

CREATE TABLE analytics_daily_metrics (
  metric_date date NOT NULL,
  metric_name text NOT NULL,
  dimensions jsonb NOT NULL DEFAULT '{}'::jsonb,
  metric_value numeric(20,4) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (metric_date, metric_name, dimensions)
);

CREATE TABLE marketplace_sync_cursors (
  source_platform text NOT NULL REFERENCES source_platforms(code),
  sync_scope text NOT NULL,
  cursor_value text,
  last_success_at timestamptz,
  last_error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_platform, sync_scope)
);

CREATE TABLE idempotency_keys (
  scope text NOT NULL,
  idempotency_key text NOT NULL,
  request_hash char(64) NOT NULL,
  response_status integer,
  response_body jsonb,
  resource_id uuid,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, idempotency_key)
);

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0
);
CREATE INDEX idx_outbox_unpublished ON outbox_events(occurred_at) WHERE published_at IS NULL;

CREATE TABLE job_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type text NOT NULL,
  payload jsonb NOT NULL,
  status job_status NOT NULL DEFAULT 'queued',
  priority integer NOT NULL DEFAULT 100,
  run_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  locked_by text,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  last_error text,
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_job_dedupe_active ON job_queue(job_type, dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued', 'running');
CREATE INDEX idx_job_claim ON job_queue(status, run_at, priority);

CREATE TABLE audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_type text NOT NULL CHECK (actor_type IN ('staff', 'visitor', 'system')),
  actor_id uuid,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id uuid,
  request_id uuid,
  ip_hash char(64),
  before_data jsonb,
  after_data jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_resource ON audit_logs(resource_type, resource_id, created_at DESC);
CREATE INDEX idx_audit_actor ON audit_logs(actor_type, actor_id, created_at DESC);

COMMIT;
```


#### 6.2.1 业务表清单（机器可读）

迁移建表共 **79** 张；另有 1 张 `schema_migrations` 由迁移器代码创建（`packages/db/src/migrator.ts`），合计 **80** 张，与 §7.10 的「表 80」一致。

以下清单是唯一事实来源：`packages/db/tests/migrator.test.ts` 会把迁移实际建的表与本清单逐项比对。新增或删除表必须同时改这里，否则测试失败。

```text
analytics_daily_metrics
analytics_events
audit_logs
conversation_memory_summaries
conversation_messages
conversations
detail_contact_configs
dispatch_tasks
hotel_inventory_batches
hotel_order_reviews
hotel_orders
hotel_profile_translations
hotel_profiles
hotel_rate_plan_prices
hotel_rate_plan_translations
hotel_rate_plans
hotel_room_inventory
hotel_room_type_translations
hotel_room_types
idempotency_keys
intent_events
jd_union_order_rows
job_queue
leads
marketplace_sync_cursors
merchant_brands
merchant_business_hours
merchant_categories
merchant_consultation_leads
merchant_detail_profile_translations
merchant_detail_profiles
merchant_deals
merchant_facilities
merchant_facility_links
merchant_highlights
merchant_licenses
merchant_media
merchant_menu_categories
merchant_offering_translations
merchant_offerings
merchant_rating_stats
merchant_reviews
merchant_special_hours
merchant_subscriptions
merchant_translations
merchants
outbox_events
payment_splits
payment_transactions
product_attribute_translations
product_attributes
product_categories
product_detail_profiles
product_detail_translations
product_disclosure_translations
product_disclosures
product_reviews
product_search_leads
product_sku_translations
product_skus
product_translations
products
profile_memory_facts
promotion_campaigns
promotion_translations
ride_complaints
ride_contact_events
ride_request_positions
ride_requests
ride_vehicles
shopping_orders
shopping_quotes
shopping_requests
source_platforms
staff_refresh_tokens
staff_users
user_identities
user_profiles
visitors
```

### 6.3 数据约束与事务规则

1. 创建住宿订单时，按日期升序锁定全部 `hotel_room_inventory` 行：`SELECT ... FOR UPDATE`；确认每晚 `available_rooms >= room_count` 后同时减少 `available_rooms`、增加 `held_rooms`，创建 15 分钟库存占用。
2. 支付成功后同一事务将 `held_rooms` 减少，形成隐含已售库存 `total_rooms - available_rooms - held_rooms`；取消/超时且未支付时将 `held_rooms` 减少、`available_rooms` 增加；已支付订单在入住日前完成退款后，按原日期范围将 `available_rooms` 增加，但不得超过 `total_rooms - held_rooms`。
3. `source_platform` 的合法值由 `source_platforms` 查找表和外键控制，不在业务表 DDL 或公共契约中硬编码平台枚举；新增平台只需注册平台数据并增加适配器，无需修改 `products`、`marketplace_sync_cursors` 表结构。选择“查找表 + 外键”而非无 CHECK 的裸 `text`，是为了由数据库阻止脏平台值；不采用预列 `'1688'/'taobao'/'pdd'/'jd'` 的 CHECK，是因为后续任意新平台仍会触发 DDL 迁移，违背扩展目标。应用层仅允许 `enabled = true`、适配器已注册且凭据有效的平台发起查询或同步。商品官方数据以 `(source_platform, source_product_id)` 去重；任何允许缓存的 API 兜底结果必须遵守 §6.5 后再 Upsert 商品池。
4. 向量仅在 `content_hash` 变化时重算；翻译失败不得覆盖上一版有效文本。
5. 支付成功的唯一事实来源是验签后的支付宝异步通知或主动查询，不以客户端“支付成功”页面为准。
6. `payment_transactions.business_order_id` 的外键由应用层按 `purpose` 校验，因为其指向两个订单表；集成测试必须覆盖悬空引用拒绝。
7. 所有金额为人民币分 `bigint`，禁止浮点；费率用 `numeric(6,5)`，最终金额按“向下取整到分”并将尾差归主商家。
8. 敏感字段加密在应用层完成；数据库只保存 ciphertext 与不可逆查询哈希。
9. `profile_memory_facts` 与 `conversation_memory_summaries` 只允许在有效画像同意下读取和写入；当前表达覆盖全部历史记忆，撤回同意须同步使检索零命中并失效缓存，再异步清空事实值、删除摘要并写审计。
10. `conversation_memory_summaries.expires_at` 固定等于 `created_at + 180 days`；检索必须附带 `status = 'active' AND expires_at > now()`，到期清理可物理删除或先去标识化后聚合，但不得继续个性化使用。
11. 价格带排序只能在确定性工具或数据库返回的候选集合内执行，排序前后候选 ID 集合必须一致；LLM 不得提供价格字段、排序分值或业务事实。
12. 对话追加约束只能读取最近一次有效 `choices` 响应持久化在既有 JSON 字段中的候选快照；`rerank` 前后候选 ID 多重集合必须一致，`filter/exclude_shown` 的结果 ID 必须是原集合子集，任何新增 ID、跨业务域 ID 或客户端/模型注入 ID 都必须拒绝。该规则不新增数据库字段或 migration。

### 6.4 迁移与种子策略

- migration 文件格式：`packages/db/migrations/YYYYMMDDHHMM_<name>.sql`，每个文件可重复检测但不重复执行。
- 首次种子仅含角色、商品一级分类、`source_platforms` 平台注册数据、演示商家与测试账号；生产种子不得含真实手机号或密钥。1688、淘宝初始启用；拼多多、京东仅预留 `enabled = false` 记录，不得据此视为已实现或已接通。
- 破坏性字段删除须经过：新增兼容字段 → 双写/回填 → 读切换 → 下一版本删除。
- 记忆三阶段分别使用功能开关和可逆 migration：阶段 1 不依赖新表；阶段 2 只启用 `profile_memory_facts` 写入；阶段 3 再启用摘要生成与检索。回滚时先关闭读写与作业，再回滚应用，表结构保留至下一冻结版本清理。

### 6.5 商品池授权与存储规则

1. **授权前硬限制**：在取得对应平台明确覆盖二次存储、商品字段使用及图片引用范围的书面授权前，只允许实时调用该平台官方 API，并仅缓存完成当前检索、报价确认和短时故障降级所必需的最少商品字段；不得执行全量同步或全量落库，不得以离线批量任务持续扩充商品池，不得缓存、下载、转存或生成商品图片副本。
2. **图片边界**：授权前仅可在平台协议允许的范围内透传官方图片 URL；`image_url` 不代表图片存储授权，服务端、本地磁盘、数据库、大对象存储和 CDN 均不得保存图片文件、二进制或派生缩略图。
3. **授权后放行**：只有取得书面授权并由所有者/合规评审确认授权主体、平台、字段、用途、地域、期限与图片规则后，方可对相应平台启用全量同步和全量商品池；授权只对被明确覆盖的平台生效，不得从 1688 推定淘宝或从任一平台推定其他平台。
4. **实施门禁**：`mode = 'full'` 在授权放行前必须被服务端明确拒绝且不得入队；最小缓存的字段白名单、保留期限和清理任务必须按平台协议配置并可审计。该规则同时属于 §2.4 安全、隐私与审计约束，违反时按 §8 阻塞上线。

---

## 7. 模块接口契约

当前冻结基线共 81 条 REST 端点；端点计数以 `packages/contracts/src/registry.ts` 及其契约测试为机器可校验的单一事实来源，§7.3–§7.6 接口表、注册表与契约测试必须同步变更并保持一致；本版新增的 3 条记忆端点在实现时必须先登记 registry，再生成 OpenAPI，禁止只实现路由不更新注册表。

### 7.1 通用协议

- Base URL：`/api/v1`；JSON 编码 UTF-8；时间为 ISO 8601 UTC；日期为 `YYYY-MM-DD`。
- 成功包：`{"data": ..., "meta": {"requestId": "uuid"}}`。
- 错误包：`{"error":{"code":"KTT_xxx","message":"localized safe message","details":{},"requestId":"uuid"}}`。
- 列表：`pageSize` 默认 20、最大 100；游标分页返回 `nextCursor`。
- 写接口要求 `Idempotency-Key` 时，键长度 16–128；同键不同请求体返回 `KTT_1004`。
- C 端匿名身份由 Secure Cookie `kt_vid` 维持；小程序由支付宝授权码换取会话；管理端使用 Bearer Access Token。

### 7.2 错误码

| 错误码 | HTTP | 含义 |
|---|---:|---|
| `KTT_1000` | 400 | 参数或 Schema 校验失败 |
| `KTT_1001` | 401 | 未认证或会话过期 |
| `KTT_1002` | 403 | 权限不足或资源不属于当前商家 |
| `KTT_1003` | 404 | 资源不存在 |
| `KTT_1004` | 409 | 幂等键冲突 |
| `KTT_1005` | 409 | 资源版本冲突 |
| `KTT_1100` | 429 | 请求频率超限 |
| `KTT_2001` | 409 | 房态不足 |
| `KTT_2002` | 410 | 房态占用已过期 |
| `KTT_2003` | 409 | 订单状态不允许该操作 |
| `KTT_2101` | 409 | 报价已过期 |
| `KTT_2102` | 422 | 无可用商品候选 |
| `KTT_2201` | 422 | 对话意图置信度不足，已降级 |
| `KTT_2202` | 422 | 缺少必填槽位 |
| `KTT_2301` | 502 | 商品官方 API 暂不可用 |
| `KTT_2302` | 503 | 向量服务不可用，已降级关键词检索 |
| `KTT_2401` | 502 | AI 服务不可用，已降级规则流程 |
| `KTT_2501` | 502 | 支付宝调用失败 |
| `KTT_2502` | 400 | 支付回调验签失败 |
| `KTT_2503` | 409 | 支付金额或商户不匹配 |
| `KTT_2601` | 503 | 语音服务不可用，请改用文字 |
| `KTT_9000` | 500 | 未分类内部错误，不向客户端暴露堆栈 |

### 7.3 C 端与公共接口

| 方法与路径 | 入参 | 返回 `data` | 错误码 | 幂等性 |
|---|---|---|---|---|
| `POST /sessions/anonymous` | `{locale, channel:'h5'}`；可带已有 `kt_vid` | `{visitorId, locale, profileConsentRequired}` 并设置 Cookie | `1000` | 天然幂等；已有有效 Cookie 返回原会话 |
| `POST /sessions/alipay` | `{authCode, locale}` | `{visitorId, accessToken, expiresIn}` | `1000,2501` | 以支付宝 userId Upsert，幂等 |
| `PATCH /me/preferences` | `{locale?, routeText?, vehicleType?, priceBand?, profileConsent:boolean}` | `{visitorId, preferences}` | `1000,1001` | `Idempotency-Key` 必填 |
| `GET /me/memories` | 当前访客认证；Query：`type?='fact'|'summary',status?='active'|'candidate'|'disputed',cursor?,pageSize?` | `{items:MemoryItem[],nextCursor}`；仅返回当前访客且已去除内部提示文本 | `1000,1001` | GET 天然幂等 |
| `PATCH /me/memories/:id` | 当前访客认证；`{value,locale?,expectedUpdatedAt}`，仅允许纠正白名单画像事实；摘要须由系统重建，不接受自由文本覆盖 | `{memory}` | `1000,1001,1003,1005` | `Idempotency-Key` 必填；同键返回同一纠正结果 |
| `DELETE /me/memories/:id` | 当前访客认证；可删除画像事实或长期摘要 | `{id,status:'deleted'}` | `1001,1003` | `Idempotency-Key` 必填；重复删除返回 `deleted` |
| `GET /merchants` | Query：`category,locale,query?,longitude?,latitude?,priceBand?,halal?,parkingTag?,openNow?,cursor?`；非空 `query` 按 §4.4 商户名称三语包含匹配，零命中返回空 `items`，不降级全品类 | `{items:MerchantCard[],nextCursor}` | `1000` | GET 天然幂等 |
| `GET /merchants/:id` | Path `id`，Query `locale` | `{merchant,offerings,hotelRoomTypes?}` | `1003` | GET 天然幂等 |
| `GET /hotels/availability` | `checkIn,checkOut,roomCount,guestCount,parkingTag?,priceMaxFen?,locale` | `{items:HotelChoice[最多20],inventoryAsOf}` | `1000` | GET；响应不锁库存 |
| `POST /conversations` | `{locale,channel}` | `{conversationId,state:'listening'}` | `1000,1001` | `Idempotency-Key` 必填 |
| `POST /conversations/:id/messages` | `{clientMessageId,text?,audioAssetId?,selectedChoiceId?}`，文本/音频二选一 | `{assistantMessage,state,intent,missingSlots,choices[0..3],fallback}`；`intent` 可为 14 个白名单值或 `null` | `1000,1003,2201,2202,2401,2601` | `clientMessageId` 在会话内唯一；重复返回原响应 |
| `GET /conversations/:id` | Path `id` | `{conversation,messages}` | `1001,1002,1003` | GET |
| `POST /voice/transcriptions` | `multipart audio`，≤10MB/≤60s，`locale` | `{audioAssetId,text,confidence}` | `1000,1100,2601` | 文件 SHA256 + locale 去重 24h |
| `POST /voice/syntheses` | `{text,locale,voice?}`，≤500 字符 | `{audioUrl,expiresAt}` 或 `{browserSpeechFallback:true}` | `1000,1100,2601` | 请求哈希缓存 24h |
| `POST /hotel-orders` | `{roomTypeId,checkIn,checkOut,guestCount,roomCount,contactName?,contactPhone?,specialRequests?}` | `{order,holdExpiresAt,paymentRequired:true}` | `1000,1003,2001` | `Idempotency-Key` 必填；同键返回同订单 |
| `POST /hotel-orders/:id/payment-intents` | `{returnPath}` | `{paymentNo,alipayTradeParams,expiresAt}` | `1001,1003,2002,2003,2501` | `Idempotency-Key` 必填；未过期支付单复用 |
| `GET /hotel-orders/:id` | 本人订单 | `{order,payment,splits}` | `1001,1002,1003` | GET |
| `POST /hotel-orders/:id/cancel` | `{reasonCode}` | `{order,refundStatus?}` | `1001,1003,2003,2501` | `Idempotency-Key` 必填；重复取消返回当前状态 |
| `GET /shopping/requests` | `cursor?,pageSize?` | `{items:[{requestId,requestNo,status,summary,budgetMaxFen,conversationId,createdAt}],nextCursor}` | `1001` | GET |
| `POST /shopping/requests` | `{conversationId?,locale,originalText,specifications?,budgetMinFen?,budgetMaxFen?,neededBy?}` | `{requestId,status,missingSlots}` | `1000,1001,2401` | `Idempotency-Key` 必填 |
| `POST /shopping/requests/:id/search` | `{refresh:boolean}` | `{request,quotes[最多5],searchMode:'vector'|'keyword'|'official_api'}` | `1003,2102,2301,2302,2401` | 同请求版本 60s 内复用；`refresh=true` 仅每分钟一次 |
| `POST /shopping/requests/:id/select` | `{quoteId,preferredFulfillerMerchantId?}` | `{shoppingOrder,dispatchTask}` | `1003,2101,2003` | `Idempotency-Key` 必填；一个 request 仅一个 order |
| `POST /shopping-orders/:id/payment-intents` | `{returnPath}`；仅 `paymentMode=alipay_split` | `{paymentNo,alipayTradeParams,expiresAt}` | `1001,1003,2003,2501` | 同住宿支付单规则 |
| `GET /shopping-orders/:id` | 本人订单 | `{order,quote,dispatch,payment?}` | `1001,1002,1003` | GET |
| `POST /shopping-orders/:id/confirm-delivery` | `{confirmation:true}` | `{order}` | `1001,1003,2003` | 状态已 delivered 时重复成功 |
| `POST /leads` | `{merchantId,conversationId?,leadType,sourceChannel,metadata?}` | `{leadId,actionUrl?}` | `1000,1003` | `Idempotency-Key` 或客户端 `eventId` 必填 |
| `POST /events/batch` | `{events:[{eventId,sessionId,eventName,occurredAt,locale?,merchantId?,businessOrderId?,properties?}]}`，最多50条 | `{accepted,duplicates,rejected}` | `1000,1100` | `eventId` 唯一，逐条幂等 |
| `GET /me/orders` | `type=hotel|shopping,cursor?` | `{items,nextCursor}` | `1001` | GET |

地图位置响应契约：对话 choices 与酒店 availability items 均增加 nullable 的 location 对象，字段为 latitude、longitude、addressText。仅当商家记录有一组有效经纬度（经度 -180..180、纬度 -90..90）时填充，否则为 null；对话中的非商家候选填 null。对话 choices 另增加 nullable 的 merchantId：仅 hotel/merchant 商家类候选在有现存商家 ID 时填充，非商家候选（包括 shopping_quote）为 null；酒店 availability items 的 merchantId 沿用既有响应字段。merchantId 仅投影现有候选/商家数据，供 H5 导航点击时调用既有 POST /leads 记录线索，不新增端点或数据库字段。位置与 ID 字段均仅投影既有数据，不调用高德地理编码；OpenAPI 仍由既有 Zod Schema 单一事实源生成。坐标用于高德地图与导航时按 GCJ-02 解释；执行层必须确认现存数据坐标口径，未确认或无效的位置不得绘制 marker 或提供导航。

对话响应语义冻结如下：`intent=null` 仅表示本轮未建立达到执行阈值的白名单意图，允许与 `state='clarifying'`、`choices=[]`、`fallback=false` 同时出现，不再等价于 `human_fallback`。`state='human_fallback'` 只在用户明确要求人工、敏感策略要求人工、同一业务外主题连续第 2 次仍坚持代办，或已实际输出 2 次澄清后仍无法确定时返回。`unsupported_topic` 首次响应必须返回非空 intent、`state='listening'`、`choices=[]` 并给出能力边界引导。`fallback` 继续表示模型/上游不可用或话术校验失败后使用确定性/i18n 兜底，不得作为“用户表达不清楚”或“已转人工”的同义词。refinement 耗尽时返回 `intent='refine_choices'`、`state='listening'`、`choices=[]`、`choiceReason='refinement_exhausted'`；字段外形不新增，`choiceReason` 沿用既有 choices 响应语义扩展枚举。

H5 对有位置的酒店、餐饮与休闲结果显示高德地图 marker，点击 marker 与点击结果卡片相互定位/选中；同一酒店的多个房型只绘制一个商家 marker。无位置的结果仍留在列表中。导航入口使用高德通用 URI https://uri.amap.com/navigation?to={longitude},{latitude},{encodedName}&coordinate=gaode&callnative=1，不强制车辆类型；用户点击时先通过现有 POST /leads 尽力记录 leadType=navigation、sourceChannel=h5，但不得等待该请求完成再打开导航。线索记录失败不得阻断导航。地图 SDK 或 Key 不可用时展示三语可见降级状态，保留结果列表及有效导航入口，不申请用户定位权限。

### 7.4 商家后台接口

| 方法与路径 | 入参 | 返回 `data` | 错误码 | 幂等性 |
|---|---|---|---|---|
| `POST /staff/auth/login` | `{username,password,totpCode?}` | `{accessToken,expiresIn,user}` + Refresh Cookie | `1000,1001,1100` | 非幂等；成功后旧失败计数清零 |
| `POST /staff/auth/refresh` | Refresh Cookie | `{accessToken,expiresIn}` + 旋转 Cookie | `1001` | 单次令牌只能使用一次 |
| `POST /staff/auth/logout` | 无 | `{loggedOut:true}` | `1001` | 重复调用成功 |
| `GET /merchant/profile` | 当前商家 | `{merchant,translations,subscription}` | `1001,1002` | GET |
| `PATCH /merchant/profile` | 允许字段：联系方式、营业时间、标签、三语内容；`version` | `{merchant}` | `1000,1002,1005` | `Idempotency-Key` 必填；乐观锁 |
| `POST /merchant/offerings` | `{type,nameZh,priceFen?,attributes,translations,status,sortOrder?}` | `{offering}` | `1000,1002,1005` | `Idempotency-Key` 必填 |
| `PUT /merchant/offerings/:id` | `{type,nameZh,priceFen?,attributes,translations,status,version?}` | `{offering}` | `1000,1002,1005` | `Idempotency-Key` 必填；无 id 时使用 POST `/merchant/offerings` |
| `PUT /merchant/hotel/inventory` | `{roomTypeId,dates:[{date,totalRooms,availableRooms,priceFen,version?}]}` 最多31天 | `{updated:[...]}` | `1000,1002,1005` | `Idempotency-Key` 必填；逐日版本检查 |
| `GET /merchant/hotel/orders` | `status?,from?,to?,cursor?` | `{items,nextCursor}` | `1001,1002` | GET |
| `POST /merchant/hotel/orders/:id/confirm` | `{accepted:boolean,reason?}` | `{order}` | `1002,1003,2003` | `Idempotency-Key` 必填；重复同决定成功 |
| `POST /merchant/hotel/orders/:id/check-in` | `{checkedInAt}` | `{order}` | `1002,1003,2003` | `Idempotency-Key` 必填 |
| `GET /merchant/dispatch-tasks` | `status?,cursor?` | `{items,nextCursor}` | `1001,1002` | GET |
| `POST /merchant/dispatch-tasks/:id/accept` | `{accepted,reason?}` | `{task,shoppingOrder}` | `1002,1003,2003` | 第一次决定生效；相同重复成功 |
| `PATCH /merchant/shopping-orders/:id/status` | `{status,externalPurchaseNo?,note?,version}` | `{order}` | `1000,1002,1003,1005,2003` | `Idempotency-Key` 必填；状态机校验 |
| `GET /merchant/dashboard` | `from,to` | `{views,leads,effectiveLeads,orders,conversionRate}` | `1001,1002` | GET；数据延迟≤15分钟 |

### 7.5 运营后台接口

`SourcePlatformCode` 是满足 `^[a-z0-9][a-z0-9_-]{1,31}$` 的字符串标识，不是硬编码联合类型；Zod 负责格式校验，Application Service 再按 §6.2 `source_platforms` 校验平台已启用，并确认适配器和该平台独立凭据可用。

| 方法与路径 | 入参 | 返回 `data` | 错误码 | 幂等性 |
|---|---|---|---|---|
| `GET /admin/merchants` | 分类、状态、关键字、游标 | `{items,nextCursor}` | `1001,1002` | GET |
| `POST /admin/merchants` | 商家基础字段、三语内容、初始账号可选 | `{merchant,staffUser?}` | `1000,1002` | `Idempotency-Key` 必填 |
| `PATCH /admin/merchants/:id` | 任意可维护字段 + `version` | `{merchant}` | `1000,1002,1003,1005` | `Idempotency-Key` 必填；审计前后值 |
| `POST /admin/translations` | 权限 `admin.merchant.write`；`{fields:{displayName:string,summary?:string,addressText?:string},targetLocales:('ru-RU'\|'kk-KZ')[],sourceLocale:'zh-CN'}`；目标语种去重且至少一个 | `{translations:{'ru-RU'?:{displayName,summary?,addressText?},'kk-KZ'?:{displayName,summary?,addressText?}}}`；仅供前端回填表单，不直接落库 | `1000,1001,1002,1100,2401`；缺少 Provider Key 或上游不可用均明确返回 `KTT_2401`，不得静默返回原文或空译文 | 业务幂等（无状态、无落库副作用）；无需 `Idempotency-Key`；相同请求可重试但译文不保证逐字一致 |
| `DELETE /admin/merchants/:id` | `{reason}` | `{status:'archived'}` | `1002,1003,2003` | 软删除；重复成功 |
| `GET /admin/orders` | `type,status,merchantId,from,to,cursor` | `{items,nextCursor}` | `1001,1002` | GET |
| `POST /admin/hotel-orders/:id/override` | `{action:'confirm'|'cancel'|'refund',reason}` | `{order}` | `1002,1003,2003,2501` | `Idempotency-Key` 必填；强审计 |
| `GET /admin/dispatch-tasks` | 状态、商家、超时、游标 | `{items,nextCursor}` | `1001,1002` | GET |
| `POST /admin/dispatch-tasks/:id/assign` | `{merchantId,staffUserId?,dueAt}` | `{task}` | `1002,1003,2003` | `Idempotency-Key` 必填；重复相同指派成功 |
| `GET /admin/products` | `source,category,status,query,cursor` | `{items,nextCursor}` | `1001,1002` | GET |
| `PATCH /admin/products/:id` | `{categoryId?,status?,attributesPatch?}` | `{product}` | `1000,1002,1003` | `Idempotency-Key` 必填 |
| `POST /admin/catalog/sync-jobs` | `{source:SourcePlatformCode,scope,mode:'incremental'|'full'}`；`source` 必须对应已启用且适配器/凭据有效的平台；`full` 另受 §6.5 书面授权门禁 | `{jobId,status:'queued'}` | `1000,1002,1004,2301` | `Idempotency-Key` + 活跃任务 dedupe；未通过平台或授权校验不得入队 |
| `POST /admin/catalog/reindex-jobs` | `{locale?,productIds?,changedOnly:true}` | `{jobId}` | `1000,1002,1004` | 相同范围活跃任务去重 |
| `GET /admin/conversations` | `intent,outcome,locale,from,to,cursor` | `{items,nextCursor}` | `1001,1002` | GET；手机号与敏感文本默认脱敏 |
| `GET /admin/conversations/:id` | `id` | `{conversation,messages,intentEvents,linkedOrders}` | `1001,1002,1003` | GET；查看动作写审计 |
| `GET /admin/analytics/overview` | `from,to,locale?,channel?,merchantCategory?` | `{traffic,funnels,intents,orders,revenue,topMerchants}` | `1000,1001,1002` | GET；聚合缓存 5 分钟 |
| `GET /admin/audit-logs` | `actorId?,action?,resourceType?,from,to,cursor` | `{items,nextCursor}` | `1001,1002` | 仅 `super_admin`；GET |

### 7.6 Webhook 与内部接口

| 方法与路径 | 入参 | 返回 | 错误码 | 幂等性 |
|---|---|---|---|---|
| `POST /webhooks/alipay/payment` | 支付宝原始表单/JSON + 签名头 | 支付宝规定的成功字符串 | `2502,2503` | `provider_trade_no + notify_id` 去重；重复通知返回成功 |
| `POST /webhooks/alipay/refund` | 支付宝退款通知 | 成功字符串 | `2502,2503` | 同上 |
| `GET /health/live` | 无 | `{status:'ok'}` | 无 | 不检查外部依赖 |
| `GET /health/ready` | 无 | `{database,migrations,pgvector,worker}` | `503` | 任一关键项失败即非 ready |
| `GET /metrics` | 内网或 Token | Prometheus text format 最小指标集 | `1001,1002` | GET |

### 7.7 领域状态机

**住宿订单**：

```text
pending_inventory -> pending_payment -> paid -> merchant_confirmed -> checked_in -> completed
pending_payment -> expired | cancelled
pending_merchant_confirmation -> merchant_confirmed | cancelled | expired
paid | merchant_confirmed -> refund_pending -> refunded
paid -> cancelled 仅当退款事务已创建

说明（v1.0.30）：到店现付（pay_at_hotel）不创建支付单，建单即进入
pending_merchant_confirmation；商家确认超时或拒单时取消并释放库存，
不得复用 paid 表示「未支付的待确认」。
```

**代搜订单**：

```text
pending_quote -> pending_payment -> paid -> merchant_ordering -> shipped_to_merchant
-> received_by_merchant -> ready_for_pickup -> delivered
pending_quote | pending_payment -> cancelled
paid..ready_for_pickup -> refund_pending -> refunded（需运营审核）
```

### 7.8 外部 Port 契约

```ts
interface LLMPort {
  classifyIntent(input: { locale: Locale; text: string; allowedIntents: Intent[] }): Promise<IntentResult>;
  translateBatch(input: { sourceLocale: Locale; targets: Locale[]; items: Array<{ id: string; text: string }> }): Promise<Array<{ id: string; translations: Record<Locale, string> }>>;
}

interface MarketplacePort {
  search(input: { queryZh: string; categoryCode?: string; pageToken?: string; limit: number }): Promise<{ items: MarketplaceProduct[]; nextPageToken?: string }>;
  fetchChanged(input: { cursor?: string; limit: number }): Promise<{ items: MarketplaceProduct[]; cursor?: string }>;
}

interface MarketplaceAdapterFactory {
  create(source: SourcePlatformCode): MarketplacePort; // 按 source 选择适配器及对应平台独立凭据；配置无效时显式抛出 MARKETPLACE_CONFIG_INVALID
}

interface EmbeddingPort {
  embed(input: { locale: Locale; texts: string[] }): Promise<number[][]>; // 每项必须为 1024 维
  health(): Promise<{ model: 'BAAI/bge-m3'; dimensions: 1024; ready: boolean }>;
}

interface PaymentPort {
  createTrade(input: CreateTradeInput): Promise<{ providerTradeNo: string; clientParams: Record<string, string>; expiresAt: string }>;
  queryTrade(providerTradeNo: string): Promise<TradeStatus>;
  refund(input: RefundInput): Promise<RefundResult>;
  createSplit(input: SplitInput): Promise<SplitResult>;
  verifyNotification(rawBody: Buffer, headers: Record<string, string>): VerifiedPaymentNotification;
}

interface SpeechPort {
  transcribe(input: { locale: Locale; audio: Buffer; mimeType: string }): Promise<{ text: string; confidence: number }>;
  synthesize(input: { locale: Locale; text: string; voice?: string }): Promise<{ audio: Buffer; mimeType: string }>;
}

interface ConversationMemoryPort {
  loadContext(input: { visitorId: string; conversationId: string; intent?: string; locale: Locale; summaryLimit: 2 }): Promise<{ consentActive: boolean; profile: MemoryProfile | null; summaries: MemorySummary[] }>;
  rankCandidates<T extends { id: string }>(input: { candidates: T[]; profile: MemoryProfile | null; currentRequest: CurrentRequest }): Promise<T[]>;
}

interface ProfileMemoryRepository {
  listByVisitor(input: { visitorId: string; statuses: MemoryFactStatus[]; now: string }): Promise<ProfileMemoryFact[]>;
  upsertEvidence(input: ProfileMemoryEvidence): Promise<ProfileMemoryFact>;
  correct(input: { visitorId: string; factId: string; value: unknown; locale?: Locale; expectedUpdatedAt: string }): Promise<ProfileMemoryFact>;
  delete(input: { visitorId: string; factId: string; deletedAt: string }): Promise<void>;
}

interface ConversationMemorySummaryRepository {
  listActive(input: { visitorId: string; intent?: string; locale: Locale; limit: 2; now: string }): Promise<MemorySummary[]>;
  upsertForConversation(input: MemorySummaryDraft & { expiresAt: string }): Promise<MemorySummary>;
  delete(input: { visitorId: string; summaryId: string; deletedAt: string }): Promise<void>;
  deleteExpired(input: { now: string; limit: number }): Promise<number>;
}
```

`ConversationMemoryPort` 只能接收领域工具已返回的候选并返回重排结果；实现必须断言排序前后候选 ID 多重集合一致。Repository 实现必须强制 `visitor_id` 条件和同意门控，任何调用方均不得通过仅传记忆 ID 跨访客读取、纠正或删除。

### 7.9 WebSocket 语音契约

**端点与边界**：

- 端点为 `wss://<host>/api/v1/voice/realtime`；路径沿用 `/api/v1` 版本命名空间，并以 `/voice/realtime` 与既有 HTTP `/voice/transcriptions`、`/voice/syntheses` 分离，因此不改变或占用既有 REST 路由语义。
- H5 握手沿用 Secure Cookie `kt_vid`，支付宝小程序使用 `Authorization: Bearer <accessToken>`；服务端复用 `requireVisitor`，不得通过 Query String 传递令牌。握手失败返回 HTTP `KTT_1001`，升级成功后所有业务错误使用文本事件返回。
- 每个连接只承载一个实时语音会话；客户端结束、断开、超时或上游失败时，网关必须取消 DashScope 会话、释放缓冲区和临时句柄，禁止跨连接复用上游会话。

**帧格式**：

- 客户端音频固定为 16kHz、16bit、PCM little-endian、单声道；二进制帧只承载裸 PCM 数据，不包含 WAV 头、JSON 或 Base64。
- 建议每帧 20–100ms，优先 40ms（1280 bytes）；单帧不得超过 3200 bytes，按发送顺序处理，不允许在 `speech.start` 前或 `speech.end` 后发送音频。
- 文本帧统一为 UTF-8 JSON 控制/结果事件；服务端 TTS 也以二进制帧流式回推，并由 `tts.start`、`tts.end` 文本事件标记边界。

**事件序列**：

| 方向/事件 | 类型 | 字段或载荷 | 允许顺序 | 错误码 |
|---|---|---|---|---|
| 客户端→服务端 `speech.start` | 文本 JSON | `{event,requestId,conversationId?,locale:'auto'\|'zh-CN'\|'ru-RU'\|'kk-KZ',audio:{encoding:'pcm_s16le',sampleRateHz:16000,bitsPerSample:16,channels:1},tts:{enabled:boolean,locale?,voice?}}` | 首条业务帧，仅一次 | `KTT_1000,KTT_1001,KTT_1100,KTT_2601` |
| 服务端→客户端 `speech.ready` | 文本 JSON | `{event,requestId,sessionId,acceptedAudio,provider:'dashscope'\|'stub'}` | `speech.start` 校验并建立上游会话后 | `KTT_2601` |
| 客户端→服务端 `audio` | 二进制 | 裸 PCM 音频；会话由当前连接与 `sessionId` 隐式确定 | `speech.ready` 后可连续发送，直至 `speech.end` | `KTT_1100,KTT_2602,KTT_2603` |
| 服务端→客户端 `asr.partial` | 文本 JSON | `{event,requestId,sessionId,sequence,text,detectedLocales,isFinal:false}` | 音频上传期间零到多次；`sequence` 单调递增 | `KTT_2601` |
| 客户端→服务端 `speech.end` | 文本 JSON | `{event,requestId,sessionId,reason:'user_stop'\|'silence'\|'client_cancel'}` | 音频发送完成后一次；`client_cancel` 不触发 LLM/TTS | `KTT_2603` |
| 服务端→客户端 `asr.final` | 文本 JSON | `{event,requestId,sessionId,sequence,text,detectedLocales,confidence?,isFinal:true}` | 正常结束后一次；自动识别中文/俄语/哈语并允许混说 | `KTT_2201,KTT_2401,KTT_2601` |
| 服务端→客户端 `assistant.text` | 文本 JSON | `{event,requestId,sessionId,conversationId,locale,text,assistantMessage,state,intent,missingSlots,choices[0..3],fallback}` | `asr.final` 后；LLM 通道失败时可返回规则/文本兜底 | `KTT_2201,KTT_2401` |
| 服务端→客户端 `tts.start` | 文本 JSON | `{event,requestId,sessionId,locale,encoding,sampleRateHz,channels}` | `assistant.text` 后且 `tts.enabled=true` | `KTT_2601` |
| 服务端→客户端 `tts.audio` | 二进制 | 当前 `tts.start` 对应的编码音频块 | `tts.start` 与 `tts.end` 之间零到多帧 | `KTT_2601,KTT_2604` |
| 服务端→客户端 `tts.end` | 文本 JSON | `{event,requestId,sessionId,durationMs?}` | TTS 二进制流完成后一次 | `KTT_2601,KTT_2604` |
| 服务端→客户端 `error` | 文本 JSON | `{event:'error',requestId,sessionId?,error:{code,message,details},fatal,retryable}` | 任意阶段；`fatal=true` 后服务端停止接收音频并关闭连接 | 下表及 §7.2 全部适用 |

正常主序列为 `speech.start → speech.ready → audio* → speech.end → asr.final → assistant.text → tts.start → tts.audio* → tts.end`；`asr.partial*` 可穿插在 `audio*` 期间。`asr.final` 文本交由 `packages/domain-conversation` 调用已配置的多语种 LLM 通道（现有 DeepSeek 通道保留，Qwen3 LLM 侧另行确认），回答文本再进入云端三语 TTS。客户端在收到最终结果前不得把部分识别文本作为交易或下单参数静默提交。

结构化结果选择扩展既有 `assistant.text`，而不新增 `assistant.result`：同一次领域编排已经同时产生回答文本与候选结果，将其原子回传可保持事件序列不变、减少客户端等待与状态配对；新增字段不删除或改写原字段，旧客户端继续读取 `text`、`fallback` 即可，保持向后兼容。`assistantMessage`、`state`、`intent`、`missingSlots`、`choices[0..3]` 必须直接复用 §7.3 `POST /conversations/:id/messages` 的同名 Schema 与语义，不得另建 WebSocket 专用意图、候选或状态定义；`text` 是 `assistantMessage` 中用于展示和 TTS 的文本投影，`conversationId` 为本次结果所属会话（未在 `speech.start` 提供时由服务端创建并回传）。

客户端收到带结构化字段的 `assistant.text` 后只渲染该结果，**不得为同一句用户语音再次调用** HTTP `POST /conversations/:id/messages`；仅当连接在结构化结果返回前失败，或兼容旧服务端收到不含这些新增字段的 `assistant.text` 时，才允许按原 HTTP 路径降级。新增字段随原 `assistant.text` 一次返回，不插入新事件，因此既有主序列及 `sequence` 单调递增约束保持不变。

**语音 WebSocket 补充错误码**：

| 错误码 | 握手/等价 HTTP | 含义与处理 |
|---|---:|---|
| `KTT_2602` | 400 | 音频编码、采样率、位深、声道数、帧长度或二进制载荷不符合契约；发送 `error`，连续违规或不可恢复时关闭连接 |
| `KTT_2603` | 409 | WebSocket 事件顺序或会话状态冲突，例如开始前发音频、重复开始、结束后继续发帧 |
| `KTT_2604` | 503 | 上游实时流中断或 TTS 音频回推超时；允许有限次数重试，失败后提示改用文本或仅展示回答文本 |

原始/临时音频与可下载 TTS 音频继续执行 24h 清理，不新增数据表；内存帧仅保留完成当前转发所需的最小窗口。`KTT_2601`、`KTT_2604` 或不支持录音的终端均必须保留文字输入、快捷短语和已生成回答文本，不得因语音失败阻断核心旅程。

---

### 7.10 出行（ride）接口

**数据表（新增 5 张，38 → 43）**

| 表 | 关键字段 |
|---|---|
| `ride_vehicles` | operator_company、plate_no(唯一)、qualification_status(`pending`/`verified`/`revoked`)、contact_phone_ciphertext/hash、supports_kazakh/russian、subscription_status(`trial`/`active`/`inactive`)、status、password_hash |
| `ride_requests` | visitor_id、locale、origin_text、origin_lat/lng(可空，终态置空)、destination_text、passenger_count、luggage_note、contact_phone_ciphertext/hash、status、contacted_by_vehicle_id、expires_at、closed_at |
| `ride_contact_events` | request_id、vehicle_id、action(`viewed`/`called`/`closed`)、at |
| `ride_complaints` | request_id、reporter_type(`visitor`/`vehicle`)、reporter_id、category、detail、status(`open`/`handling`/`resolved`/`rejected`)、handled_by、handled_at、resolution |
| `ride_request_positions` | request_id、vehicle_id、lat、lng、shared_at、expires_at（仅接单后临时共享，最多保留 30 分钟） |

**接口（新增 16 条，65 → 81）**

| 方法与路径 | 角色 | 说明 |
|---|---|---|
| `POST /rides` | 乘客 | 幂等键必填；返回 `rideRequestId`、`expiresAt` |
| `GET /rides/:id` | 乘客本人 | 返回状态、剩余有效期；不含他人信息 |
| `POST /rides/:id/cancel` | 乘客本人 | 立即关闭并清空精确位置 |
| `GET /rides/:id/vehicle-location` | 乘客本人 | 仅当该单被联系且司机已开启共享时返回临时位置 |
| `POST /rides/:id/complaints` | 乘客本人 | 提交投诉工单 |
| `POST /driver/auth/login` | 车辆账号 | 账号 + 密码；仅签发车辆身份，不得升级为员工角色 |
| `GET /driver/rides` | 验证车辆 | 仅 `open` 且未过期；**列表不返回乘客手机号** |
| `POST /driver/rides/:id/contact` | 验证车辆 | 标记已联系并返回乘客号码一次；写 `ride_contact_events` |
| `POST /driver/rides/:id/close` | 验证车辆 | 司机标记送达 |
| `POST /driver/rides/:id/share-location` | 验证车辆 | 开启临时位置共享（TTL 30 分钟） |
| `POST /driver/rides/:id/complaints` | 验证车辆 | 司机提交投诉 |
| `POST /admin/ride-vehicles` | 运营 | 开通车辆账号（账号=车牌号，初始密码由运营设定，资质默认待审核） |
| `GET /admin/ride-vehicles` | 运营 | 车辆列表与资质状态 |
| `PATCH /admin/ride-vehicles/:id` | 运营 | 资质审核 / 停用 / 订阅状态 |
| `GET /admin/ride-complaints` | 运营 | 投诉列表 |
| `PATCH /admin/ride-complaints/:id` | 运营 | 投诉处理与结论 |

**联系锁定与位置回收（v1.0.22 冻结）**：首个成功联系的验证车辆即锁定该单（条件更新，非先读后写）；其他车辆此后不得再取号码或关闭该单。任何终态（closed/cancelled/expired）必须同时删除该单的临时位置记录，不等 30 分钟 TTL。

**状态机**：`open → contacted → closed`；`open → cancelled`；`open|contacted → expired`（作业）。任一终态清空 `origin_lat/lng` 并停止位置共享。

## 8. 风险与边界 Case

| 风险/边界 | 默认决策 | 检测与缓解 | 阻塞条件 |
|---|---|---|---|
| 支付宝分账产品、酒店类目或外籍支付能力审批未通过 | 软件按分账模式实现；H5 只展示/建单，支付入口只在获批小程序开放 | 上线前用正式商户完成 1 元支付、分账、退款全链路 | 未通过时住宿只能人工确认与商家直收，不得宣称在线闭环 |
| 代搜“平台过账”与不持有资金冲突 | 支付交易收款方必须是履约商家，平台作为分账接收方；过渡期 `merchant_direct` 仅记录，不经平台账户 | 对账检查平台账户不存在待结算用户本金 | 任何要求先进入平台自有余额再转商家的方案均禁止 |
| 1688/淘宝二次存储与图片引用授权尚未取得 | 严格执行 §6.5：授权前只允许实时官方查询 + 最小必要缓存，不得全量落库、不得缓存商品图片；取得书面授权后才可按授权范围放开对应平台全量商品池 | 留存官方书面授权/协议证据；按平台配置字段白名单、保留期限、图片策略和 `full` 同步门禁并写审计 | 任一平台未取得书面授权时，该平台全量同步、全量商品池上线和图片缓存均阻塞；不得用申请中、口头确认或另一平台授权替代 |
| 官方 API 配额、字段或签名变化 | 适配器隔离，游标与原始快照留存 | 合同测试 + 每日同步告警 + 人工重放 | 两源均不可用时不做实时兜底，仅返回旧池并标“价格待确认” |
| BGE-M3 模型体积和 Apple Silicon CPU 延迟 | 独立 Docker profile，批量 embedding；查询向量缓存；关键词降级 | 20 条哈语真实查询评估 Recall@5 ≥80%，P95 ≤800ms | 不达标则保留 Schema，默认关键词+DeepSeek 中文归一化检索，列为已知降级 |
| 宿主 Python 3.14 与模型依赖不兼容 | 不使用宿主 Python；容器固定 Python 3.12/CPU 依赖 | 镜像 digest 与模型 SHA256 固定 | 镜像+模型超过 5GB 时必须做清理/量化评审 |
| 哈语/俄语 ASR 口音效果差 | 语音是优先入口但不是唯一入口；快捷短语+文本始终可用 | 真实口音各 20 条，字错误率与任务完成率评估 | 任务意图识别成功率 <85% 时隐藏自动提交，先展示转写供确认 |
| Web Speech 在部分终端调用境外能力 | 生产默认不依赖 Web Speech；只作为显式能力检测后的本地 TTS 辅助 | CSP 与网络日志检查无境外调用 | 无法确认实现来源则关闭该能力 |
| AI 幻觉商家、价格、库存或 refinement 候选 | 候选只能来自工具返回；数字与状态不由 LLM 生成；追加约束只能在最近候选快照内执行 | Prompt schema、工具白名单、响应后置校验；断言重排前后 ID 多重集合一致、筛选结果为原集合子集 | 校验失败使用安全三语引导，不返回自由文本事实或新候选 |
| 低置信度、空意图或槽位缺失 | 首轮及未达上限时输出具体澄清问题、能力范围与快捷方式，不得直接转人工 | `CLASSIFY_CONFIDENCE_THRESHOLD=0.72` 仅作执行阈值；`clarification_count` 上限 2，成功识别或非业务安全响应后清零 | 已实际输出 2 次澄清后仍失败才进入 `human_fallback`，不阻塞整体服务 |
| 社交或业务外请求被误当成人工请求 | 问候/感谢/收尾用 `social`；能力咨询/模糊需求用 `capability_help`；首次业务外用 `unsupported_topic` 引导 | 三语固定样本与负例；`human_help` 只接受明确人工请求 | 同一业务外主题连续第 2 次仍坚持代办或策略敏感时才可转人工 |
| 只有 1–2 个符合条件候选 | 明确告知“当前仅找到 N 个”，不得凑足 3 个虚假候选 | `choice_reason=insufficient_supply` 埋点 | 不阻塞 |
| 房态被线下售出导致支付后无房 | 房态版本锁 + 宾馆确认；支付后无房必须同日退款并推荐替代 | 库存更新时间看板；超过 12h 未更新标“需确认” | 高频发生时暂停该宾馆在线支付 |
| 重复支付回调或客户端重复点击 | 幂等键、订单状态机、provider trade no 唯一约束 | 并发集成测试 | 不阻塞 |
| 支付成功但业务事务失败 | 先记录验签通知与 Outbox，再异步推进；失败进入人工对账 | 每 5 分钟对账任务 | 超过 30 分钟未修复触发运营告警 |
| 退款与分账逆向处理不一致 | 先查询/撤销可逆分账，再退款；全链路写审计 | 每日资金对账：交易金额=商家+平台+履约方 | 对账不平时停止新分账 |
| 商品价格/库存快速变化 | 报价有效期默认 30 分钟，履约商家下单前二次确认 | 过期返回 `KTT_2101` | 不阻塞 |
| 商品质量、物流延迟、退货争议 | 平台展示“商家履约”，保存商品快照和沟通记录；运营介入 | 明确服务条款与争议状态 | 法务未确认服务条款前不得承诺无条件赔付 |
| 匿名 Cookie 被清理导致订单找不到 | 支付宝订单以支付宝身份回绑；H5 提供订单号+脱敏手机号人工找回 | 只允许受控人工合并，写审计 | 不阻塞 |
| 手机号跨用户误合并 | 仅已验证号码可自动合并；匿名锚点冲突进入人工队列 | 合并前显示候选摘要，不自动覆盖画像 | 不阻塞 |
| 商家员工越权查看其他商家 | 每个查询强制 merchant scope，禁止仅前端隐藏 | 权限矩阵集成测试 | 任一越权漏洞阻塞上线 |
| 对话中出现证件、银行卡等敏感文本 | 入库前规则脱敏；不发送非必要字段给模型 | DLP 单测与抽检 | 脱敏失败时拒绝发送外部 AI |
| 单机宕机/断网 | launchd 自启、数据库备份、局域网降级页面 | 每月恢复演练 | 无 7 日可恢复备份则阻塞发布 |
| Cloudflare Tunnel 不可达 | 局域网仍可访问；运营有本地状态页 | 健康检查与重连 | 公网试点期间连续不可用 >30 分钟需人工处置 |
| 高德地图 JS SDK、Key 或坐标不可用 | 仅 H5 使用受限来源的高德 JS API 2.0；导航 URI 与线索记录复用现有服务 | 缺失 Key/SDK 加载失败时保留三语列表与有效导航；位置必须确认是 GCJ-02，未确认不绘制 marker/导航 | 地图可降级但不得阻断搜索；不得加载境外 SDK、暴露服务器 Key、静默转换或错误标注坐标 |
| 电话有效线索需要虚拟号能力 | 首版记录点击线索，`effective` 为空；接入国内虚拟号后以 ≥30 秒判有效 | 看板区分“点击线索”和“有效线索” | 不影响订阅模式，影响按线索计费上线 |
| 需求文档市场规模数据为估算 | 架构容量按 10 万访客设计，不把估算写成系统事实 | 埋点从第 1 天校准 | 不阻塞 |

---

## 9. 分阶段任务清单

执行层每完成一项必须写 `logs/task-<时间戳>.log`，记录命令、结果、偏差与遗留问题。预估轮次指单个执行模型“实现→测试→修正”的回合数。

| # | 阶段/任务 | 涉及文件 | 依赖 | 验收命令 | 预估轮次 |
|---:|---|---|---|---|---:|
| 1 | 初始化 pnpm monorepo、Turborepo、TS/ESLint/Prettier/Vitest 基线 | `package.json`、`pnpm-workspace.yaml`、`turbo.json`、`tsconfig*`、`apps/*`、`packages/*` | 无 | `pnpm install --frozen-lockfile && pnpm lint && pnpm typecheck` | 2 |
| 2 | 建立环境配置校验与 `.env.example` | `packages/config`、`config/.env.example` | 1 | `pnpm --filter @ktt/config test` | 1 |
| 3 | Docker Compose 部署 PostgreSQL 16 + pgvector 与磁盘限制 | `docker-compose.yml`、`infra/docker/postgres` | 1 | `docker compose up -d postgres && docker compose exec -T postgres psql -U kouantong -d kouantong -c 'SELECT extversion FROM pg_extension WHERE extname=''vector'';'` | 2 |
| 4 | 实现 SQL migration、Kysely 连接、种子和回滚保护 | `packages/db` | 2,3 | `pnpm db:reset && pnpm db:migrate && pnpm db:check` | 3 |
| 5 | 建立共享 Zod 契约、错误码、OpenAPI 生成 | `packages/contracts`、`docs/openapi.json` | 1 | `pnpm contracts:check && pnpm openapi:generate && git diff --exit-code docs/openapi.json` | 2 |
| 6 | Fastify API 基座、请求 ID、日志、限流、健康检查 | `apps/api` | 2,4,5 | `pnpm --filter @ktt/api test && curl -fsS http://127.0.0.1:3100/health/ready` | 2 |
| 7 | 身份、匿名会话、员工认证、RBAC、敏感字段加密 | `packages/domain-identity`、`apps/api/src/routes/auth*` | 4,5,6 | `pnpm --filter @ktt/domain-identity test && pnpm test:integration -- identity` | 4 |
| 8 | 商家库、三语内容、Offering、订阅 CRUD | `packages/domain-merchant`、后台商家路由 | 7 | `pnpm test:integration -- merchant` | 3 |
| 9 | 住宿房型、房态批量维护、库存并发占用 | `packages/domain-stay`、商家房态路由 | 8 | `pnpm test:integration -- stay-inventory --runInBand` | 4 |
| 10 | 住宿订单状态机、超时释放与商家确认 | `packages/domain-stay`、`packages/jobs` | 9 | `pnpm test:integration -- hotel-order` | 4 |
| 11 | 支付宝适配器、回调验签、支付/分账/退款与对账 | `packages/domain-payment`、`packages/adapters/src/alipay`、webhook 路由 | 10 | `pnpm test:contract -- alipay && pnpm test:integration -- payment` | 5 |
| 12 | 商品池 Schema 仓储、1688/淘宝官方 API 适配器与同步游标 | `packages/domain-catalog`、`packages/adapters/src/marketplace` | 4,6 | `pnpm test:contract -- marketplace && pnpm test:integration -- catalog-sync` | 4 |
| 13 | DeepSeek 批量翻译、内容哈希和失败保留旧版本 | `packages/adapters/src/deepseek`、Catalog jobs | 12 | `pnpm test:integration -- catalog-translation` | 3 |
| 14 | BGE-M3 CPU 容器、Embedding Port、三语向量索引与关键词降级 | `infra/docker/embedding`、`packages/adapters/src/embedding` | 12,13 | `docker compose --profile embedding up -d embedding && pnpm test:integration -- vector-search` | 4 |
| 15 | 商品检索分层与官方 API 兜底回填 | `packages/domain-catalog` | 12,14 | `pnpm test:integration -- catalog-search` | 4 |
| 16 | 代搜需求、报价选择、派单和履约状态机 | `packages/domain-shopping`、对应 API | 8,11,15 | `pnpm test:integration -- shopping` | 5 |
| 17 | 餐饮休闲结构化检索基线、电话/导航线索、商家看板（名称/关键词增量见 Task 32） | `packages/domain-lead` | 8 | `pnpm test:integration -- leads` | 3 |
| 18 | AI 意图 Schema、槽位规则、澄清、3 选 1、工具白名单与降级 | `packages/domain-conversation`、DeepSeek adapter | 9,15,16,17 | `pnpm test:conversation && pnpm eval:intents` | 5 |
| 19 | 语音上传、ASR/TTS Provider、音频 24h 清理与文本兜底；Gate C 先交付 stub 实现，真实供应商待定 | `packages/domain-communication`、`packages/adapters/src/speech` | 6,18 | `pnpm test:integration -- speech && pnpm eval:speech` | 3 |
| 20 | 三语 H5：对话首页、语音优先、三业务卡片与订单跳转 | `apps/h5`、`packages/ui`、`packages/i18n` | 5,6,18,19 | `pnpm --filter @ktt/h5 build && pnpm test:e2e --project=h5` | 5 |
| 21 | 支付宝小程序：授权、订单确认、支付、订单列表 | `apps/alipay-mini` | 5,7,10,11,16 | `pnpm --filter @ktt/alipay-mini test && pnpm --filter @ktt/alipay-mini build` | 5 |
| 22 | 商家/运营后台：全部 CRUD、房态、订单、派单、商品池、对话日志 | `apps/admin` | 7–18 | `pnpm --filter @ktt/admin build && pnpm test:e2e --project=admin` | 6 |
| 23 | 埋点批量接收、日聚合、漏斗与运营/商家看板 | `packages/domain-analytics`、H5/小程序埋点、后台看板 | 17,18,20,21,22 | `pnpm test:integration -- analytics && pnpm test:e2e --project=analytics` | 4 |
| 24 | 部署、Cloudflare Tunnel（独立子域 `kouantong.pect-dapp.io`）、launchd、自启、备份恢复、全链路验收 | `infra/cloudflared`、`infra/launchd`、`infra/backup`、`scripts/*`、`docs/operations.md` | 1–23 | `pnpm verify && bash scripts/smoke.sh && bash scripts/backup-db.sh --verify-restore` | 5 |
| 25 | 实现 DashScope Qwen3.5-LiveTranslate 实时 ASR 与云端三语 TTS 语音网关：双向 WebSocket、PCM 帧校验、部分/最终转写、TTS 流式回推、会话中止与 24h 清理；保留 stub 开关 | `apps/api/src/routes/speech-gateway*`、`packages/contracts/src/speech*`、`packages/domain-communication`、`packages/adapters/src/speech`、H5/小程序语音客户端 | 6,18,19 | `pnpm test:integration -- speech-realtime` | 4 |
| 26 | 扩展对话 AI 联合结构化输出：复用每轮既有 1 次意图分类调用生成三语澄清/无结果/候选引导/确认话术，校验确定性事实边界并保留 i18n 模板兜底与 `fallback` 语义 | `packages/domain-conversation/src/domain/slots.ts`、`packages/domain-conversation/src/application/conversation-service.ts`、`packages/domain-conversation/src/ports`、`packages/adapters/src/deepseek`、`packages/domain-conversation/tests` | 18 | `pnpm test:conversation && pnpm eval:intents` | 2 |
| 27 | 后台商家编辑页一键翻译：新增 `POST /admin/translations` 契约与权限校验，复用既有 Translation Service、DeepSeek real/stub translator，将中文字段翻译为 `ru-RU`/`kk-KZ` 后回填表单供人工校对，不直接落库；缺 Key/上游失败显式返回 `KTT_2401` | `packages/contracts`、后台翻译路由、`packages/domain-catalog/src/application/translation-service.ts`、`packages/adapters/src/deepseek`、`apps/admin` | 5,7,8,13,22 | `pnpm contracts:check && pnpm test:integration -- admin-translations && pnpm test:e2e --project=admin` | 2 |
| 28 | 记忆阶段 1 / Memory Gate 1：实现有效同意下的 L0/L1 读取、白名单注入、150ms 超时降级与价格带直接排序；排序不得改变真实候选集合 | `packages/domain-conversation`、`packages/domain-identity`、`packages/db`、`packages/contracts`、三语记忆 fixtures | 7,18,26 | `pnpm --filter @ktt/domain-conversation test && pnpm eval:intents --fixture tests/fixtures/intents-zh-ru-kk.json` | 3 |
| 29 | 记忆阶段 2 / Memory Gate 2：迁移 `profile_memory_facts`，实现来源追溯、冲突、纠正、删除、撤回去标识化及 3 条记忆端点与 registry/OpenAPI 同步 | `packages/db/migrations`、`packages/domain-conversation`、`packages/domain-identity`、`packages/contracts/src/registry.ts`、`apps/api`、`docs/openapi.json` | 4,5,7,28 | `pnpm db:reset && pnpm db:migrate && pnpm contracts:check && pnpm test:integration -- profile-memory` | 4 |
| 30 | 记忆阶段 3 / Memory Gate 3：迁移 `conversation_memory_summaries`，实现异步增量摘要、按意图最多 2 条检索、固定 180 天过期清理、指标与独立回滚开关 | `packages/db/migrations`、`packages/domain-conversation`、`packages/jobs`、`packages/domain-analytics`、`packages/adapters/src/deepseek` | 13,23,29 | `pnpm db:reset && pnpm db:migrate && pnpm test:integration -- conversation-memory-summary && pnpm --filter @ktt/jobs test -- memory-retention` | 4 |
| 31 | H5 酒店/餐饮/休闲搜索结果地图与高德导航：扩展 conversation choices 的 location / nullable merchantId 及 hotel availability 的 location 响应字段，生成 OpenAPI；实现高德 SDK 按需加载、marker/列表联动、三语降级、导航 URI 与 best-effort 导航线索；不改 DB、不新增端点 | packages/contracts、apps/api 结果投影、apps/h5、packages/i18n、config/.env.example、docs/openapi.json | 5,8,9,17,20 | pnpm openapi:generate && pnpm contracts:check && pnpm --filter @ktt/contracts test && pnpm test:integration -- leads hotel-order && pnpm --filter @ktt/h5 test && pnpm --filter @ktt/h5 typecheck && pnpm --filter @ktt/h5 build && pnpm test:e2e --project=h5 | 3 |
| 32 | C 端四链路名称/关键词检索：为 `find_hotel`/`find_food`/`find_leisure` 增加可选 `query` 槽位并透传，按活跃商户基础名与三语译文执行字面 `ILIKE` 包含匹配；关键词零命中固定 `no_result`；关键词资格先于距离/价格带/记忆/住宿订阅分；`search_product` 保持必填 `query` 并按授权启用既有官方 API 兜底；不新增端点、DB 字段、migration 或索引 | `packages/domain-conversation/src/domain/slots.ts`、`packages/domain-conversation/src/domain/present.ts`、`packages/domain-conversation/src/ports`、`apps/api/src/bootstrap/conversation.ts`、`packages/domain-merchant/src/application/merchant-query.ts`、`packages/domain-lead/src/application/lead-search-service.ts`、`packages/db/src/repositories/merchant.ts`、`packages/contracts`、`tests/conversation`、`tests/integration`、`tests/e2e/h5.spec.ts` | 5,8,15,17,18,20,31 | `pnpm --filter @ktt/domain-conversation test && pnpm --filter @ktt/domain-merchant test && pnpm --filter @ktt/domain-lead test && pnpm --filter @ktt/domain-catalog test && pnpm --filter @ktt/api test && pnpm contracts:check && pnpm test:integration -- merchant-list leads catalog-search && pnpm test:e2e --project=h5` | 3 |
| 33 | 对话自然交互与追加约束：新增 `social`/`capability_help`/`unsupported_topic`/`refine_choices`，重写低置信度判定顺序与两轮澄清上限，扩展 `social`/`guidance` 三语话术和 1–3 句校验，在最近真实候选快照内确定性重筛/重排；保持每轮 1 次意图分类、3 选 1、事实边界、REST/DB Schema 不变 | `packages/domain-conversation/src/domain/intents.ts`、`packages/domain-conversation/src/domain/phrases.ts`、`packages/domain-conversation/src/domain/present.ts`、`packages/domain-conversation/src/application/conversation-service.ts`、`packages/domain-conversation/src/ports`、`packages/adapters/src/deepseek`、`packages/contracts`、`packages/i18n/src/locales/{zh-CN,ru-RU,kk-KZ}`、`apps/api/src/bootstrap/conversation.ts`、`packages/domain-conversation/tests`、`tests/fixtures/intents-zh-ru-kk.json`、`tests/integration`、`tests/e2e/h5.spec.ts` | 5,18,20,26,28,32 | `pnpm --filter @ktt/domain-conversation test && pnpm --filter @ktt/api test && pnpm contracts:check && pnpm i18n:check && pnpm eval:intents --fixture tests/fixtures/intents-zh-ru-kk.json && pnpm test:e2e --project=h5` | 3 |

| 34 | 区域受控枚举：把 `area` 由自由文本改为 12 个 code 的受控枚举，实现别名字典序最长匹配解析、haversine 半径过滤、未识别一律置 null 且不加区域过滤、no_result 回显规范名；坐标经高德核验、作为代码常量不入库；不新增端点、DB 字段或第二次 LLM 调用 | `packages/domain-conversation/src/domain/areas.ts`、`packages/domain-conversation/src/domain/slots.ts`、`packages/domain-conversation/src/application/conversation-service.ts`、`packages/adapters/src/deepseek/intent-protocol.ts`、`packages/domain-merchant/src/application/merchant-query.ts`、`packages/domain-lead/src/application/lead-search-service.ts`、`apps/api/src/bootstrap/conversation.ts`、`packages/i18n/src/locales/{zh-CN,ru-RU,kk-KZ}`、`packages/domain-conversation/tests`、`tests/integration`、`tests/e2e/h5.spec.ts` | 17,18,32,33 | `pnpm --filter @ktt/domain-conversation test && pnpm --filter @ktt/domain-merchant test && pnpm --filter @ktt/domain-lead test && pnpm contracts:check && pnpm test:integration -- merchant-list leads && pnpm test:e2e --project=h5` | 3 |

| 35 | 语义检索路由：用 BGE-M3 向量把用户短语确定性判定为「店名 / 品类 / 判不出」，店名走既有 ILIKE 硬过滤、品类走 feature_tags 过滤、判不出给 guidance；进程内缓存商户与品类向量（TTL 10 分钟）、embedding 不可用时退化为同义词词典并标记 degraded；阈值 τ_name=0.78 / τ_cat=0.72 以实测标定回写；不新增端点、DB 表/字段或 migration | `packages/domain-conversation/src/domain/semantic-router.ts`、`packages/domain-conversation/src/domain/leisure-kinds.ts`、`packages/domain-conversation/src/application/conversation-service.ts`、`packages/domain-conversation/src/ports`、`packages/adapters/src/embedding`、`apps/api/src/bootstrap/conversation.ts`、`packages/i18n/src/locales/{zh-CN,ru-RU,kk-KZ}`、`packages/domain-conversation/tests`、`tests/integration`、`tests/e2e/h5.spec.ts` | 12,14,17,18,32,33,34 | `pnpm --filter @ktt/domain-conversation test && pnpm --filter @ktt/api test && pnpm contracts:check && pnpm test:integration -- leads merchant-list && pnpm test:e2e --project=h5` | 3 |

| 37 | 槽位语义修正：`query` 改为「命中即硬过滤、零命中回退同品类浏览并显式说明」；新增 `language` 槽位（zh/ru/kk → supports_russian / supports_kazakh）并支持文本确定性抽取；槽位黏性分级——query/kind/cuisine/language 每轮重置，日期/人数/区域/清真/停车/价格带跨轮保留，并支持显式取消 | `packages/domain-conversation/src/domain/slots.ts`、`packages/domain-conversation/src/application/conversation-service.ts`、`packages/domain-lead/src/application/lead-search-service.ts`、`apps/api/src/bootstrap/conversation.ts`、`packages/adapters/src/deepseek/intent-protocol.ts`、`packages/i18n/src/locales/{zh-CN,ru-RU,kk-KZ}`、`packages/domain-conversation/tests`、`tests/integration` | 17,18,32,35,36 | `pnpm --filter @ktt/domain-conversation test && pnpm --filter @ktt/domain-lead test && pnpm --filter @ktt/api test && pnpm contracts:check && pnpm test:integration -- leads && pnpm test:e2e --project=h5` | 3 |

| 38 | 出行模块后端：新增 `packages/domain-ride`、5 张表与迁移、乘客/司机/运营 14 条接口、12 分钟 TTL 过期作业、资质门禁、接单后临时位置共享、联系审计与投诉工单；不派单、不报价、不经手车费 | `packages/domain-ride`、`packages/db/migrations`、`packages/contracts/src/registry.ts`、`apps/api/src/routes/ride*.ts`、`apps/api/src/bootstrap/ride.ts`、`packages/jobs`、`docs/openapi.json`、`tests/integration` | 4,5,15,16,17 | `pnpm db:migrate && pnpm contracts:check && pnpm test:integration -- ride && pnpm --filter @ktt/api test` | 5 |
| 39 | 出行前端与后台：H5 叫车页（三语、授权定位、状态卡片与取消）、司机端 Web（车辆账号登录、单列表、联系、临时共享）、后台车辆资质与投诉工单页 | `apps/h5`、`apps/admin`、`packages/i18n`、`packages/ui` | 20,38 | `pnpm --filter @ktt/h5 build && pnpm --filter @ktt/admin build && pnpm test:e2e --project=h5` | 4 |

### 9.1 依赖关键路径

```text
1 → 2/3 → 4 → 5/6 → 7 → 8 → 9 → 10 → 11 → 21
                         └→ 12 → 13 → 14 → 15 → 16 ─┐
                         └→ 17 ───────────────────────┼→ 18 → 19 → 20
                                                      └→ 22 → 23 → 24
                                            7/18/26 → 28 → 29 → 30
                                      5/8/15/17/18/20/31 → 32 → 33
```

### 9.2 阶段闸门

- **Gate A（任务 1–7）**：基础设施、数据库、契约、认证通过后才可开发业务页面。
- **Gate B（任务 8–17）**：三个业务域和支付/商品适配器集成测试通过。
- **Gate C（任务 18–21）**：对话状态机、语音兜底、H5、小程序完成核心旅程。
- **Gate C 增补（任务 25）**：编号为避免改动既有任务而顺延；与任务 18–21 同闸门验收，实时语音网关集成测试通过后方可关闭 Gate C。
- **Gate D（任务 22–24）**：后台、埋点、部署、备份和正式支付沙箱/小额生产验证通过。
- **Memory Gate 1（任务 28）**：有效同意、当前表达覆盖、150ms 降级、三语命中和价格带直接排序通过；排序前后候选 ID 集合必须一致，失败可独立关闭阶段 1 开关。
- **Memory Gate 2（任务 29）**：事实来源、冲突、幂等、查看/纠正/删除端点、registry 81 条计数与撤回去标识化通过；失败可停写并回退到阶段 1 只读。
- **Memory Gate 3（任务 30）**：摘要安全、最多 2 条注入、固定 180 天保留、到期零命中、指标和清理作业通过；失败可关闭 L2 且不影响 L0/L1 与核心业务。
- **Search Gate（任务 32）**：三语商户名称命中、零命中不扩池、关键词优先级、订阅/距离/价格带/记忆确定性排序、商品必填关键词及授权官方兜底全部通过；失败不得以全品类推荐掩盖点名商户未命中。
- **Conversation Experience Gate（任务 33）**：问候、道谢/收尾、能力咨询、模糊需求、首次业务外与 refinement 三语样本通过；低置信度首轮不得转人工，达到两轮澄清上限才允许转人工；每轮意图分类调用仍为 1 次，候选 ID 集合约束、3 选 1 与业务事实边界全部通过。失败不得上线新的对话默认文案或 refinement 路径。

---

## 10. 验收标准

### 10.1 一键静态与自动化验收

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test -- --coverage
pnpm contracts:check
pnpm openapi:generate
git diff --exit-code docs/openapi.json
pnpm build
```

成功条件：全部退出码为 0；领域层行覆盖率 ≥85%，整体 ≥75%，支付/库存/权限/幂等/状态机分支覆盖率 ≥90%。

### 10.2 数据库与向量验收

```bash
docker compose up -d postgres
pnpm db:reset
pnpm db:migrate
docker compose exec -T postgres psql -U kouantong -d kouantong -v ON_ERROR_STOP=1 -c "SELECT extversion FROM pg_extension WHERE extname='vector';"
docker compose exec -T postgres psql -U kouantong -d kouantong -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_indexes WHERE indexname IN ('idx_product_embedding_zh','idx_product_embedding_ru','idx_product_embedding_kk');"
pnpm db:check
```

成功条件：`vector` 扩展存在；三语言向量索引计数为 3；migration 无漂移；全部约束测试通过。

### 10.3 服务与接口验收

```bash
docker compose --profile embedding up -d
pnpm dev:api > /tmp/kouantong-api.log 2>&1 & echo $! > /tmp/kouantong-api.pid
sleep 5
curl -fsS http://127.0.0.1:3100/health/live
curl -fsS http://127.0.0.1:3100/health/ready
curl -fsS http://127.0.0.1:3100/api/v1/merchants?category=hotel\&locale=ru-RU
pnpm test:contract
pnpm test:integration
```

成功条件：健康检查为 `ok`；公共查询返回统一 envelope；契约与集成测试全绿。

### 10.4 对话与三语验收

```bash
pnpm eval:intents --fixture tests/fixtures/intents-zh-ru-kk.json
pnpm eval:retrieval --fixture tests/fixtures/product-search-zh-ru-kk.json
pnpm eval:speech --fixture tests/fixtures/speech-manifest.json
pnpm test:conversation
pnpm test:conversation -- memory-stage1
pnpm test:integration -- profile-memory conversation-memory-summary
pnpm --filter @ktt/jobs test -- memory-retention
```

成功条件：

- 14 个白名单意图 Top-1 准确率 ≥95%；低置信度样本 100% 进入具体澄清或达到上限后的人工降级，首轮不得直接 `human_fallback`，且不越权调用写工具。
- 每个业务查询在槽位完整时返回不超过 3 个真实候选；供给足够时恰好 3 个。
- 商品检索真实哈语/俄语样本 Recall@5 ≥80%；向量服务关闭后关键词降级仍返回结果并标记 `searchMode=keyword`。
- 语音任务意图成功率 ≥85%；不达标终端必须显示转写确认或文本快捷短语，不可静默提交错误文本。
- 三语言资源键完全一致：`pnpm i18n:check` 退出码 0。
- 有效同意下 L1/L2 才可命中；未同意、撤回、跨访客、过期摘要均为零命中，且当前表达始终覆盖历史记忆。
- 固定候选集命中价格带后排序必须变化，关闭记忆后恢复基础排序；排序前后候选 ID 多重集合一致，价格字段只来自数据库或确定性工具。
- 长期摘要 `expires_at = created_at + 180 days`，按意图最多注入 2 条；摘要不得填充日期、数量、规格、金额、库存、订单状态或包含提示指令。

#### 10.4.1 名称/关键词检索验收（Task 32）

```bash
pnpm --filter @ktt/domain-conversation test
pnpm --filter @ktt/domain-merchant test
pnpm --filter @ktt/domain-lead test
pnpm --filter @ktt/domain-catalog test
pnpm --filter @ktt/api test
pnpm contracts:check
pnpm test:integration -- merchant-list leads catalog-search
pnpm test:e2e --project=h5
```

成功条件：

1. `find_hotel`、`find_food`、`find_leisure` 在中文、俄文、哈文点名测试中，由同一次意图分类调用产出可选 `query`；`search_product` 缺少 `query` 时必须澄清，存在 `query` 时不得新增第二次 LLM 调用。
2. 商户查询仅命中 `status='active'` 且类别正确的记录；`display_name`、`legal_name`、三语 `merchant_translations.display_name` 任一字段均可按大小写不敏感字面包含命中，多字段/多译文命中不得重复返回同一商户；`%`、`_` 按普通字符测试。
3. 非空 `query` 零命中时，对话返回 `choiceReason='no_result'` 且 `choices=[]`，公共 `GET /merchants` 返回空 `items`；两者均不得混入全品类候选。省略 `query` 时原有品类浏览、结构化过滤与分页行为保持兼容。
4. 构造“命中商户低订阅/较远、未命中商户高订阅/较近”的固定数据集，结果中未命中商户不得越级；命中集合内部继续按既有业务分数降序、同分 `id` 升序，分值由代码/数据库产生且测试桩不得接受 LLM 分值。
5. 每条链路最终候选始终 `0..3`；命中供给 ≥3 时恰好 3 个，命中供给为 1–2 时只返回真实数量并标记 `insufficient_supply`，不得以未命中项补足。
6. 商品池有数据时覆盖关键词/向量检索；商品池为空且官方 API 已授权、凭据有效、功能开关开启时覆盖官方兜底；无授权或无凭据时确定性返回 `no_result`/上游不可用语义，不伪造商品。空产品池作为数据/运营告警记录，不要求新增 Schema。
7. Task 32 实施后 `packages/db/migrations` 无新增文件、REST 端点注册表计数不变；OpenAPI 仅体现 `GET /merchants.query?` 的向后兼容参数变化。

#### 10.4.2 自然交互与追加约束验收（Task 33）

```bash
pnpm --filter @ktt/domain-conversation test
pnpm --filter @ktt/api test
pnpm contracts:check
pnpm i18n:check
pnpm eval:intents --fixture tests/fixtures/intents-zh-ru-kk.json
pnpm test:e2e --project=h5
```

成功条件：

1. 中文、俄文、哈文分别覆盖问候、感谢/收尾，均识别为 `social`，返回自然 1–2 句并保持 `state='listening'`；不得返回“不确定”、不得建议转人工、不得调用业务工具。
2. 三语“你能做什么”及无业务对象的“有什么推荐”识别为 `capability_help`；回复使用 `guidance`，包含受支持范围、一个具体追问或建议与既有快捷方式，不得声称天气、政策、医疗等未支持能力。
3. 三语首轮天气或其他明确业务外请求识别为 `unsupported_topic`，返回有温度的能力边界说明且 `state='listening'`；不得自由回答外部事实或直接转人工。同一主题连续第 2 次仍坚持代办时允许 `state='human_fallback'`。
4. 对 `intent=null`、非白名单意图或 `confidence < 0.72` 的首轮样本，响应必须为 `state='clarifying'`、`choices=[]`，包含具体问句与能力范围；实际输出 2 次澄清后下一次仍失败才允许 `human_fallback`。成功识别、候选选择、refinement 或安全非业务响应后 `clarification_count` 清零。
5. `assistantMessage` 全部为 1–3 句且不超过 360 个 Unicode 字符；`social` 无占位符，`guidance` 只允许 `{supportedScopes}`，`choices` 仍只允许 `{count}`。模型话术含数字、货币、电话、具体库存/订单/支付/可订状态或未授权占位符时必须被拒绝并使用同语言模板。
6. 在固定真实候选快照上，三语“便宜点/近一点”只按数据库/工具真实字段稳定重排或收紧，“换一家/再看看”只排除已展示项；`rerank` 前后 ID 多重集合一致，`filter/exclude_shown` 结果 ID 为原集合子集，任何新增、跨域或模型提供的 ID 都被拒绝。
7. refinement 后仍有候选时仅返回 1–3 个真实候选；耗尽时唯一返回 `choices=[]`、`choiceReason='refinement_exhausted'`、`state='listening'` 与放宽条件/新搜索引导，不自动重查、不恢复排除项、不转人工。
8. 通过可计数分类器桩断言每个文本或最终 ASR 轮次恰好 1 次意图分类 LLM 调用；社交、业务外、低置信度、refinement 与话术生成均不得触发第二次调用，显式 `selectedChoiceId` 继续按确定性路径处理。
9. 价格、库存、可订性、订单状态、支付金额、商家联系方式及候选分值全部只来自工具/数据库；三语提示注入、恶意 ID 与伪造事实样本不能突破后置校验。Task 33 完成后 `packages/db/migrations` 无新增文件、REST 端点注册表计数不变。

#### 10.4.3 区域受控枚举验收（Task 34）

```bash
pnpm --filter @ktt/domain-conversation test
pnpm --filter @ktt/domain-merchant test
pnpm --filter @ktt/domain-lead test
pnpm contracts:check
pnpm test:integration -- merchant-list leads
pnpm test:e2e --project=h5
```

成功条件：

1. 「市政府附近」「随便哪里」这类未收录自由文本 → `area=null`，且检索不加任何区域过滤；回复不得声称已按区域筛选。
2. 「兵团分区」「六十二团」「合作中心」「口岸」「可克达拉」「伊车嘎善」「莫乎尔」「综合保税区」分别解析到 `xpcc_division` / `regiment_62` / `horgos_coop` / `horgos_port` / `cocodala` / `yiche_gashan` / `mohuer` / `horgos_bonded`。
3. 同一句包含多个地名时，取最长别名；长度相同取文本中更靠前者；解析结果可重复复现。
4. 半径语义：半径外的同类别商户不得入选，半径内的入选；解析为 null 时不施加半径。
5. `no_result` 的「已理解条件」回显该 code 的规范名（按 locale），不得回显原始自由文本。
6. 不新增 REST 端点（仍 65）、不新增 DB 字段或 migration、每轮仍 1 次 LLM 调用。

#### 10.4.4 语义检索路由验收（Task 35）

```bash
pnpm --filter @ktt/domain-conversation test
pnpm --filter @ktt/api test
pnpm contracts:check
pnpm test:integration -- leads merchant-list
pnpm test:e2e --project=h5
```

成功条件：

1. 「洗脚」「修脚」「足道」「足浴」均判定为品类 `foot_massage` 并返回该品类商户；不得再出现「暂时没有符合这些条件的候选：关键词 洗脚」。
2. 「边防足疗」「圣海足道」这类**真实店名**判定为 `merchant_name`，仍走 ILIKE 硬过滤；不存在的店名必须明确回答「没有叫 X 的商户」。
3. 「帮我找个地方」「随便看看」判定为 `unclear`，返回 guidance 澄清问句，不加任何名称或品类过滤，也不得死胡同式返回「没有候选」。
4. 品类过滤结果必须来自 `feature_tags`，落选商户的 tag 不匹配；1–2 个供给时如实说明「仅找到 N 个」，不补足 3 个。
5. embedding 服务停掉后：同一批输入仍能通过同义词词典得到品类结果，响应标记 `degraded=true`，对话不中断、不报错。
6. 阈值以固定样本集标定并回写 §4.4 本节；同一短语低置信时品类优先于店名。
7. 不新增 REST 端点（仍 65）、不新增 DB 表/字段或 migration、每轮仍 1 次 LLM 调用。

#### 10.4.5 槽位语义验收（Task 37）

```bash
pnpm --filter @ktt/domain-conversation test
pnpm --filter @ktt/domain-lead test
pnpm --filter @ktt/api test
pnpm contracts:check
pnpm test:integration -- leads
pnpm test:e2e --project=h5
```

成功条件：

1. 连续输入「清真的餐厅」→「会俄语的餐厅」：第二句必须按 `language=ru` 过滤并返回结果，且**不得**把「会俄语的餐厅」写入 `query`。
2. 连续第三句「市区内的清真餐厅」：上一轮的 `query`/`language` 必须已重置，结果不得受前轮污染。
3. 任意不存在的店名（如「新仙桃餐厅分店」）：不得返回空死胡同；必须回退同品类浏览并显式说明「没有叫《X》的商户」。
4. `query` 零命中回退时，候选必须仍满足本轮其它结构化条件（清真/区域/价格带/语言）。
5. 「不限清真了」→ `halal` 清除；「不限区域」→ `area` 清除。
6. 跨轮保留项（日期、人数、区域、清真、停车、价格带）行为不变。
7. 不新增 REST 端点（仍 65）、不新增 DB 字段、每轮仍 1 次 LLM 调用。

#### 10.4.6 出行模块验收（Task 38/39）

```bash
pnpm db:migrate
pnpm contracts:check
pnpm test:integration -- ride
pnpm --filter @ktt/api test
pnpm --filter @ktt/h5 build
pnpm test:e2e --project=h5
```

成功条件：

1. 发起叫车后 12 分钟内，验证车辆可在 `GET /driver/rides` 看到该单；第 12 分钟后自动 `expired` 并消失。
2. 未通过资质审核（`pending`/`revoked`）的车辆看不到任何单，调用司机接口返回 403。
3. 单进入 `closed`/`cancelled`/`expired` 后，`ride_requests.origin_lat/lng` 必须为空；分析侧无可还原的精确坐标。
4. `GET /driver/rides` 响应**不含**乘客手机号；仅在 `POST /driver/rides/:id/contact` 响应中出现一次，且写入 `ride_contact_events`。
5. 司机开启临时共享后，仅该单乘客能读到位置；超过 30 分钟或单关闭后读取返回空。
6. 投诉：乘客与司机均可提交，后台可流转状态并留痕处理人。
7. 全流程无派单、无报价、无车费经手；端点总数 104、表 80，与 registry 一致。
8. 三语（zh-CN/ru-RU/kk-KZ）需求单与叫车界面文案齐备。

### 10.5 资金、库存与幂等验收

```bash
pnpm test:integration -- hotel-order-concurrency
pnpm test:integration -- payment-idempotency
pnpm test:contract -- alipay-notification
pnpm test:integration -- split-reconciliation
pnpm test:integration -- refund-reconciliation
```

成功条件：

- 100 个并发请求争抢 1 间房，只允许 1 个订单获得库存，库存与占用均不为负。
- 同一 `Idempotency-Key` 并发 20 次只创建 1 个业务资源；不同请求体复用同键返回 `KTT_1004`。
- 同一支付宝通知重复 20 次只产生一次状态迁移和一次分账任务。
- 每笔成功交易满足：`支付金额 = 主商家金额 + 平台协调/佣金 + 履约方金额`，尾差规则一致。
- 平台数据库中不存在“用户余额”或“平台代管本金”字段/账户模型。

### 10.6 前端与端到端验收

```bash
pnpm test:e2e --project=h5
pnpm test:e2e --project=admin
pnpm --filter @ktt/alipay-mini test
pnpm --filter @ktt/alipay-mini build
pnpm test:a11y
pnpm test:bundle-size
```

成功条件：

1. H5 在 360×800 视口完成匿名进入、切换三语、文字/语音提问、住宿 3 选 1、代搜 3 选 1、餐饮休闲电话/导航。
2. 小程序完成支付宝授权、住宿订单确认、支付参数拉取和支付结果查询；客户端成功页不直接修改服务端订单状态。
3. 商家账号只能看到本商家资料、房态、订单、派单和看板；运营可跨商家；超级管理员可看审计。
4. H5 首屏 gzip 资源目标 ≤350KB（不含按需音频）；后台首屏 gzip ≤700KB；小程序主包满足支付宝平台限制并有构建检查。
5. 核心页面无严重无障碍错误；无三语溢出遮挡。
6. 酒店与餐饮/休闲搜索结果按有效坐标显示高德 marker，marker 与列表联动；缺 Key 或 SDK 加载失败时明确提示并保留列表/导航；无效坐标不显示 marker 或导航，导航点击的线索写入失败不阻断跳转。

### 10.7 安全验收

```bash
pnpm audit --prod --audit-level=high
pnpm test:security
git grep -nE '(sk-[A-Za-z0-9]{20,}|BEGIN (RSA|PRIVATE) KEY|ALIPAY_PRIVATE_KEY=.+)' -- ':!ARCH_SPEC.md' ':!docs/source-*' && exit 1 || true
docker compose config >/dev/null
```

成功条件：无高危生产依赖漏洞；无真实密钥入库；越权、SQL 注入、XSS、CSRF、回调伪造、日志敏感信息测试全绿；记忆 Repository 强制当前 `visitor_id`，撤回后同步停用与缓存失效，异步清空事实值及来源指针、删除或清空摘要正文，审计日志不得记录注入正文。

### 10.8 部署与恢复验收

```bash
bash scripts/verify.sh
bash scripts/smoke.sh --base-url http://127.0.0.1:3100
bash scripts/backup-db.sh
bash scripts/restore-db.sh --latest --target-db kouantong_restore_test
curl -fsS https://<正式域名>/health/ready
launchctl print gui/$(id -u)/com.kouantong.api
launchctl print gui/$(id -u)/com.kouantong.worker
```

成功条件：本机重启后 API/Worker/PostgreSQL/Tunnel 自动恢复；局域网与公网 HTTPS 均可用；备份可恢复并通过 `db:check`；实际磁盘占用 `docker system df` 与项目目录合计 ≤12GB。

### 10.9 人工业务验收清单

- 使用中文、俄语、哈萨克语各完成 1 次住宿查询；缺日期时只问一个最必要问题；结果来自真实商家库。
- 支付 1 笔最小金额正式住宿订单，确认支付宝收款主体是宾馆、平台只收到约定分账；随后完整退款并核对逆向分账。
- 用真实哈语汽车配件描述完成代搜，候选包含商品快照、价格有效期和来源；履约商家可接单、更新外部采购号、标记到货与交付。
- 餐饮与休闲各完成 1 次三语检索、电话线索和导航线索；商家看板 15 分钟内可见。
- 三语分别完成酒店及餐饮/休闲搜索：地图 marker 与结果列表互相选中；点导航打开高德目的地；模拟地图 Key 缺失、SDK 加载失败、无坐标与线索 API 失败，确认列表仍可用且导航不被线索失败阻断。
- 运营可完成商家 CRUD、商品同步、订单筛选、派单、对话脱敏查看和漏斗查看。
- 关闭 DeepSeek、向量服务、语音服务分别演练：规则/表单、关键词、文本快捷短语降级均可继续完成核心服务。
- 三语分别完成一次记忆告知、查看、纠正、单条删除与撤回；撤回后再次查询和新会话均不得命中 L1/L2，订单与支付记录保持完整。
- 使用相同真实候选分别开启/关闭价格带记忆，确认只改变顺序、不减少候选、不改变价格；创建摘要后验证第 180 天仍受到期时间约束且到期后零命中。

### 10.10 最终交付物

1. 三个客户端：H5、支付宝小程序、商家/运营后台。
2. Fastify 模块化单体 API、Worker 与 18 个架构模块的实现。
3. PostgreSQL 16 + pgvector migration、种子、备份与恢复脚本。
4. 1688/淘宝官方 API、DeepSeek、BGE-M3、支付宝、语音 Provider 适配器及 Mock。
5. OpenAPI 3.1 文档、运维文档、支付对账文档、隐私保留策略。
6. 单元、契约、集成、E2E、安全、三语意图/检索/语音评估用例。
7. 每个任务的 `logs/task-<时间戳>.log`。
8. H5 高德地图与导航体验；地图加载失败时的三语列表降级与导航入口。

---

## 变更记录

| 日期 | 版本 | 变更内容 | 评审结论 |
|---|---|---|---|
| 2026-10-08 | 1.0 | 基于司机服务主需求建立完整全栈架构、DDL、接口、任务与验收基线 | 冻结，执行层可开始 Task 1 |
| 2026-10-08 | 1.0.1 | 回填 Gate A 发现的 PG16 生成列 IMMUTABLE 偏差（新增 ktt_array_to_string_immutable 包装函数）；登记语音 stub 与独立子域两项决策 | 已评审，执行层可继续 Gate B |
| 2026-10-08 | 1.0.2 | 回填 §3 依赖登记：@fastify/multipart 9.4.0（MIT，Fastify 官方插件，落地 §7.3 multipart 语音上传契约） | 已评审，依赖预算内 |
| 2026-10-08 | 1.0.3 | 语音供应商定案：DashScope Qwen3.5-LiveTranslate 实时 ASR（WebSocket 流式）+ 云端三语 TTS；新增语音网关模块与 WS 契约；新增对应任务 | 已评审，可实施 |
| 2026-10-08 | 1.0.4 | 回填 Task 25 引入的实时语音依赖（ws / @fastify/websocket / @types/ws）；扩展 §7.9 使语音链路自带结构化结果，消除重复 LLM 调用 | 已评审，可实施 |
| 2026-10-08 | 1.0.5 | 扩展 AI 编排职责：允许 LLM 生成面向用户的自然语言话术（澄清/无结果/确认），同时保留业务事实确定性边界与模板兜底 | 已评审，可实施 |
| 2026-10-09 | 1.0.6 | 契约收口：补齐 §7 遗漏的 2 条端点（与注册表 registry 对齐，59 → 61）；记录端点计数的单一事实来源 | 已评审，可实施 |
| 2026-10-12 | 1.0.7 | 取消 super_admin 强制 TOTP，改为可选二次验证（仅已绑定密钥时校验）；DDL 与接口契约不变 | 所有者决策，已评审 |
| 2026-10-12 | 1.0.8 | 新增后台一键翻译契约 `POST /admin/translations`，复用既有翻译服务与 DeepSeek 适配器，仅回填 `ru-RU`/`kk-KZ` 表单且不落库；端点总数 61 → 62；新增任务 27 | 所有者决策，已评审 |
| 2026-10-13 | 1.0.9 | 冻结 L0/L1/L2 记忆策略：价格带直接排序、长期摘要保留 180 天、中国境内收集且不设 KZ 本地化前置条件；新增 2 张记忆表、3 条用户记忆端点（62 → 65）及任务 28–30 / Memory Gate 1–3 | 所有者已批准 |
| 2026-10-13 | 1.0.10 | 修订任务 28 验收命令措辞：原命令混用了根级 test:conversation（不含 memory-stage1 用例）且错误指向记忆排序 fixture，导致无法执行；改为按包执行 domain-conversation 用例 + 指向 intents 三语 fixture | 架构修正，执行层已复验 |
| 2026-10-13 | 1.0.11 | 修订任务 30 验收命令措辞：原命令引用了不存在的根脚本 pnpm test:jobs，改为按包执行 pnpm --filter @ktt/jobs test；全表脚本引用已系统性复核，此为唯一无效引用 | 架构修正，执行层已复验 |
| 2026-10-14 | 1.0.12 | 商品池凭据拆分为 1688/淘宝独立配置；新增 `source_platforms` 查找表与非硬编码平台契约，为拼多多/京东预留禁用扩展位；固化授权前“实时官方查询 + 最小必要缓存”、禁止全量落库与图片缓存的规则 | 所有者 2026-10-14 决策，已冻结 |
| 2026-10-15 | 1.0.13 | 所有者批准高德地图 JS API 2.0 用于 H5 酒店/餐饮/休闲搜索结果；公开 nullable location 响应字段，规定 GCJ-02、导航线索与 SDK 失败降级；不新增模块、端点、NPM 包或数据库 Schema | 所有者批准，架构已复审，可实施 |
| 2026-10-15 | 1.0.14 | 经所有者批准，对 conversation choices 增加 nullable merchantId 投影，供现有导航线索 POST /leads 使用；非商家候选为 null，不新增端点或数据库 Schema | 所有者批准，架构已复审，可实施 |
| 2026-10-15 | 1.0.15 | 统一住宿、餐饮、休闲与商品代搜 C 端名称/关键词检索契约：前三者新增可选 `query`，商品保持必填 `query`；冻结三语商户名 `ILIKE` 包含匹配、零命中 `no_result`、关键词资格优先与确定性排序，复用既有官方商品兜底；新增 Task 32，不新增端点、DB 字段、migration 或索引 | 所有者批准，架构已复审，可实施 |
| 2026-10-17 | 1.0.16 | 重构对话自然交互契约：新增最小 `social`/`capability_help`/`unsupported_topic`/`refine_choices` 意图，低置信度首轮改为有帮助的澄清，允许 1–3 句话术，并冻结最近真实候选集内的确定性 refinement；新增 Task 33，不新增端点、DB 字段或第二次 LLM 调用 | 所有者批准，架构已复审，可实施 |
| 2026-10-17 | 1.0.17 | 把 `area` 改为受控枚举：冻结霍尔果斯及兵团 12 个片区 code（高德核验坐标 + 半径），冻结最长别名解析与 haversine 半径过滤语义，未识别一律置 null 且不加过滤，no_result 回显规范名；新增 Task 34，不新增端点、DB 字段或第二次 LLM 调用 | 所有者批准，架构已复审，可实施 |
| 2026-10-17 | 1.0.18 | 引入语义检索路由：以 BGE-M3 向量确定性判定「店名 / 品类 / 判不出」，修订 v1.0.15「非空 query 一律硬资格」；品类走 feature_tags、店名仍硬过滤、判不出给 guidance；embedding 不可用退化为同义词词典并标记 degraded；商户与品类向量进程内缓存（TTL 10 分钟），不新增端点、DB 表/字段或 migration；新增 Task 35 | 所有者批准，架构已复审，可实施 |
| 2026-10-17 | 1.0.19 | 修正检索槽位语义：`query` 改为命中即硬过滤、零命中回退同品类浏览并显式说明；新增 `language` 槽位（zh/ru/kk → supports_russian / supports_kazakh）并支持文本确定性抽取；槽位黏性分级——query/kind/cuisine/language 每轮重置，日期/人数/区域/清真/停车/价格带跨轮保留，支持显式取消；新增 Task 37，不新增端点、DB 字段或第二次 LLM 调用 | 所有者批准，架构已复审，可实施 |
| 2026-10-17 | 1.0.20 | 新增出行（ride）业务模块：三语叫车需求单、12 分钟 TTL 与位置生命周期、资质车辆门禁、接单后临时位置共享、联系审计与投诉工单；新增 5 张表、16 条接口（65 → 81）、4 个意图，不派单、不报价、不经手车费；新增任务 38/39 | 所有者批准，架构已复审，可实施 |
| 2026-10-17 | 1.0.21 | 出行补充运营开通车辆账号：新增 POST /admin/ride-vehicles（账号=车牌号、初始密码由运营设定、资质默认待审核），端点 80 → 81；司机登录口径明确为车牌号；不新增 DB 字段或迁移 | 所有者批准，架构已复审，可实施 |
| 2026-10-17 | 1.0.22 | 冻结出行单联系方式与位置回收：首个联系即由该车辆锁定（原子条件更新），其余车辆不可再取号或关闭；终态同时删除临时位置记录；投诉接口按契约实现幂等 | 所有者批准，架构已复审，可实施 |
| 2026-10-17 | 1.0.23 | 新增 §6.2.1 机器可读业务表清单（42 张迁移建表 + 程序化 `schema_migrations` = 43），迁移测试改为与该清单逐项比对，取消人工维护的文件名白名单；不新增表、端点或字段 | 所有者批准，架构已复审，可实施 |
| 2026-10-17 | 1.0.24 | 出行阶段一：叫车不再由对话直接建单，两个槽位齐备后转「页内高德地图确认上下车点」；H5 叫车页接入 JS API 2.0 选点（定位 / POI 搜索 / 双点确认），确认后随单发布；目的地坐标字段留待阶段二，不新增表/端点 | 所有者批准，架构已复审，可实施 |
| 2026-10-17 | 1.0.25 | 出行阶段二：新增 `ride_requests.destination_lat/destination_lng`（可空，GCJ-02），随创建请求写入并在司机端列表返回；司机端新增「导航到目的地」按钮（高德 URI）；表数仍 43、端点数不变 | 所有者批准，架构已复审，可实施 |
| 2026-10-18 | 1.0.26 | 运营开通车辆时记录 `ride_vehicles.driver_name`（可空）；后台表单增加驾驶员姓名并补齐字段标签；表数仍 43、端点数不变 | 所有者批准，架构已复审，可实施 |
| 2026-10-18 | 1.0.27 | 乘客一键重新发布：新增 `ride_requests.excluded_vehicle_ids uuid[]`，重新发布时终止旧单并累计排除已联系过的司机；司机列表按排除名单过滤；新增端点 `POST /rides/{id}/repost`（81 → 82）；表数仍 43 | 所有者批准，架构已复审，可实施 |
| 2026-10-18 | 1.0.28 | 司机端「导航去接乘客」使用上车点坐标（原目的地导航保留为次按钮）；乘客端在 contacted 期间每 10 秒读取司机临时位置，地图同时标出上车点与司机；乘客视图与司机列表新增 origin_lat/lng 只读字段；不新增表/端点 | 所有者批准，架构已复审，可实施 |
| 2026-11-17 | 1.0.31 | 餐饮/休闲详情页：merchants 增加 `contact_phone_public`（对外营业电话，明文可空；与下单联系人密文 `contact_phone_ciphertext` 区分）。新增迁移 202611172000，不改表数量 | 所有者批准（方案 Q1 选“展示”），架构待 Codex 复核 |
| 2026-12-10 | 1.0.32 | 京东联盟返点对账：新增业务表 `jd_union_order_rows`（订单行明细，唯一键 `(order_id, sku_id)`，金额以「分」存储），配套后台同步/查询端点与「京东返点对账」页；官方单次查询窗口 ≤1 小时，定时任务每日 04:00 按小时切窗补拉当天数据 | 所有者批准（A 方案 + 每日 04:00 补拉），架构已复审 |
| 2026-12-10 | 1.0.33 | 代购订单取消：新增 `POST /shopping-orders/{id}/cancel`（仅 `pending_payment`/`pending_quote` 可取消，已支付走退款流程，重复取消幂等）；取消时同步取消派单与需求并写审计；下单契约增加可选 `quantity`（1–99），金额按商品价×数量计算；端点总数 103 → 104 | 所有者批准（未付款可取消 + 数量下单），架构已复审 |
| 2026-11-17 | 1.0.30 | 住宿 V2 P0-08：hotel_order_status 增加 pending_merchant_confirmation（到店现付：未支付、待商家确认）；§7.7 状态机补充该分支。新增迁移 202611171400（枚举值）与 202611171410（确认超时索引），不改既有表列语义 | 所有者批准（方案 Q1 默认），架构复审通过 |
| 2026-10-31 | 1.0.29 | 登记漂移修正：商家库 v2 与推广模块的 14 张表（merchant_categories / merchant_brands / merchant_business_hours / merchant_special_hours / merchant_deals / merchant_media / merchant_highlights / merchant_reviews / merchant_rating_stats / merchant_licenses / merchant_facilities / merchant_facility_links / promotion_campaigns / promotion_translations）此前只存在于迁移、未登记进 §6.2.1 清单，导致迁移一致性测试失败；本次仅补登记与计数（42→56 建表、43→57 含 schema_migrations），不新增表、端点或字段 | 所有者要求修复测试漂移，架构无实质变更 |
