# 口岸通商家详情页 V1（餐饮 / 休闲）架构方案

> 状态：**执行层草案（DeepSeek 起草，待架构层 Codex 复核）**
> 起草原因：2026-11-17 Codex 因 OpenAI 账户余额耗尽不可用（连续 5/5 重连失败），经陆浩确认先由执行层出草案。
> 复核通过前，本文**不是冻结基线**；实施前需架构层确认。

> 适用范围：H5 用户端、商家后台、平台后台。
> 业务边界（陆浩 2026-11-17 确认）：餐饮 / 休闲板块**暂不涉及优惠券、团购、支付、下单、订单**，只做商家展示与内容维护；不含住宿 V2、不含代搜。
> 技术基线：pnpm + turbo、Fastify + Kysely、React/Vite；三语 `zh-CN` / `ru-RU` / `kk-KZ`。

## 目录

1. 现状与美团差距
2. 目标信息架构
3. 数据模型与投影
4. 接口契约变更
5. 前台 H5 改造
6. 商家后台改造
7. 平台后台改造
8. 三语、空态与降级
9. 分期任务清单（P0/P1/P2）
10. 风险与开放问题

## 1. 现状与美团差距

### 1.1 判定口径

- **已具备**：数据表、接口、页面都能走通。
- **缺失**：没有字段 / 接口 / 页面。
- **不合格**：有局部能力，但信息密度或可用性明显低于美团参照。
- 美团只作信息层级参照，不复制其团购、券、预订、支付、会员等交易能力。

### 1.2 逐模块对照

| 模块 | 现状 | 结论 | 代码位置 |
|---|---|---|---|
| 头图 / 图集 | 仅 `coverUrl` 单图；`merchant_media` 有 cover/gallery 数据，但公共详情只对酒店投影 | 不合格 | `apps/h5/src/pages/MerchantDetailPage.tsx`、`apps/api/src/routes/public-catalog.ts` |
| 店名 / 类目 | 已有名称、category、categoryCode | 已具备 | 同上 |
| 评分 / 评价数 | 有 `ratingAvg` / `reviewCount` 字段，但餐饮休闲评价闭环不存在 | 有字段无数据 | `merchants` 读模型 |
| 营业状态 | 有 `openNow` 字段；公共详情未返回营业时间明细 | 不合格 | `merchant_business_hours` 未投影 |
| 地址 / 导航 | 有地址与经纬度，可唤起高德 | 已具备 | `MerchantDetailPage` |
| 人均消费 | 有 `avgPriceFen` | 已具备 | `merchants` |
| 标签 / 设施 | 有 `featureTags` / `parkingTags` / `halal`；`merchant_facility_links` 有结构化设施，但公共详情只对酒店投影 | 不合格 | `public-catalog.ts` |
| 菜单 / 服务项 | `merchant_offerings` + `merchant_menu_categories` 表与商家写接口都在；但数据为 0，且无商家后台入口 | 缺失（能力有、页面无） | `apps/api/src/routes/merchant.ts`、`apps/admin` 无对应页 |
| 环境 / 相册 | 同头图：`merchant_media` 有数据但非酒店不投影 | 不合格 | `public-catalog.ts` |
| 评价摘要 | 无餐饮休闲评价体系；`merchant_reviews` 表存在但无写入闭环 | 缺失 | `merchant_reviews` |
| 商户须知 | 无统一字段（营业时间/设施/支付方式可拼装） | 不合格 | — |
| 电话 / 联系 | 公共接口不返回电话；无脱敏展示策略 | 缺失（待决策） | — |

### 1.3 后台现状

| 端 | 已有 | 不足 |
|---|---|---|
| 商家自助 | 资料编辑（`MerchantProfileEditForm`，含营业时间表单）、图集（`MediaPanel`）、团购券/推荐位（`DealPanel`/`HighlightPanel`）、证照（`LicensePanel`） | **没有菜单/服务项入口**；设施维护未显式暴露；营业时间只能整表替换且无预览 |
| 平台后台 | 商家列表、详情抽屉（编辑档案/概览/标识/类目/位置/营业/价格与交易/内容/资质）、媒体与子资源管理 | 无「内容完整度」提示；运营看不出缺图/缺菜单/缺营业时间；无只读核对视图 |

### 1.4 可复用能力

- `merchant_offerings` 与 `merchant_menu_categories` 表已存在；`POST/PUT/DELETE /merchant/offerings` 已实现，权限 `merchant.offering.write`。
- `merchant_business_hours`（weekday 0–6，open/close，is_closed）与 `merchant_special_hours`（按日期，note）已存在，商家资料表单已在编辑营业时间。
- `merchant_media`（kind: cover/gallery、license 字段、sort_order）与 `MerchantSubResources.MediaPanel` 已存在。
- `merchant_facility_links` + `merchant_facilities` 字典已存在；酒店详情已在使用类似投影。
- 三语内容：merchants 的 name_ru/name_kk/intro_ru/intro_kk；offerings 目前只有 `name_zh`（**需补三语或至少保证中文回退**）。

## 2. 目标信息架构

### 2.1 H5 详情页模块顺序（对齐美团信息层级，去掉交易模块）

1. 顶部：返回、店名、分享（分享可后置）。
2. 图集：主图 + 横向缩略图，点击全屏；无图显示中性占位，不编造。
3. 摘要：店名、类目、评分/评价数（无数据显示「暂无评分」）、人均、营业状态。
4. 地址交通：地址文本、距离（若有）、导航按钮（有坐标才显示）。
5. 营业时间：今日营业时段 + 本周列表（可折叠）；特殊营业日提示。
6. 设施与服务：结构化设施标签（停车、Wi-Fi、清真、包间、无障碍等），来自受控字典。
7. 菜单 / 服务项：按菜单分类分组，展示名称、价格（可选）、排序；无数据时显示「暂未上架」。
8. 商家简介：三语简介，缺失时明确「暂未填写」。
9. 环境相册：gallery 其余图片，点击放大。
10. 评价摘要：有真实评价才展示；否则显示「暂无评价」，不生成假评分。
11. 底部：**没有**购买/领券/团购/预订按钮；只保留「导航」等展示型操作。

### 2.2 明确不做

```text
优惠券、团购、套餐、代金券
在线支付、下单、订单、退款
排队取号、预订桌位
会员价、积分、营销活动
```

### 2.3 营业状态口径

- `openNow` 由服务端按 `business_hours` + `special_hours` + 当前时间计算，客户端不自行推断。
- 跨零点营业（如 22:00–02:00）暂不支持：若 `close_time < open_time`，服务端按「营业至次日」解释并在文案标注「次日」。
- 无营业时间数据时 `openNow = null`，前端显示「营业时间待确认」，不显示「已打烊」。

## 3. 数据模型与投影

### 3.1 结论：不需要新表

现有表已覆盖本期全部展示需求：

| 表 | 用途 | 本期用法 |
|---|---|---|
| `merchants` | 店名/简介/地址/坐标/人均/评分/标签/营业状态来源 | 直接读 |
| `merchant_translations` | 三语店名/简介/地址 | 按 locale 回退 |
| `merchant_business_hours` | 周营业时间（weekday 0–6，open/close，is_closed） | 详情页「本周营业时间」 |
| `merchant_special_hours` | 按日期的特殊营业/休息 | P1 展示，P0 只读取近 7 天提示 |
| `merchant_media` | cover / gallery、授权字段、sort_order | 头图与相册 |
| `merchant_facility_links` + `merchant_facilities` | 结构化设施字典 | 设施标签 |
| `merchant_offerings` | 菜单项 / 休闲服务项（offering_type、price_fen、sort_order） | 菜单/服务列表 |
| `merchant_menu_categories` | 菜单分类 | 分组标题与排序 |
| `merchant_offering_translations` | 单品的三语名称/描述 | 三语展示 |

### 3.2 需要补的能力（不是 DDL）

1. **三语写入**：`merchant_offering_translations` 表已存在，但需确认商家写接口是否支持 translations 字段；不支持则补，缺失时回退 `name_zh`。
2. **营业状态计算**：`openNow` 目前在商家读模型里已有，但需要确认是否已合并 `special_hours`；本期要求服务端统一计算，客户端不推断。
3. **设施投影放开**：公共详情当前只对 `category='hotel'` 取 `facilities`；需放开到 restaurant / leisure。
4. **图集投影放开**：同上，`images` 只对酒店返回；需放开。
5. **offering 列表接口**：商家后台目前只有 POST/PUT/DELETE，没有 GET 列表；需补 `GET /merchant/offerings`。

### 3.3 投影规则（避免 N+1）

`GET /merchants/:id` 对餐饮/休闲一次性返回：

```text
merchant            商家卡片（已有）
businessHours[7]    周一..周日：{ weekday, isClosed, openTime, closeTime }
specialHours[]      近 7 天：{ date, isClosed, openTime, closeTime, note }
facilities[]        字典 code 数组（受控枚举，前端映射文案）
images[]            cover 在前、gallery 按 sort_order
offerings[]         { offeringId, categoryId, name, description, priceFen, sortOrder }
menuCategories[]    { categoryId, name, sortOrder }
```

实现上按 2 次聚合查询完成（merchant + 子资源一次 join 或 in 查询），限制 `offerings ≤ 200`、`images ≤ 20`。

## 4. 接口契约变更

### 4.1 公共接口（向后兼容，全部 optional）

| 变更 | 方法/路径 | 说明 |
|---|---|---|
| 扩展 | `GET /merchants/:id` | 增 `businessHours` / `specialHours` / `facilities` / `images` / `menuCategories`；`offerings` 增 `categoryId` 与本地化 name |
| 不变 | `GET /merchants` | 列表已含 openNow/coverUrl/rating/avgPrice，本期不改 |

契约文件：`packages/contracts/src/public/index.ts`

```text
merchantDetailSchema 增可选字段（不改变现有必填项）
offeringSchema 增 categoryId?: uuid、name 仍为本地化后的字符串
不新增错误码；缺数据返回空数组/ null，不报错
```

### 4.2 商家后台接口

| 变更 | 方法/路径 | 鉴权 | 说明 |
|---|---|---|---|
| 新增 | `GET /merchant/offerings?categoryId&status&cursor` | `merchant.offering.write` 或 `merchant.profile.read` | 分页列表，供后台菜单页 |
| 已有 | `POST /merchant/offerings` | `merchant.offering.write` | 新建（需补三语字段） |
| 已有 | `PUT /merchant/offerings/:id` | `merchant.offering.write` | 更新（带 version） |
| 已有 | `DELETE /merchant/offerings/:id` | `merchant.offering.write` | 归档（软删除） |
| 已有 | `GET/POST/PATCH/DELETE /merchant/menu-categories` | `merchant.offering.write` | 分类维护 |

### 4.3 平台后台接口

| 变更 | 方法/路径 | 鉴权 | 说明 |
|---|---|---|---|
| 扩展 | `GET /admin/merchants/:id` | `admin.merchant.read` | 增 `contentCompleteness`（缺封面/图集/营业时间/菜单/简介） |
| 不变 | 商家编辑 | `admin.merchant.write` | 运营仍可编辑，但内容完整度只做提示 |

### 4.4 幂等与审计

- 商家写接口沿用 `Idempotency-Key`（现有实现已要求）。
- 菜单/分类的增删改写审计，`beforeData/afterData` 只记 ID、状态与字段名，不记自由文本。

## 5. 前台 H5 改造

### 5.1 文件与职责

| 文件 | 改动 |
|---|---|
| `apps/h5/src/pages/MerchantDetailPage.tsx` | 重写为模块化详情页 |
| `apps/h5/src/components/MerchantGallery.tsx`（新增） | 头图 + 缩略图 + 全屏浏览 |
| `apps/h5/src/components/MerchantHours.tsx`（新增） | 今日状态 + 本周表 + 特殊日提示 |
| `apps/h5/src/components/MerchantOfferingList.tsx`（新增） | 按分类分组的菜单/服务列表 |
| `apps/h5/src/pages/StayPage.tsx` | 卡片补营业状态/人均/标签（已可点进详情） |
| `apps/h5/src/App.tsx` | 路由已存在 `/merchants/:merchantId`，无需改 |

### 5.2 模块与降级

| 模块 | 有数据 | 无数据 |
|---|---|---|
| 图集 | 横向滚动 + 全屏 | 中性占位块，无图不占大高度 |
| 营业状态 | 「营业中」/「已打烊」+ 今日时段 | 「营业时间待确认」 |
| 本周营业时间 | 7 行，休息日标注 | 整块隐藏 |
| 设施 | 受控字典标签（≤6 个 + 展开） | 整块隐藏 |
| 菜单 | 分类分组 + 名称/价格 | 「暂未上架商品或服务」 |
| 简介 | 三语回退 | 「商家暂未填写简介」 |
| 相册 | 网格 + 点击放大 | 整块隐藏 |

### 5.3 i18n 新增键（三语）

```text
merchant.hoursTitle / merchant.openNow / merchant.closedNow / merchant.hoursUnknown
merchant.weekday.0..6 / merchant.today / merchant.specialHours
merchant.facilities / merchant.menu / merchant.menuEmpty / merchant.priceUnknown
merchant.gallery / merchant.introEmpty / merchant.navAway
```

## 6. 商家后台改造

### 6.1 新增「菜单 / 服务」页

- 路由：/merchant/offerings
- 文件：apps/admin/src/pages/MerchantOfferingsPage.tsx（新增）
- 权限：merchant.offering.write（分类与单品增删改）；只读用 merchant.profile.read
- 类目可见：restaurant / leisure（住宿走房型页）

页面结构：

| 区块 | 内容 | 接口 |
|---|---|---|
| 分类栏 | 分类列表、增删改、排序 | /merchant/menu-categories |
| 单品表 | 名称（三语）、分类、价格、排序、状态 | GET /merchant/offerings（新增） |
| 新建/编辑弹窗 | 中文名必填，俄/哈可选；价格（元转分）；分类；排序 | POST/PUT /merchant/offerings |
| 归档 | 二次确认，说明不影响历史 | DELETE /merchant/offerings/:id |

交互约束：

- 金额输入用元，提交转分；空价格表示「价格面议」，不填 0。
- 三语名称：中文必填；俄/哈为空时前台回退中文，后台显示「未翻译」提示。
- 排序值仅影响同分类内展示顺序。

### 6.2 营业时间与设施

| 项 | 现状 | 改动 |
|---|---|---|
| 营业时间 | 商家资料表单已有整表编辑（hoursForm） | 补「今日预览」（按当前时间显示营业中/已打烊）；特殊营业日留 P1 |
| 设施 | 资料表单已有 facilities 多选 | 确认餐饮/休闲可见（按类目放开），字典沿用 merchant_facilities |
| 图集 | MediaPanel 已有新增/删除 | P1 补「设为封面」与拖拽排序；P0 保持 sort_order 输入 |

### 6.3 验收

- 商家能在一个页面完成「加分类 → 加菜品 → 调整价格/排序 → 归档」。
- 提交后 H5 详情页 5 秒内可见（无强缓存）。
- 所有写操作有审计；重复提交不产生重复行（幂等键）。

## 7. 平台后台改造

### 7.1 商家详情抽屉新增「内容完整度」

- 文件：apps/admin/src/pages/MerchantDetailDrawer.tsx
- 位置：独立「内容核对」tab（建议）或「概览」下方
- 数据：GET /admin/merchants/:id → contentCompleteness

检查项与提示：

| 项 | 判定 | 提示 |
|---|---|---|
| 封面 | coverUrl 为空 | 缺封面，H5 显示占位图 |
| 图集 | gallery 数量 0 | 缺环境图 |
| 营业时间 | 7 天全空 | 用户看不到营业状态 |
| 简介 | 三语全空 | 详情页显示「暂未填写」 |
| 菜单 | 无 active offering | 详情页显示「暂未上架」 |
| 坐标 | 经纬度为空或 0,0 | 无法导航 |

### 7.2 权限与边界

- 运营只做核对与提示；编辑仍走商家资料/子资源，避免运营替商家编造事实。
- 可提供「复制缺失项清单」按钮，便于线下通知商家。
- 列表筛选「内容不完整」放 P1。

## 8. 三语、空态与降级

### 8.1 回退链

请求 locale → zh-CN → merchants 原始字段。

- 回退时不向用户显示「未翻译」字样（避免噪音）；后台编辑页明确提示缺失语言。
- 价格统一以「分」传输，前端按 locale 格式化（人民币符号固定 ¥）。

### 8.2 空态清单

| 场景 | 文案 | 是否隐藏整块 |
|---|---|---|
| 无图集 | 中性占位（不写大段「暂无图片」） | 否，保留小高度 |
| 无营业时间 | 营业时间待确认 | 否，摘要行显示 |
| 无设施 | — | 是 |
| 无菜单 | 暂未上架商品或服务 | 否 |
| 无简介 | 商家暂未填写简介 | 否 |
| 无评价 | 暂无评价（不显示 0.0 分） | 否 |

### 8.3 演示素材

演示图片必须带「示例图片（演示数据）」标识；生产默认过滤无 isDemo 标记的演示图（沿用现有规范）。

## 9. 分期任务清单

### 9.1 P0（可独立上线，展示闭环）

| ID | 范围 | 涉及文件 | 验收 | 改动量 |
|---|---|---|---|---|
| P0-01 | 公共详情投影放开（hours/facilities/media/offerings） | apps/api/src/routes/public-catalog.ts、packages/db/src/repositories/merchant.ts | 餐饮/休闲详情返回 5 组新字段；无数据为空数组 | 0.5d |
| P0-02 | 契约扩展与校验 | packages/contracts/src/public/index.ts | 旧客户端不受影响；新字段 optional | 0.25d |
| P0-03 | H5 详情页重写 | MerchantDetailPage.tsx + 3 个组件 | 10 个模块按顺序渲染，空态符合 §8 | 0.5d |
| P0-04 | H5 列表卡片增强 | StayPage.tsx | 卡片显示营业状态/人均/标签，仍整卡可点 | 0.25d |
| P0-05 | 商家菜单页 + GET /merchant/offerings | 新页面、merchant.ts 路由 | 增删改查与归档全通；三语可填 | 0.5d |
| P0-06 | 营业时间今日预览 + 设施可见性 | MerchantProfileEditForm.tsx | 编辑后 H5 立即可见 | 0.25d |
| P0-07 | 平台内容完整度 | MerchantDetailDrawer.tsx、admin.ts | 6 项检查正确，缺项可定位 | 0.5d |
| P0-08 | 三语与验收 | i18n 三语文件 | 三语无截断；空态正确 | 0.25d |

### 9.2 P1（内容运营效率）

| ID | 范围 | 验收 | 改动量 |
|---|---|---|---|
| P1-01 | 特殊营业日编辑与展示 | 可按日期设休息/调整时段，H5 显示提示 | 0.5d |
| P1-02 | 图集封面选择与排序 | 可拖拽排序、设封面 | 0.5d |
| P1-03 | 列表筛选（营业中/人均/设施） | 筛选后列表与地图一致 | 0.5d |

### 9.3 P2（体验增强）

| ID | 范围 | 说明 |
|---|---|---|
| P2-01 | 评价摘要（只读） | 依赖真实评价数据，不生成假评分 |
| P2-02 | 周边推荐 | 只用真实商家数据 |
| P2-03 | 图片多尺寸/裁剪 | 可后置到对象存储项目 |

### 9.4 执行顺序

P0-01 → P0-02 →（P0-03 / P0-05 并行）→ P0-04 → P0-06 → P0-07 → P0-08；P1 在 P0 上线后按运营诉求排。

## 10. 风险与开放问题

| 编号 | 决策点 | A | B | 默认建议 |
|---|---|---|---|---|
| Q1 | 是否展示商家电话 | 不展示（只导航） | 展示脱敏号码 | A |
| Q2 | 菜单是否展示价格 | 展示，标注「以店内为准」 | 只展示名称 | A |
| Q3 | 商家能否自传图 | 可以，需授权字段 | 仅运营上传 | A（沿用 media 授权字段） |
| Q4 | 跨零点营业 | 不支持，按次日解释并标注 | 支持跨天模型 | A（本期） |
| Q5 | 特殊营业日是否 P0 | 放 P1 | 放 P0 | A |

### 10.1 主要风险

| 风险 | 缓解 |
|---|---|
| 商家长期不填内容，详情页大面积空态 | 平台内容完整度提示 + 线下运营推动；空态文案不制造「故障感」 |
| 菜单价格与实际不符 | 展示时标注「以店内为准」；商家可随时改 |
| 营业时间跨天表达错误 | 本期不支持跨天，文案明确；后续单独建模 |
| 三语缺失导致俄/哈体验下降 | 回退中文 + 后台缺语言提示 |

### 10.2 需补记到 ARCH_SPEC.md 的条目

1. §7.3 公共契约：GET /merchants/:id 增 businessHours / specialHours / facilities / images / menuCategories。
2. §7.4 商家契约：补 GET /merchant/offerings（列表）。
3. §10 验收：餐饮/休闲详情页三语与空态验收口径。

### 10.3 与既有约束的关系

- 不涉及支付、券、团购、下单，不触发 §1644 分账红线。
- 不新增表、不新增错误码，避免冻结基线变更。
- 住宿 V2 的房型/报价/订单链路不受影响。
