# 小二哥记忆治理（Phase 3）

> 状态：治理面已实现，**生产开关保持关闭**（`MEMORY_SUMMARY_STAGE3_ENABLED=false`）。
> 本文定义"什么能记、记多久、怎么删、怎么纠正、什么时候能打开 L2 摘要"。
> 与任务书 §8 对应；任何与此冲突的实现都以此文为准，改动需先改本文。

---

## 1. 记忆分层

| 层 | 内容 | 存储 | 读取条件 |
|---|---|---|---|
| L0 | 当前会话的槽位与消息 | `conversations` / `conversation_messages` | 始终可读（仅本人会话） |
| L1 | 画像事实（语言、饮食禁忌、常用地点、价格带） | `profile_memory_facts` | 必须**有效同意** |
| L2 | 历史对话摘要 | `conversation_memory_summaries` | 有效同意 **且** `MEMORY_SUMMARY_STAGE3_ENABLED=true` |

有效同意的判定（代码 `hasActiveProfileConsent`）：

```
profile_consent_at IS NOT NULL
AND (consent_revoked_at IS NULL OR profile_consent_at > consent_revoked_at)
```

撤回严格优先：只要撤回时间晚于同意时间，L1/L2 一律零命中，**不依赖清理作业是否跑过**。

---

## 2. 数据分类

### 2.1 可长期保存（必须有有效同意）

| 键 | 说明 | 写入来源 |
|---|---|---|
| `preferred_language` | 首选语言 | 用户显式设置 / 偏好接口 |
| `dietary_restriction` | 清真、忌口等明确声明 | 用户显式声明 |
| `saved_place` | 用户主动保存的常用地点 | 用户主动保存 |
| `price_band` | 用户主动设置的价格带 | 偏好接口 |

### 2.2 TTL 矩阵（实现：`domain/memory-ttl.ts`）

自 `observed_at` 起算；过期后 `GET /me/memories` 不再返回，行保留可审计（不是物理删除）。

| 事实键 | TTL | 类型 |
|---|---|---|
| `hotel_preference` | 30 天 | 情境型 |
| `shopping_preference` | 30 天 | 情境型 |
| `dining_preference` | 30 天 | 情境型 |
| `route` | 90 天 | 稳定偏好 |
| `vehicle_type` | 180 天 | 稳定偏好 |
| `price_band` | 365 天 | 稳定偏好 |
| `communication_preference` | 365 天 | 稳定偏好 |

会话内的候选快照仍为**单轮有效**（随下一轮覆盖），不进入事实表。

**L1 注入侧同样受 TTL 约束**（2026-11-09 补齐）：`memory-gate` 读取 `user_profiles` 后调用 `applyProfileTtl`，按字段丢弃过期值：

| 字段 | 对应 TTL |
|---|---|
| `routeText` | 90 天 |
| `vehicleType` | 180 天 |
| `priceBand` | 365 天 |
| `visitFrequency` / `preferences` | 365 天 |

已知近似：`user_profiles` 只有一个 `updated_at`，任一字段写入都会刷新整行时间，因此这是"整行新鲜度"判定，不是逐字段时间戳。`updatedAt` 缺失时按不可验证处理 → 丢弃字段（隐私优先，fail-closed）。

### 2.3 L2 摘要保留期与用户删除

- **保留期 180 天**：写入时 `expires_at = now + interval '180 days'`，每次重建摘要刷新窗口；读取侧强制 `expires_at > now`，过期摘要不参与注入。
- **用户不可逐条删除摘要**：`GET /me/memories?type=summary` 恒返回空集合；摘要由系统从会话重建，不提供 PATCH/DELETE 单条接口（避免用户改写系统事实）。
- **用户行使删除权的方式**：撤回同意（`PATCH /me/preferences { profileConsent: false }`）会 `deleteAllForVisitor`，一次性删除该访客全部摘要并写审计。
- 过期清理作业：`MEMORY_RETENTION_INTERVAL_MINUTES`（默认 1440 = 每天一次）扫描并删除过期摘要。

### 2.3 禁止持久化（任何层都不允许）

手机号、证件号、银行卡、验证码；精确经纬度；完整地址；原始对话正文（L2 摘要只保留结构化要点）；支付金额与订单状态。

> 校验落点：`FORBIDDEN_HANDOFF_KEYS`、埋点属性白名单、`assertMemoryFactValue`。

---

## 3. 写入规则

- 来源必须可追溯：`explicit_message` 必须带 `source_message_id`（否则 `KTT_1000`）。
- 置信度门槛：非行为推断且 `confidence >= MEMORY_FACT_AUTO_APPLY_CONFIDENCE` 才直接 `active`；行为推断低置信度落 `candidate`，不参与注入。
- 同 `fact_key` 新值生效时旧行置 `superseded`（留痕，不物理删除）。
- 用户当前表达 > L1 画像 > L2 摘要；当前表达永远覆盖记忆。

---

## 4. 纠正（PATCH /me/memories/:id）

- 仅限**可纠正白名单**（`MEMORY_CORRECTABLE_FACT_KEYS`），白名单外返回 `KTT_1000`。
- 乐观锁：必须带 `expectedUpdatedAt`，不一致返回 `KTT_1005`。
- 已被更高置信度覆盖（`superseded`）的行不可纠正（`KTT_1005`）。
- 纠正即人工确认：同键其他事实让位，被纠正行置 `active`、confidence 提升。
- **写审计**：`profile.memory.corrected`（before/after 只记键与状态，不记明文值）。

## 5. 删除（DELETE /me/memories/:id）

- 软删除：`status=deleted` 且 `fact_value` 清空（DDL 不变量），保留行以便审计对账。
- 幂等：重复删除仍返回 `{ status: 'deleted' }`，且**不重复写审计**。
- 跨访客删除返回 `KTT_1003`（不泄露存在性）。
- **写审计**：`profile.memory.deleted`。

## 6. 撤回同意

`PATCH /me/preferences { profileConsent: false }` 触发 `revokeCleanup`：

1. 所有画像事实 `purgeByVisitor`（清值 + 软删）
2. 所有 L2 摘要 `deleteAllForVisitor`
3. 写审计 `profile.memory.revoked`（含清理条数）

撤回后立即零命中；重新同意（同意时间晚于撤回时间）可再次积累。

---

## 7. 审计事件

| action | 触发 | 关键字段 |
|---|---|---|
| `profile.memory.revoked` | 撤回同意 | factsCleared / summariesDeleted |
| `profile.memory.corrected` | 用户纠正 | factKey、before/after status |
| `profile.memory.deleted` | 用户删除 | factKey、before status |

审计不可变；`resource_id` 为被操作对象 id（纠正/删除=事实 id，撤回=访客 id）。

---

## 8. L2 摘要上线前提与灰度方案

### 8.1 评估（已落地）

`pnpm eval:memory:summary`（`scripts/eval-memory-summary.mts`）：

- 默认 stub（离线确定性）；`--real` 走 DeepSeek 摘要生成器
- 判定：PII 零泄漏（手机号/证件/卡号/坐标）、意图标签全部命中、喂入前必须已脱敏
- 当前基线：9 条合成用例（三语各 3）→ intentHit 100%、piiLeaks 0、redactionFailures 0
- 该评估在 2026-11-09 暴露并修复了 **ru/kk 11 位手机号未被脱敏** 的 DLP 缺口

### 8.2 灰度阶段

| 阶段 | 配置 | 准入条件 | 观察指标 |
|---|---|---|---|
| S0 off | `MEMORY_SUMMARY_STAGE3_ENABLED=false` | 默认 | — |
| S1 影子 | 开关关闭，离线跑评估集 | §8.1 全绿 | 摘要质量、PII 泄漏数 |
| S2 小流量 | 开关打开，仅内部/测试访客 | 连续 7 天 PII=0；删除/纠正/撤回测试全绿 | 摘要读取命中率、撤回清理耗时 |
| S3 全量 | 开关打开 | S2 稳定 7 天且无投诉 | 摘要过期清理量、L2 注入占比 |

### 8.3 回滚

开关改回 `false` → 摘要 handler 不注册、L2 读取恒空（阶段 1 行为），**无需回滚迁移**。

### 8.4 生产启用清单（由陆浩执行，助手不改生产配置）

1. `MEMORY_SUMMARY_STAGE3_ENABLED=true`
2. 确认 `DEEPSEEK_SUMMARY_PROVIDER` 与 Key 就绪
3. 确认 `MEMORY_RETENTION_INTERVAL_MINUTES` 已设
4. 重启 API 并观察 24h

---

## 9. 已知缺口

- ~~删除/纠正的 `requestId` / `ipHash` 写 `null`~~ 已修（2026-11-09）
- ~~L2 摘要缺少质量评估集与灰度方案~~ 已补（§8，`pnpm eval:memory:summary`）
- ~~短 TTL 情境记忆未独立建模~~ 已补（§2.2 + `domain/memory-ttl.ts`）
