# 三类详情页“小二哥建议”个人化设计

## 1. 目标与边界

酒店、商户、商品详情页的建议从“规则直接拼文案”升级为：

```text
详情读模型 + 访客非敏感偏好
  → 确定性规则计算事实、比较与风险提示
  → 事实包（唯一事实来源）
  → LLM 仅组织语言
  → 结构/引用/数字校验
  → 个性化文案；失败则回退规则模板
```

LLM 不参与价格、费用、容量、库存、时效、政策或适配结论的计算，不调用工具，不补全缺失字段。现有规则结果继续作为事实生成器和最终降级路径。

## 2. 事实包

### 2.1 建议 schema

```ts
type AdviceFactPack = {
  schemaVersion: 'advice-facts-v1';
  target: {
    type: 'hotel' | 'merchant' | 'product';
    id: string;
    title: string;
  };
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  generatedAt: string;
  freshness: Array<{
    source: string;
    asOf: string | null;
    expiresAt: string | null;
  }>;
  audience: {
    headcount?: number;
    guestCount?: number;
    roomCount?: number;
    budgetFen?: number;
    checkIn?: string;
    checkOut?: string;
    preferenceTags: string[];
  };
  facts: Array<{
    factId: string;
    field: string;
    value: string | number | boolean;
    unit?: 'fen' | 'minute' | 'day' | 'person' | 'room' | 'count' | 'time' | 'code';
    source: string;
    asOf?: string;
    expiresAt?: string;
  }>;
  comparisons: Array<{
    comparisonId: string;
    kind: 'within_budget' | 'over_budget' | 'capacity_fit' | 'preference_match' | 'policy_warning' | 'freshness_warning';
    result: boolean;
    factIds: string[];
    labelCode: string;
  }>;
  allowedEntityIds: string[];
  fallbackTemplate: {
    templateId: string;
    variables: Record<string, string | number | boolean>;
  };
};
```

约束：金额统一为分；展示层才格式化币种。`factId` 在单包内唯一且稳定，`comparison` 必须由规则层产出并引用事实；未知值不进入 `facts`，不得用 `0`、空字符串或“预计”代替。事实包不包含电话、地址、证件、自由文本备注等 PII。

### 2.2 字段来源

| 事实 | 酒店 | 商户 | 商品 |
| --- | --- | --- | --- |
| 价格/总价 | `/hotels/:id/offers` 的逐晚价、`roomAmountFen`、`totalFen`、押金、到店应付；详情页 `roomTypes.priceFen` 只作无日期参考价 | `offerings.priceFen`、详情页 `pricePerPersonFen`；预算、人均和组合总价由规则层计算 | `productQuote.goodsFen/freightFen/serviceFeeFen/totalFen`、`skus.priceFen` |
| 运费 | 不适用 | 不适用 | `productQuote.freightFen`，必须同时携带报价 `expiresAt` |
| 服务费 | 不适用 | `checkoutDisclosure.driverServiceFeeFen`，当前只能为 `0` | `productQuote.serviceFeeFen` |
| 时效 | 入住/退房时间来自 `stayPolicy`；日期跨度由规则层计算 | `openState/closesAt`，只描述当前投影，不推断未来营业 | `delivery.daysMin/daysMax`；任一缺失时只表达“待确认”且不输出天数 |
| 政策 | 取消政策来自 offer，押金/支付方式来自 offer 与 `stayPolicy`，宠物/儿童/加床等来自酒店档案 | 清真、支付、营业、到店结账披露来自详情投影 | 交付点、披露项、报价有效期来自商品详情投影 |
| 容量/份量 | `offer.capacity`、`availableRooms`；适配人数由规则层计算 | `largeTableCapacity`、用户 `headcount`；菜单不具备份量字段时不得推断“够吃” | 不适用；SKU 型号适配只能基于结构化属性与用户已选标签 |
| 库存 | 仅可引用带时间戳的 `availableRooms`；详情页 `remaining` 为 `null` 时不描述 | 当前无可靠菜单库存，事实包不得产生库存事实 | `stockState` 只能原样映射；`unknown` 不得改写成有货 |

来源冲突时优先级为：有效报价/可售方案 > 详情专用投影 > 基础档案。过期报价不进入可陈述事实，只生成 `freshness_warning`。规则层应同时记录 `source/asOf/expiresAt`，便于校验、缓存失效和审计。

## 3. 接口契约取舍

### 3.1 决策

新增统一接口：

```http
POST /advice:personalize
```

不直接扩展 `POST /merchants/:id/recommendations:preview`。旧接口的路径、输入（人数/预算/口味）和输出（菜单 ID）均绑定商户点餐语义，复用于酒店和商品会造成大量可选字段、响应联合类型及含混鉴权；统一接口更适合三类目标、版本化事实包和统一成本治理。

旧接口保留兼容：内部转调新的事实包编排器，继续返回原响应；首期不改 H5 调用方。待三类页面均迁移后再评估废弃，不在本设计中删除。

### 3.2 请求与响应

```ts
type PersonalizeAdviceRequest = {
  target: { type: 'hotel' | 'merchant' | 'product'; id: string };
  locale: 'zh-CN' | 'ru-RU' | 'kk-KZ';
  context: {
    headcount?: number;
    guestCount?: number;
    roomCount?: number;
    budgetFen?: number;
    checkIn?: string;
    checkOut?: string;
    preferenceTags?: string[];
    selectedOfferId?: string;
    selectedSkuId?: string;
  };
};

type PersonalizeAdviceResponse = {
  text: string;
  claims: Array<{ text: string; factIds: string[]; comparisonIds: string[] }>;
  suggestedEntityIds: string[];
  mode: 'llm' | 'rule_fallback';
  reasonCode?: 'disabled' | 'budget_exceeded' | 'timeout' | 'provider_error' | 'invalid_output' | 'stale_source';
  factsVersion: string;
  generatedAt: string;
};
```

服务端按 `target.type` 读取数据，客户端不得上传事实或价格。接口保持只读、自然幂等；鉴权沿用 visitor，叠加每 visitor/IP 限流。响应不回传完整事实包，避免扩大内部字段和第三方原始信息暴露面。

## 4. 模型适配与运行策略

复用 `packages/adapters/src/deepseek` 的 grounded composer 模式：保留 `temperature=0.3`、`response_format=json_object`、事实 ID/比较 ID 引用和 `null` 触发模板降级。新增 advice 专用 prompt/version 或在现有 composer 协议中增加场景字段，复用 factory、real/stub、错误分类；不新增依赖。

- **超时**：单次模型调用硬超时建议 1,500 ms；接口总预算 2,000 ms，超时立即使用规则模板。
- **重试**：用户请求链路默认不重试；仅网络断开、HTTP 429/5xx 且剩余预算不少于 700 ms 时允许 1 次短退避重试。非法 JSON、护栏失败不重试。
- **并发**：单请求最多 1 次 LLM 调用；进程级并发信号量建议 20，超限直接降级；同一缓存键用 single-flight 合并，防止详情页突发穿透。
- **输入控制**：最多 40 个事实、10 个比较、8 个候选 ID；先由规则层裁剪，禁止把完整评价、商家介绍或用户自由文本发送给模型。
- **输出控制**：最多 3 句、400 字符；仅返回 JSON，不允许 Markdown、URL、电话或新增实体。

## 5. 护栏、校验与降级

1. **数字来源**：输出中的每个阿拉伯数字、金额、时间、天数、人数均须能映射到被 claim 引用的事实值；仅允许确定性的单位转换（分→元）和规则层已经产出的计算结果。
2. **禁止编造**：没有库存事实时不得出现“有房/有货/仅剩”；没有完整时效上下界时不得输出具体到达天数；未知政策只能表达“待确认”。
3. **实体白名单**：`suggestedEntityIds` 及文案中的候选仅能来自 `allowedEntityIds`；酒店不得生成不存在的房型/方案，商户不得生成菜单项，商品不得生成 SKU。
4. **结构校验**：校验 JSON schema、语言、长度、句数、fact/comparison ID 存在性、每条 claim 至少一条证据、禁止词和绝对化措辞引用。
5. **语义校验**：规则层重新核验预算、容量、政策警告和新鲜度；LLM 不得反转 `comparison.result`，不得把参考价表述为锁价。
6. **降级顺序**：缓存命中 → 合法 LLM 输出 → `fallbackTemplate` 渲染 → 现有规则文案 → 隐藏建议模块。任何失败不得阻断详情页主体。

校验失败只记录分类和事实 ID，不记录完整 prompt、原始响应或访客标识。客户端依据 `mode/reasonCode` 展示同一视觉组件，不暴露模型错误。

## 6. 缓存、灰度、观测与成本

### 6.1 缓存

缓存键：

```text
advice:v1:{targetType}:{targetId}:{locale}:{factsHash}:{audienceBucket}:{promptVersion}:{model}
```

`factsHash` 覆盖所有进入模型的事实、比较和来源有效期；`audienceBucket` 只保留离散化后的非敏感条件，如人数档、预算档、日期、偏好标签排序值，不包含 visitorId/IP。建议 TTL：

- 酒店含实时 offer/库存：30–60 秒，且不得超过最早 `expiresAt`；
- 商品报价/库存/交付：60–120 秒，且不得超过报价有效期；
- 商户菜单/政策：5 分钟；营业状态相关结果最多 60 秒；
- 规则降级结果：30 秒，防止模型恢复后长期停留在降级文案。

详情数据更新、报价刷新或 prompt/model 版本变化通过新 `factsHash`/版本自然失效，无需主动扫缓存。

### 6.2 灰度与成本上限

配置维度：全局 `off|shadow|on`、页面类型、locale、客户端版本、稳定 visitor hash 百分比。`shadow` 生成并校验但不返回，仅用于比较质量和成本；紧急开关必须可在不发版时关闭模型并保留规则建议。

每个 visitor 设置日调用与日成本上限，建议默认 20 次模型调用或 ¥0.20/日（取先到者）；另设全局小时/日预算。超过上限直接走规则缓存，不排队、不重试。成本按实际输入/输出 token 与模型单价记账，单次输出 token 设硬上限。

### 6.3 指标

- 可用性：请求量、缓存命中率、LLM 调用率、成功率、超时率、重试率、各 `reasonCode`、P50/P95/P99 延迟；
- 质量：schema 失败、数字溯源失败、未知 ID、库存/时效禁令命中、规则与模型比较结论冲突率、降级率；
- 业务：建议曝光、展开/点击、酒店选方案、商户留资、商品选 SKU/留资的灰度对照；
- 成本：输入/输出 token、单次均价、每千次请求成本、每 visitor 日成本、预算截断次数；
- 新鲜度：使用过期事实拦截数、按来源的事实年龄分布。

日志和 trace 仅保存 `requestId`、匿名灰度桶、目标类型/ID、事实包 hash、fact ID、模型/prompt 版本、token、耗时和失败分类。

## 7. 隐私与数据最小化

可用访客数据：本次请求中明确提供的人数、预算、入住/离店日期、房间数、已选 offer/SKU、受控枚举偏好标签、locale，以及匿名且离散化的灰度桶。历史行为只有在取得相应授权、完成聚合/标签化并设有效期后才可作为偏好标签使用。

不可用数据：姓名、手机号、精确位置/完整地址、证件与签证内容、车牌、支付账号、订单联系人、IP、设备广告标识、聊天原文、留资备注、评价原文，以及可反推身份的跨会话明细。不得把 visitorId、userId、orderId 发送给模型。

进入事实包前执行 PII 剔除：只允许 schema 白名单字段；自由文本默认拒绝，受控内容先映射为枚举；日志、缓存键和 prompt 均不得包含 PII。第三方模型请求使用内部目标 ID 的短期别名或仅候选标题，避免传递来源平台标识。

## 8. 分阶段落地与回滚

### Phase 0：统一规则事实包

三类页面先接入同一事实包生成器和模板渲染，模型保持 `off`；补齐 schema、来源时间戳、数字校验、指标。商户旧接口内部复用，外部契约不变。

### Phase 1：Shadow

复用 DeepSeek composer 生成但不展示，验证事实引用、数字一致性、三语质量、P95 延迟和成本。任一红线指标超阈值即保持 `off`，不影响现网。

### Phase 2：小流量 On

先商户，再商品，最后酒店；按 1%→5%→20%→50% 灰度。酒店最后上线，因为价格、库存、取消政策和报价时效风险最高。每阶段至少覆盖一个完整业务周期并通过质量/成本门槛后扩量。

### Phase 3：全量与兼容收敛

三类页面迁移到 `/advice:personalize`，旧商户接口继续作为兼容 facade；稳定后另行提案废弃。持续保留规则事实包、模板和关闭开关，不允许形成模型单点依赖。

### 回滚

- 一级：将目标页面或 locale 从 `on` 切到 `shadow/off`，立即返回规则模板；
- 二级：将 prompt/model 版本回退到上一稳定版本，并依靠缓存键隔离；
- 三级：关闭统一接口的模型编排，旧商户接口恢复原规则响应，三类详情主体不受影响；
- 数据回滚：本方案不新增依赖、不改变核心交易表；事实包和建议缓存均为可丢弃派生数据，可直接清空。

回滚触发建议：数字/库存/时效红线错误任一例、P95 超过接口预算、连续 5 分钟降级率超过 20%、日预算超过 80% 且趋势无法控制。回滚后保留匿名指标与失败分类用于复盘，不保留原始模型输入输出。
