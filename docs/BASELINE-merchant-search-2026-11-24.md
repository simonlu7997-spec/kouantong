# 小二哥商户语义检索 —— Phase 0 基线与缺陷登记（2026-11-24）

> 依据：`docs/OPENCLAW_AI_NATIVE_MERCHANT_SEARCH_IMPLEMENTATION_TASK.md` §8 Phase 0
> 交付物：失败测试 + 基线记录，**不改生产行为**

## 1. 执行环境

| 项 | 值 |
|---|---|
| 仓库 | `/Users/luhao/.openclaw/workspace/projects/kouantong` |
| 基线提交 | `3c2bb6b`（feat(h5): 聊天结果点击直达详情页） |
| 本地库 | 未参与本阶段（全部为纯函数/离线评估） |
| 生产 | 未触碰 |

## 2. 缺陷登记（可执行）

测试文件：`packages/domain-conversation/tests/merchant-search-semantics.phase0.test.ts`

13 条用例，其中 12 条 `it.fails`，断言的是**改造后应得语义**；当前实现不满足，
故套件现在为绿（缺陷已登记，未被掩盖）。Phase 1/2 修好一条就把 `it.fails` 改回 `it`，
实现回退时套件立即变红。

```bash
cd packages/domain-conversation && npx vitest run tests/merchant-search-semantics.phase0.test.ts
# → 13 passed
```

## 3. 验收用例现状（任务书 §9.1）

| # | 输入 | 应得语义 | 当前实际 | 状态 |
|---|---|---|---|---|
| 1 | 找三床房 | `bedCount=3` | `query='三床房'` → 店名 ILIKE | 缺陷 |
| 2 | 找三间房 | `roomCount=3` | `query='三间房'`，roomCount 不保证 | 缺陷 |
| 3 | 三个人住的房 | `guestCount=3` | `query='三个人住的房'` | 缺陷 |
| 4 | 找川菜 | `cuisineCodes=[sichuan]` | `query='川菜'` → 店名 ILIKE | 缺陷 |
| 5 | 想吃牛肉面 | `dishTerms=[牛肉面]` | `query='牛肉面'` → 店名 ILIKE | 缺陷 |
| 6 | 找清真川菜 | halal + sichuan | `halal` 槽位可能有值但执行器不消费；`query='清真川菜'` | 缺陷（双） |
| 7 | 八个人吃饭，要包间 | `partySize=8, privateRoom=true` | 无对应槽位，条件丢失 | 缺陷 |
| 8 | 找足疗 | `kind=foot_massage` | 仅 `find_leisure` 经 embedding 路由可改写；无降级时仍是店名 | 部分可用 |
| 9 | 找边境足疗 | `merchantName=边境足疗` | 词典匹配命中 `足疗` → 泛化为全部足疗店 | 缺陷 |
| 10 | 洗澡还能按摩 | bathhouse AND massage | 单值 `kind`，只能保留一个 | 缺陷 |
| 11 | 打台球，能停大车 | billiards + `large_truck` | 只取一个词，另一个进 `query` | 缺陷 |

## 4. 根因判定（代码事实）

1. `packages/domain-conversation/src/domain/slots.ts:43-46`
   `find_hotel / find_food / find_leisure` 的 `query` 是**可选商户名槽位**；
   `find_food` 虽声明 `cuisine / halal`，但 `find_leisure` 只有单值 `kind`。
2. `apps/api/src/bootstrap/conversation.ts:135-360`
   - `hotel.search` 直接把 `slots.query` 传给 `merchant.queryService.list({query})`；
   - `registerLeadSearch` 只消费 `query / language / area / kind`；
   - `cuisine / halal / parkingTag / guestCount / privateRoom / partySize` **未接入**。
3. `packages/domain-conversation/src/application/conversation-service.ts:927-951`
   仅休闲 `query` 做 embedding 语义路由，且路由结果只能写单值 `kind`；
   酒店与餐饮没有对应路由。
4. `packages/domain-lead/src/application/lead-search-service.ts`
   已有 `priceBand / halal / parkingTag / openNow / language` 过滤能力，
   但调用端未传 `halal`；无 `cuisine` 参数、无菜品检索。
5. `packages/db/src/repositories/merchant.ts`
   `merchant_offerings` 只有 `listByMerchant`，缺「项目 → 商户」反查。
6. `hotel_room_types` 无 `bed_count`，床数只能从房型名猜。

结论与任务书一致：**不是模型能力不足，是槽位语义过载 + 查询接口缺失 + 已有字段未接通。**

## 5. 指标基线

### 5.1 文本决策集（离线 stub 契约基线）

```bash
pnpm eval:xiaoer:decision        # stub，离线
```

```text
mode=stub  samples=180  accuracy=33.9%
  zh-CN: 35.0%
  ru-RU: 31.7%
  kk-KZ: 35.0%
```

> 这是 **stub 分类器** 的契约/状态机基线，**不代表真实模型准确率**。
> `--real` 需真实 DeepSeek 调用（有费用、需 `DEEPSEEK_API_KEY`），本阶段未运行，
> 按要求不写成「通过」。

### 5.2 本任务专属指标（尚不存在）

以下四项当前代码**没有任何埋点**，因此无历史数值可引用：

```text
search_entity_routed{domain, entityType, normalizedCode, routeSource, confidence, degraded}
merchant_search_completed{domain, candidateCount, matchedBy, hardFilterCount, latencyMs}
merchant_search_empty{domain, reason}
merchant_search_corrected{domain, fromEntityType, toEntityType}
```

零结果率、错误名称路由率同样无数据源：需要 Phase 1 埋点 + shadow 期才可测。
**基线数为「不可测」，不是 0。**

## 6. 数据可得性（决定 Phase 3 工作量）

| 数据 | 表/字段 | 现状 |
|---|---|---|
| 商户分类 | `merchants.category_code` | 有 |
| 别名/译名 | `merchants.aliases`、`merchant_translations` | 有 |
| 属性标签 | `merchants.feature_tags` | 有，但取值未受控 |
| 清真 | `merchants.halal`、`merchant_detail_profiles.halal_level` | 有 |
| 大桌容量 | `merchant_detail_profiles.large_table_capacity` | 有 |
| 包间 | 受控 `private_room` 能力 | 未接通 |
| 停车 | `merchants.parking_tags` | 有 |
| 营业时间 | `merchants.business_hours` | 有 |
| 菜单/服务项目 | `merchant_offerings` | 有表，缺跨商户反查 |
| 房型 | `hotel_room_types` | 有，**缺 `bed_count`** |
| 房态/价格 | 既有 offer/inventory 服务 | 有，仅日期齐全时可用 |

## 7. 阶段计划与门槛对照

| 阶段 | 内容 | 本文件状态 |
|---|---|---|
| Phase 0 | 失败测试 + 基线 | ✅ 本次交付 |
| Phase 1 | 统一语义类型 + 实体路由 + 接通 cuisine/halal/kind/language/area | 待做 |
| Phase 2 | `bed_count` 迁移 + 房型过滤 + offering 反查 + MatchEvidence | 待做 |
| Phase 3 | 三语字典 + 真实数据回填 | 待做（依赖运营数据） |
| Phase 4 | eval fixture 扩展 + shadow + 灰度 | 待做 |
