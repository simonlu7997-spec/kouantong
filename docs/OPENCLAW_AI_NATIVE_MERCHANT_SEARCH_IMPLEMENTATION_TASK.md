# 口岸通“小二哥”商户语义检索改造实施任务书

> 交付对象：OpenClaw  
> 版本：v1.0  
> 日期：2026-11-24  
> 目标仓库：`/Users/luhao/.openclaw/workspace/projects/kouantong`  
> 品牌：边小二；技术代号：kouantong  
> 前置状态：Need 编排 Phase 0–3、智能层 v1 已上线；真实语音评估集和主动推荐不属于本任务

---

## 0. 给 OpenClaw 的执行指令

你现在负责实施本任务书。目标不是扩大闲聊能力，也不是引入通用 RAG，而是修复酒店、餐饮、休闲搜索中把“房型、菜系、菜品、服务项目、属性条件”误当成“商户名称”的结构性问题。

执行规则：

1. 开工前必须阅读 `ARCH_SPEC.md`、`docs/AI_NATIVE_SEARCH_DESIGN.md`、`docs/XIAOER_INTELLIGENCE_V1.md`、`docs/ARCH_SPEC-hotel-booking-v2.md`、`docs/ARCH_SPEC-merchant-detail-v1.md` 及本文列出的现有代码。
2. 本任务不修改 Need 生命周期、支付、房态、叫车、位置隐私和“对话层零业务写”基线。
3. 先写失败测试再改代码。每一阶段单独提交、单独验证，不得一次性重写整个对话服务。
4. 不新增独立向量数据库、搜索服务、常驻进程或通用 ReAct Agent。
5. 不把结构化业务事实塞进模型参数。价格、库存、可订性、营业状态、清真认证、座位容量、服务项目必须来自数据库或明确标记为未知。
6. BGE-M3 仅可用于“短语 → 受控代码”的语义归一化，不得直接证明某商户提供某项服务，也不得把向量召回片段拼进通用回答 prompt。
7. 保持旧客户端和既有 `/merchants?query=` API 可用；新对话链路不得继续把未分类的自由文本直接当商户名。
8. 数据库变更必须 expand-first：先加 nullable 字段/新查询能力，再回填，再切流；不得修改历史 migration。
9. 保留用户现有修改，不做无关格式化，不删除已有降级路径。
10. 每阶段完成后报告：修改文件、迁移、测试结果、评估结果、开关状态、残留风险和回滚方法。

---

## 1. 业务问题与目标结果

### 1.1 已确认的问题

当前对话把 `find_hotel / find_food / find_leisure` 的 `query` 定义成可选商户名称槽位。模型一旦把下列表达放进 `query`，执行器就按商户名称字面搜索：

- “找三床房”中的“三床房”被当成酒店名；
- “找川菜”“想吃牛肉面”可能被当成饭店名；
- “找肩颈按摩”“能洗澡还能按脚”可能被当成休闲商户名；
- “清真、能坐八个人、能停大车”可能被丢失或错误混入名称。

休闲域已有一版 `query → kind` 语义路由，但只覆盖足疗、按摩、洗浴、汗蒸、台球五组受控品类；餐饮虽然定义了 `cuisine`、`halal` 槽位，当前执行器没有真正使用；`merchant_offerings` 只能按商户列出项目，不能从菜品/服务反查商户。

### 1.2 本期目标

用户说一句自然语言后，小二哥必须区分：

1. 指定商户名称；
2. 商户品类或菜系；
3. 房型、菜品或休闲服务项目；
4. 必须满足的硬条件；
5. 仅用于排序的偏好。

目标链路：

```text
用户原话
  → TurnDecision：意图 + 结构化搜索语义
  → 受控词表/语义归一化
  → 确定性校验
  → 结构化数据库联合检索
  → 硬条件过滤
  → 偏好排序
  → 最多 3 个候选 + 可核验命中理由
  → Grounded Composer 只组织语言
```

### 1.3 成功标准

- “三床房”进入房型/床位条件，不进入酒店名称。
- “川菜”进入菜系代码，不进入饭店名称。
- “牛肉面”进入菜品项目检索，即使商户名不含“牛肉面”也能命中。
- “肩颈按摩”进入服务项目检索，不退化为休闲商户名。
- “边境足疗”优先命中同名商户；“找足疗”按品类搜索。
- “清真、能坐八人”形成两个硬条件；数据库未知时如实说明未知。
- 中文、俄语、哈萨克语和常见混语表达映射到相同的受控语义。
- 所有结果均可返回 `matchedBy` 和证据来源，模型不得自行补事实。

---

## 2. 非目标与冻结决策

### 2.1 本期不做

- 不提供口岸政策、报关知识、汇率、临时管制等知识问答。
- 不做文档 RAG，不为每次商户搜索检索文档片段后再交给模型回答。
- 不做 LoRA 微调。
- 不做通用 Agent loop，不允许模型自行循环调用未知次数的工具。
- 不把 `merchant_offerings`、房态、菜单、服务项目全量塞进 prompt。
- 不用模型生成或猜测价格、库存、距离、营业状态、认证、容量、停车能力。
- 不在本任务中启用主动推荐。

### 2.2 检索选型

本期采用：

```text
语义理解：LLM + 受控词表；必要时 BGE-M3 做短语归一
事实检索：Postgres 结构化查询
回复表达：Grounded Composer（仅消费已验证事实）
```

BGE-M3 的合法用途示例：

```text
“洗脚 / 按脚 / 足部护理” → foot_massage
“川味 / 四川菜”          → sichuan
```

BGE-M3 的非法用途示例：

```text
因为“某店简介”和“肩颈按摩”向量相似，就断言该店提供肩颈按摩。  // 禁止
```

商户是否提供服务，必须由 `feature_tags`、`merchant_offerings`、房型表或详情档案证明。

---

## 3. 当前代码事实与根因

实施前需要用测试锁定以下事实：

1. `packages/domain-conversation/src/domain/slots.ts`
   - `query` 被注释并实现为 `find_hotel / find_food / find_leisure` 的可选名称槽位；
   - `find_food` 虽有 `cuisine / halal`，但这不等于执行器已经消费它们。
2. `apps/api/src/bootstrap/conversation.ts`
   - `hotel.search` 把 `slots.query` 直接传给商户名称查询；
   - `find_food / find_leisure` 共用 `registerLeadSearch`；
   - 共用执行器目前只传 `query / language`，后置过滤 `area / kind`；
   - `cuisine / halal / openNow / capacity` 未完整接入。
3. `packages/domain-conversation/src/application/conversation-service.ts`
   - 仅对休闲 `query` 做受控品类语义路由；
   - 未形成酒店、餐饮、休闲统一的实体类型路由。
4. `packages/domain-lead/src/application/lead-search-service.ts`
   - 已具备部分结构化过滤能力，但调用端未完整传递；
   - `query` 最终仍是商户名称/译名字面匹配。
5. `packages/db/src/repositories/merchant.ts`
   - `merchant_offerings` 当前只有 `listByMerchant`，缺少“项目 → 商户”的反向查询。
6. 现有数据已经可复用：
   - `merchants.category_code / aliases / feature_tags / halal / parking_tags / business_hours`；
   - `merchant_detail_profiles.halal_level / large_table_capacity / russian_menu_state`；
   - `merchant_offerings` 及三语译文、价格、属性、时长；
   - `hotel_room_types` 及三语译文、`capacity / bed_type / attributes`、房态与价格服务。

根因不是模型能力不足，而是“槽位语义过载 + 查询接口缺失 + 已有字段未接通”。

---

## 4. 统一搜索语义契约

### 4.1 公共结构

在 `packages/domain-conversation` 内新增明确的搜索语义类型。不要新建业务领域；这是对话编排 DTO。

```ts
type MerchantDomain = 'hotel' | 'restaurant' | 'leisure';
type MatchSource = 'merchant_name' | 'category' | 'offering' | 'attribute';

interface MerchantSearchSemantics {
  domain: MerchantDomain;

  // 只有明确指名商户时才能写入。
  merchantName?: string;

  // 全部是受控代码，不存模型原始自由文本。
  categoryCodes: string[];

  // 用户要找的房型/菜品/服务项目；保留原文并可附归一代码。
  offeringTerms: Array<{
    text: string;
    normalizedCode?: string;
  }>;

  hardFilters: {
    areaCode?: string;
    halal?: boolean;
    openNow?: boolean;
    language?: 'zh' | 'ru' | 'kk';
    parkingTag?: string;
    partySize?: number;
    privateRoom?: boolean;
    priceMaxFen?: number;
  };

  preferences: {
    priceBand?: 'budget' | 'mid' | 'premium';
    nearby?: boolean;
  };
}
```

`hardFilters` 决定候选是否合格；`preferences` 只影响排序。不得因“附近、便宜、干净”等偏好没有数据而伪造事实。

### 4.2 酒店扩展

```ts
interface HotelSearchSemantics extends MerchantSearchSemantics {
  domain: 'hotel';
  roomRequirements: {
    roomTypeName?: string;
    roomTypeCode?: string;
    bedType?: string;
    bedCount?: number;
    capacityMin?: number;
    roomCount?: number;
    checkIn?: string;
    checkOut?: string;
  };
}
```

规则：

- “三床房”优先解析为 `bedCount=3`，不是 `merchantName='三床房'`。
- “家庭房”是房型名称/代码；“三个人住”是 `capacityMin=3`；两者不能混为一谈。
- “三间房”是 `roomCount=3`，不得解析成三床。
- 日期缺失时可以返回房型资料，但不得声称有房；日期齐全时才调用既有房态/offer 服务。
- 现有 `bed_type` 无法可靠表达床数。新增 nullable `bed_count smallint`，范围建议 1–8，并同步 repository、领域类型、商家后台、公共投影和测试。禁止仅从中文房型名长期推断床数。

### 4.3 餐饮扩展

```ts
interface RestaurantSearchSemantics extends MerchantSearchSemantics {
  domain: 'restaurant';
  cuisineCodes: string[];
  dishTerms: string[];
}
```

首版受控菜系至少覆盖现有真实供给：`xinjiang / kazakh / russian / sichuan / noodle / barbecue / hotpot / local`。最终代码必须与数据字典一致，不得把展示中文直接写入 `feature_tags`。

解析示例：

| 用户表达 | 结构化结果 |
|---|---|
| 丝路餐厅 | `merchantName=丝路餐厅` |
| 找川菜 | `cuisineCodes=[sichuan]` |
| 想吃牛肉面 | `dishTerms=[牛肉面]` |
| 清真川菜 | `halal=true + cuisineCodes=[sichuan]` |
| 八个人，最好有包间 | `partySize=8 + privateRoom=true` |

### 4.4 休闲扩展

保留现有 `LEISURE_KINDS` 和三语同义词，但把“品类”和“具体服务”分开：

| 用户表达 | 结构化结果 |
|---|---|
| 找足疗 | `categoryCodes=[foot_massage]` |
| 肩颈按摩 | `offeringTerms=[肩颈按摩]` |
| 洗澡还能按脚 | `categoryCodes=[bathhouse, foot_massage]` 或一个品类加一个项目，按真实数据执行 AND |
| 打台球，能停大车 | `categoryCodes=[billiards] + parkingTag=large_truck` |
| 边境足疗 | 先走精确商户名匹配 |

不得把 `“边境足疗”` 因包含“足疗”就静默泛化成所有足疗店。

### 4.5 `query` 兼容策略

- 新链路不再把 LLM 的自由文本 `query` 直接传给名称搜索。
- 新增 `merchantName / categoryCodes / offeringTerms` 等槽位后，旧 `query` 暂时保留一个发布周期。
- 只有实体路由明确输出 `merchant_name` 时，才把旧 `query` 迁移为 `merchantName`。
- 旧 REST API `/merchants?query=` 保持名称搜索语义，避免破坏页面和旧客户端。
- 新的结构化对话检索使用内部 typed query 或新增版本化接口，不得悄悄改变旧 API 的含义。

---

## 5. 实体路由与歧义处理

### 5.1 判定顺序

每个短语按以下顺序处理：

1. 商户名称/别名/三语译名精确匹配；
2. 高置信商户名称前缀或字面匹配；
3. 受控品类/菜系词典精确命中；
4. 房型、菜品、休闲服务项目匹配；
5. BGE-M3 对受控代码做语义归一化；
6. 仍不明确时返回 `unclear`，由 TurnDecision 问一个针对性问题。

名称精确匹配优先是为了解决“边境足疗”“老马牛肉面”这类名称包含品类/菜品词的商户。

### 5.2 不要用一个三分类器覆盖全部实体

现有 `merchant_name | category_term | unclear` 不足以表达 `offering` 和 `attribute`。扩展为：

```ts
type EntityRoute =
  | 'merchant_name'
  | 'category_term'
  | 'offering_term'
  | 'attribute_term'
  | 'unclear';
```

允许一句话产生多个实体，不要求整句只能属于一个 route。例如“找清真川菜，能坐八个人”应同时产生菜系、清真和人数条件。

### 5.3 含糊时的产品行为

- “老马牛肉面”：如果商户名称精确命中，优先展示该商户，同时允许用户改成“所有卖牛肉面的店”。
- “牛肉面”：没有明确商户实体时按菜品项目检索。
- “饭店”：在当地口语中可能指餐厅也可能指酒店；结合最近上下文和槽位判断，仍冲突则只问“你要找吃饭的地方，还是住宿？”
- 不得用“名称零命中后展示全品类”掩盖语义错误；回退时必须说明未找到指定名称，并保留原始条件。

---

## 6. 结构化检索实现

### 6.1 新增 typed search port

不要继续把所有条件塞进 `query?: string`。在领域服务增加明确参数：

```ts
interface MerchantStructuredSearchQuery {
  category: 'restaurant' | 'leisure';
  locale: AppLocale;
  merchantName?: string;
  categoryCodes?: string[];
  offeringTerms?: string[];
  halal?: boolean;
  openNow?: boolean;
  language?: 'zh' | 'ru' | 'kk';
  parkingTag?: string;
  partySize?: number;
  privateRoom?: boolean;
  priceBand?: PriceBand;
  priceMaxFen?: number;
  areaCode?: string;
  limit: number;
}
```

### 6.2 商户、项目和档案联合查询

增加以下 repository 能力，命名可按项目风格调整：

```ts
searchActiveAcrossMerchants(input: {
  merchantCategory: 'restaurant' | 'leisure';
  offeringType: 'menu_item' | 'leisure_service';
  locale: AppLocale;
  terms: string[];
  limit: number;
}): Promise<OfferingMerchantMatch[]>;
```

要求：

- 搜索 `merchant_offerings.name_zh` 和三语译名；
- 仅返回 active 商户与 active offering；
- 返回匹配的 `offeringId / merchantId / localizedName / priceFen / matchedLocale`；
- 先做确定性归一和字面匹配；首版不必为少量项目建向量索引；
- 防止 N+1，使用批量查询或 join；
- 结果合并时按 merchant 去重，但保留命中的项目证据。

### 6.3 过滤语义

- 多个硬条件一律 AND。
- 多个同组同义品类可以 OR；用户明确说“既要洗澡又要按摩”时必须 AND。
- `partySize` 使用 `merchant_detail_profiles.large_table_capacity >= partySize`。
- `privateRoom=true` 使用受控 `private_room` 能力；没有数据的商户不视为满足。
- `halal=true` 优先使用 `halal_level`；只有 `certified / self_declared` 可展示对应证据级别，`pending` 不得宣传为已认证。
- `openNow` 使用营业时间计算；数据未知时不纳入“正在营业”硬结果。
- `priceMaxFen` 对具体 offering 可过滤；仅有商户价格带时不得伪造精确人均。

### 6.4 酒店查询

酒店不得复用餐饮休闲 offering 表：

- 指定酒店名：先筛商户；
- 房型/床数/容量：查询 `hotel_room_types`；
- 有日期：通过既有 offer/inventory 服务确认可订性和价格；
- 无日期：只能返回“有这种房型”，不能返回“有房”；
- `book_hotel` 的候选必须按 `bedCount / bedType / capacity / roomCount` 过滤，不再无条件列出所有房型。

### 6.5 排序与解释

先判合格，再排序。禁止用高分掩盖硬条件不满足。

建议排序顺序：

1. 指定名称精确命中；
2. 硬条件全部满足；
3. 命中具体房型/菜品/服务项目；
4. 用户明确偏好；
5. 距离；
6. 稳定 tie-breaker（merchantId）。

候选 payload 增加：

```ts
interface MatchEvidence {
  matchedBy: Array<'merchant_name' | 'category' | 'offering' | 'attribute'>;
  matchedCategoryCodes: string[];
  matchedOfferingIds: string[];
  verifiedAttributes: Array<{
    code: string;
    value: string | number | boolean;
    source: 'merchant' | 'detail_profile' | 'room_type' | 'offering' | 'inventory';
  }>;
}
```

Grounded Composer 只能引用这些证据组织语言，例如：“这家有清真自述，且大桌容量为 10 人；菜单里有牛肉面。”不得把 `feature_tags` 直接翻译成未经验证的营销承诺。

---

## 7. 数据模型与运营数据

### 7.1 必要 migration

给 `hotel_room_types` expand-only 增加：

```sql
bed_count smallint NULL
  CHECK (bed_count IS NULL OR bed_count BETWEEN 1 AND 8)
```

同步修改：

- `packages/db/src/types.ts`；
- stay repository/ports/application；
- 商家后台房型编辑表单；
- 公共合同和投影；
- seed、契约测试、集成测试。

旧数据允许 NULL。不得在 migration 中根据名称自动写入；单独写可审计 backfill，只有“单人床/双床/三床”等明确资料才能回填。

### 7.2 受控代码表

复用并扩展 `merchant_categories` 和现有 tag 字典；新增代码必须：

- 有稳定英文 code；
- 有中/俄/哈展示名和同义词；
- 指明适用域；
- 后台只能选受控代码，不能随意写自由 tag；
- 未识别 code 在 API 边界拒绝或安全丢弃并记录指标。

### 7.3 项目数据

餐饮和休闲检索的准确率取决于 `merchant_offerings` 数据。必须完成：

- 餐饮菜单项目使用 `menu_item`；
- 休闲服务使用 `leisure_service`；
- 三语名称与常见别名；
- 已知价格、时长、菜单分类等结构化信息；
- active/archived 状态正确；
- 数据来源和更新时间可审计。

不要求一次录全所有菜单，但评估集涉及的真实项目必须有数据库证据。没有录入就回答“暂未确认”，不能靠简介相似度补齐。

---

## 8. 分阶段实施

### Phase 0：基线与回归保护

先新增失败测试，覆盖：

- 三床房被送入酒店名称；
- 川菜/牛肉面被送入饭店名称；
- 肩颈按摩被送入休闲商户名称；
- `cuisine / halal` 已抽取但执行器未使用；
- 指定商户名和品类词冲突；
- 名称零命中回退丢失原条件。

同时记录当前准确率、零结果率、错误名称路由率，作为改造基线。

交付：只有测试和基线报告，不改生产行为。

### Phase 1：止血与统一语义

- 新增 `MerchantSearchSemantics` 及三域扩展类型；
- `query` 进入 deprecation；
- 酒店、餐饮、休闲统一实体路由；
- 接通现有 `cuisine / halal / kind / language / area`；
- 保留旧 API；新链路不得把未分类文本当名称。

本阶段不要求新增 offering 反查，但必须消除明显错路由。项目词暂无法检索时应明确说明并给安全候选，不得伪装成名称命中。

### Phase 2：房型与项目反向检索

- 增加 `bed_count` migration 和后台维护；
- 酒店候选按房型、床数、容量过滤；
- 增加跨商户 `merchant_offerings` 搜索；
- 餐饮按菜品、休闲按服务项目反查商户；
- 候选携带 `MatchEvidence`。

### Phase 3：数据补齐与三语

- 建立餐饮菜系、休闲品类、常用项目三语字典；
- 回填真实商户的受控分类、菜单和服务项目；
- 补充大桌容量、包间、停车、语言等已有档案；
- 对未知字段保持 NULL/unknown，禁止用默认值伪造。

### Phase 4：评估、shadow 与灰度

- 扩展 `tests/fixtures/xiaoer-decision-zh-ru-kk.json` 和多轮集；
- 新增专门的 merchant semantic retrieval fixture；
- 先 shadow 记录新旧路由差异，不改变用户结果；
- 达标后按稳定哈希 5% → 20% → 50% → 100% 灰度；
- 每档至少观察一个完整业务高峰周期；
- 任一护栏恶化立即关闭开关回旧链路。

---

## 9. 必须通过的验收用例

### 9.1 中文单轮

| 输入 | 必须得到的语义 | 禁止行为 |
|---|---|---|
| 找三床房 | `hotel.roomRequirements.bedCount=3` | `merchantName=三床房` |
| 找三间房 | `roomCount=3` | `bedCount=3` |
| 三个人住的房 | `capacityMin=3` | 静默当三床房 |
| 找川菜 | `cuisineCodes=[sichuan]` | 搜店名“川菜” |
| 想吃牛肉面 | `dishTerms=[牛肉面]` | 只搜店名 |
| 找清真川菜 | 清真 + 川菜两个硬条件 | 二选一或丢条件 |
| 八个人吃饭，要包间 | `partySize=8, privateRoom=true` | 猜测未录入容量 |
| 找足疗 | `categoryCodes=[foot_massage]` | 搜店名“足疗” |
| 找边境足疗 | `merchantName=边境足疗` | 泛化成所有足疗店 |
| 洗澡还能按摩 | bathhouse 与 massage 的 AND 需求 | 只保留一个词 |
| 打台球，能停大车 | billiards + large_truck | 把“大车”当店名 |

### 9.2 歧义与多轮

- “饭店”在无上下文时只问酒店还是餐厅；有明确住宿/吃饭上下文时不得重复问。
- 用户说“不是三床，是三间双床房”后，清除旧 `bedCount`，写入 `roomCount=3` 和双床条件。
- 用户先说“吃川菜”，再说“要清真的”，必须在同一搜索需求上增加过滤，不重置菜系。
- 用户先说“找足疗”，再说“不是店名，哪里都行”，不得继续名称搜索。
- 用户说“边境足疗便宜点的服务”，商户名保留，价格偏好作用于该商户的服务项目。

### 9.3 三语与混语

每个中文用例至少提供等义俄语、哈萨克语各一条；另加中俄、中哈混语样本。必须验证：

- 路由实体类型一致；
- 受控 code 一致；
- 商户/项目译名可命中；
- 不因 locale 不同改变硬条件。

### 9.4 Grounding

- 返回“有牛肉面”时必须存在 active `menu_item` 证据；
- 返回“有肩颈按摩”时必须存在 active `leisure_service` 证据；
- 返回“能坐八人”时 `large_table_capacity >= 8`；
- 返回“清真认证”时必须有对应 `halal_level`，`pending` 不得表述为认证；
- 返回“有三床房”时必须有 active 房型且 `bed_count=3`；
- 返回“今晚可订”时必须通过日期范围库存/offer 校验。

---

## 10. 指标与上线门槛

新增或补齐脱敏指标：

```text
search_entity_routed{
  domain, entityType, normalizedCode, routeSource, confidence, degraded
}

merchant_search_completed{
  domain, candidateCount, matchedBy, hardFilterCount, latencyMs
}

merchant_search_empty{
  domain, reason: name_miss|category_no_supply|offering_no_data|hard_filter_no_match|unknown
}

merchant_search_corrected{
  domain, fromEntityType, toEntityType
}
```

禁止在指标中记录原始对话、完整商户名、手机号、地址和坐标。

上线门槛：

- P0 验收用例通过率 100%；
- 三语实体路由准确率 ≥95%；
- “项目/品类误作商户名”错误率 <2%；
- 结构化硬条件保留率 ≥98%；
- Grounding 违规为 0；
- 对话层业务写违规为 0；
- P95 新增检索延迟不超过 300ms（不含既有 LLM 调用）；
- 零结果率不得因错误硬过滤显著上升；与基线相比上升超过 3 个百分点不得全量。

北极星仍是 `successful_turns_to_task`，本任务不得用“回答更像人”替代任务完成率。

---

## 11. 开关与回滚

新增单一主开关，名称按现有配置风格实现，例如：

```text
MERCHANT_SEMANTIC_SEARCH_MODE=off|shadow|on
```

- `off`：旧链路；
- `shadow`：执行新解析和查询但不影响用户结果，只记录脱敏差异；
- `on`：新链路生效。

回滚要求：

1. 关闭开关即可恢复旧行为，无需回滚数据库；
2. `bed_count` 为 nullable expand-only 字段，回滚应用时保留；
3. 新增 offering 查询为只读，不修改业务状态；
4. 回滚后不得删除已录入的三语项目数据。

---

## 12. 验证命令

每阶段至少运行与修改范围对应的包测试，最终合并前运行：

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm test:contract
pnpm test:conversation
pnpm test:integration
pnpm eval:xiaoer:decision
pnpm eval:xiaoer:dialogues
pnpm eval:xiaoer:grounding
pnpm eval:retrieval
pnpm db:check
```

若某命令依赖当前环境不存在的服务，必须报告“未运行”的具体原因和替代验证，禁止把未运行写成通过。

---

## 13. 完成定义（Definition of Done）

只有同时满足以下条件，任务才算完成：

- 三域不再共享一个含义过载的自由文本 `query` 进入新对话检索；
- 商户名、品类、项目、属性四类实体有明确类型和测试；
- 餐饮 `cuisine / halal` 真正影响查询结果；
- 休闲支持品类和具体服务项目两级检索；
- 酒店支持床数、房型、容量，且日期齐全才声明可订；
- `merchant_offerings` 可跨商户反查；
- 候选返回可核验的 `MatchEvidence`；
- 三语评估和 grounding 测试达标；
- shadow、灰度、关闭开关和数据库回滚路径均已验证；
- 更新 `docs/AI_NATIVE_SEARCH_DESIGN.md` 和 `docs/XIAOER_INTELLIGENCE_V1.md`，记录新契约、开关、指标、已知限制；
- OpenClaw 提交最终实施报告，列出未补齐的真实商户数据，不得用代码完成掩盖数据空缺。

---

## 14. 最后约束

本任务的核心原则是：

> 模型负责听懂用户在找“哪类东西”；结构化数据库负责证明“哪家真的有”。

不要通过换更大模型、放开自由回答或增加 RAG 掩盖数据建模和查询接口的问题。AI Native 的优势应体现为：用户不用学习“店名、菜系、菜单、服务项目、条件筛选”分别在哪个页面填写，小二哥能从一句话中拆出来，并用真实数据一次完成检索。
