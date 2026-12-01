# 口岸通 H5 WorkBuddy 设计稿对齐重构架构规约 v2

> 状态：冻结执行版  
> 日期：2026-10-27  
> 适用仓库：`kouantong`  
> 视觉与交互唯一真相：`/Users/luhao/WorkBuddy/2026-10-20-11-40-16/bianxiaoer-app/index.html`、`assets/css/style.css`、`assets/js/app.js`、`assets/js/icons.js`  
> 既有业务、安全、支付、库存、记忆与出行合规基线：仓库根目录 `ARCH_SPEC.md`

本文用于直接指导产品、前端、后端、数据库、后台、测试与部署实施。除本文明确覆盖的内容外，继续遵守根规约。本文不允许实现团队自行改变屏幕数量、导航顺序、核心文案语义、业务事实来源或出行边界。

---

## 1. 业务目标与重构边界

### 1.1 目标

将当前以 `/` 对话页为中心、业务页面分散的 H5，重构为与 WorkBuddy 设计稿一致的单一移动端应用 Shell：固定五屏 `home/chat/stay/shop/ride`，固定五宫格底部导航“首页 / 吃住 / 小二哥 / 代搜 / 出行”，语音优先、三语一致、低端手机可用，并允许为满足屏幕信息架构同步调整 API、数据表和运营后台。

### 1.2 视觉与交互裁决顺序

1. 屏幕结构、区块顺序、组件形态、颜色、间距、图标、交互反馈以 WorkBuddy 四个文件为唯一真相。
2. 安全、隐私、支付、库存真实性、商品授权和出行合规以根规约为最高约束；与演示稿冲突时，保留设计形态但替换为合规行为。
3. 演示稿中的静态示例数据不得直接进入生产；价格、房态、距离、评分、资质、订单状态、车辆位置只取自数据库或确定性外部工具。
4. 演示稿中的 15 分钟叫车倒计时改为后端实际 `expiresAt`；当前冻结 TTL 为 12 分钟，不允许前端自行延长。
5. 演示稿 Google Fonts 引用不得使用；全部字体自托管。
6. 演示稿静态伪地图替换为高德 JS API 2.0 真地图，但地图容器尺寸、圆角、状态胶囊、卡片顺序保持一致。

### 1.3 保留

- React 19、Vite 7、React Router、TanStack Query、i18next、现有 pnpm monorepo。
- 匿名访客 `kt_vid`、三语 locale、会话、记忆同意门控、埋点、OpenAPI/registry 单一事实源。
- 住宿房态、订单、支付宝支付与退款；商品代搜、候选、选择、履约与支付；商家目录、餐饮休闲线索。
- 实时语音 WebSocket 主链路及 HTTP 转写降级；文字输入和快捷短语始终可用。
- 高德 JS API 2.0、GCJ-02、地图失败保留列表的既有边界。
- 司机资格审核、首个司机联系锁单、位置 TTL、投诉、终态清理。
- 运营端 RBAC、审计、敏感字段加密、日志脱敏、launchd 与 Cloudflare Tunnel 部署方式。

### 1.4 修改

- `/` 从“对话首页”改为设计稿 `home` 首页；对话移动到 `/chat`。
- 住宿页与餐饮休闲页合并为 `/stay` 的双分段屏；不再用对话触发餐饮/休闲作为唯一入口。
- `/shopping` 改为 `/shop`；候选展示严格限制为最多 3 个，保持“三选一”。
- 首页增加业务宫格、进行中事项轮播、广告位、附近精选与全局语言切换。
- 五屏共用固定底部导航、统一页面容器、统一设计令牌、统一图标库和统一广告组件。
- `/me/orders` 扩展为统一事项源，纳入住宿、代搜和出行；新增首页聚合 API 与广告投放 API。
- 商家接口补充设计稿需要的封面、评分、营业状态、三语名称、距离、价格摘要、标签与主操作能力。
- 后台增加推广活动管理；广告曝光/点击沿用分析事件，不单独保存自由文本。
- 当前 `design.ts` 中的大段运行时注入 CSS 改为静态 CSS 文件；允许保留少量 React 动态 class，不允许拼接不受控 style 文本。

### 1.5 删除或退出乘客 H5

- 删除乘客 H5 的 `/driver` 路由与 `DriverPage`；司机端能力迁入后台同源的独立 `/driver/*` 入口，仍调用既有司机 API，不出现在五宫格。
- 删除乘客 H5 的通用 `/orders/:orderId` 页面；首页事项卡按类型打开 `/stay?orderId=...`、`/shop?orderId=...`、`/ride?rideId=...` 的详情抽屉。
- 删除首页第五个“休闲”独立业务 tile；设计稿业务宫格固定为住宿、代搜、餐饮休闲、出行四项。
- 删除生产 UI 中所有硬编码演示候选、硬编码价格、硬编码库存、硬编码车辆数量、硬编码司机资料与硬编码取货码。
- 删除 Google Fonts、远程字体、重阴影、伪地图、以 Toast 代替真实提交的演示逻辑。
- 不删除任何已有公共 REST 端点；旧 H5 路径仅做一个发布周期的 SPA 重定向，下一主版本移除兼容入口。

### 1.6 强制非功能约束

- locale 仅允许 `zh-CN`、`ru-RU`、`kk-KZ`；三份资源键集合必须完全一致，缺键构建失败。
- 所有可点击主控件最小触控盒 `48px × 48px`；视觉按钮可为 40–46px，但外层 hit area 必须达到 48px。
- 阴影仅允许设计令牌 `shadow-float` 与 `shadow-nav`，透明度不超过 0.18；列表卡片默认仅边框无阴影。
- 字体全部从 `/assets/fonts/` 自托管并按字符集切分，`font-display: swap`。
- 地图唯一批准 SDK 为高德 JS API 2.0，坐标统一 GCJ-02；`Geocoder`、`PlaceSearch` 必须通过 `AMap.plugin([...], callback)` 加载。
- 语音默认“按住说话、松开发送”；实时 WebSocket 失败后自动转 HTTP 上传，再失败显示文字输入与快捷短语。
- 联系方式使用 AES-256-GCM；数据库不存明文，日志不记录用户自由文本、转写全文、手机号、精确坐标或投诉详情。
- 运营端推广管理、车辆管理、投诉处理必须经过 RBAC 并写审计。
- 出行不派单、不排序、不报价、不设计价规则、不经手车费；首个成功联系的验证司机原子锁定该单。
- 不新增第三方 UI 依赖；使用 React、现有 `@ktt/ui`、自建轻量组件与 CSS Variables。
- 部署固定：pnpm；API `3100`、H5 `3401`、后台/司机入口 `3402`；launchd 守护；Cloudflare Tunnel 暴露公网 HTTPS。

---

## 2. 设计稿 → 模块映射

### 2.1 五屏映射

| 屏幕 | H5 路由 | 前端模块 | 后端领域模块 | 主接口 |
|---|---|---|---|---|
| 首页 `home` | `/` | `features/home` | identity、stay、shopping、ride、merchant、promotion、analytics | `GET /api/v1/home`、`GET /api/v1/promotions?placement=...`、`POST /api/v1/events/batch` |
| 小二哥 `chat` | `/chat` | `features/chat` | conversation、communication、merchant、stay、shopping、lead、ride | `POST /conversations`、`POST /conversations/:id/messages`、`GET /conversations/:id`、`WS /voice/realtime` |
| 吃住 `stay` | `/stay` | `features/stay` | stay、merchant、lead、promotion、analytics | `GET /hotels/availability`、`GET /merchants`、`GET /merchants/:id`、`POST /leads`、`GET /promotions` |
| 代搜 `shop` | `/shop` | `features/shop` | shopping、catalog、payment、promotion、analytics | `GET/POST /shopping/requests`、`POST /shopping/requests/:id/search`、`POST /shopping/requests/:id/select`、`GET /shopping-orders/:id` |
| 出行 `ride` | `/ride` | `features/ride` | ride、identity、promotion、analytics | `POST /rides`、`GET /rides/:id`、`POST /rides/:id/cancel`、`GET /rides/:id/vehicle-location`、`GET /promotions` |

### 2.2 五宫格映射

| 导航项 | 顺序 | 路由 | 行为 |
|---|---:|---|---|
| 首页 | 1 | `/` | 回到首页顶部；再次点击滚动到顶部 |
| 吃住 | 2 | `/stay` | 保留本次住宿/餐饮分段与筛选状态 |
| 小二哥 | 3 | `/chat` | 进入最近会话；进入后聚焦文字输入但不自动弹麦克风权限 |
| 代搜 | 4 | `/shop` | 恢复最近活动代搜单和候选 |
| 出行 | 5 | `/ride` | 恢复当前活动叫车单；无活动单显示发布表单 |

`TabBar` 只负责路由与当前态，不持有业务数据。五个屏幕都渲染同一组件，顺序、图标和标签不得按屏幕变化。

### 2.3 兼容路由

| 旧路由 | 兼容目标 | 处置 |
|---|---|---|
| `/hotel` | `/stay?segment=stay` | 一个发布周期保留 `<Navigate replace>` |
| `/shopping` | `/shop` | 一个发布周期保留 `<Navigate replace>` |
| `/orders/:orderId` | 由订单类型解析后跳转对应屏幕 | 发布期内调用 `GET /me/orders` 匹配；匹配失败回首页并显示安全错误 |
| `/driver` | 后台域名 `/driver/login` | H5 不渲染司机页面；旧路径显示迁移提示与后台入口 |

---

## 3. 逐屏信息架构与组件清单

### 3.1 首页 `home`

| 区块/组件 | 文案来源 | 数据来源 | 交互 | 三语键 |
|---|---|---|---|---|
| 深蓝 Hero + 品牌 | i18n + 本地 logo | 静态资产 | 无 | `brand.name`、`brand.service` |
| 语言胶囊 | i18n | locale context + `PATCH /me/preferences` | 展开三语菜单；切换后全屏即时重渲染并持久化 | `locale.zh-CN`、`locale.ru-RU`、`locale.kk-KZ`、`locale.changed` |
| 通知铃铛 | i18n | `GET /home.notifications` 字段 | 打开底部 sheet，展示订单状态更新与系统通知；不显示自由文本日志 | `home.notifications`、`home.notifications.empty` |
| 问候与位置 | i18n + 首页数据 | `GET /home.location` | 位置文案不可点击；未授权定位时固定口岸中心 | `home.greeting`、`home.location.default` |
| 语音提问条 | i18n | voice state | 按住录音、松开发送并跳 `/chat`；点击文字区跳 `/chat` 聚焦输入 | `voice.prompt`、`voice.hold`、`voice.release`、`voice.listening`、`voice.languages` |
| 四业务宫格 | i18n | 静态配置 | 住宿→`/stay?segment=stay`；代搜→`/shop`；餐饮休闲→`/stay?segment=food`；出行→`/ride` | `home.service.stay`、`home.service.shop`、`home.service.foodLeisure`、`home.service.ride`、对应 `.latin` |
| 进行中事项轮播 | i18n + API | `GET /home.activeItems` | 横滑、指示点、4.2 秒自动轮播；拖动暂停；卡片跳业务详情抽屉 | `home.active.stay`、`home.active.shop`、`home.active.ride`、`home.active.empty`、`status.*` |
| AD-01 通栏 | API 三语内容 | `GET /promotions?placement=HOME_BANNER` | 点击先发 `promotion_click`，再打开 allowlist URL；可关闭 | `promotion.label`、`promotion.close` |
| 附近精选标题 | i18n | `GET /home.nearby` | “全部”跳 `/stay`；横滑卡片打开商家详情 | `home.nearby.title`、`common.all` |
| 附近精选卡片 | API | 商家库、房态、距离；最多 6 条 | 只显示真实商家/房型；无有效坐标仍可查看详情 | `home.nearby.availableTonight`、`home.nearby.distance`、`home.nearby.priceFrom` |
| AD-02 原生卡 | API 三语内容 | `GET /promotions?placement=HOME_NEARBY_SLOT_3` | 插在横滑第 3 位；与 AD-01 同视口时延迟展示 | `promotion.label`、`promotion.rate` |
| 底部导航 | i18n | 静态配置 | 固定五项 | `nav.home`、`nav.stay`、`nav.assistant`、`nav.shop`、`nav.ride` |

首页无活动事项时不渲染空轮播，改为一张“暂无进行中事项”卡；无附近数据时显示中性空态，禁止用演示数据补位。

### 3.2 小二哥 `chat`

| 区块/组件 | 文案来源 | 数据来源 | 交互 | 三语键 |
|---|---|---|---|---|
| 深蓝会话头 | i18n | 会话在线状态 | 返回键回首页；更多键打开“新会话/记忆设置/人工帮助” | `chat.assistantName`、`chat.online`、`chat.more.*` |
| 欢迎气泡 | i18n | 首次进入本地生成 | 显示四个快捷短语 | `chat.welcome`、`chat.quick.stay`、`chat.quick.food`、`chat.quick.ride`、`chat.quick.shop` |
| 用户消息 | 用户输入 | 当前会话 | 只在用户端显示；服务端通用日志不落自由文本 | `chat.sendFailed` |
| 助手消息 | 后端安全话术 | HTTP 或 WS `assistant.text` | 流式结束后落屏；同一语音结果不得重复发 HTTP | `chat.thinking`、`chat.retry` |
| 候选卡组 | i18n + API | 响应 `choices[0..3]` | 最多 3 个；选择发送 `selectedChoiceId`；不补假候选 | `choices.heading`、`choices.select`、`choices.insufficient` |
| 事实可信提示 | i18n | 静态规则 | 候选后展示 | `chat.factTrust` |
| AD-03 消息流插卡 | API 三语内容 | `GET /promotions?placement=CHAT_INLINE` | 候选卡后至少 2 个完整轮次插入；不插入澄清和三选一中间 | `promotion.label`、`promotion.claim` |
| 底部输入区 | i18n | voice/text state | 输入框发送文字；右侧 48px 麦克风按住说话；滑出取消 | `chat.placeholder`、`chat.send`、`voice.hold`、`voice.cancel` |
| 语音状态层 | i18n | WebSocket/HTTP 状态 | 显示连接、识别、确认、失败；低置信度先确认文本 | `voice.connecting`、`voice.processing`、`chat.transcriptConfirm`、`chat.confirmTranscript`、`chat.retryRecording` |

两次澄清仍不能执行时转人工帮助；敏感信息立即阻断；价格、库存、距离、资质只使用后端结构化字段。

### 3.3 吃住 `stay`

| 区块/组件 | 文案来源 | 数据来源 | 交互 | 三语键 |
|---|---|---|---|---|
| 页面标题与范围 | i18n + API | 商家数量与搜索半径 | 无 | `stay.title`、`stay.scopeSummary` |
| 筛选按钮 | i18n | 本地筛选状态 | 打开底部筛选 sheet；确认后刷新当前分段 | `common.filter`、`common.reset`、`common.apply` |
| 商家搜索 | i18n | `GET /merchants?query=` | 输入三语名称；提交后列表与地图同步 | `stay.search.placeholder`、`common.search` |
| 分段控件 | i18n | URL `segment` | “住宿 / 餐饮休闲”切换；更新 URL | `stay.segment.hotel`、`stay.segment.foodLeisure` |
| 住宿可信条 | i18n | 静态规则 + `inventoryAsOf` | 展示人工确认、更新时间、预授权能力 | `stay.hotel.trust`、`stay.hotel.updatedAt` |
| 快筛 chips | i18n | 本地状态 | 全部、≤200 元、步行 10 分钟、含早餐 | `stay.filter.all`、`stay.filter.price200`、`stay.filter.walk10`、`stay.filter.breakfast` |
| 房态查询表单 | i18n | 本地表单 | 入住/退房/人数/房间数；调用 `/hotels/availability` | `hotel.checkIn`、`hotel.checkOut`、`hotel.guestCount`、`hotel.roomCount`、`hotel.nights`、`hotel.search` |
| 今日房态表 | i18n + API | `/hotels/availability` | 行点击详情；满房禁用预订但可看详情 | `stay.inventory.title`、`stay.inventory.hotel`、`stay.inventory.roomType`、`stay.inventory.state`、`stay.inventory.price`、`inventory.available`、`inventory.tight`、`inventory.full` |
| 酒店地图 | i18n | 同一房态列表有效坐标 | marker 与表格双向选中；地图失败保留表格 | `map.loading`、`map.unavailable`、`map.openNavigation` |
| AD-04 推广酒店 | API 三语内容 | `GET /promotions?placement=STAY_LIST_SLOT_3` | 第 3 个自然结果后插入；不得伪装自然排序 | `promotion.label`、`promotion.view` |
| 餐饮列表 | i18n + API | `GET /merchants?categoryCode=food...` | 卡片详情；电话先写 lead 再拨号 | `stay.food.title`、`merchant.perCapita`、`merchant.rating`、`merchant.halal`、`merchant.openUntil`、`merchant.call` |
| 休闲列表 | i18n + API | `GET /merchants?categoryCode=leisure...` | 支持详情、导航、电话 | `stay.leisure.title`、`merchant.open24h`、`merchant.navigate` |

餐饮休闲排序为用户明确过滤 > 当前距离升序 > 商家质量稳定次序；推广不参与自然排序。未授权定位时使用口岸中心点并标记“距口岸”，不得标记“距你”。

### 3.4 代搜 `shop`

| 区块/组件 | 文案来源 | 数据来源 | 交互 | 三语键 |
|---|---|---|---|---|
| 页面标题与规则帮助 | i18n | 静态规则 | 帮助按钮打开规则 sheet | `shop.title`、`shop.subtitle`、`shop.rules.title` |
| 搜索 Hero | i18n | 本地输入 + 热词 | 热词填入；“找”创建/刷新需求 | `shop.search.placeholder`、`shop.search.submit`、`shop.hot.title`、`shop.hot.powerBank`、`shop.hot.winterWear`、`shop.hot.storage` |
| 四步进度 | i18n | 需求/订单状态 | 描述商品→三选一→先付款→前台取货 | `shop.step.describe`、`shop.step.choose`、`shop.step.pay`、`shop.step.pickup` |
| 规则提示 | i18n | 静态合规文案 | 固定展示 | `shop.compliance` |
| 活动代搜单 | i18n + API | shopping request/order | 展示预算、支付、取货点和受控取货码 | `shop.active.title`、`shop.active.choosePending`、`shop.active.budget`、`shop.active.depositPaid`、`shop.active.pickupAt`、`shop.pickupCode` |
| 三选一候选 | i18n + API | `/shopping/requests/:id/search` | 最多 3 条；默认视觉选中第 1 条但不自动提交 | `shop.results.title`、`shop.results.refresh`、`shop.source.official`、`shop.source.local`、`shop.source.direct`、`shop.deliveryDays`、`shop.freeShipping`、`shop.refundable`、`choices.select`、`choices.selected` |
| AD-05 结果底部 | API 三语内容 | `GET /promotions?placement=SHOP_RESULTS_FOOTER` | 自然候选结束后出现；不进入前 3 | `promotion.label`、`promotion.view` |

“换一批”调用 `{refresh:true}`，遵守每分钟一次；不足 3 个显示真实数量。未经授权时商品图片只透传允许的官方 URL，不落库、不转存、不生成缩略图。

### 3.5 出行 `ride`

| 区块/组件 | 文案来源 | 数据来源 | 交互 | 三语键 |
|---|---|---|---|---|
| 页面标题与边界 | i18n | 静态合规文案 | 固定展示“不报价/不派单/不经手车费” | `ride.title`、`ride.boundary` |
| 位置限时可见 chip | i18n | 叫车单状态 | 打开位置隐私说明 | `ride.locationLimited`、`ride.locationPrivacy` |
| 高德地图 | i18n + SDK | 授权位置、目的地地理编码、联系后司机位置 | 发布前选起终点；发布后仅显示本人点和锁定司机位置 | `map.loading`、`ride.map.pickOrigin`、`ride.map.pickDestination`、`ride.map.driverLocation` |
| 叫车 TTL | i18n + API | `expiresAt` | 每秒倒计时，每 30 秒校准；到期刷新 | `ride.expiresAt`、`ride.expired` |
| 发布叫车卡 | i18n | 本地表单 | 起点、终点、人数、行李、联系方式；调用 `POST /rides` | `ride.publish.title`、`ride.publish.free`、`ride.origin`、`ride.destination`、`ride.passengers`、`ride.luggage`、`ride.publish.submit` |
| 合规说明 | i18n | 静态规则 | 展示司机直接联系、双方自行议价 | `ride.directContactNote` |
| 已联系司机卡 | i18n + API | `GET /rides/:id` | 只显示首个锁定司机；无平台报价 | `ride.driver.verified`、`ride.driver.contacted`、`ride.driver.distance` |
| AD-06 底部推广 | API 三语内容 | `GET /promotions?placement=RIDE_FOOTER` | 位于卡流底部，不遮挡发布按钮 | `promotion.label`、`promotion.view` |

设计稿“附近 6 辆资质车”改为不可识别的开放状态文案或后端聚合数量；前端不得显示司机排序、推荐列表或精确车队分布。第一名司机成功执行联系接口后，数据库原子写入 `contacted_by_vehicle_id`，其他司机立即失去号码访问权。

### 3.6 全局键

三语资源必须同时包含：`common.loading`、`common.retry`、`common.close`、`common.cancel`、`common.confirm`、`common.back`、`common.more`、`common.all`、`common.justUpdated`、`error.network`、`error.unauthorized`、`error.forbidden`、`error.notFound`、`error.rateLimited`、`error.serviceUnavailable`、`error.safeGeneric`、`status.pending`、`status.confirmed`、`status.contacted`、`status.paid`、`status.cancelled`、`status.expired`、`status.completed`。

---

## 4. 前端技术方案

### 4.1 路由

```text
+/
+/chat
+/stay?segment=stay|food&merchantId=&orderId=
+/shop?requestId=&orderId=
+/ride?rideId=
+/hotel        -> /stay?segment=stay
+/shopping     -> /shop
+/orders/:id   -> ResolveLegacyOrderRoute
+/driver       -> DriverPortalMovedPage
```

五个正式路由按屏懒加载；App Shell、TabBar、locale、匿名会话启动逻辑进入首包。地图、实时语音、商家详情、日期选择器按需加载。

### 4.2 状态管理

- 服务端状态：TanStack Query；Query key 固定包含 locale 与业务筛选。
- 全局客户端状态：自建 `AppShellProvider + useReducer`，仅保存 locale、最近屏幕、各屏滚动位置、广告关闭集合、麦克风状态；不引入 Redux/Zustand。
- URL 状态：`segment`、`merchantId`、`orderId`、`requestId`、`rideId`，可刷新恢复。
- 表单状态：feature 内 React state，提交前用共享 Zod schema 校验。
- 会话状态：`conversationId` 存 `sessionStorage`，服务端为事实源。
- locale 与非敏感 UI 偏好可存 `localStorage`；手机号、精确坐标、取货码、自由文本不得写入。
- Query 默认 `retry:1`；支付、下单、选择、发布叫车不自动重试，依赖幂等键由用户触发安全重试。

### 4.3 目录

```text
apps/h5/src/
  app/{App,routes,AppShell,AppShellProvider}.tsx
  assets/{fonts,images,icons}/
  components/navigation/TabBar.tsx
  components/feedback/{Toast,EmptyState}.tsx
  components/overlay/BottomSheet.tsx
  components/promotion/PromotionCard.tsx
  components/voice/HoldToTalkButton.tsx
  components/map/AmapCanvas.tsx
  features/home/
  features/chat/
  features/stay/
  features/shop/
  features/ride/
  lib/{api,amap,voice,analytics,security}/
  styles/{tokens,reset,shell,components,screens}.css
```

现有页面业务请求拆入 feature hooks；`ChatPage.tsx` 拆为首页与独立聊天屏。`design.ts` 删除，CSS 改为静态导入。

### 4.4 设计令牌

```css
:root {
  --color-brand-900: #0F5C88;
  --color-brand-700: #1B87BE;
  --color-brand-100: #E8F2FB;
  --color-brand-050: #F1F7FD;
  --color-gold: #C9A961;
  --color-gold-deep: #A88845;
  --color-gold-ink: #8A6E2F;
  --color-paper: #8D9BA6;
  --color-cream: #E9F2FA;
  --color-danger: #B5443A;
  --color-ink: #1C1C1C;
  --color-ink-2: #3A3A3A;
  --color-muted: #78889A;
  --color-line: #E2EAF2;
  --radius-card: 16px;
  --radius-control: 12px;
  --radius-pill: 999px;
  --touch-min: 48px;
  --tabbar-height: 104px;
  --shadow-float: 0 8px 18px rgba(10, 41, 28, .16);
  --shadow-nav: 0 -6px 20px rgba(15, 92, 136, .10);
}
```

设计验证视口 390×844；支持 320–430px。真实 H5 不绘制设备外框和模拟状态栏。底部导航使用 `padding-bottom: max(21px, env(safe-area-inset-bottom))`。

### 4.5 图标、图片与纹样

- 将 `icons.js` SVG 路径迁入类型安全 `Icon` 注册表，保留 viewBox/stroke，不使用不可信 `innerHTML`。
- 底部图标固定 `home/stay/agent/search/ride`；八芒星、尖拱、Kilim 仅作装饰，透明度不超过 0.30。
- logo 使用本地优化资产；内容图片 `loading=lazy`、固定比例，失败显示浅蓝占位。

### 4.6 字体

- `noto-serif-sc-700-subset.woff2`：中文标题。
- `noto-sans-sc-400-500-600-700-subset.woff2`：中文正文。
- `noto-sans-cyrillic-400-500-600-700-subset.woff2`：俄语、哈萨克语正文。
- `inter-latin-cyrillic-400-500-600-700-subset.woff2`：数字、价格、短标注。
- 全部位于 `/assets/fonts/`，带许可证与 SHA-256，`font-display: swap`；禁止连接 Google Fonts。

### 4.7 地图

- SDK 仅允许 `https://webapi.amap.com/maps?v=2.0&key=...`。
- 地址解析必须 `AMap.plugin(['AMap.Geocoder'], callback)`。
- POI 搜索必须 `AMap.plugin(['AMap.PlaceSearch'], callback)`。
- 坐标字段统一 `longitude/latitude`，值为 GCJ-02。
- 地图失败状态 `missing_key|timeout|error`；列表、电话、详情继续可用。
- ride 未授权定位时允许手工输入起点。

### 4.8 语音

```text
pointerdown -> 建立 WS -> speech.start -> PCM 16kHz/16bit/mono
pointerup   -> speech.end -> transcript.final -> assistant.text(structured)
WS 失败     -> 音频 Blob -> POST /voice/transcriptions -> conversation message
再次失败    -> 保留文字输入、快捷短语、错误提示
```

录音最长 60 秒；按住不足 300ms 不发送；滑出 72px 取消；页面隐藏、路由切换、`pointercancel` 必须释放 AudioContext/MediaStream。

### 4.9 CSP 与浏览器安全

```text
Content-Security-Policy:
  default-src 'self';
  script-src 'self' https://webapi.amap.com https://*.amap.com;
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob: https://*.amap.com https://*.alicdn.com;
  font-src 'self';
  connect-src 'self' https://*.amap.com https://restapi.amap.com wss:;
  worker-src 'self' blob:;
  media-src 'self' blob:;
  object-src 'none';
  base-uri 'self';
  frame-ancestors 'none';
  form-action 'self';
  upgrade-insecure-requests
```

同时设置 `Referrer-Policy: strict-origin-when-cross-origin`、`X-Content-Type-Options: nosniff`、`Permissions-Policy: microphone=(self), geolocation=(self), camera=()`。`unsafe-inline` 仅兼容高德内联样式，业务代码不得注入用户可控 style。

---

## 5. 后端接口变更清单

当前 registry 实际基线为 82 条 REST 端点。本文新增 6 条，冻结目标为 88 条；变更必须先更新 registry，再实现路由并生成 OpenAPI。

### 5.1 新增接口

#### 5.1.1 `GET /api/v1/home`

Query：`locale`、`longitude?`、`latitude?`。匿名访客认证。

```ts
type HomeData = {
  location: { label: string; source: 'default' | 'authorized_location' };
  notifications: {
    unreadCount: number;
    items: Array<{ id: string; type: 'order' | 'system'; title: string; occurredAt: string; target?: AppTarget }>;
  };
  activeItems: Array<{
    id: string;
    type: 'hotel_order' | 'shopping_request' | 'shopping_order' | 'ride_request';
    status: string;
    title: string;
    subtitle: string;
    imageUrl?: string;
    target: AppTarget;
  }>;
  nearby: Array<{
    merchantId: string;
    categoryCode: string;
    displayName: string;
    imageUrl?: string;
    distanceMeters?: number;
    distanceBasis: 'user' | 'port' | 'unknown';
    priceSummary?: string;
    availabilityLabel?: string;
    rating?: number;
    target: AppTarget;
  }>;
  generatedAt: string;
};
```

活动事项最多 6 条，按状态优先级和更新时间排序，不涉及司机匹配排序；附近最多 6 条，仅来自已发布商家和可验证房态。响应不含手机号、联系人、取货码、备注或精确坐标。

#### 5.1.2 `GET /api/v1/promotions`

Query：`placement`、`locale`、`merchantCategory?`。返回 `{items: PromotionCard[0..1]}`。服务端完成时间、状态、placement、locale、类目过滤；落地目标必须为 HTTPS allowlist 或站内 `AppTarget`。

#### 5.1.3 推广后台四接口

| 方法与路径 | 请求 | 返回 | 权限 |
|---|---|---|---|
| `GET /admin/promotions` | `status?,placement?,from?,to?,cursor?` | `{items,nextCursor}` | `admin.promotion.read` |
| `POST /admin/promotions` | 基础字段、placement、三语内容、时间窗、目标、优先级 | `{promotion}` | `admin.promotion.write` |
| `PATCH /admin/promotions/:id` | 可维护字段 + `version` | `{promotion}` | `admin.promotion.write` |
| `DELETE /admin/promotions/:id` | `{reason}` | `{status:'archived'}` | `admin.promotion.write` |

写接口要求 `Idempotency-Key` 并写审计；三语缺失拒绝发布。状态固定 `draft|scheduled|active|paused|archived`。

### 5.2 修改接口

| 接口 | 修改内容 | 兼容策略 |
|---|---|---|
| `GET /me/orders` | `type` 扩展 `hotel|shopping|ride`；返回 `target/imageUrl/title/subtitle`；包含活动 ride | 旧字段保留一个主版本 |
| `GET /merchants` | 新增 `categoryCode/kind/cuisine/language/distanceMaxM/facilityCodes`；卡片增加封面、评分、均价、营业状态、距离语义、主操作 | 旧 `category` 映射保留 |
| `GET /merchants/:id` | 增加媒体、营业时间、评分、设施、优惠、许可证公开摘要 | 原字段不删除 |
| `GET /hotels/availability` | 增加位置、距离、早餐过滤；每项增加三语名、封面、坐标、距离、房态标签、价格快照、更新时间 | 原请求仍有效 |
| `POST /conversations/:id/messages` | `choices` 最多 3；增加 `renderKind/imageUrl/primaryAction/location` | 新字段可选 |
| `GET /shopping/requests` | 增加 `activeOrderId/pickupSummary/currentStep`；列表不返回完整取货码 | 新增字段兼容 |
| `POST /shopping/requests/:id/search` | `quotes` 上限从 5 收紧为 3；增加来源、配送、退款、图片 | 客户端不得假设 5 条 |
| `GET /shopping-orders/:id` | 仅本人、已支付、可取货状态返回取货码与取货点 | 条件返回 |
| `POST /rides` | 明确起终点文本/坐标、人数、行李、联系方式；返回后端 12 分钟 `expiresAt` | 字段别名保留一版 |
| `GET /rides/:id` | 增加 `remainingSeconds/contactedVehicle/driverLocationAvailable`；不返回未锁定车辆列表 | 新增字段 |
| `POST /leads` | `leadType` 固定 `phone|navigation|detail_view|promotion_click`；metadata 白名单化 | 非法字段 `KTT_1000` |
| `POST /events/batch` | 新增推广、首页、tab、语音事件；properties 仅枚举、ID、布尔、数值 | 禁止正文/手机号/坐标 |

### 5.3 删除接口

本版本不删除 REST 接口。删除只发生在 H5 页面路由层。司机 API 继续保留并由后台域名司机入口使用。

### 5.4 错误与幂等

- 新增 `KTT_2701`（422，推广三语或 placement 不完整）、`KTT_2702`（409，时间窗/版本冲突）、`KTT_2703`（400，落地目标不在 allowlist）。
- `/home`、`/promotions` 天然幂等；后台推广写接口、发布叫车、创建需求、选择候选要求幂等键。
- 重试不得改变首个司机锁单、库存或支付事实。

---

## 6. 数据模型变更

### 6.1 新增 DDL

新增 migration：`packages/db/migrations/20261028HHMM_promotions.sql`；提交时使用当日唯一四位时分替换文件名占位，不改变表结构。

```sql
CREATE TYPE promotion_status AS ENUM ('draft', 'scheduled', 'active', 'paused', 'archived');
CREATE TYPE promotion_placement AS ENUM (
  'HOME_BANNER',
  'HOME_NEARBY_SLOT_3',
  'CHAT_INLINE',
  'STAY_LIST_SLOT_3',
  'SHOP_RESULTS_FOOTER',
  'RIDE_FOOTER'
);
CREATE TYPE promotion_target_type AS ENUM ('external_url', 'app_target');

CREATE TABLE promotion_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_code text NOT NULL UNIQUE CHECK (campaign_code ~ '^[A-Z0-9_]{3,48}$'),
  advertiser_name text NOT NULL CHECK (char_length(advertiser_name) BETWEEN 1 AND 120),
  placement promotion_placement NOT NULL,
  status promotion_status NOT NULL DEFAULT 'draft',
  target_type promotion_target_type NOT NULL,
  target_value text NOT NULL CHECK (char_length(target_value) BETWEEN 1 AND 500),
  image_url text,
  merchant_id uuid REFERENCES merchants(id) ON DELETE SET NULL,
  source_platform_code text REFERENCES source_platforms(code) ON DELETE SET NULL,
  priority smallint NOT NULL DEFAULT 100 CHECK (priority BETWEEN 0 AND 1000),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_by uuid REFERENCES staff_users(id),
  updated_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (image_url IS NULL OR image_url ~ '^https://')
);

CREATE TABLE promotion_translations (
  campaign_id uuid NOT NULL REFERENCES promotion_campaigns(id) ON DELETE CASCADE,
  locale locale_code NOT NULL,
  sponsor_label text NOT NULL CHECK (char_length(sponsor_label) BETWEEN 1 AND 40),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
  subtitle text CHECK (char_length(subtitle) <= 160),
  cta_label text NOT NULL CHECK (char_length(cta_label) BETWEEN 1 AND 24),
  PRIMARY KEY (campaign_id, locale)
);

CREATE INDEX idx_promotion_active_lookup
  ON promotion_campaigns(placement, status, starts_at, ends_at, priority, updated_at DESC)
  WHERE status IN ('scheduled', 'active');

CREATE INDEX idx_promotion_merchant ON promotion_campaigns(merchant_id)
  WHERE merchant_id IS NOT NULL;
```

### 6.2 数据约束

- 发布事务验证每个 campaign 恰有三条 locale 翻译，缺一不可。
- `external_url` 只允许 HTTPS allowlist；`app_target` 只允许五屏路由及白名单 query。
- 推广图片仅存 URL，不保存二进制；商品图片继续遵守平台授权边界。
- 公共查询固定 `status='active' AND starts_at<=now() AND ends_at>now()`；同 placement 按 `priority ASC, updated_at DESC` 取一条。
- 删除推广为 `archived`；前后值进入审计。
- 首页聚合不新建缓存表；使用 15 秒进程缓存，key 含 locale 与降精度位置网格，缓存不得含敏感字段。

### 6.3 既有表复用与约束

复用 `merchant_media`、`merchant_rating_stats`、`merchant_business_hours`、`merchant_facility_links`、`merchant_deals`、`hotel_room_inventory`、`ride_requests`、`analytics_events`。不新增联系人明文字段。

若 `analytics_events.properties` 未限制字段，仓储前删除 `text/message/transcript/phone/contactPhone/originText/destinationText/latitude/longitude`；无需新增列。

---

## 7. 业务逻辑变更点

1. 首页与对话拆分：`/` 改为首页，聊天迁 `/chat`。
2. 四业务宫格收敛：餐饮与休闲合并入口，后端类别仍细分。
3. 吃住合屏：住宿、餐饮休闲共享位置、搜索、地图和底部导航。
4. 候选上限统一为 3：对话和代搜三选一不得超过 3；普通浏览列表可超过 3。
5. 不补假数据：不足 3 个显示真实数量；缺字段则隐藏或空态。
6. 首页统一事项：住宿、代搜、出行投影为卡片，不改变领域状态机。
7. 广告受控：六个 placement、三语、时间窗、allowlist、RBAC、审计，永远标“推广”。
8. 一视口最多一条广告：IntersectionObserver 仲裁，第二条在第一条离开 300ms 后才显示。
9. 聊天广告不打断选择：距离候选至少两轮且无澄清/待选择状态才插入。
10. 房态表使用库存快照；点击后进入详情和下单。
11. 餐饮休闲到店现付：只产生电话/导航/详情线索，不创建餐饮订单。
12. 代搜默认视觉选中不等于确认；用户确认后才调用 `/select`。
13. 取货码最小披露：仅本人、已支付、可取货状态返回。
14. 实时语音结构化结果只入编排一次；连接中断才走 HTTP 降级。
15. 语音失败不阻断：WS→HTTP→文字/快捷短语三级降级。
16. 地图插件显式加载：Geocoder/PlaceSearch 必须 `AMap.plugin`。
17. 距离语义准确：未授权显示“距口岸”，授权后才显示“距你”。
18. 出行地图去推荐化：不显示司机排名、推荐司机或平台派发轨迹。
19. 叫车 TTL 以后端 `expiresAt` 为准；当前 12 分钟。
20. 首联系锁单不变：条件更新成功者获得号码，失败者刷新状态。
21. locale 改变后取消旧请求、清 locale cache、重拉可见数据，业务 ID 不变。
22. 通用日志不落自由文本，只记录 route/status/duration/requestId/伪匿名 actor。
23. 手机号、取货码、精确位置、投诉详情只在内存展示，路由离开清理。
24. 演示 Toast 改为真实 loading/success/error；Toast 不得伪装提交成功。

---

## 8. 分阶段任务清单

共 32 个执行任务。每项完成后写 `logs/redesign-v2-task-<序号>-<时间戳>.log`。

### 阶段 A：契约冻结（1–5）

| # | 任务 | 产物 | 验收 |
|---:|---|---|---|
| 1 | 转换路由、屏幕、placement、状态为共享常量 | contracts | `pnpm --filter @ktt/contracts typecheck` |
| 2 | 新增 home/promotions/admin promotions schema | contracts | `pnpm --filter @ktt/contracts test` |
| 3 | 修改 merchants/hotels/shopping/rides/events 契约 | contracts/tests | `pnpm test:contract -- redesign-v2` |
| 4 | registry 从 82 更新为 88 并生成 OpenAPI | registry/OpenAPI | `pnpm contracts:check && pnpm openapi:generate && git diff --exit-code docs/openapi.json` |
| 5 | 冻结并补齐三语键 | i18n | `pnpm i18n:check && pnpm --filter @ktt/i18n test` |

### 阶段 B：数据库与后台（6–10）

| # | 任务 | 产物 | 验收 |
|---:|---|---|---|
| 6 | 新增推广 DDL、索引、回滚保护 | migration | `pnpm db:reset && pnpm db:migrate && pnpm db:check` |
| 7 | 实现 promotion repository/service 与三语校验 | domain service | `pnpm test:integration -- promotions` |
| 8 | 实现推广后台 REST、RBAC、幂等、审计 | API | `pnpm test:integration -- admin-promotions` |
| 9 | 后台增加推广列表、编辑、预览、归档 | admin | `pnpm --filter @ktt/admin build && pnpm test:e2e --project=admin --grep promotion` |
| 10 | analytics 属性白名单与敏感字段拒绝 | analytics | `pnpm test:security -- analytics-redaction` |

### 阶段 C：聚合与业务接口（11–16）

| # | 任务 | 产物 | 验收 |
|---:|---|---|---|
| 11 | 实现 `/home` 聚合和 15 秒缓存 | API/services | `pnpm test:integration -- home-feed` |
| 12 | 扩展 `/me/orders` 纳入 ride 与 AppTarget | API | `pnpm test:integration -- my-orders-unified` |
| 13 | 扩展商家卡片、详情、营业状态、距离语义 | merchant/lead | `pnpm test:integration -- merchant-redesign` |
| 14 | 扩展酒店房态展示字段与筛选 | stay | `pnpm test:integration -- stay-redesign` |
| 15 | 收紧代搜候选为 3 并增加取货最小披露 | shopping | `pnpm test:integration -- shopping-redesign` |
| 16 | 扩展 ride 响应并验证 TTL、锁单、位置清理 | ride/jobs | `pnpm test:integration -- ride-redesign --runInBand` |

### 阶段 D：H5 基础设施（17–22）

| # | 任务 | 产物 | 验收 |
|---:|---|---|---|
| 17 | 建立五屏路由与旧路由兼容 | routes | `pnpm --filter @ktt/h5 test -- routes` |
| 18 | 重建 AppShell、TabBar、安全区、滚动恢复 | components | `pnpm test:e2e --project=h5 --grep shell` |
| 19 | 迁移静态 CSS 并删除 `design.ts` | styles | `pnpm --filter @ktt/h5 build` |
| 20 | 迁移 SVG、logo、占位图、纹样 | assets/Icon | `pnpm --filter @ktt/h5 test -- icons` |
| 21 | 自托管字体、许可证、预加载 | fonts/index | `pnpm test:bundle-size && pnpm test:security -- remote-fonts` |
| 22 | 实现 BottomSheet、Toast、PromotionCard、EmptyState | components | `pnpm --filter @ktt/h5 test -- components` |

### 阶段 E：五屏实现（23–28）

| # | 任务 | 产物 | 验收 |
|---:|---|---|---|
| 23 | 实现首页全部区块与 AD-01/02 | home | `pnpm test:e2e --project=h5 --grep '@home'` |
| 24 | 实现独立聊天屏与 AD-03 | chat | `pnpm test:e2e --project=h5 --grep '@chat'` |
| 25 | 实现吃住双分段、房态、商家、地图、AD-04 | stay | `pnpm test:e2e --project=h5 --grep '@stay'` |
| 26 | 实现代搜 Hero、四步、活动单、三选一、AD-05 | shop | `pnpm test:e2e --project=h5 --grep '@shop'` |
| 27 | 实现出行地图、发布卡、TTL、司机卡、AD-06 | ride | `pnpm test:e2e --project=h5 --grep '@ride'` |
| 28 | 迁移司机页面至后台并移除 H5 DriverPage/OrderPage | admin/H5 | `pnpm --filter @ktt/h5 typecheck && pnpm --filter @ktt/admin build` |

### 阶段 F：质量与发布（29–32）

| # | 任务 | 产物 | 验收 |
|---:|---|---|---|
| 29 | 增加 390×844 三语视觉回归与 360×800 功能回归 | Playwright | `pnpm test:e2e --project=h5 --grep '@redesign-v2'` |
| 30 | 增加无障碍、48px 触控、低端机性能、地图降级测试 | tests | `pnpm test:a11y && pnpm test:bundle-size` |
| 31 | 增加 CSP、脱敏、AES-GCM、RBAC、广告 allowlist 测试 | security | `pnpm test:security` |
| 32 | 更新 launchd/Cloudflare 并执行发布与回滚演练 | infra/runbook | `bash scripts/verify.sh && bash scripts/smoke.sh --base-url http://127.0.0.1:3100` |

---

## 9. 验收标准

### 9.1 静态、契约与构建

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm i18n:check
pnpm contracts:check
pnpm openapi:generate
git diff --exit-code docs/openapi.json
pnpm --filter @ktt/h5 build
pnpm --filter @ktt/admin build
```

通过：三语键零差异；registry 88 条；无新增 UI 依赖；H5 不引用 Google Fonts；五个正式路由可构建。

### 9.2 数据库与 API

```bash
pnpm db:reset
pnpm db:migrate
pnpm db:check
pnpm test:contract -- redesign-v2
pnpm test:integration -- promotions home-feed merchant-redesign stay-redesign shopping-redesign ride-redesign
curl -fsS http://127.0.0.1:3100/health/ready
```

通过：推广三语缺一拒绝；过期/暂停推广不返回；首页不泄露敏感字段；代搜最多 3 条；ride TTL 12 分钟；首联系锁单并在终态清理位置。

### 9.3 五屏与路由

```bash
pnpm test:e2e --project=h5 --grep '@home|@chat|@stay|@shop|@ride|@routes'
```

通过：五路由可深链刷新；导航顺序一致；旧路由迁移；四业务宫格顺序一致；业务数据来自 API；一视口最多一个推广；前三候选无广告。

### 9.4 视觉回归

```bash
pnpm exec playwright test tests/e2e/h5-redesign.visual.spec.ts --project=h5
```

固定 Chromium、390×844、DPR 1、禁动画、固定时间、固定 API fixtures。五屏 × 三语共 15 张基线。全屏差异像素比例 ≤0.5%，Hero/TabBar/主卡片 ≤0.2%；字体 mask 后仍需通过布局盒尺寸断言。

### 9.5 语音

```bash
pnpm test:integration -- speech
pnpm eval:speech
pnpm test:e2e --project=h5 --grep '@voice'
```

通过：按住开始、松开发送、滑出取消；WS 结果只入编排一次；双失败后文字可用；60 秒停止；路由切换释放麦克风。

### 9.6 地图

```bash
pnpm --filter @ktt/h5 test -- amap navigation map-results
pnpm test:e2e --project=h5 --grep '@map'
```

通过：唯一 SDK 为高德 2.0；插件经 `AMap.plugin`；GCJ-02；marker 与列表联动；Key 缺失/超时/无坐标时保留列表；未授权显示“距口岸”。

### 9.7 三语、无障碍与低端机

```bash
pnpm i18n:check
pnpm test:a11y
pnpm test:bundle-size
```

通过：三语无截断；触控盒至少 48px；焦点可见；首屏 gzip ≤350KB（不含按需地图、音频、图片）；4× CPU slowdown 下首次可交互 ≤3.5 秒，滚动无持续长任务超过 100ms。

### 9.8 安全

```bash
pnpm audit --prod --audit-level=high
pnpm test:security
git grep -nE 'fonts\.googleapis\.com|fonts\.gstatic\.com' -- apps/h5 && exit 1 || true
git grep -nE '(console\.(log|info|debug).*?(text|message|transcript|phone|latitude|longitude))' -- apps packages && exit 1 || true
```

通过：联系方式 AES-256-GCM；敏感字段无明文；通用日志无自由文本；推广后台越权失败并审计；CSP 生效；广告外链仅 allowlist；司机锁单并发只允许一个成功。

### 9.9 部署

```bash
pnpm build
bash scripts/deploy.sh
launchctl print gui/$(id -u)/com.kouantong.api
launchctl print gui/$(id -u)/com.kouantong.h5
launchctl print gui/$(id -u)/com.kouantong.admin
launchctl print gui/$(id -u)/com.kouantong.tunnel
curl -fsS http://127.0.0.1:3401/
curl -fsS http://127.0.0.1:3402/
curl -fsS http://127.0.0.1:3100/health/ready
bash scripts/smoke.sh --base-url http://127.0.0.1:3100
```

通过：端口固定；launchd 自动恢复；Tunnel HTTPS 可用；深链不 404；API 与 WS 同源代理。

---

## 10. 风险与回滚

| 风险 | 预防 | 触发条件 | 回滚 |
|---|---|---|---|
| 旧深链失效 | 兼容路由与订单解析器 | 旧链接 404/白屏 | 回滚 H5 静态版本，API 不回滚 |
| 首页聚合压力 | 15 秒缓存、限量、索引 | P95 >500ms 或 DB CPU >70% | 关闭 `HOME_FEED_V2`，首页退化静态入口 |
| 广告混入自然结果 | 固定 placement、独立组件 | 广告进前三或未标推广 | 关闭 `PROMOTION_ENABLED` |
| 三语破坏布局 | 15 张视觉基线、弹性布局 | 按钮遮挡/导航换行 | 回滚 locale 文案包或组件 |
| 字体增大首包 | 子集、按需预加载 | gzip 超预算/FCP 退化 | 系统字体 fallback，异步加载本地字体 |
| 高德不稳定 | 延迟加载、超时、列表降级 | SDK 错误率 >5% | 关闭地图 flag，保留列表/URI 导航 |
| 实时语音兼容差 | WS→HTTP→文字 | WS 成功率 <90% | 关闭实时语音，保留 HTTP |
| 首页泄露敏感信息 | DTO 白名单、契约测试 | 出现手机号/码/精确坐标 | 立即关闭首页聚合 |
| 推广外链风险 | HTTPS allowlist、审计 | 非 allowlist 被创建/跳转 | 暂停全部 campaign |
| ride 被误解为派单 | 无司机列表/排序/报价 | 出现推荐或价格规则 | 关闭 ride 地图聚合，仅保留发布/状态 |
| migration 难回滚 | 新表增量、不改旧列 | 应用回滚但表已创建 | 应用停止读取新表，表保留 |
| 司机入口迁移失败 | 3402 双跑、旧路径提示 | 司机无法登录/联系 | 临时恢复旧 DriverPage 独立入口，不进五宫格 |

### 10.1 发布顺序

1. 发布数据库 migration。
2. 发布兼容新旧契约的 API 与后台，保持新开关关闭。
3. 导入并审核三语推广测试数据。
4. 发布 H5 到灰度域名。
5. 依次开启 `PROMOTION_ENABLED`、`HOME_FEED_V2`、`H5_REDESIGN_V2`。
6. 观察 30 分钟错误率、P95、WS 成功率、地图加载率、关键转化后全量。

### 10.2 回滚顺序

1. 关闭 `H5_REDESIGN_V2`，切回上一版 H5 产物。
2. 关闭 `HOME_FEED_V2` 与 `PROMOTION_ENABLED`。
3. API 保持兼容；必要时回滚应用进程，不回滚新增表。
4. 验证 `/health/ready`、旧对话、住宿、代搜、ride 核心接口。
5. 不得通过删除业务订单、叫车单或支付记录完成回滚。

---

本规约冻结后，任何屏幕增删、导航改序、接口数变化、推广 placement 增加、ride 合规语义变化或三语键删除，都必须通过架构评审并同步修改本文、contracts registry、OpenAPI、测试和回滚方案。
