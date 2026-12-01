# 小二哥智能层 v1 —— 运行时架构、开关、指标与治理

> 依据：Codex 任务书 `OPENCLAW_XIAOER_INTELLIGENCE_V1_IMPLEMENTATION_BRIEF.md`
> 基线：Need 编排 Phase 0–3 已上线

## 1. 运行时分层

```text
文本 / ASR
  → TurnDecision（1 次 LLM：intent + slots + act + confidence）
  → 确定性策略校验（白名单、槽位、两次调用上限）
  → 只读工具
  → Grounded Composer（1 次 LLM，仅引用证据；可关闭）
  → 安全回复 / Need handoff
  → 业务页面显式执行写操作
```

**硬约束**：单回合 ≤2 次 LLM；对话层零业务写；模型不得生成价格/库存/距离/评分/可订性/联系方式。

## 2. 开关（默认全 off）

| 变量 | 取值 | 默认 |
|---|---|---|
| `CONVERSATION_POLICY_V2_MODE` | off / shadow / on | off |
| `GROUNDED_COMPOSER_MODE` | off / shadow / on | off |
| `AI_SHADOW_SAMPLE_PERMILLE` | 0..1000 | 0 |
| `DEEPSEEK_COMPOSE_MODEL` | 模型名 | deepseek-chat |
| `DEEPSEEK_COMPOSE_TIMEOUT_MS` | 3000..10000 | 5000 |

本机开发环境已于 2026-11-06 全部打开（`CONVERSATION_POLICY_V2_MODE=on`、`GROUNDED_COMPOSER_MODE=on`、`AI_SHADOW_SAMPLE_PERMILLE=1000`），仅存在于未跟踪的 `.env`；代码默认值仍为 off，生产未改变。

shadow 规则：policy shadow 时 composer 必须 off；composer shadow 时 policy 用现网版本；shadow 不改变用户响应、不写业务状态，只记录脱敏指标。采样按 `conversationId` 稳定哈希。

## 3. 指标

北极星：`successful_turns_to_task`（正确完成任务的会话平均用户轮次）。
护栏：task success 不下降、重复澄清率 <2%、关键槽位修正率不升高、错误 handoff 率不升高、业务副作用违规 = 0。

埋点（已登记）：need_created / need_kind_corrected / need_slot_corrected / need_confirmed / need_handed_off / handoff_opened / business_action_started / business_action_uncertain / business_action_resolved / need_expired / preview_empty。

## 4. 回滚

1. 关闭开关（`CONVERSATION_POLICY_V2_MODE=off`、`GROUNDED_COMPOSER_MODE=off`）——无需发布；
2. 若涉及代码回滚：`kouantong-release.sh rollback <上一版本>` + 手工同步 `/var/www` 静态产物；
3. 数据库：Phase 3 前不新增 migration。

## 5. 数据治理

- 真实音频不入 Git；只提交脱敏 manifest 与校验和。
- 评估报告只含 model / promptVersion / fixtureVersion / 样本数 / 置信区间 / 失败样本 ID。
- 原始对话、手机号、坐标、完整地址不得进入报告与埋点。
- 记忆：可长期保存的仅有语言、明确的饮食禁忌、用户主动保存的地点与价格带；其余走短 TTL。
- 主动推荐继续冻结（`source='proactive'` 不得使用）。

## 6. 评估集状态

| 集合 | 状态 |
|---|---|
| A 文本决策集（三语各 60） | 已生成：`tests/fixtures/xiaoer-decision-zh-ru-kk.json` |
| B 多轮任务集（≥30） | 已生成：`tests/fixtures/xiaoer-dialogues-zh-ru-kk.json` |
| C 真实语音集 | **等待用户提供授权音频**；仓库仅含 manifest schema 与脱敏检查器 |

## 7. DialogueState 持久化决定（2026-11-06）

任务书 §7.3 的原文是**给 `conversations` 加一列 expand-only**（`dialogue_state jsonb NOT NULL DEFAULT '{}'`），migration 文件名 `*_conversation_dialogue_state.sql`；不是新建表。

**决定：暂不加列，DialogueState 继续由消息与 `slot_values` 纯函数派生。**

当前等价来源：

| DialogueStateV1 字段 | 现状 |
|---|---|
| `askedSlots` | `conversation_messages.structured_content.askedSlot`（clarify 消息落库） |
| `confirmed` | `structured_content.kind = 'selection_confirmed'` |
| `lastAct` | `structured_content.act` |
| `slotSources` | `slot_values` 有值即按 user 处理（粗粒度） |
| `slotMeta.confidence / confirmed / source=system_proposal` | **无生产者**：`proposedSlots` 目前只被校验器读取，没有消费方 |
| `usedMemoryIds` | 无，Phase 3 才需要 |
| `lastDecisionCode` | 无，仅调试价值 |

三条推迟理由：**无写者、无读者、迁移与部署强耦合**（加列后长期写 `{}`，却要占用一次生产迁移窗口）。

**触发条件**（满足任一即一次性完成「加列 + 写入方 + 本文件 schema 版本记录」）：

1. Phase 3 记忆治理开工：`usedMemoryIds` / `explicit_memory` 来源 / 置信度必须落库；
2. 提案确认流程落地：需要逐槽位区分「用户给的」与「系统建议的」；
3. 需要按槽位统计追问次数做话术分级（当前 `conversations.clarification_count` + `MAX_CLARIFICATION_TURNS` 已能兜底）。

---

## 商户语义检索（2026-11-24，与智能层 v1 的关系）

智能层 v1 负责「这一轮该怎么回应」（act / decisionCode / 澄清 / handoff）；
本章新增的**商户语义检索**负责「用户到底在找哪类东西」。

```text
用户原话 → 受控语义（MerchantSearchSemantics）
        → 确定性校验 → 结构化 SQL 检索 → 硬条件过滤 → 偏好排序
        → 候选 + MatchEvidence → Composer 只组织语言
```

要点：

1. **query 不再等于店名**：`find_hotel / find_food / find_leisure` 的自由文本先过实体路由，
   进入 `merchantName / categoryCodes / offeringTerms / hardFilters`；无法归类才作为店名候选。
2. **名称优先**：「边境足疗」保留为 `merchantName`，不因包含「足疗」泛化成整个品类。
3. **模型不产事实**：价格、库存、可订性、清真、容量、营业状态只能来自数据库；
   候选携带 `MatchEvidence`，Composer 只能引用其中的证据。
4. **开关**：`MERCHANT_SEMANTIC_SEARCH_MODE=off|shadow|on`（默认 off）。
5. **评估**：`pnpm eval:merchant:semantics`（三语固定集，当前 29/29）。

完整契约与限制见 `docs/AI_NATIVE_SEARCH_DESIGN.md` §20。
