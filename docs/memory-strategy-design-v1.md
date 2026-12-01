# 口岸通记忆策略设计 v1
> 状态：所有者已批准，冻结纳入 `ARCH_SPEC.md` v1.0.9<br>
> 日期：2026-10-13  
> 依据：冻结基线 `ARCH_SPEC.md` v1.0.9<br>
> 范围：已批准的设计基线；实施按阶段 Gate 执行

## 0. 评审摘要
口岸通已有画像采集能力，但对话编排尚未形成对 `user_profiles` 的端到端读取与上下文注入，画像价值没有兑现。本方案采用三层记忆：

| 层级 | 内容 | 载体 | 画像同意 | 作用 |
|---|---|---|---|---|
| L0 会话内短期 | 最近消息、当前意图与槽位 | `conversations`、`conversation_messages` | 否，当前服务必需 | 连续理解、减少重复追问 |
| L1 跨会话画像 | 语言、线路、车型、价格带、稳定偏好 | `visitors`、`user_profiles` | 是 | 默认建议、软排序、自然表达 |
| L2 长期摘要 | 历史需求、既往问题、未解决事项 | 新增摘要表 | 是 | 跨会话衔接 |
三阶段全部实施，并保持阶段独立验收、独立开关和可回滚；第一阶段不自动推断画像或引入向量检索。记忆只能影响澄清、排序和话术；价格、库存、订单状态等业务事实始终来自确定性工具与数据库。
**总取舍**
- 结构化优先、摘要补充，不把完整历史直接塞给模型。
- 先只读既有画像，再增加可追溯写入和长期摘要。
- 不做客户级模型微调，不把个人记忆写入模型权重。
**已决事项（所有者批准）**
1. 价格带直接影响真实候选集合内的确定性排序，不采用“只提示再确认”的保守方案；不得改变候选集合或工具事实。
2. 长期摘要保留期固定为 180 天；未解决问题仍按 30 天停止注入并过期。
3. 数据在中国境内收集，本方案不以哈萨克斯坦数据本地化为前置条件；同意门控、撤回后去标识化与保留期治理保持强制。
4. 阶段 1/2/3 全部实施，仍按阶段独立验收、独立开关并可回滚。

## 1. 目标与范围
### 1.1 目标

| 目标 | 可观察结果 |
|---|---|
| 减少重复询问 | 已知语言、车型、线路、价格带不再每次从零询问 |
| 提高连续性 | 新会话可承接稳定偏好与近期未解决问题 |
| 提高相关性 | 仅在真实候选集合内按已确认偏好确定性重排 |
| 保持可控 | 用户可修改、撤回；运营可审计来源 |
| 控制风险 | LLM 只理解和表达，不生成业务事实 |
### 1.2 范围内
- 三语 `zh-CN`、`ru-RU`、`kk-KZ` 的短期上下文、结构化画像和长期摘要。
- 三条业务线的偏好复用、写入治理、检索注入、缓存、降级和观测。
- 同意门控、撤回、去标识化及后续 `ARCH_SPEC.md` v1.0.9 变更建议。
### 1.3 明确不做
- 不让 LLM 记忆或推测实时价格、库存、房态、订单、支付、退款和报价状态；模型输出也不得直接成为画像事实。
- 不做客户级微调、LoRA、专属模型权重或外部模型“永久记忆”。
- 不建设通用知识库或混入商家商品知识；不新增 Redis、Kafka、向量数据库或其他依赖；不以设备指纹补强身份。
**取舍**
- 个人记忆只解决“更懂客户”，业务事实继续由领域工具解决。
- 先覆盖少量高价值稳定字段，不追求记录用户所有表达。
**待决问题**
- C 端是否需要“系统记住了什么”页面，还是先复用现有偏好设置？
- “既往问题”首期是否仅限服务问题；本方案建议排除健康、宗教等敏感内容。

## 2. 记忆分层

| 层级 | 内容示例 | 生命周期 | 读取范围 | 写入方式 | 用途 |
|---|---|---|---|---|---|
| L0 | 当前意图、日期、预算、最近 6–8 轮 | 活跃会话；日志按基线保留 180 天 | 当前会话 | 每轮确定性更新 | 指代消解、槽位合并、澄清 |
| L1 | 语言、线路、车型、价格带、停车偏好 | 同意有效期内；字段可过期 | 当前访客 | 用户设置、明确表达、确定性事件 | 默认建议、软排序 |
| L2 | “上次找冷链停车宾馆未找到” | 固定最长 180 天 | 当前访客，按意图检索 | 会话结束异步压缩 | 跨会话衔接 |
### 2.1 使用边界
- 当前用户表达始终覆盖 L0，L0 覆盖 L1/L2。
- L1 可作为搜索排序信号；下单日期、数量、规格、金额仍须本轮明确或确认。
- L2 只提供背景和待确认线索，不直接填充交易关键槽位。
- “这次不要按以前的”仅覆盖本轮；“以后都不要”才生成画像修改候选。
- 会话日志保留不等于允许跨会话检索；无有效同意时不得个性化读取。
### 2.2 生命周期建议

| 类型 | 有效期 | 到期行为 |
|---|---:|---|
| `preferred_locale` | 直到用户修改 | 继续作为界面与回复语言 |
| 车型 | 365 天未确认 | 使用前确认 |
| 常跑线路 | 180 天未观察 | 降权，不自动填入 |
| 价格带 | 90 天未确认 | 直接参与真实候选集合内排序，不硬过滤 |
| 一般服务偏好 | 180 天 | 停止注入 |
| 未解决问题摘要 | 30 天 | 自动过期 |
| 已解决会话摘要 | 180 天 | 删除或匿名聚合 |
**取舍**
- 区分“数据保留期”和“个性化有效期”；过期即停止影响对话。
- L2 只保存最小必要摘要、标签和来源指针，不复制完整历史。
**已决事项**
- 长期摘要保留期为 180 天；到期删除或匿名聚合，不能继续用于个性化。
- 价格带在有效期内直接参与候选排序；过期后停止排序影响并择机确认。

**后续校准项**
- 车型、线路有效期是否符合真实换车换线频率，需运营数据校准。
- 是否允许用户把某条偏好设为“长期有效”。

## 3. 存储与 Schema
### 3.1 现有表复用

| 表 | 职责 | 动作 |
|---|---|---|
| `visitors` | 语言、画像同意、撤回时间 | 作为所有跨会话读取门控 |
| `user_profiles` | 当前生效画像快照 | 首阶段直接复用，不改表 |
| `conversations` | 当前意图、状态、槽位 | 作为 L0 权威状态 |
| `conversation_messages` | 最近消息、成本、延迟 | 仅读取已脱敏文本 |
| `intent_events` | 意图、槽位、结果 | 用于摘要触发和标签 |
`user_profiles` 保持每轮快速读取的“当前快照”。第二阶段新增事实表表达来源、冲突和过期；第三阶段再新增摘要表。
### 3.2 `preferences` 建议结构
```json
{
  "schemaVersion": 1,
  "routes": [{
    "label": "霍尔果斯-阿拉木图",
    "origin": "霍尔果斯",
    "destination": "阿拉木图",
    "lastConfirmedAt": "2026-10-13T00:00:00Z"
  }],
  "hotel": { "parkingRequired": true, "lateArrival": true },
  "shopping": { "prefersWholesale": true },
  "dining": { "halalPreferred": true },
  "communication": { "conciseReplies": true }
}
```
- JSON 只容纳白名单、可校验偏好，不存任意模型段落。
- `halalPreferred` 仅作为用户明确声明的服务偏好，不推断宗教身份。
- `route_text` 保留主要展示值，多线路放 `preferences.routes`。
### 3.3 冻结 DDL：画像事实来源
```sql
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
```
理由：现有画像无法表达字段来源、置信度、历史冲突和过期；事实表负责审计与决策，`user_profiles` 继续作为生效快照。
### 3.4 冻结 DDL：长期摘要
```sql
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
```
`summary_structured` 仅允许 `resolvedIssues`、`openIssues`、`stablePreferenceCandidates` 等白名单键，不存价格、库存或订单状态快照。
**取舍**
- 使用两张职责单一的新表，不建万能 `memories` 表。
- 摘要不建向量列；按访客、意图标签和时间检索即可。
**已决事项**
- 第二阶段新增 `profile_memory_facts`，不把来源元数据塞入 `preferences`。
- 摘要随会话 `ON DELETE CASCADE`；正常治理按固定 180 天到期清理，撤回时提前删除或清空为不可用墓碑记录。

## 4. 写入时机与去重

| 信号 | 示例 | 置信度 | 默认动作 |
|---|---|---:|---|
| 偏好接口明确设置 | `priceBand=mid` | 1.00 | 立即生效 |
| 对话明确声明 | “我开冷藏车” | 0.95 | 校验后生效，歧义时确认 |
| 用户纠正 | “不是大货车，是冷藏车” | 1.00 | 新值生效，旧值失效 |
| 完成订单事实 | 多次选择大车停车位 | 0.85 | 写候选，不覆盖显式偏好 |
| 重复行为推断 | 近 5 次选经济型 | 0.70 | 仅候选，确认后生效 |
| 模型单次猜测 | 从闲聊猜车型 | 不采用 | 禁止写入 |
冲突优先级：`本轮纠正 > 偏好接口 > 历史明确声明 > 完成事件 > 行为推断 > 摘要候选`。
- 相同 `fact_key + normalized_hash` 合并，只更新观察时间、证据和最高可信来源。
- 不同值不静默覆盖：高优先级值生效；同级冲突标记 `disputed` 并择机询问。
- 空值、“随便”“都可以”不写稳定偏好；文本无法规范化时不得进入生效快照。
- 每轮最多产生 3 个候选，避免长文本污染画像。
- 摘要在会话结束、超过 20 条消息或出现新问题时异步增量生成；失败不落库。
**取舍**
- 行为只能形成候选，不能悄悄改变稳定画像。
- 显式写入同步，摘要和推断走 PostgreSQL 异步任务，不增加首响应延迟。
**待决问题**
- 明确声明是否一律直接生效；建议只在歧义时确认。
- 订单行为推断需否在同意文案中单列并允许关闭；建议需要。

## 5. 检索与注入
### 5.1 每轮顺序
1. 校验访客与会话归属。
2. 读取首选语言和同意状态；撤回优先于缓存。
3. 读取 L0：当前槽位和最近 6–8 轮已脱敏消息。
4. 同意有效时读取 L1，否则返回空画像。
5. 规则或分类器初判意图，按意图选择最多 2 条 L2 摘要。
6. 组装白名单 `MemoryContext`，执行意图分类和槽位提取。
7. 按“本轮表达 > L0 > L1 建议 > L2 线索”合并；交易关键槽位不得静默填充。
8. 调用确定性工具获取真实候选、价格、库存与状态。
9. L1 仅做确定性软排序，再由模型或模板生成当前语言话术。
10. 写消息与事件；必要时异步提交事实候选或摘要任务。
### 5.2 注入规则与预算
```json
{
  "memoryPolicy": "preferences_are_hints_not_business_facts",
  "locale": "ru-RU",
  "currentSlots": {},
  "profile": {
    "vehicleType": "refrigerated_truck",
    "priceBand": "mid",
    "preferences": ["large_vehicle_parking"]
  },
  "recentSummaries": [{
    "intent": "hotel_search",
    "openIssue": "parking_not_confirmed"
  }]
}
```
- 不传表名、内部 ID、手机号、支付宝标识或完整订单记录。
- 画像可增加候选分数，但不得删除候选；只有本轮条件可硬过滤。

| 区块 | 分类/槽位 | 复杂话术 |
|---|---:|---:|
| 最近消息 | 450 tokens | 600 tokens |
| 当前槽位 | 150 tokens | 150 tokens |
| L1 画像 | 200 tokens | 250 tokens |
| L2 摘要 | 200 tokens | 350 tokens |
| 记忆总上限 | 800 tokens | 1,200 tokens |
裁剪顺序：过期摘要 → 低置信候选 → 无关偏好 → 更早消息。结构化键和值使用语言无关枚举；摘要默认用会话语言，跨语时优先注入结构化内容，必要翻译后缓存。不强制先翻中文再抽取，以减少车型、线路和地名失真。
**取舍**
- L1 体积小，可在分类前注入；L2 先初判意图再检索以节省 token。
- 画像只做软排序和澄清优化，不做交易条件默认。
**待决问题**
- 若保留现有联合分类与话术单次调用，L2 检索只能依赖规则初判或上一轮意图。
- 首阶段 `route_text` 是否只在相关意图后注入；建议是。

## 6. 隐私与合规
### 6.1 同意、撤回与保留
- L0 为完成当前会话所必需；L1/L2 仅在 `profile_consent_at IS NOT NULL AND (consent_revoked_at IS NULL OR profile_consent_at > consent_revoked_at)` 时读写。
- 首次启用跨会话记忆前以三语告知目的、字段、来源、保留期、模型处理和撤回方式。
- 同意须可证明版本、语言、时间和告知文本版本；现有字段不足时后续补同意审计。
- `preferred_locale` 可作界面设置；未同意时不得从行为推断其他画像。
- 摘要最长 180 天，未解决问题 30 天；日志只记命中类别、数量和耗时，不记注入正文。
撤回后先同步停止读写并失效缓存，再异步：
1. 清空 `user_profiles` 的线路、车型、价格带、频次和偏好。
2. 删除或不可逆清空事实值，状态改 `deleted`。
3. 删除长期摘要。
4. 历史对话按 180 天运营保留，但禁止再用于个性化。
5. 订单、支付、审计记录按履约或法定要求独立保留，不再派生个人记忆。
### 6.2 中国境内收集与境外用户告知
本节是架构治理清单，不构成法律意见。所有者已确认记忆数据在中国境内收集、存储和处理，本方案与哈萨克斯坦数据本地化无关，不再把“哈萨克斯坦境内数据库”或“中国主库 + 哈境副本”作为上线前置条件。
- L1/L2 仍必须经过可证明的同意门控，并以中文、俄语、哈语告知目的、字段、来源、180 天摘要保留期、模型处理和撤回方式。
- 撤回后同步停止读取、写入和注入，失效缓存；异步删除摘要并对事实值做删除或不可逆去标识化，保留可审计状态。
- 供应商合同继续约束二次使用、训练、留存、删除、分包商和安全事件通知；无法保证时不得发送个人记忆。
- 提供访问、更正、删除、限制处理和撤回通道，并支持俄语、哈语。
- 若未来改变数据收集地、存储地或处理链路，再单独触发适用法律与跨境评估，不阻塞本轮三阶段实施。
### 6.3 模型边界
- 不按客户微调模型或上传历史全集；合同和配置应禁止供应商训练，无法保证时不得发送个人记忆。
- 摘要是平台数据库中的可删除数据，不是模型内部永久记忆。
**取舍**
- 撤回后先阻断使用再物理清理，优先保障即时权利。
- 业务记录与画像记忆分离，避免撤回影响资金、订单和审计完整性。
**已决事项**
- 哈萨克斯坦数据本地化不适用，不作为阶段 1/2/3 的 Gate。
- 同意门控、撤回后去标识化、180 天摘要保留期与到期治理均为强制要求。

**后续设计项**
- 同意版本应建独立表还是复用强 Schema 审计日志；实施时须选择可证明、可查询的方案。

## 7. 模型与成本

| 任务 | 实现 | 模型级别 | 同步性 |
|---|---|---|---|
| 同意、裁剪、排序 | 规则与数据库 | 无模型 | 同步 |
| 意图、槽位、显式偏好候选 | 现有 DeepSeek 分类器 | 便宜模型 | 同步 |
| 简单三语话术 | 模板或联合输出 | 便宜模型 | 同步 |
| 复杂解释 | 可替换强模型 | 强模型 | 按需同步 |
| 长期摘要 | 便宜模型 + Schema 校验 | 便宜模型 | 异步 |
| 摘要跨语转换 | 现有翻译器 | 便宜模型 | 异步/缓存 |
- 第一阶段不新增模型调用，只增加裁剪后的 L1 和确定性重排。
- 摘要只做增量，短会话、纯模板或无新信息会话不生成；单进程使用短 TTL 内存缓存。
- 缓存键建议 `visitor_id + profile_updated_at + locale + intent`，TTL 60 秒。
- 画像库失败继续使用 L0；摘要、翻译或强模型失败均回退结构化字段、原语言或模板。
**取舍**
- 不为记忆增加同步第二次模型调用，优先守住 P95 和成本。
- 强模型只负责表达，不负责事实选择或工具参数决定。
**待决问题**
- 是否设置单访客每日 AI 成本上限；建议第三阶段前定义。
- DeepSeek 条款能否满足不训练、可删除和处理地域要求，需采购/法务确认。

## 8. 失败模式

| 失败模式 | 影响 | 缓解 |
|---|---|---|
| 记忆写错 | 错误建议反复出现 | 来源优先级、确认、可编辑、禁止单次猜测 |
| 记忆过期 | 车型/线路不适用 | 有效期、降权、周期确认 |
| 身份误合并 | A 用户看到 B 偏好 | 仅验证身份合并，冲突人工处理 |
| 撤回后仍命中 | 合规事故 | 每轮门控、缓存失效、自动审计 |
| 跨用户泄露 | 严重隐私事故 | Repository 强制访客条件、越权测试 |
| 模型复述历史假价格 | 误导交易 | 数字来源校验、工具结果覆盖、模板降级 |
| 过度个性化 | 用户感到被监视 | 少说“你以前…”，提供关闭能力 |
| 信息茧房 | 候选变窄 | 只软排序、不硬过滤、保留探索位 |
| 摘要污染/注入 | 错误长期传播 | Schema、来源指针、剔除命令、可重建 |
| 成本或延迟失控 | 超预算、超 8 秒 | 硬 token 预算；读取 150ms 超时空画像降级 |
**取舍**
- 宁可少记、暂时忘记，也不在低置信度下自动个性化。
- 除非澄清或用户主动询问，不直接暴露详细历史。
**待决问题**
- 供给充足时是否固定保留 1 个非历史偏好探索位；建议保留。
- 记忆错误是否进入运营纠错队列，还是仅用户自助修改。

## 9. 分阶段实施计划
**推进结论**：阶段 1、阶段 2、阶段 3 全部进入实施范围；各阶段独立验收、独立开关、可单独回滚，后一阶段不得替代前一阶段 Gate。

### 阶段 1：既有画像读取闭环
**范围**
- 装配 `ConversationProfilePort` 数据库实现，读取同意状态与 `user_profiles`。
- 白名单 L1 注入分类上下文；真实候选上确定性软排序。
- 首期启用 `price_band` 直接排序，其余字段先用于澄清提示。
- 不新增表、不自动写画像、不生成摘要、不新增模型调用。
**验收标准**
- 同意有效时可读；未同意或撤回时画像命中为 0。
- 当前表达覆盖历史；画像不填日期、金额、数量、库存、订单状态。
- 在至少 3 个真实候选的固定测试集中，价格带命中必须直接改变候选排序；关闭记忆后恢复基础排序，前后候选 ID 集合完全一致。
- 排序使用数据库/工具返回的真实价格字段，不得由 LLM 生成、估算或改写价格；价格带不得硬过滤候选。
- 画像读取 150ms 超时后完整降级；三语均覆盖命中、覆盖、撤回测试。
**风险**：`preferences` 缺少稳定 Schema，必须白名单解析；排序权重需离线调参。
### 阶段 2：可追溯画像写入
**范围**
- 执行事实表 DDL，接入偏好接口、明确表达、纠正和已完成事件。
- 行为推断仅生成候选，增加确认、查看、删除、过期和撤回清理。
**验收标准**
- 每个生效值可追溯；冲突不静默覆盖高优先级事实。
- 同一消息或事件重放不产生重复活跃事实。
- 撤回同步停用，异步清理在约定 SLA 内完成且可审计。
- 低置信候选未经确认不得进入 `user_profiles`。
**风险**：确认过多会打断服务；订单行为不等于稳定偏好。
### 阶段 3：长期摘要与治理
**范围**
- 执行摘要表 DDL，增加异步增量摘要和最多 2 条按意图检索。
- 增加记忆查看、纠错、删除、运营指标和成本看板。
- 按中国境内收集与处理口径实施；不设置哈萨克斯坦数据本地化前置 Gate。
**验收标准**
- 摘要不含手机号、支付信息、历史业务事实断言或提示指令。
- 每条摘要 `expires_at` 必须等于创建时间加 180 天；到期后检索命中为 0，清理任务删除或匿名聚合且留审计结果。
- 重复追问率下降，错误纠正率不高于评审阈值。
- 摘要失败、过期或删除不影响核心业务；撤回后命中为 0。
- token、成本、命中率、纠正率和关闭率可观测。
**风险**：三语摘要需人工评测集；长期记忆扩大合规范围。
**取舍**
- 三阶段全部实施且可独立上线和回滚；阶段 1 不依赖新 DDL，是最低风险价值闭环。
- 阶段 3 不以向量检索为前置条件。
**已决事项**
- 价格带排序是阶段 1 正式范围，不采用“只提示再确认”；可灰度放量但不得从范围中移除。
- 三阶段均须完成；按语言、业务线和访客比例配置功能开关用于独立验收与回滚。

## 10. 对 `ARCH_SPEC.md` 的变更清单

| 位置 | v1.0.9 建议变更 |
|---|---|
| §1.2 | 明确画像采集必须形成同意门控的对话读取闭环 |
| §1.6 | 增加不做客户级微调；记忆不作为业务事实来源 |
| §2.2 | 增加画像读取超时、token 上限、摘要任务容量 |
| §2.4 | 增加 L1/L2 门控、同意版本、撤回阻断、缓存失效和保留期 |
| §2.5 | 增加模型供应商不训练、留存、删除与跨境要求 |
| §3.2 | 增加记忆只作偏好提示，业务事实必须来自工具 |
| §4.1 | 细化模块 11 的 L0/L1/L2 检索、裁剪、注入、候选写入和摘要职责 |
| §4.2/§4.3 | 允许对话域通过 Port 读取同意和画像，禁止依赖数据库实现 |
| §4.4 | 增加每轮门控、记忆检索、槽位优先级和异步写回节点 |
| §6.1–§6.4 | 增加关系、两张新表、约束、迁移与回滚策略 |
| §7.3 | 冻结 `GET /me/memories`、`PATCH /me/memories/:id`、`DELETE /me/memories/:id` |
| §7.6 | 增加摘要、过期清理和撤回去标识化任务契约 |
| §7.8 | 冻结画像、同意、事实与摘要 Repository Port |
| §8 | 增加错误、过期、泄露、注入、过度个性化和跨境风险 |
| §9 | 新增画像读取、事实治理、长期摘要三个独立任务 |
| §10.4 | 增加三语命中、当前表达覆盖和关键槽位禁填验收 |
| §10.7 | 增加撤回零命中、跨用户隔离、缓存失效、敏感信息不出域 |
| §10.9 | 增加自然使用、纠错、关闭记忆和三语告知体验 |
**取舍**
- v1.0.9 一次冻结三阶段职责、两张新表与用户可见记忆管理契约；实施仍按阶段 Gate 推进。
- 阶段 1 继续复用 `PATCH /me/preferences`；阶段 2/3 冻结查看、纠正、删除记忆端点。

**已决事项**
- 三阶段 Schema 与契约在 v1.0.9 一次冻结，阶段任务独立验收、独立回滚。
- 使用独立 Memory Gate 分阶段关闭，不并入单一 Gate 后一次性放行。

## 11. 建议评审结论
所有者已批准 L0/L1/L2 三层与“结构化优先、摘要补充”策略，并决定阶段 1/2/3 全部实施：阶段 1 落地同意门控、既有画像读取和价格带直接排序；阶段 2 落地 `profile_memory_facts`、可追溯写入与用户纠错；阶段 3 落地保留 180 天的长期摘要与治理。数据在中国境内收集，哈萨克斯坦数据本地化不构成前置条件；同意门控、撤回后去标识化和保留期治理继续强制。明确不做客户级模型微调，LLM 永远不拥有价格、库存、订单状态等业务事实。
