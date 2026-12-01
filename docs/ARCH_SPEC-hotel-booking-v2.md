# 口岸通住宿预订与酒店详情页 V2 架构方案

> 适用范围：H5 用户端、商家后台、平台后台；技术基线为 pnpm + turbo、Fastify + Kysely + React/Vite。
> 语言范围：`zh-CN`、`ru-RU`、`kk-KZ`；本文只定义方案、契约、DDL 与验收，不包含实现代码。

> **本次授权范围（2026-11-17 陆浩确认）**
> 只改**住宿预订流程**与**酒店详情页**，并重构 H5 / 商家后台 / 平台后台的住宿部分。
> **不含代搜（人工找房、派单、报价）业务流程改造。**
> 下文 §2.4 与 P1-01 ~ P1-07 属于超出授权的备查内容，**不在本次范围，不实施**；
> 相关实现与代码改动均未发生。如后续需要，另行立项评审。

## 目录

1. 现状与携程差距对照表
2. 目标流程时序
3. 酒店详情页信息架构
4. 房型与价格模型
5. 接口契约变更清单
6. 数据模型与迁移
7. 三端页面与路由清单
8. 合规与安全
9. 分期任务清单 P0/P1/P2
10. 风险与开放问题

## 1. 现状与携程差距对照表

### 1.1 判定口径

- **已具备**：领域、接口与页面均可走通，信息足以支撑用户决策或员工操作。
- **缺失**：没有对应状态、接口或页面，不能通过前端补丁绕开。
- **不合格**：已有局部能力，但与携程式“日期驱动、价格透明、连续闭环”的体验差距明显。
- 携程仅作为流程与信息密度参照，不复制其品牌视觉、会员体系、排序算法或营销规则。

### 1.2 全旅程差距

| 环节 | 结论 | 当前能力与代码位置 | 主要差距 | V2 目标 |
|---|---|---|---|---|
| 搜索 | 不合格 | `apps/h5/src/pages/StayPage.tsx`；`GET /hotels/availability` in `apps/api/src/routes/hotels.ts` | 日期、人数、房间数、区域与筛选未形成稳定搜索条件；返回以可用房型为主，缺少酒店级聚合 | 固定搜索条件条、酒店级最低价/余量、条件可回显可分享 |
| 列表 | 不合格 | `StayPage.tsx` 酒店结果卡；公共商家资料接口 | 缺少排序、筛选抽屉、价格口径、取消政策、早餐标签、售罄原因和地图联动一致性 | 列表只展示真实可订酒店，价格注明“含税/起”，支持筛选与重排 |
| 详情 | 不合格 | `apps/h5/src/pages/HotelDetailPage.tsx` | 图片、评分、设施、地址、房型已存在，但模块稀疏；日期修改与房型选择割裂；底部按钮返回 `/stay` | 单页完成酒店决策、日期调整、房型/价格方案选择与下单 |
| 选房型 | 不合格 | `hotelRoomTypes` + `hotel_room_inventory`；`InventoryService` | 只有房型基础价/实时价，没有价格方案、早餐、取消、支付方式、库存紧张提示 | 房型折叠卡 + 价格方案行；相同房型可有多个可售方案 |
| 填单 | 缺失 | `POST /hotel-orders` 已接收联系人、人数、房间数；无独立 H5 填单页 | 用户无法核对酒店、入住日期、逐晚价、押金、政策；缺少到店时间和入住人结构 | 新增确认页，展示不可变订单摘要并在提交前二次验价验房 |
| 支付 | 不合格 | `HotelOrderService` 建 15 分钟占用；支付域与支付宝小程序承担支付 | H5 与小程序衔接、支付方式说明、倒计时、失败恢复、到店现付分流不完整 | 在线分账与到店现付两路显式选择，统一订单状态与恢复入口 |
| 确认 | 不合格 | `POST /merchant/hotel/orders/:id/confirm`；`MerchantOrdersPage.tsx` | 用户侧缺少“待商家确认/已确认/拒绝退款中”时间线；商家拒绝原因结构不足 | 支付结果不等于确认结果；订单详情展示 SLA、原因与替代方案入口 |
| 入住 | 不合格 | `POST /merchant/hotel/orders/:id/check-in`；订单状态机 | 仅商家动作，缺少核销凭证、入住须知、导航、联系保护和逾期异常 | 商家按订单核销；用户展示脱敏凭证与酒店政策，不新增明文 PII |
| 离店 | 缺失 | 状态机具备 `completed` 语义但缺少明确离店操作与自动完成策略 | 无商家离店动作、自动完成作业、押金处理结果和异常申诉窗口 | 增加 check-out/自动完成，支付押金与线下押金分别留痕 |
| 评价 | 缺失 | 酒店资料可展示 `rating`、`reviewCount`，无住宿评价写入闭环 | 评分来源不可解释，不能确认真实入住，三语评价与审核缺失 | 仅已完成订单可评价；V2 首期可先提供标签化评分，文字评价进 P1 |

### 1.3 三端现状

| 端 | 已具备 | 关键不足 | 重构边界 |
|---|---|---|---|
| H5 用户端 | 酒店发现、详情、日期查价、酒店图片/设施、地图导航 | 没有连续的详情→选方案→填单→结果→订单详情链路 | 保留 React/Vite 与现有 `apiFetch`、`AppShell`；新增住宿专用页面组件 |
| 商家后台 | `InventoryPage.tsx` 管房型/房态；`MerchantOrdersPage.tsx` 确认与入住 | 房型和房态混在单页；订单缺少今日到店、拒绝原因、离店和异常处理 | 仍由 `merchant.inventory.write` 等权限控制，仅 `category='hotel'` 可见 |
| 平台后台 | `OrdersPage.tsx`、`MerchantsPage.tsx`、商家资料与运营能力 | 住宿订单、库存健康、代搜派单、退款/分账异常没有专属工作台 | 平台只运营与审计，不代替履约商家收款或伪造库存事实 |

### 1.4 现有可复用能力

- `packages/domain-stay/src/application/hotel-order-service.ts` 已包含订单创建、价格快照、超时、确认、入住与退款相关编排，是 V2 的状态机基础。
- `packages/domain-stay/src/application/inventory-service.ts` 与 `packages/db/src/repositories/stay.ts` 已采用日库存与条件更新，应扩展而非改写为缓存库存。
- `packages/domain-stay/src/jobs/hotel-order-expire.ts` 已提供过期释放入口；V2 只补足价格方案维度与可观测性。
- `apps/api/src/routes/merchant-hotel.ts` 已有房型、房态维护接口；V2 保持旧调用兼容，新增契约走版本化扩展。
- `merchants.category='hotel'` 只表示商家大类；`category_code` 继续表示三级类目，筛选、权限与数据回填不得互相替代。

## 2. 目标流程时序

### 2.1 状态与幂等总则

- 订单主状态沿用现有 `HotelOrderStatus`，新增动作优先映射既有状态；确需新增时同时修改领域状态机、契约、DB CHECK、三端文案与测试。
- 客户端写操作统一带 `Idempotency-Key`；推荐值为 `hotel:{action}:{visitorId}:{clientRequestId}`，服务端按“作用域 + 调用者 + key”去重。
- 价格、库存、支付、分账、退款状态不得由客户端提交或推断；客户端只提交选择项与联系人密文输入。
- 任何支付成功后的失败都不得回退成“未支付”；进入待修复/退款状态，由 Outbox、作业和人工对账闭环。

### 2.2 自助预订：在线支付并分账

| 步骤 | 调用与状态 | 幂等键/一致性 | 回滚点 |
|---:|---|---|---|
| 1 | `GET /hotels/search` 提交日期、房间数、入住人数、筛选 | 只读；响应含 `searchToken` 与条件快照 | 无库存承诺，失败可重试 |
| 2 | `GET /hotels/:id/detail` + `GET /hotels/:id/offers` | 只读；offer 返回 `offerToken`、有效期、逐晚价 | 过期后重新报价，不沿用旧价 |
| 3 | `POST /hotel-orders/preview` 二次验价验房 | `preview:{visitorId}:{clientRequestId}`；不占库存 | 价变返回 `KTT_2003`，让用户确认新价 |
| 4 | `POST /hotel-orders` 创建订单并占房 | `create:{visitorId}:{clientRequestId}`；锁全部库存日，建单、占用、过期任务同事务 | 任一晚不足则整笔回滚，返回 `KTT_2001` |
| 5 | 返回 `pending_payment`、`holdExpiresAt`、订单价格快照 | 同一幂等键重复请求返回同一订单 | 客户端取消调用取消接口并释放占用 |
| 6 | `POST /hotel-orders/:id/payment-intents` 创建支付宝支付单 | `pay:{orderId}:{attemptNo}`；订单金额必须等于快照应付额 | 创建失败不释放占用，可在有效期内重试 |
| 7 | 支付宝异步通知 `POST /webhooks/alipay` | provider trade no 唯一；验签通知先落库再投 Outbox | 重复通知不得重复迁移或重复分账 |
| 8 | 支付域确认收款方为履约酒店并创建平台分账 | `split:{paymentTransactionId}:{ruleVersion}` | 分账失败不改支付事实，进入重试/告警 |
| 9 | 订单进入待商家确认，商家调用 `/confirm` | `confirm:{orderId}:{decisionVersion}` | 拒绝则进入退款编排，先逆向分账再退款 |
| 10 | 商家 `/check-in`、`/check-out`；完成后开放评价 | 每个动作按订单与版本幂等 | 异常状态只允许平台受审计地纠偏 |

### 2.3 自助预订：到店现付

| 步骤 | 调用与状态 | 幂等键/一致性 | 回滚点 |
|---:|---|---|---|
| 1–3 | 搜索、详情、offer、preview 与在线支付路径一致 | offer 明确 `paymentMode='pay_at_hotel'` | 酒店未开放该方式则 `KTT_2004` |
| 4 | `POST /hotel-orders` 携带 `paymentMode='pay_at_hotel'` | `create:{visitorId}:{clientRequestId}` | 仍须按夜占用库存，禁止只建“意向单” |
| 5 | 订单直接进入待商家确认，不创建平台支付单 | 订单记录 `amountDueAtHotelFen`，不记录虚假已支付金额 | 商家超时未确认则自动取消并释放库存 |
| 6 | 商家确认后保留库存；到店时线下向履约酒店支付 | 商家可记录“已核验线下收款”，不得上传完整卡号/证件 | 酒店拒单或超时取消，平台无退款责任 |
| 7 | 入住、离店、评价与在线路径一致 | 线下收款只留金额、方式枚举、时间与操作者审计 | 争议由平台工单处理，不伪造支付渠道凭证 |

### 2.4 运营代搜派单（超出本次范围，仅备查）

| 步骤 | 调用与状态 | 幂等键/一致性 | 回滚点 |
|---:|---|---|---|
| 1 | 用户提交 `POST /hotel-assistance-requests`，包含日期、人数、区域、预算、硬条件 | `assist-create:{visitorId}:{clientRequestId}` | 不采集证件；联系方式走现有保护端口 |
| 2 | 平台后台 `POST /ops/hotel-assistance-requests/:id/dispatch` 指派候选履约酒店 | `assist-dispatch:{requestId}:{version}` | 重新派单必须关闭上一任务并写审计 |
| 3 | 酒店回复结构化报价 `POST /merchant/hotel/assistance-tasks/:id/quote` | `assist-quote:{taskId}:{quoteVersion}` | 报价有 `expiresAt`，过期不可下单 |
| 4 | 用户接受报价 `POST /hotel-assistance-requests/:id/accept` | `assist-accept:{requestId}:{quoteId}` | 接受前再次校验商家、日期、价格与库存 |
| 5 | 系统转换为标准 `hotel_order` 与价格快照 | 转单与库存占用同事务，记录 `source='assisted'` | 占房失败保留需求单，回到重新报价 |
| 6 | 按报价的 `paymentMode` 进入在线分账或到店现付路径 | 复用标准支付、确认、退款、入住状态机 | 禁止运营创建“平台收款再转商家”路径 |

### 2.5 超时、取消与补偿

- `pending_payment` 到 `holdExpiresAt`：`hotel_order_expire` 条件更新订单并释放全部日期占用；已支付或已过期重复执行均为无副作用。
- 到店现付待确认超时：单独作业按酒店 SLA 取消订单并释放库存，通知用户重新选择；不得复用支付超时文案。
- 用户主动取消：按订单当前状态、取消政策和入住日计算；未支付直接释放，已支付先生成退款决策再执行逆向分账与退款。
- 支付成功但库存/订单推进异常：保留验签通知和支付事实，订单标记异常，5 分钟对账重试；30 分钟未修复进入平台告警。
- 商家拒绝：必须提交结构化原因；在线支付订单同日发起退款，到店现付订单直接取消；两者均释放库存并保留审计。
- 所有补偿动作携带原请求 `requestId`、业务订单号与作业 attempt，便于跨域追踪且不在日志记录明文联系人。

## 3. 酒店详情页信息架构

### 3.1 页面目标与模块顺序

1. 顶部导航：返回、酒店短标题、分享；滚动后标题吸顶，不遮挡系统安全区。
2. 图片区：主图 + 2 张缩略图 + 总数；点击进入全屏画廊，演示图叠加“演示图片”水印。
3. 酒店摘要：三语名称、评分、评价数、等级/类型、真实标签；禁止模型生成评分或卖点。
4. 地址交通：地址、距口岸/地标、地图缩略区、导航按钮；无坐标时只展示地址，不渲染空地图。
5. 设施亮点：首屏最多 6 项，展开查看全部；设施来自受控枚举，不拼接自由文本图标。
6. 搜索条件条：入住、离店、间数、人数；修改后只刷新 offers，不重载酒店静态资料。
7. 房型与价格方案：按房型分组，房型内列早餐、取消、支付方式、每晚/总价、余量和选择按钮。
8. 酒店政策：入住/离店时间、儿童、宠物、停车、押金、证件提示；未配置项明确“请向酒店确认”。
9. 预订须知：价格口径、在线支付收款主体、到店现付说明、退款与客服边界。
10. 评价摘要：V2 P0 展示可解释评分与标签；P1 增加真实订单评价列表和三语筛选。
11. 周边与推荐：P2 才启用，候选必须来自真实商家数据，不阻塞预订主流程。
12. 底部吸底栏：展示当前最低总价和“查看房型/选择”主按钮，进入填单后改为“提交订单”。

### 3.2 数据来源与降级

| 模块 | 数据来源/字段 | i18n key 前缀 | 空态与异常降级 |
|---|---|---|---|
| 导航 | `merchant.id`、`displayName` | `hotel.detail.*` | 名称缺失即视为数据错误，不展示可订入口 |
| 图片 | `gallery[].url/type/isDemo/alt`、`coverUrl` | `hotel.gallery.*` | 无图显示品牌中性占位；禁止拿未授权网络图补位 |
| 摘要 | `rating`、`reviewCount`、`hotelClass`、`tags[]` | `hotel.summary.*` | 无评分显示“暂无评分”，不得显示 `0.0` 冒充评分 |
| 地址 | `addressText`、`longitude`、`latitude`、`distanceLabels[]` | `hotel.location.*` | 无坐标隐藏导航；无距离不显示“未知米” |
| 设施 | `facilities[].code/availability/note` | `hotel.facility.{code}` | 无结构化设施显示“设施信息待完善”，保留咨询入口 |
| 条件条 | query 中 `checkIn/checkOut/roomCount/guestCount` | `hotel.searchBar.*` | 非法日期在本地阻止提交；服务端仍做最终校验 |
| 房型 | `roomTypeId/name/images/bed/capacity/area/smoking/window` | `hotel.room.*` | 房型资料缺项用短横线，不隐藏真实库存/价格状态 |
| 价格方案 | `offerId/ratePlanId/nightlyPrices/total/meal/cancel/paymentMode/availableRooms` | `hotel.offer.*` | offer 过期自动刷新；刷新失败保留静态房型并禁用选择 |
| 政策 | `policies.checkInTime/checkOutTime/pet/child/parking/deposit` | `hotel.policy.*` | 单项缺失显示“请向酒店确认”，不推断默认政策 |
| 须知 | 后端规则版本 + 本地三语说明 | `hotel.bookingNotice.*` | 规则接口失败时显示保守通用说明并禁止在线支付 |
| 评价 | `ratingBreakdown/reviewTags/reviews` | `hotel.review.*` | 无真实评价只显示“暂无评价”，不放演示评价 |
| 吸底栏 | 当前选中 offer 或所有 offer 最低总价 | `hotel.bottomBar.*` | 无可售 offer 显示“当前日期已售罄”与“修改日期” |

### 3.3 接口投影原则

- `GET /hotels/:id/detail` 返回酒店静态与低频信息，可按 `locale` 缓存；不得混入可过期价格。
- `GET /hotels/:id/offers` 返回日期相关房型、价格方案和 `offerToken`；响应携带 `pricedAt`、`expiresAt`、`currency='CNY'`。
- 图片对象必须包含来源类型；种子或演示素材写 `isDemo=true`，H5 和后台预览都显示可识别标记。
- 三语名称采用服务端 locale 投影并提供受控回退链：请求语言 → `zh-CN` → 商家原始名称；页面不得自行猜译。
- `nightlyPrices` 与 `totalPriceFen` 同时返回，前端只格式化不重算；税费、押金、平台优惠分别列示。
- offer 的 `availableRooms` 可按产品策略返回精确值或“紧张”阈值，但下单仍以数据库锁内校验为准。

### 3.4 390px 布局约束

- 以 CSS viewport 宽 `390px` 为验收基准，同时覆盖 `360px`；正文左右边距 16px，卡片内边距 12px，触控高度不低于 44px。
- 首屏目标：看见图片、酒店名/评分、位置摘要和搜索条件条；设施详情不得把房型入口推到三屏之后。
- 房型卡单列布局，价格与选择按钮右对齐；俄语、哈语长词允许两行，不以固定宽度截断关键信息。
- 底部吸底栏加 `env(safe-area-inset-bottom)`，页面内容预留同等高度；弹窗不得覆盖浏览器返回手势区域。
- 日期选择器使用全宽底部抽屉；房间/人数选择使用步进器，所有值同步到 URL query，刷新后可恢复。
- 图片使用固定比例容器避免 CLS；低清占位先显示，失败后切换中性占位，不循环重试第三方 URL。
- 金额保持人民币分转元的统一格式化；总价优先，单晚均价次要，禁止只突出一个低价夜误导用户。
- 可访问性要求：图片 alt、按钮可读名称、错误与价格变化使用 `aria-live`，颜色不是售罄/可订的唯一表达。

## 4. 房型与价格模型

### 4.1 决策：引入轻量 `rate_plan`

- 结论：**引入**。原因是“同一房型 + 不同早餐/取消/支付方式”是详情页可售单元，继续把规则塞入 `hotel_room_types` 会导致复制房型与库存碎片化。
- `room_type` 表示物理房型和共享库存池；`rate_plan` 表示销售条件；库存仍只按 `room_type + date` 管理，避免多个价格方案各自扣房造成超卖。
- P0 不建设收益管理、渠道价、会员价、套餐引擎；只支持固定规则 + 逐日售卖价覆盖，保持半天级任务可交付。
- 每个现有 active 房型回填一个 `STANDARD` 价格方案，行为与旧接口一致；旧客户端继续读取房型基础价或日库存价。

### 4.2 最小 DDL（方案级）

```sql
CREATE TABLE hotel_rate_plans (
  id uuid PRIMARY KEY,
  merchant_id uuid NOT NULL REFERENCES merchants(id),
  room_type_id uuid NOT NULL REFERENCES hotel_room_types(id),
  code text NOT NULL,
  status text NOT NULL CHECK (status IN ('active','archived')),
  meal_type text NOT NULL CHECK (meal_type IN ('none','breakfast')),
  breakfast_count smallint NOT NULL DEFAULT 0 CHECK (breakfast_count >= 0),
  cancellation_policy_code text NOT NULL,
  payment_mode text NOT NULL CHECK (payment_mode IN ('online_split','pay_at_hotel')),
  price_adjustment_fen bigint NOT NULL DEFAULT 0,
  min_nights smallint NOT NULL DEFAULT 1 CHECK (min_nights >= 1),
  max_nights smallint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_type_id, code)
);

CREATE TABLE hotel_rate_plan_translations (
  rate_plan_id uuid NOT NULL REFERENCES hotel_rate_plans(id),
  locale text NOT NULL CHECK (locale IN ('zh-CN','ru-RU','kk-KZ')),
  name text NOT NULL,
  cancellation_summary text,
  PRIMARY KEY (rate_plan_id, locale)
);
```

- `cancellation_policy_code` P0 使用受控枚举，如 `non_refundable`、`free_before_18_local_day_before`、`manual_review`；规则解释由领域服务固定实现。
- 不单建逐日 rate inventory 表：P0 offer 价 = `hotel_room_inventory.price_fen + price_adjustment_fen`，并按 nights 汇总。
- 若 P1 需要节假日方案差价，再增加 `hotel_rate_plan_prices(rate_plan_id, inventory_date, adjustment_fen, closed)`，不改共享库存结构。

### 4.3 与现有模型兼容

| 现有对象 | 保留语义 | V2 扩展 | 兼容策略 |
|---|---|---|---|
| `hotel_room_types` | 物理房型、容量、床型、押金、基础状态 | 增加面积、窗型、吸烟、房型图片等可选展示字段 | 旧字段不改名；新增字段 nullable 后回填 |
| `hotel_room_type_translations` | 三语房型名称/描述 | 可补卖点短文，但不得承载价格政策 | locale 主键与回退链保持不变 |
| `hotel_room_inventory` | 房型日总量、可用、占用、日价格 | 增加 `version` 或复用条件更新实现乐观校验 | 共享给该房型全部 rate plan |
| `hotel_orders` | 订单主状态、金额、佣金、价格快照 | 增加 `rate_plan_id`、`payment_mode`、取消政策快照、来源 | 历史订单允许 `rate_plan_id IS NULL`，按 legacy 展示 |

### 4.4 Offer 与订单快照

- offer 唯一定位为 `merchantId + roomTypeId + ratePlanId + checkIn + checkOut + roomCount + guestCount + pricedAt`，服务端签发不可伪造 `offerToken`。
- `offerToken` 只用于防篡改和重放窗口，不代替下单事务内重新读取库存与价格；默认有效期 5 分钟。
- 订单快照至少保存逐日基础价、方案调整、房间数、早餐、取消政策、支付方式、押金、总应付、币种与规则版本。
- 取消政策与佣金规则都按下单时版本固化；后续后台改规则不得影响历史订单解释和退款计算。
- `nightly_price_fen` 仅作兼容展示，不再作为总价的唯一推导来源；总额以逐日快照聚合为准。

### 4.5 防超卖规则

- 事务内按日期升序 `SELECT ... FOR UPDATE` 锁定 `hotel_room_inventory`，统一顺序避免死锁；缺任何一晚即整单失败。
- 条件必须同时满足：行存在、房型 active、方案 active、`available_rooms >= roomCount`、日期未关闭、入住晚数符合方案限制。
- 扣减使用 `available_rooms -= roomCount`、`held_rooms += roomCount`；支付成功只将 `held_rooms` 转为隐含已售，不把可用量二次扣减。
- 未支付取消/过期恢复可用量；已支付退款仅在政策允许且未入住时恢复，并限制 `available_rooms <= total_rooms - held_rooms`。
- 商家批量改库存不得把 `total_rooms` 调低到已售 + held 以下；冲突返回 `KTT_2002` 并显示受影响日期。
- 所有库存作业使用订单状态条件 + 幂等记录；重复过期、重复取消、重复回调不得重复释放或重复确认。
- 缓存、搜索索引和前端余量均非库存真相；唯一真相是 PostgreSQL 事务内的日库存行。

## 5. 接口契约变更清单

### 5.1 公共/H5 接口

| 变更 | 方法与路径 | 鉴权 | 核心请求/响应 | 幂等 | §7.4 新增 |
|---|---|---|---|---|---|
| 新增 | `GET /hotels/search` | 匿名 visitor | query：日期、人数、间数、区域、筛选、排序；响应：酒店级最低总价、可售房型数、标签、分页 | 否 | 否，属 §7.3 |
| 扩展 | `GET /hotels/availability` | 匿名 visitor | 保留旧字段；补 `roomCount/guestCount` 与酒店级聚合，标记 deprecated 后由 search 替代 | 否 | 否 |
| 新增 | `GET /hotels/:id/detail` | 匿名 visitor | 酒店静态资料、图片来源、设施、政策、三语投影 | 否 | 否，属 §7.3 |
| 新增 | `GET /hotels/:id/offers` | 匿名 visitor | query：日期/人数/间数；响应：房型、rate plan、逐晚价、总价、余量、`offerToken` | 否 | 否，属 §7.3 |
| 新增 | `POST /hotel-orders/preview` | 匿名 visitor | `offerToken` + 选择项；响应：最新价格、变化项、政策与短期 `previewToken` | 是 | 否，属 §7.3 |
| 扩展 | `POST /hotel-orders` | 匿名 visitor | 增 `previewToken/ratePlanId/paymentMode/arrivalTime`; 响应增快照、倒计时、下一步 | 是，必填 | 否 |
| 新增 | `POST /hotel-orders/:id/payment-intents` | 订单所有者 | 响应支付宝小程序拉起参数、收款主体展示名、过期时间 | 是，必填 | 否，属 §7.3/支付契约 |
| 新增 | `POST /hotel-orders/:id/cancel` | 订单所有者 | 请求取消原因；响应退款预估或取消结果 | 是，必填 | 否，属 §7.3 |
| 新增 | `GET /hotel-orders/:id` | 订单所有者 | 订单摘要、状态时间线、支付/退款、酒店政策、操作列表 | 否 | 否，属 §7.3 |
| 新增 | `POST /hotel-orders/:id/reviews` | 已完成订单所有者 | 标签评分；P1 增文字；响应审核状态 | 是，必填 | 否，属 §7.3 |
| 新增 | `POST /hotel-assistance-requests` | 匿名 visitor | 结构化需求与受保护联系人；响应需求单与 SLA | 是，必填 | 否，属 §7.3 |
| 新增 | `POST /hotel-assistance-requests/:id/accept` | 需求所有者 | `quoteId`；响应转换后的标准订单 | 是，必填 | 否，属 §7.3 |

### 5.2 商家后台接口

| 变更 | 方法与路径 | 鉴权 | 核心请求/响应 | 幂等 | §7.4 新增 |
|---|---|---|---|---|---|
| 保留 | `GET /merchant/hotel/room-types` | merchant hotel | 房型列表，增资料完整度与 rate plan 数 | 否 | 否，扩展既有 |
| 扩展 | `POST /merchant/hotel/room-types` | `merchant.inventory.write` | 增展示字段；金额仍为分；三语翻译按独立对象写入 | 是，必填 | 否，扩展既有 |
| 扩展 | `DELETE /merchant/hotel/room-types/:id` | `merchant.inventory.write` | active 方案或未来订单存在时仅归档，不物理删除 | 是 | 否，扩展既有 |
| 新增 | `PATCH /merchant/hotel/room-types/:id` | `merchant.inventory.write` | 部分更新房型与翻译，带 `version` 防覆盖 | 是，必填 | **是** |
| 新增 | `GET /merchant/hotel/rate-plans` | merchant hotel | 按房型返回方案及三语名称 | 否 | **是** |
| 新增 | `POST /merchant/hotel/rate-plans` | `merchant.inventory.write` | 创建早餐/取消/支付方案 | 是，必填 | **是** |
| 新增 | `PATCH /merchant/hotel/rate-plans/:id` | `merchant.inventory.write` | 更新规则与状态；历史订单不受影响 | 是，必填 | **是** |
| 保留 | `GET /merchant/hotel/inventory` | `merchant.inventory.write` | 增已售、held、可调上限与版本 | 否 | 否，扩展既有 |
| 扩展 | `PUT /merchant/hotel/inventory` | `merchant.inventory.write` | 日期范围 ≤31 天；增 `expectedVersion`、关闭售卖 | 是，必填 | 否，扩展既有 |
| 扩展 | `GET /merchant/hotel/orders` | merchant hotel | 增到店日期、支付方式、来源、确认 SLA、今日视图筛选 | 否 | 否，扩展既有 |
| 扩展 | `POST /merchant/hotel/orders/:id/confirm` | merchant order write | decision 为 confirm/reject；reject 必须结构化原因 | 是，必填 | 否，扩展既有 |
| 保留 | `POST /merchant/hotel/orders/:id/check-in` | merchant order write | 增核销方式与操作者，不传证件原文 | 是，必填 | 否 |
| 新增 | `POST /merchant/hotel/orders/:id/check-out` | merchant order write | 离店时间、押金处理枚举、备注 | 是，必填 | **是** |
| 新增 | `GET /merchant/hotel/assistance-tasks` | merchant hotel | 待报价/已报价任务列表 | 否 | **是** |
| 新增 | `POST /merchant/hotel/assistance-tasks/:id/quote` | merchant order write | 房型、方案、有效期、库存确认、支付方式 | 是，必填 | **是** |

### 5.3 平台后台接口

| 方法与路径 | 鉴权 | 用途 | 幂等 | 归属 |
|---|---|---|---|---|
| `GET /ops/hotel/orders` | `ops.hotel.read` | 跨商家订单、退款、确认超时、支付异常筛选 | 否 | §7.5 新增 |
| `GET /ops/hotel/inventory-health` | `ops.hotel.read` | 未来 30 天缺价、零库存、超 12h 未更新 | 否 | §7.5 新增 |
| `GET /ops/hotel-assistance-requests` | `ops.hotel.dispatch` | 代搜需求池与 SLA | 否 | §7.5 新增 |
| `POST /ops/hotel-assistance-requests/:id/dispatch` | `ops.hotel.dispatch` | 指派/改派履约酒店 | 是，必填 | §7.5 新增 |
| `POST /ops/hotel/orders/:id/manual-transition` | `ops.hotel.override` | 仅白名单异常纠偏，必须原因与工单号 | 是，必填 | §7.5 新增 |
| `GET /ops/hotel/audit` | `audit.read` | 查询订单、库存、报价、退款、分账审计 | 否 | §7.5 新增 |

### 5.4 响应与错误码

- 所有成功响应继续使用现有 envelope，金额字段以 `Fen` 结尾，时间为 ISO 8601，日期为 `YYYY-MM-DD`，locale 只允许三语枚举。
- 沿用 `KTT_1000` 参数错误、`KTT_1003` 资源不存在、`KTT_2001` 房态不足；新增码必须进入 `packages/contracts`，不得只写路由字符串。
- 建议新增：`KTT_2002 INVENTORY_CONFLICT`、`KTT_2003 OFFER_CHANGED`、`KTT_2004 PAYMENT_MODE_UNAVAILABLE`、`KTT_2005 OFFER_EXPIRED`。
- 建议新增：`KTT_2006 CANCELLATION_NOT_ALLOWED`、`KTT_2007 ORDER_ACTION_NOT_ALLOWED`、`KTT_2008 MERCHANT_CONFIRM_TIMEOUT`。
- 409 用于库存/版本/状态冲突，410 用于 offer 或报价过期，422 用于日期/人数/政策不满足，429 用于限流。
- 幂等冲突必须返回原资源或明确 key 被不同 payload 占用；不得悄悄创建第二张订单或第二笔支付单。
- OpenAPI、Zod schema、领域 command、前端类型必须同一任务更新；§7.4 新增项需补回主规约的商家契约清单。

## 6. 数据模型与迁移

### 6.1 新表

| 表 | 关键字段 | 索引/约束 | 用途 |
|---|---|---|---|
| `hotel_rate_plans` | `merchant_id/room_type_id/code/status/meal_type/cancellation_policy_code/payment_mode/price_adjustment_fen` | unique `(room_type_id, code)`；索引 `(merchant_id,status)` | 房型下的可售价格方案 |
| `hotel_rate_plan_translations` | `rate_plan_id/locale/name/cancellation_summary` | PK `(rate_plan_id,locale)` | 三语方案名称和取消摘要 |
| `hotel_assistance_requests` | visitor、受保护联系人、日期、人数、预算、条件、状态、SLA | 索引 `(status,created_at)`；联系人仅 ciphertext/hash | 运营代搜需求主单 |
| `hotel_assistance_tasks` | `request_id/merchant_id/status/dispatched_at/closed_at/version` | active task 条件唯一；索引 `(merchant_id,status)` | 平台对履约酒店的派单 |
| `hotel_assistance_quotes` | task、房型、方案、金额、有效期、支付方式、状态 | 索引 `(task_id,status,expires_at)` | 商家结构化报价与转单依据 |
| `hotel_order_reviews` | `order_id/visitor_id/ratings/tags/text/status` | unique `order_id`；索引 `(merchant_id,status,created_at)` | 真实入住后评价；文字字段 P1 启用 |

### 6.2 现有表扩展

| 表 | 新列 | 约束与默认 | 回填策略 |
|---|---|---|---|
| `hotel_room_types` | `area_sqm/window_type/smoking_policy/image_urls/profile_version` | 展示字段 nullable；`profile_version default 1` | 历史行版本设 1；图片空数组且不得自动抓图 |
| `hotel_room_inventory` | `version/closed/updated_by/updated_at` | `version default 1`、`closed default false` | 现有行回填版本 1；不改变数量 |
| `hotel_orders` | `rate_plan_id/payment_mode/source/offer_snapshot/cancellation_policy_snapshot/arrival_time/confirmed_at/checked_out_at` | 历史兼容均 nullable；新单由应用校验必填 | 历史 `source='legacy'`；支付方式按支付交易存在性推导一次 |
| `hotel_orders` | `merchant_confirmation_expires_at/rejection_reason_code/refund_reason_code` | reason 使用受控枚举 | 历史不回填 SLA，展示为无 SLA 旧单 |
| `hotel_orders` | `assistance_request_id` | nullable FK | 仅代搜转单写入，不反推历史 |

### 6.3 索引与一致性

- `hotel_room_inventory(room_type_id, inventory_date)` 必须保持唯一；另建 `(merchant_id, inventory_date)` 支撑酒店级搜索聚合。
- `hotel_orders(visitor_id, created_at desc)`、`hotel_orders(merchant_id, check_in, status)` 支撑用户订单与商家今日到店。
- `hotel_orders(hold_expires_at)` 使用待支付状态条件索引；确认超时使用 `merchant_confirmation_expires_at` 条件索引。
- `hotel_rate_plans(room_type_id,status)` 支撑 offers；归档方案保留 FK，不允许物理删除历史引用。
- JSON 快照只保存下单事实，不作为搜索过滤主索引；高频过滤字段必须落普通列。
- 新外键先 `NOT VALID` 添加并回填校验，再 `VALIDATE CONSTRAINT`，降低长事务风险。

### 6.4 迁移顺序

1. migration A：创建 rate plan、翻译、代搜、报价、评价表；新增 nullable 列和非阻塞索引。
2. 发布兼容应用：旧接口仍读 room type/inventory，新写入可双写 `payment_mode/source/offer_snapshot`。
3. 数据回填：每个 active/archived 房型各建一个 `STANDARD` 方案；三语名称回退为房型名 + 标准价。
4. 校验回填：房型与默认方案一一对应；订单金额与既有 `price_snapshot` 保持不变。
5. 开启 `HOTEL_RATE_PLAN_READ`：offers 优先读方案；无方案时临时生成 legacy 投影并告警。
6. 开启 `HOTEL_BOOKING_V2_WRITE`：新订单要求 `rate_plan_id/payment_mode`，旧路由仍可创建 legacy 单至灰度结束。
7. 开启三端新页面与新作业；观察库存冲突、订单转化、支付和退款对账至少 7 天。
8. 下一冻结版本再收紧新单约束；不删除旧列，待主规约确认后另立破坏性迁移。

### 6.5 可回滚设计

- 回滚顺序：先关 H5 V2 入口和代搜转单，再关新写开关，最后回滚应用；表、列与回填数据保留。
- `STANDARD` 方案是兼容附加数据，回滚不需要删除；旧逻辑继续使用 `hotel_room_inventory.price_fen`。
- 新订单已写 `rate_plan_id` 时，旧应用忽略 nullable 新列；价格解释仍由原 `price_snapshot` 保证。
- 不允许 rollback SQL 删除已产生业务引用的表；需要清理时仅归档、停写、后续版本离线处理。
- 作业回滚前先停止领取新任务，再等待在途任务完成；重复执行依赖幂等保证无二次释放。

### 6.6 代码与测试清单影响

- `packages/db/src/repositories/stay.ts`：增加 rate plan、offer 查询、checkout、代搜报价仓储；现有 inventory/order 方法保持签名兼容或新增 V2 方法。
- `packages/domain-stay/src/ports/index.ts`：新增 `RatePlanRepositoryPort`、assistance ports 和快照类型；金额仍为整数分。
- `packages/domain-stay/src/application/room-type-service.ts`：房型归档时联动归档 active rate plan，不删除历史。
- `packages/domain-stay/src/application/hotel-order-service.ts`：接收 preview/offer 结果、固化规则快照、区分支付模式与确认 SLA。
- `packages/db` 的 migrator 测试预期表清单必须加入 6 张新表；若测试按固定总数断言，同步增加表数。
- migration 测试必须覆盖：全新建库、从当前最新版本升级、重复启动不重复执行、FK/unique/check 生效。
- 集成测试必须覆盖历史 legacy 订单可读、新单 V2 可读、回滚旧应用不因新增 nullable 列失败。

## 7. 三端页面与路由清单

### 7.1 H5 用户端

| 路由 | 文件 | 改动点 | 新增/拆分组件 |
|---|---|---|---|
| `/stay` | `apps/h5/src/pages/StayPage.tsx` | 重构为搜索入口 + 酒店级结果；URL 保存日期/人数/间数/筛选/排序 | `HotelSearchBar`、`HotelFilterSheet`、`HotelResultCard`、`HotelSortSheet` |
| `/stay/hotels/:id` | `apps/h5/src/pages/HotelDetailPage.tsx` | 按第 3 章重排；静态详情与 offers 分请求；底部选择栏 | `HotelGallery`、`HotelSummary`、`FacilityGrid`、`StayConditionBar`、`RoomOfferGroup` |
| `/stay/hotels/:id/gallery` | 新建 `apps/h5/src/pages/HotelGalleryPage.tsx` | 全屏图片、分类、演示水印、失败占位 | `GalleryViewer`、`DemoAssetBadge` |
| `/stay/booking/confirm` | 新建 `apps/h5/src/pages/HotelBookingConfirmPage.tsx` | preview、联系人、到店时间、费用明细、政策确认 | `BookingSummary`、`GuestContactForm`、`PriceBreakdown`、`PolicyConsent` |
| `/stay/orders/:id/result` | 新建 `apps/h5/src/pages/HotelOrderResultPage.tsx` | 支付后查询真实状态；区分待确认、已确认、退款中 | `OrderStatusHero`、`ConfirmationTimeline` |
| `/stay/orders/:id` | 新建 `apps/h5/src/pages/HotelOrderDetailPage.tsx` | 状态时间线、取消/退款、导航、入住须知、评价入口 | `OrderTimeline`、`OrderActionBar`、`RefundSummary` |
| `/stay/assist` | 新建 `apps/h5/src/pages/HotelAssistancePage.tsx` | 结构化代搜需求、预算和硬条件；不收集证件 | `AssistanceForm`、`AssistanceStatusCard` |
| `/stay/orders/:id/review` | 新建 `apps/h5/src/pages/HotelReviewPage.tsx` | 已完成订单标签评分；P1 文字评价 | `RatingSelector`、`ReviewTagPicker` |

### 7.2 H5 共享层

- 在 `apps/h5/src/App.tsx` 或现有路由入口注册页面；受保护订单页使用 visitor/支付宝身份校验，不靠前端隐藏。
- 在 `apps/h5/src/lib` 增加住宿 query 编解码与金额/日期展示函数，禁止页面各自重算总价或时区日期。
- API 类型优先由 `packages/contracts` 生成/导入；页面不重复声明与服务端漂移的 hotel/order interface。
- `packages/i18n` 增 `hotel.search.*`、`hotel.offer.*`、`hotel.booking.*`、`hotel.order.*`、`hotel.assistance.*`、`hotel.review.*`。
- 埋点：`hotel_search_view`、`hotel_filter_apply`、`hotel_detail_view`、`hotel_offer_select`、`hotel_preview_change`、`hotel_order_submit`、`hotel_payment_result`。

### 7.3 商家后台

| 路由 | 文件 | 改动点 | 新增/拆分组件 |
|---|---|---|---|
| `/merchant/hotel/overview` | 新建 `apps/admin/src/pages/MerchantHotelOverviewPage.tsx` | 今日到店/离店、待确认、库存告警、代搜待报价 | `HotelKpiCards`、`TodayArrivalList`、`InventoryAlerts` |
| `/merchant/inventory` | `apps/admin/src/pages/InventoryPage.tsx` | 拆出房型、价格方案、日历房态三个页签；保留旧路由 | `RoomTypeTable`、`RatePlanTable`、`InventoryCalendar` |
| `/merchant/hotel/room-types/:id` | 新建 `MerchantRoomTypeEditPage.tsx` | 三语资料、图片、容量、床型、设施与状态 | `RoomTypeForm`、`TranslationTabs`、`DemoImageNotice` |
| `/merchant/hotel/rate-plans/:id` | 新建 `MerchantRatePlanEditPage.tsx` | 早餐、取消、支付方式、差价、最少晚数 | `RatePlanForm`、`CancellationPolicyPreview` |
| `/merchant/orders` | `apps/admin/src/pages/MerchantOrdersPage.tsx` | 增今日到店、待确认、退款、已离店筛选和订单抽屉 | `MerchantHotelOrderTable`、`OrderDecisionModal` |
| `/merchant/hotel/orders/:id` | 新建 `MerchantHotelOrderDetailPage.tsx` | 确认/拒绝、入住、离店、线下收款留痕、审计时间线 | `CheckInPanel`、`CheckOutPanel`、`MerchantOrderTimeline` |
| `/merchant/hotel/assistance` | 新建 `MerchantHotelAssistancePage.tsx` | 接收代搜任务并提交结构化报价 | `AssistanceTaskTable`、`QuoteEditor` |

- `apps/admin/src/lib/rbac.ts` 增住宿菜单与权限；必须同时满足员工权限和绑定商家 `category='hotel'`。
- `category_code` 只用于酒店细分类或运营筛选，不得替代 `category` 做房态菜单门控。

### 7.4 平台后台

| 路由 | 文件 | 改动点 | 新增/拆分组件 |
|---|---|---|---|
| `/ops/hotels` | 新建 `apps/admin/src/pages/HotelsPage.tsx` | 酒店资料完整度、在线状态、支付能力、库存新鲜度 | `HotelOpsTable`、`HotelHealthDrawer` |
| `/ops/hotel-orders` | `apps/admin/src/pages/OrdersPage.tsx` 增住宿视图或新建专页 | 跨酒店订单、确认超时、退款/分账异常 | `OpsHotelOrderTable`、`PaymentReconcileBadge` |
| `/ops/hotel-orders/:id` | 新建 `OpsHotelOrderDetailPage.tsx` | 全链路审计、支付、分账、退款与人工纠偏 | `AuditTimeline`、`ManualTransitionDialog` |
| `/ops/hotel-inventory-health` | 新建 `HotelInventoryHealthPage.tsx` | 缺价、零库存、12h 未更新、批量提醒 | `InventoryHealthTable`、`HealthRuleLegend` |
| `/ops/hotel-assistance` | 新建 `HotelAssistanceDispatchPage.tsx` | 需求池、候选酒店、派单/改派、SLA | `DispatchBoard`、`MerchantCandidateDrawer` |
| `/ops/hotel-reviews` | 新建 `HotelReviewModerationPage.tsx` | P1 文字评价审核、申诉与隐藏原因 | `ReviewModerationTable` |

### 7.5 前端共性约束

- H5 必须三语；商家/平台后台本期可保持中文操作界面，但展示给用户的酒店、房型、方案内容必须维护三语完整度。
- 所有页面使用统一 loading、empty、error、stale 四态；库存 stale 时允许看静态资料但禁止提交订单。
- Ant Design 后台组件与现有设计体系复用，不引入新重量级 UI 库；H5 复用 `packages/ui` 与现有按钮/壳层。
- 演示商家、演示订单和演示图片在列表、详情、导出均显示“演示”标识，生产数据筛选默认排除演示。
- 页面操作能力从接口返回 `allowedActions` 投影，前端按钮隐藏仅作体验，服务端 RBAC 与状态机仍是最终边界。

## 8. 合规与安全

### 8.1 PII 与数据最小化

- V2 不新增身份证件号、护照照片、银行卡号、完整住客名单等 PII 字段；证件核验由履约酒店依法在线下完成。
- 联系人仅沿用现有 `ContactProtectorPort` 写入 ciphertext 与必要查询 hash，不允许明文落库、日志、埋点、审计 payload 或错误详情。
- H5 表单在提交后不写 `localStorage`；仅允许内存态短暂保存，页面离开或订单创建完成即清理。
- 到店时间、特殊要求必须有长度和内容限制；自由文本进入后台前做控制字符过滤，展示时按纯文本处理。
- 数据导出默认脱敏；只有受权角色在明确业务场景下可临时解密联系人，操作写不可变审计。
- 评价不得包含联系方式、证件、支付凭证；P1 文字评价需敏感信息检测、审核和用户删除/申诉机制。

### 8.2 收款与分账红线

- 在线支付交易的**收款方必须是实际履约酒店商家**；平台只能按签约规则作为分账接收方，不得先收用户本金再转给酒店。
- `paymentMode='online_split'` 只有在酒店支付宝商户能力、类目、分账签约和外籍支付链路均验证通过后开放。
- 未通过审批或能力检查时只允许 `pay_at_hotel`/人工确认与商家直收，页面不得宣称“平台在线支付闭环”。
- 支付单创建前校验 `merchant_id` 与履约订单一致；任何运营改派必须在创建支付单前完成，支付后不可换收款主体。
- 退款顺序固定为：查询分账 → 撤销可逆分账/登记逆向 → 向原支付渠道退款 → 更新订单；不可直接只改订单状态。
- 每日对账满足 `交易金额 = 商家实收 + 平台分账 + 其他合法履约方 + 已退款/待逆向项`；不平即停止新分账并告警。

### 8.3 库存、价格与状态安全

- 下单事务按日期升序锁库存行，校验全部日期后一次扣减；不存在“先扣部分日期再补偿”的正常路径。
- `offerToken`、`previewToken` 需服务端签名、绑定 visitor/酒店/日期/人数/金额与过期时间；篡改返回 422，不泄露签名细节。
- 15 分钟库存占用沿用现有作业；支付模式、酒店确认 SLA 需分别设置过期作业，避免同一超时规则误释放已支付库存。
- 过期释放必须使用订单状态条件更新与同事务库存恢复；作业重复领取、重试和并发取消均不得二次释放。
- 商家改库存带版本号；更新后的总量不得低于已售 + held，平台人工调整同样受该数据库不变量约束。
- LLM、运营备注、前端缓存不得生成或覆盖价格、余量、订单状态、支付金额和允许动作。

### 8.4 鉴权、授权与限流

| 接口族 | 身份边界 | 建议限流 |
|---|---|---|
| 搜索/详情/offers | visitor + IP hash | 搜索 30/min，详情 60/min，offers 30/min |
| preview/建单 | visitor + 设备/会话 | preview 10/min，建单 5/10min；按酒店与 visitor 双维度 |
| 支付意图/取消/评价 | 订单所有者 | 支付意图 5/order/15min；取消 3/order/min；评价 2/order/day |
| 商家库存/订单动作 | staff session + merchant scope + permission | 库存写 60/min；状态动作 20/min；批量范围 ≤31 天 |
| 平台派单/纠偏 | staff session + ops permission | 20/min；人工纠偏 5/user/hour 并强制二次确认 |
| Webhook | provider 验签 + IP 不作为唯一依据 | 全局容量保护；按 trade no 去重，不以限流丢弃合法回调 |

- 商家接口必须用绑定 `merchantId` 覆盖客户端参数，禁止通过 body/query 操作其他商家资源。
- 平台后台权限拆分 `read/dispatch/override/audit`，默认最小权限；纠偏和联系人解密不可共用普通运营权限。
- 登录态 Cookie、CSRF、CORS、CSP 沿用平台统一安全策略；支付跳转参数不得包含联系人或内部佣金信息。

### 8.5 不可变审计与可观测性

- 对建单、库存扣减/释放、验签回调、分账、退款、商家确认/拒绝、入住/离店、运营派单/纠偏记录 append-only 审计。
- 审计记录包含 `requestId/actorType/actorIdHash/orderId/action/fromStatus/toStatus/reasonCode/occurredAt`，敏感字段只保存摘要或 hash。
- 应用角色无 UPDATE/DELETE 审计权限；如现有审计表不能物理保证不可变，至少使用独立数据库角色和定期完整性校验。
- 指标：库存锁冲突率、超卖拒绝率、offer 变价率、支付成功到确认耗时、确认超时率、退款耗时、分账失败率。
- 告警：支付成功 5 分钟未推进、退款 30 分钟未提交、分账重试超阈值、库存 12 小时未更新、同商家连续拒单。
- 日志统一脱敏；禁止输出支付宝原始 notify 全文、联系人、支付凭证、签名密钥、完整外部交易响应。

### 8.6 演示与内容合规

- 演示数据使用专用 `is_demo`/种子标识；图片叠加“演示图片”，不得使用易被误认成真实酒店现场的无标识素材。
- 商家上传图片需确认拥有使用权；服务端只保存授权来源，不从第三方酒店平台抓取图片或评价。
- 三语翻译由商家/运营确认后发布；机器翻译只能作为草稿并标状态，不得自动覆盖已审核文本。
- 酒店星级、评分、距离、最低价必须有字段来源和更新时间；无法证明时不展示，不用营销文案替代事实。

## 9. 分期任务清单 P0/P1/P2

### 9.1 P0：可用预订闭环

| ID | 范围 | 涉及文件 | 验收标准 | 依赖 | 改动量 |
|---|---|---|---|---|---|
| P0-01 | rate plan 与订单扩展 migration | `packages/db/migrations/*hotel_booking_v2*.sql` | 新库/升级均成功；默认方案可回填；可重复启动 | 无 | 0.5d |
| P0-02 | DB 类型与 migrator 表清单 | `packages/db/src/*`、`migrator.test.ts` | 新表类型可编译；固定表清单断言更新 | P0-01 | 0.25d |
| P0-03 | rate plan 仓储与 port | `packages/db/src/repositories/stay.ts`、`packages/domain-stay/src/ports/index.ts` | 可按酒店/房型读 active 方案；归档可追溯 | P0-01 | 0.5d |
| P0-04 | offer 领域投影 | `packages/domain-stay/src/application/*` | 逐晚价、总价、早餐/取消/支付方式确定性输出 | P0-03 | 0.5d |
| P0-05 | 详情与 offers 契约 | `packages/contracts`、`apps/api/src/routes/hotels.ts` | 三语详情与日期 offers 通过契约测试 | P0-04 | 0.5d |
| P0-06 | preview 二次验价 | `packages/contracts`、`apps/api/src/routes/hotel-orders.ts` | 价变返回 `KTT_2003`；过期返回 `KTT_2005` | P0-04 | 0.5d |
| P0-07 | V2 建单与快照 | `hotel-order-service.ts`、`hotel-orders.ts` | 锁库存、建单、快照、过期任务同事务；重复请求同单 | P0-06 | 0.5d |
| P0-08 | 到店现付分支 | `hotel-order-service.ts`、订单契约 | 不创建支付单；待确认超时可释放库存 | P0-07 | 0.5d |
| P0-09 | 在线支付意图与红线校验 | `domain-payment`、支付路由/适配器 | 收款主体为履约酒店；平台仅分账接收 | P0-07 | 0.5d |
| P0-10 | 退款逆向与对账告警 | `domain-payment`、jobs、审计 | 先逆向分账再退款；不平停止新分账 | P0-09 | 0.5d |
| P0-11 | 商家 checkout 动作 | `order-status.ts`、`merchant-hotel-orders.ts` | 已入住可离店；重复动作幂等；写审计 | P0-07 | 0.25d |
| P0-12 | H5 搜索/列表重构 | `StayPage.tsx`、住宿组件、i18n | URL 可恢复条件；酒店级最低总价真实；三语通过 | P0-05 | 0.5d |
| P0-13 | H5 酒店详情重构 | `HotelDetailPage.tsx`、详情组件 | 390px 模块顺序、offers、空态、吸底栏通过视觉验收 | P0-05 | 0.5d |
| P0-14 | H5 填单与 preview | `HotelBookingConfirmPage.tsx`、路由、i18n | 展示逐晚价/政策；价变需二次确认；不缓存 PII | P0-06,P0-13 | 0.5d |
| P0-15 | H5 结果与订单详情 | `HotelOrderResultPage.tsx`、`HotelOrderDetailPage.tsx` | 支付结果轮询真实状态；可取消/查看确认时间线 | P0-07,P0-09 | 0.5d |
| P0-16 | 商家房型/方案/房态页拆分 | `InventoryPage.tsx`、新编辑页、RBAC | 酒店商家可维护方案；非酒店不可见；库存冲突可读 | P0-03 | 0.5d |
| P0-17 | 商家订单详情与离店 | `MerchantOrdersPage.tsx`、新详情页 | 可确认/拒绝/入住/离店；拒绝原因必填 | P0-11 | 0.5d |
| P0-18 | 核心并发与分账验收 | domain/API integration tests | 并发不超卖；重复回调不重复分账；退款链路通过 | P0-07,P0-10 | 0.5d |

### 9.2 P1：运营代搜与转化增强

| ID | 范围 | 涉及文件 | 验收标准 | 依赖 | 改动量 |
|---|---|---|---|---|---|
> **以下 P1-01 ~ P1-07 属于代搜业务，超出本次授权范围，不实施；保留仅作未来备选。**

| P1-01 | 【超范围】代搜三表 migration/仓储 | `packages/db`、stay ports | 需求、任务、报价可追踪且 active 派单唯一 | P0-02 | 0.5d |
| P1-02 | 【超范围】用户代搜创建/接受接口 | contracts、hotel routes | 报价过期不可接受；转单占房同事务 | P1-01,P0-07 | 0.5d |
| P1-03 | 【超范围】平台代搜派单接口 | ops routes、RBAC | 派单/改派带版本和审计；不可跨非酒店商家 | P1-01 | 0.5d |
| P1-04 | 【超范围】商家报价接口 | merchant routes、domain-stay | 报价结构化、有有效期、支付模式受能力约束 | P1-03 | 0.5d |
| P1-05 | 【超范围】H5 代搜页 | `HotelAssistancePage.tsx`、i18n | 三语提交、状态查询、报价接受完整 | P1-02 | 0.5d |
| P1-06 | 【超范围】平台派单工作台 | `HotelAssistanceDispatchPage.tsx` | SLA、候选酒店、改派和审计可操作 | P1-03 | 0.5d |
| P1-07 | 【超范围】商家报价工作台 | `MerchantHotelAssistancePage.tsx` | 待报价、过期、已接受状态清晰 | P1-04 | 0.5d |
| P1-08 | 标签化评价闭环 | DB、API、H5 review page | 仅 completed 单可评一次；评分聚合可解释 | P0-11 | 0.5d |
| P1-09 | 库存健康接口/页面 | ops API、`HotelInventoryHealthPage.tsx` | 缺价、零库存、12h 未更新可筛选 | P0-16 | 0.5d |
| P1-10 | 漏斗与运营指标 | analytics contracts/jobs/admin | 搜索→详情→offer→建单→支付→确认可追踪 | P0-15 | 0.5d |

### 9.3 P2：体验增强

| ID | 范围 | 涉及文件 | 验收标准 | 依赖 | 改动量 |
|---|---|---|---|---|---|