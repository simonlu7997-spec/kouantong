# 口岸通 · AI-Native Need 编排设计（v0.2 评审稿）

| 项 | 内容 |
|---|---|
| 版本 | **v0.2**（依据实施任务书 v1.0 修订；v0.1 的「统一 Executor」方案已废弃） |
| 日期 | 2026-11-06 |
| 状态 | 旧分期 Phase 0–3 已上线（2026-11-06，线上 `20261106-1600-8bfa2b2`）；三语真实评估集未完成；主动推荐仍冻结；本文件为 Need/handoff 基线，智能层增量见 `docs/XIAOER_INTELLIGENCE_V1.md` |
| 代码基线 | kouantong@main（H5 + 运营后台 + Fastify API） |
| 冻结基线 | `ARCH_SPEC.md` 优先；本文不得放宽合规、支付、库存、位置隐私规则 |

---

## 0. 结论（v0.2 修正）

> **Need 是「意图快照」，不是业务聚合根。**
> 对话只生成/确认 Need 并做安全 handoff；搜索、建单、hold、支付、广播、取消、跟踪全部由现有领域命令完成。

```text
用户表达 → 意图与槽位 → Need 草稿 → 澄清/歧义确认 → Need 确认
        → handoff（仅非敏感预填） → 业务页面显式操作 → 领域服务成为唯一权威
```

**v0.1 被否掉的部分**：曾提出统一 `Executor.preview/commit/status/cancel`。四域动作不是同一概念，该方案已删除（见 §6.2）。

---

## 1. 产品与硬约束

- 面向中哈边境口岸（霍尔果斯）的生活服务 App：H5 + 运营后台，三语（中/俄/哈），语音优先。
- **合规红线**：平台不派单、不报价、不经手车费；叫车只做信息撮合。
- **隐私**：手机号只在司机首次联系时一次性披露；终态立即清除精确坐标。
- **供给**：代搜候选 ≤3；商家库为本地 POI。
- **基础设施**：弱网、低端机、小团队；不新增独立搜索服务或常驻进程。

---

## 2. 现状（代码事实）

| 维度 | 餐饮休闲 | 代搜 | 小二哥（对话/语音） |
|---|---|---|---|
| 入口 | 页面输入框 | 页面输入框 | 对话 / 按住说话 |
| 调用 | `GET /merchants?category=&query=` | `POST /shopping/requests` → `/search` → `/select` | `POST /conversations/:id/messages` |
| 返回 | 商家列表（距离/人均/电话/导航） | 商品候选 ≤3（报价 + 履约） | 意图 + 槽位 + choices |
| 交易 | 到店现付，**无订单** | **订单 + 支付 + 履约** | 只识别，不成交 |

### 2.1 已修复的误导（2026-11-06）
前端曾在 `search_product` 无候选时展示「已受理/查看状态」，但后端写工具本就要求 `awaiting_choice + selectedChoiceId`。真实问题是**文案在撒谎**。已修：`WRITE_CAPABLE_INTENTS` 移除 `search_product`；无候选改为「去代搜继续」handoff；点候选跳 `/shop?query=`。

---

## 3. 问题诊断

1. **同一个词三种结果**：用户说「火锅」，三个入口给出三种东西。
2. **职责边界未表达**：三个输入框都叫「搜索」。
3. **三套 DTO / 空态 / 埋点**：同需求在不同入口表现不一致。
4. **对话能听懂但办不准**：三语语音下人数/时间/尺码/预算抽取错误率高。

---

## 4. 目标与非目标

### 4.1 目标
- 同一套 Need 契约表达「用户要什么」。
- 确定性的 handoff 规则决定「由哪个页面继续」。
- 对话层在**编译期**就没有业务写能力。
- 弱网重试不产生重复资源。

### 4.2 非目标
- 不做全站统一搜索框。
- **不新增**独立检索服务、向量库或常驻进程；**继续复用**现有 BGE-M3（1024 维）、pgvector、关键词检索与已授权官方 API。
- 不把四域抽象成万能执行器；不新增「Need 业务领域包」。
- 本期不做跨域组合需求（「订房 + 叫车」一句话）。

---

## 5. Need v1 契约

代码：`packages/contracts/src/need/index.ts`（Zod 3，已含契约测试）。

### 5.1 信封

```ts
type NeedKind = 'discover' | 'purchase' | 'stay' | 'ride';
type NeedStage = 'draft' | 'confirmed' | 'handed_off';   // 只有这三段
type DetectedLanguage = 'zh' | 'ru' | 'kk' | 'mixed' | 'unknown';

interface NeedEnvelope<K> {
  needId: string;
  kind: K;
  stage: NeedStage;
  source: 'chat' | 'page' | 'proactive';
  localeHint: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  detectedLanguages: DetectedLanguage[];
  timeZone: string;          // 必填：不得按服务器时区解释「今晚」
  version: number;           // 乐观锁，从 1 开始
  createdAt: string;
  confirmedAt?: string;
  handedOffAt?: string;
  rawText?: string;          // 仅短期纠错/审计，禁止进埋点
}
```

### 5.2 通用类型

```ts
interface Money { amountMinor: number; currency: 'CNY' | 'KZT' | 'RUB' }
interface GeoPoint { lat: number; lng: number; crs: 'GCJ-02'; accuracyM?: number }
interface PlaceRef { text: string; poiId?: string; point?: GeoPoint }
```

### 5.3 判别式载荷

| kind | 必填 | 可选 |
|---|---|---|
| discover | — | query、category(restaurant/leisure)、areaCode、distanceM、openNow、desiredAt、partySize |
| purchase | **query** | quantity、budgetMax(Money)、neededBy、specifications |
| stay | **checkIn、checkOut、guests、rooms** | hotelId、budgetMax；校验 checkOut > checkIn |
| ride | **origin.text、destination.text、contactPolicy** | origin.point、destination.point、departAt、passengers、luggageNote |

**ride 规则**：地名必填、坐标可选；**禁止**因缺定位把上车点静默替换为「口岸中心点」；手机号不进 Need、不进 URL；保持 12 分钟 TTL、首个司机联系锁定、终态清除坐标。

### 5.4 ExecutionRef（只做关联，不复制状态）

```ts
type ExecutionRef =
  | { kind: 'purchase'; requestId: string; orderId?: string }
  | { kind: 'stay'; orderId: string; holdExpiresAt?: string }
  | { kind: 'ride'; rideRequestId: string };
```

discover 没有 ExecutionRef。

### 5.5 实现备注（Zod 3 限制）
`stay` 的跨字段校验（退房晚于入住）会产生 `ZodEffects`，无法进入 `z.discriminatedUnion`。
当前实现为「discover/purchase/ride 判别式联合 + stay 外层 union」，**类型层仍是四域判别式联合**（`NeedOf<K>` 用 `Extract`）。

---

## 6. 编排层（替代 v0.1 的 Executor）

### 6.1 只统一三件事

```ts
interface NeedOrchestrator<K extends NeedKind> {
  validate(need: NeedOf<K>): ValidationIssue[];          // 槽位/语义校验
  confirm(need: NeedOf<K>, expectedVersion: number): ConfirmedNeedOf<K>;
  handoff(need: ConfirmedNeedOf<K>): Handoff;            // 纯函数，仅非敏感预填
}
```

### 6.2 明确删除统一 commit

禁止：

```ts
// ❌ 已废弃：四域动作不是同一概念
interface Executor { preview(); commit(); status(); cancel(); }
```

四域真实动作链不同：

| 域 | 动作链 |
|---|---|
| discover | 搜索商家 → 电话/导航（无订单） |
| purchase | 创建代搜请求 → 检索候选 → 选报价 → 支付 → 履约 |
| stay | 查房态 → 建单并 hold → 支付 → 确认/入住 |
| ride | 查附近供给 → 发布需求 → 司机联系 → 关闭/取消/重发 |

业务动作继续走现有领域服务与 API，不再包一层 `commit()`。

---

## 7. 生命周期与状态权威

```text
Need: draft → confirmed → handed_off     （到此为止）
```

handoff 之后：
- purchase → `shopping_request/order` 权威
- stay → `hotel_order` + hold + payment 权威
- ride → `ride_request` 权威
- discover → 无持续资源

**禁止**把 `executing/completed/failed/cancelled/expired` 写成 Need 的持久化状态；首页可做 UI 投影（§13），但投影不得反向驱动领域状态。

---

## 8. 意图判定与确认

### 8.1 置信度分层（阈值需用现有评估集校准，未校准前放功能开关后）
| 置信度 | 行为 |
|---|---|
| ≥ 0.85 | 直接生成该 kind 草稿并回显必要条件 |
| 0.55–0.85 | 最多两个语言自然的候选解释 |
| < 0.55 | 一个针对性澄清问题，**不给四域菜单** |

### 8.2 「帮我订今晚的餐厅」的正确响应
当前不支持订座，**不得**提供「代购餐厅相关商品」分支。正确：
1. 「找一家今晚营业的餐厅」；
2. 「目前不能代订座位，可以帮你找到餐厅并直接电话联系」。

只有用户明确表达**购买商品**才进 purchase。

### 8.3 缺失槽位
- 不臆造人数、日期、尺码、预算、上下车点。
- 可选字段不为「填满对象」而追问。
- 页面表单本身可构成最终确认，不要求对话与页面重复确认同一组字段。
- 只有产生准备型写入或交易/广播前，才要求最终回显并允许修改。

### 8.4 修改与并发
- 同 kind 修改：保留 `needId`，`version + 1`。
- kind 改变：新建 `needId`，旧 Need 停止 handoff。
- 服务端按 `expectedVersion` 校验；冲突返回冲突错误并要求重新确认。
- 禁止 last-write-wins 静默覆盖日期、预算、人数、位置。

---

## 9. Handoff 契约

```ts
type Handoff =
  | { kind: 'discover'; path: '/stay'; query: Record<string, string> }
  | { kind: 'purchase'; path: '/shop'; query: { query: string } }
  | { kind: 'stay';     path: '/stay'; query: Record<string, string> }
  | { kind: 'ride';     path: '/ride'; query: { origin?: string; destination?: string; passengers?: string } };
```

**禁止进 URL**：手机号、经纬度、完整 rawText、联系人姓名、访问 token、敏感画像。
页面收到 handoff **只预填，不自动提交**；写 API 只能由页面显式按钮触发。

---

## 10. 四域接入规则

### 10.1 discover
继续 `GET /merchants`；输入框仍允许关键词；文案说明在当前域内搜索（「餐厅名称、菜系或条件」）；无订单、无取消。

### 10.2 purchase
- 对话只 handoff 到 `/shop?query=`。
- 用户点「搜索/提交需求」后才 `POST /shopping/requests` + `/search`。
- **`POST /shopping/requests` 是准备型业务写入，不得称为只读 preview。**
- 选报价后才 `/select` 建单；检索策略（关键词 + 向量 + 官方 API）不进 Need。

### 10.3 stay
- 可用性查询与建单/hold **必须分开**。
- 只有显式按钮可创建 15 分钟 hold。
- hold 过期用 stay 的 `expired` 语义，不得映射为通用 `failed`。

### 10.4 ride
- 对话只传地名与人数等非敏感预填；地图确认、手机号收集、最终发布在出行页。
- `POST /rides` 保持 12 分钟 TTL；状态机 `open → contacted → closed`（含 cancelled/expired）。
- 不引入订单、价格、派单、平台收款语义。

---

## 11. 幂等与弱网

### 11.1 稳定幂等键（按「逻辑操作」而非「HTTP 尝试」）
```text
首次点击生成 key → 超时/断网继续用同一 key + 同一请求体 → 确定成功后轮换
用户修改请求体并发起新逻辑操作 → 新 key
```
**已知待修**：`ShopPage.tsx` 创建代搜请求与选择报价两处，当前每次点击都 `newClientMessageId()`（Phase 2 修复）。`RidePage.tsx` 已是稳定 key，可作为参考实现。

### 11.2 不确定响应
不显示「失败，请重新下单」，显示「结果确认中」；同 key 重试（最多 2 次，退避 + 抖动）；仍不确定时允许手动「继续确认」，**不得生成新 key**。

### 11.3 按钮与请求体
请求中禁用重复提交；同 key 的请求体必须冻结（不得读取已变化的表单状态）；服务端保持「同 key 不同 body → 冲突错误」。

---

## 12. 持久化与隐私

- **第一版不新增 `need_drafts` 表**：草稿复用 `conversation_messages.structured_content` / `conversations.slot_values`；页面表单由页面状态管理；必要时客户端本地草稿 30 分钟 TTL。
- 不把候选/报价存进 Need。
- `rawText` 默认最多保留 30 分钟；超出需脱敏并记录依据。
- 精确位置只在业务需要且用户授权期间存在；handoff 后不留副本。
- 埋点禁止发送 rawText、手机号、姓名、精确坐标、完整地址。

---

## 13. UI 投影（不是状态机）

```ts
type UiTaskPhase =
  | 'draft' | 'needs_confirmation' | 'in_progress'
  | 'needs_user_action' | 'completed' | 'failed' | 'cancelled' | 'expired';
```

映射必须是纯函数，按域分别测试；**`expired` 是一等状态，不得归入 `failed`**。
错误文案按域定制：
- stay expired：房态保留已超时；
- purchase quote expired：候选已失效，需重新搜索；
- ride expired：12 分钟暂无司机联系，可重新发布；
- 支付不确定：结果确认中，不得承诺「未扣款」。

---

## 14. 可观测性

事件：`need_created / need_kind_corrected / need_slot_corrected / need_confirmed / need_handed_off / handoff_opened / business_action_started / business_action_uncertain / business_action_resolved / need_expired / preview_empty`

公共字段：`needId, kind, source, localeHint, detectedLanguages, hasAuthorizedLocation, version, latencyMs, outcome`

**不得**把「用户最终进入哪个页面」当作 kind 正确率的唯一真值；至少同时统计 kind 修改、槽位修改、handoff 后首个业务动作完成、返回改选、网络不确定、混淆矩阵。

LLM/ASR 指标：`stage, provider, model, latencyMs, inputTokens, outputTokens, estimatedCostMinor, currency, pricingVersion, ok, failureClass`（估算成本必须带 `pricingVersion`）。

---

## 15. 三语与语音验收

现有 20 条 × 3 语仅作冒烟集。第一阶段最低要求：每语 50 条；≥20% 噪声；≥15% 混语；四域覆盖；覆盖数字/日期/相对时间/尺码/人数/预算/地名；原始音频与人工转写分别评估。

| 层 | 指标 |
|---|---|
| ASR | WER/CER、数字与专名准确率 |
| 意图 | kind accuracy、混淆矩阵、低置信度召回 |
| 槽位 | 每槽位 P/R/F1、整句 exact match |
| 交互 | 平均确认轮次、用户纠正率 |
| 端到端 | 正确 handoff 率、首个业务动作完成率 |

性能预算：ASR P95 ≤1.5s；意图+槽位 P95 ≤1.2s；停止说话到首个可操作卡片 P95 ≤3s；必须单列弱网样本。

---

## 16. 分期

| 阶段 | 内容 | 验收 |
|---|---|---|
| **P0（已完成）** | 文档 v0.2、Need Zod 契约、契约测试 | `pnpm --filter @ktt/contracts test`（45 passed） |
| P1 | 对话生成 Need + 安全 handoff；封死对话层写能力（编译期） | 对话全链路 `shopping_requests`/`ride_requests` 增量为 0 |
| P2 | 页面接管 handoff + 弱网幂等（ShopPage 稳定 key） | 同 key 20 次仅创建 1 个资源；超时不诱导二次下单 |
| P3 | UI 投影、埋点、三语评估集 | 分流正确率、纠正率、延迟可测 |
| P4 | 主动推荐（暂缓，需 P0–P3 稳定） | 频控由服务端统一执行；可关闭；与广告可区分 |

---

## 17. 风险与禁止事项

### 17.1 主要风险
1. 三处页面各自演化绕过 Need（需强制 `need_created` 埋点）。
2. `kind` 误判比槽位错误更贵（不确定就分支确认）。
3. 失败态混用导致用户误以为叫车扣款。
4. 三语语音槽位无量化评估集（最大未知）。
5. 把 ride 的「广播」误改成「平台订单」会踩合规红线。

### 17.2 禁止
- 新增万能 Need 表并复制领域状态；新增统一 `commit()` 内部分派。
- 让 LLM 生成价格、库存、距离、报价、订单状态或候选评分。
- 对话自动调用购物/订房/支付/叫车发布接口。
- last-write-wins 覆盖关键槽位；把 URL 当敏感草稿存储。
- 把业务写入失败一律重试（仅稳定幂等键 + 冻结请求体可重试）。
- 把 `POST /shopping/requests` 描述成只读 preview。
- 删除现有 BGE-M3/pgvector 架构来迎合抽象；把 ride 改造成派单/报价/收款订单。

---

## 18. 给评审模型的问题清单

1. `stay` 因 `refine` 无法进入 `discriminatedUnion`，当前用「三域判别式 + 外层 union」。是否应改用手写判别函数换取严格判别，还是接受当前折中？
2. `version` 乐观锁放在 Need 上是否足够？并发下是否需要服务端生成 needId（而非客户端）？
3. handoff 只传地名（不传坐标）是否会让叫车体验变差？页面重新选点的成本可接受吗？
4. purchase 的 `POST /shopping/requests` 是准备型写入——是否需要"草稿请求"概念，还是保持"提交即落库"？
5. `UiTaskPhase` 与四域状态的映射是否需要持久化，还是每次纯函数投影？
6. 三语评估集如何在不收集敏感数据的前提下，取得足够噪声样本？
7. 主动推荐的频控（1/会话、2/天、关闭静默 7 天）是否应改为纯价值门槛 + 24h 去重？
8. 本方案最大的结构性风险是什么？只能改一处会改哪里？

---

## 19. 附录

### 19.1 接口映射
| 能力 | 接口 |
|---|---|
| 商家检索 | `GET /merchants?category=&query=&lat=&lng=` |
| 代搜 | `POST /shopping/requests` → `/search` → `/select` |
| 订房 | 房态查询 + `POST /hotel-orders`（`hold_expires_at`） |
| 叫车 | `POST /rides`（12 分钟 TTL）→ 司机端 `/driver/rides/*` |
| 对话 | `POST /conversations`、`/conversations/:id/messages` |

### 19.2 术语
- **Need**：意图与约束快照，不含结果。
- **Handoff**：把非敏感预填条件交给页面，由页面显式执行。
- **准备工作写入**：创建可见的业务记录（如 shopping request），仅页面可触发。
- **UI 投影**：把领域状态映射为展示阶段，不是状态机。

### 19.3 变更记录
| 日期 | 版本 | 变更 |
|---|---|---|
| 2026-11-06 | v0.1 | 初稿（统一 Executor 方案） |
| 2026-11-06 | **v0.2** | 按实施任务书修订：删除 Executor.commit；Need 生命周期收敛为三段；purchase 更正为准备型写入；ride 地名必填/坐标可选且禁止口岸中心点兜底；向量设施改为「复用不新增」；新增 Need Zod 契约与 16 条契约测试 |
| 2026-11-24 | **v0.3** | 商户语义检索落地（Phase 1–4）：query 从「店名」升格为受控语义；新增三域实体路由、结构化 SQL 过滤、MatchEvidence、`MERCHANT_SEMANTIC_SEARCH_MODE` 开关与三语评估集 |

---

## 20. 商户语义检索 v1（2026-11-24）

> 依据：`docs/OPENCLAW_AI_NATIVE_MERCHANT_SEARCH_IMPLEMENTATION_TASK.md`
> 代码：`packages/domain-conversation/src/domain/merchant-search-semantics.ts`

### 20.1 契约

```text
MerchantSearchSemantics
  domain: hotel | restaurant | leisure
  merchantName?          只有明确指名商户时写入
  categoryCodes[]        受控类目/菜系代码（不存自由文本）
  offeringTerms[]        房型/菜品/服务项目原文 + 可选归一代码
  hardFilters            面积/清真/营业中/语言/停车/人数/包间/价格上限
  preferences            价格带/附近（只影响排序，不伪造事实）

HotelSearchSemantics.roomRequirements
  roomTypeName / roomTypeCode / bedType / bedCount / capacityMin / roomCount / checkIn / checkOut
```

**路由顺序（§5.1）**：名称精确 → 名称前缀 → 受控品类/菜系 → 房型/菜品/项目 → BGE-M3 归一 → unclear。
**名称优先**：实体短语含额外修饰词时保留 `merchantName`（「边境足疗」不被泛化成所有足疗店）。
**硬条件与偏好分离**：硬条件决定候选资格，偏好只影响排序。

### 20.2 开关与回滚

```text
MERCHANT_SEMANTIC_SEARCH_MODE = off | shadow | on   默认 off
  off     旧链路（query 仍按店名 ILIKE）
  shadow  解析并记录差异，不影响用户结果（Phase 4 待接入指标落库）
  on      结构化语义生效
```

回滚：关闭开关即回到旧行为；`hotel_room_types.bed_count` 为 nullable expand-only 列，回滚应用时保留；
新增查询全部只读，不改业务状态。

### 20.3 数据与检索

```text
hotel_room_types.bed_count   smallint NULL CHECK 1..8   （迁移 202611241700）
merchant_offerings           项目反查：EXISTS + 三语译名，只认 active
merchant_detail_profiles.large_table_capacity   partySize 硬条件来源
merchants.feature_tags       featureTagsAny（休闲品类 / 无类目树菜系 / private_room）
```

本地已灌入：`packages/db/scripts/seed-merchant-search-20261124.mjs`
（bed_count 回填 52 条；三语菜单/服务项目 42 条；halal / 大桌容量 / 包间**未写入**，无来源不伪造）。

### 20.4 指标

```text
search_entity_routed{domain, entityType, normalizedCode, routeSource, confidence, degraded}
merchant_search_completed{domain, candidateCount, matchedBy, hardFilterCount, latencyMs}
merchant_search_empty{domain, reason}
merchant_search_corrected{domain, fromEntityType, toEntityType}
```

禁止记录原始对话、完整商户名、手机号、地址、坐标。

**shadow 差异记录（已接）**：`MERCHANT_SEMANTIC_SEARCH_MODE=shadow` 时，编排层执行新解析但不改变结果，
经 `onShadowMerchantSearch` 输出脱敏记录：

```text
日志事件   merchantSearchShadow
埋点事件   merchant_search_shadow（analytics_events.properties）
字段       intent / locale / domain / legacy{treatedAsMerchantName, queryLength}
           semantic{entityTypes, categoryCodes[], offeringTermCount,
                    hardFilterKeys[], consumedQuery, degraded}
           diffKind = unchanged_name | name_to_category | name_to_offering
                    | name_to_attribute | mixed | new_no_match
```

只含受控枚举、受控代码、布尔与计数；不含原话、商户名、价格、地址、坐标。

**聚合端点（已接）**：

```text
GET /admin/analytics/merchant-search-shadow?from=YYYY-MM-DD&to=YYYY-MM-DD
权限  admin.analytics.read
返回  total / byDiffKind[] / byDomain[] / byLocale[]
      legacyNameRate        旧链路把 query 当店名的比例
      correctedRate         新链路改变实体类型的比例（误路由修正量）
      unchangedRate         新旧一致的比例
      degradedRate          解析降级比例
      hardFilterRetainedRate 带硬条件的样本比例
```

灰度判断口径：`correctedRate` 越高说明改造收益越大；`degradedRate` 或 `new_no_match` 异常升高说明解析退化，应先回滚开关而不是继续放量。

### 20.5 评估

```bash
pnpm eval:merchant:semantics   # scripts/eval-merchant-semantics.mts
```

固定集：`tests/fixtures/merchant-semantic-search-zh-ru-kk.json`（29 例，zh/ru/kk + 混语）。
2026-11-24 基线：**29/29 = 100%**（zh 20/20、ru 6/6、kk 3/3）。

### 20.6 已知限制

1. `shadow` 已能记录差异，但**尚未按 diffKind 做聚合看板与灰度门禁**；灰度开关仍需人工判断。
2. 酒店房型过滤对每个候选商户逐个查房型（≤20 家），未批量。
3. 清真 / 大桌容量 / 包间缺少可核验来源，命中会如实说明未知。
4. 俄语/哈萨克语依赖词干规则，未接入 BGE-M3 归一；新词形需补词表或语义归一。
5. 休闲类目树含历史脏数据（`services.logistics` / `transport.parking` 归在 leisure），靠 feature_tags 收窄。

### 20.7 自动放量（Phase 4）

```text
开关   MERCHANT_SEMANTIC_SEARCH_ROLLOUT = off | auto   默认 off
档位   5% → 20% → 50% → 100%（千分比 50 / 200 / 500 / 1000）
分桶   conversationId 稳定哈希；同一会话不会在档位间来回切换
评估   job_type = merchant-search-rollout，每 ROLLOUT_INTERVAL_MINUTES 一轮
窗口   最近 ROLLOUT_WINDOW_HOURS 小时的 shadow 指标
状态   MERCHANT_SEARCH_ROLLOUT_STATE_FILE（默认 /tmp/ktt-merchant-search-rollout.json）
```

**升档条件（必须同时满足）**

```text
样本量      total >= MERCHANT_SEARCH_ROLLOUT_MIN_SAMPLE
观察时长    当前档位已停留 >= MIN_OBSERVATION_HOURS
收益门槛    correctedRate >= MIN_CORRECTED_PCT（低于只 hold，不升档）
```

**护栏（立即回滚到 0% 并 latch）**

```text
degradedRate            > MAX_DEGRADED_PCT
newNoMatchRate          > MAX_NEW_NO_MATCH_PCT
hardFilterRetainedRate  < MIN_HARD_FILTER_PCT
```

护栏判断优先于样本不足：少量样本上的降级同样是危险信号。

**latch 语义**：一旦触发护栏，状态文件写入 `latched=true` 且千分比固定 0；
指标恢复也不会自动放量，必须人工删除/修正状态文件后重新开始。这是为了防止抖动式放量。
状态文件损坏时 fail-closed 回 0%，并在 `reason` 标记 `state_unreadable`。

**立即回滚**：把 `MERCHANT_SEMANTIC_SEARCH_MODE` 置 `off` 即可全量回旧链路，不必动状态文件。

**已知限制**：状态文件是单实例方案；多实例部署需换成共享存储（DB / Redis），否则各实例档位可能不一致。
