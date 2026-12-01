# 三类详情页架构规约 v1

- 范围：商户详情、酒店详情、商品详情（代搜）。
- 设计输入：`/tmp/ktt-design/merchant.txt`、`hotel.txt`、`product.txt`。
- 现状输入：指定 H5 页面、API 路由、`packages/contracts`、最近五个数据库迁移。
- 语言：固定 `zh-CN`、`ru-RU`、`kk-KZ`。
- 金额：数据库与 API 一律整数分，字段后缀统一 `*_fen` / `*Fen`。
- 交易：商户页、商品页仅引导、留资、拨号；不创建支付、订单或购物车。
- 酒店：保留支付宝分账；押金必须沿原支付路径退款。
- 隐私：禁止持久化证件、银行卡、验证码、精确经纬度、完整地址。
- 迁移：已应用迁移不可修改；所有调整只能追加新迁移。
- 错误码：冻结现有错误码表，不新增、不改义、不跨语义复用。
- 不确定能力统一标记“待确认”，不得由文档替现有代码作能力承诺。

## §1 差距分析表

### 1.1 商户详情

| 页 | 设计模块(01-10) | 现状 | 缺口一句话 |
|---|---|---|---|
| 商户 | 01 头图与环境 | 部分 | 已有图集，缺门脸、店内、菜品/项目、路口地标的场景排序与授权投影。 |
| 商户 | 02 身份行 | 部分 | 已有名称、评分、品类，缺三语并列、翻译状态及司机评价来源样本量。 |
| 商户 | 03 三个硬指标 | 部分 | 已有人均和营业态，缺合作区驾车分钟、关门时间与核验时间。 |
| 商户 | 04 硬条件四格 | 部分 | 契约与迁移已有主干，H5 尚未消费清真四级、同桌人数、俄语菜单、刷卡态。 |
| 商户 | 05 招牌/项目 | 部分 | 已有 offering 与分类，缺图片、三语并列、份量/时长及计价单位。 |
| 商户 | 06 小二哥建议 | 无 | 注册表已有契约意图，实际建议路由与规则降级接线未见。 |
| 商户 | 07 价格与结账 | 部分 | 迁移支持披露，页面仍缺司机服务费为零、到店付商户的结构化说明。 |
| 商户 | 08 司机评价 | 无 | 缺公开分页、到店资格、原文/译文、AI 标识与标签聚合。 |
| 商户 | 09 设施 | 部分 | 已有通用设施数组，缺司机设施白名单、核验来源与核验时间。 |
| 商户 | 10 底部固定栏 | 部分 | 已有拨号、导航、打车，缺电话未接后的留资降级与统一动作投影。 |

### 1.2 酒店详情

| 页 | 设计模块(01-10) | 现状 | 缺口一句话 |
|---|---|---|---|
| 酒店 | 01 头图与房内 | 部分 | 已有图片，缺院门夜景、床位、单间、淋浴的固定顺序及授权状态。 |
| 酒店 | 02 身份卡 | 部分 | 已有名称、评分、标签，缺三语并列、翻译状态和按床位售卖摘要。 |
| 酒店 | 03 三指标 | 部分 | 已有 offer、位置和房态，缺床位最低价、合作区驾车分钟、柜台值守态。 |
| 酒店 | 04 硬条件四格 | 部分 | 迁移已有停车车型、俄语前台、热水，登记材料状态仍待确认。 |
| 酒店 | 05 房型三种 | 部分 | 房型、价格、库存主干存在，小时房独立库存与计价语义待确认。 |
| 酒店 | 06 小二哥建议 | 无 | 无基于真实 offer 的人数、离店时间、付款方式建议投影。 |
| 酒店 | 07 价格与结账 | 部分 | 已有线上 offer 链路，缺分账责任、押金原路退和不锁价说明的统一展示。 |
| 酒店 | 08 评价 | 部分 | 已有订单评价表，缺公共分页、标签聚合和空样本口径。 |
| 酒店 | 09 设施 | 部分 | 已有通用设施，缺叫醒、热水、监控、寄存、院内停车的司机化口径。 |
| 酒店 | 10 底部固定栏 | 部分 | 已能选 offer 进入预订，缺固定拨号/定位与付款失败恢复说明。 |

### 1.3 商品详情（代搜）

| 页 | 设计模块(01-10) | 现状 | 缺口一句话 |
|---|---|---|---|
| 商品 | 01 主图区 | 无 | H5 商品详情页不存在；媒体授权、缓存策略和失败降级均未接线。 |
| 商品 | 02 价格区 | 部分 | 迁移与契约已有报价快照，公共详情 API 实现未见。 |
| 商品 | 03 标题 | 部分 | 翻译表已存在，缺原始标题、当前译名和翻译状态的页面投影。 |
| 商品 | 04 小二哥推荐卡 | 部分 | 契约有推荐结构，缺只引用可核验事实的生成与规则降级。 |
| 商品 | 05 交付三段条 | 部分 | 已有时效与交付点类型，取货凭据和宾馆前台说明仍需结构化。 |
| 商品 | 06 规格选择 | 部分 | SKU 表已存在，缺不确定型号、互斥校验、断货和低库存接线。 |
| 商品 | 07 规格参数 | 部分 | 属性表已存在，缺单位归一、排序、三语完整性和字段上限验收。 |
| 商品 | 08 购买与售后 | 部分 | 披露表已存在，缺必读确认、破损时限和非自营固定话术。 |
| 商品 | 09 司机评价 | 无 | 未见商品评价表及完成履约资格、原文/AI 译文投影。 |
| 商品 | 10 底部固定栏 | 无 | 缺拨号、选规格/不确定型号留资 CTA；禁止接入支付。 |

### 1.4 共性结论

| 主题 | 现状 | 规约 |
|---|---|---|
| 服务端投影 | `GET /merchants/:id` 混合通用字段与部分详情字段 | 页面事实由服务端投影，H5 不自行推断。 |
| 三语 | 页面主要消费当前 locale | 原文与当前译文并存，并返回人工/机翻/中文回退状态。 |
| 地理隐私 | 既有响应仍含坐标与地址 | 新详情投影只给 POI 引用、短期导航令牌或路线提示。 |
| 媒体 | 通用 URL 数组为主 | 场景、排序、授权状态必须结构化；未授权不得发布。 |
| 评价 | 三页能力不一致 | 评分样本为零时返回空值，不生成虚假评分或评论。 |
| 状态 | 多处由页面拼文案 | 营业、房态、报价、库存、翻译均返回显式枚举。 |
| 埋点 | 详情页核心断点覆盖不足 | 仅记录枚举与内部 ID，不记录电话、地址、证件、备注正文。 |

## §2 数据模型

### 2.1 数据原则与迁移状态

- `202611191130_detail_pages_v1.sql` 已存在；是否已部署到各环境待确认，禁止回改。
- `202611191200_merchant_consultation_leads.sql` 已存在于工作区；应用状态待确认，禁止假定已上线。
- “已存在”表示仓库迁移文件已有；“追加建议”表示只能创建时间戳更晚的新迁移。
- 三语优先使用业务主键 + `locale` 联合主键的翻译表。
- 公开电话属于商家资料；用户回拨电话属于 PII，必须加密、限时、不可索引。
- 路线只保存 POI 引用、区域枚举或短提示，不新增精确坐标与完整地址字段。

### 2.2 商户详情表/字段

| 状态 | 表名.字段 | 类型 | 可空 | 默认 | 索引/约束 | 三语命名 | PII 风险 |
|---|---|---|---|---|---|---|---|
| 已存在 | `merchant_detail_profiles.merchant_id` | uuid | 否 | 无 | PK/FK merchants | 否 | 无 |
| 已存在 | `merchant_detail_profiles.halal_level` | text | 否 | pending | 四级枚举；普通索引 | 否 | 低 |
| 已存在 | `merchant_detail_profiles.halal_evidence_ref` | text | 是 | null | 仅内部引用；禁存证件内容 | 否 | 中 |
| 已存在 | `merchant_detail_profiles.large_table_capacity` | smallint | 是 | null | 1–99 | 否 | 无 |
| 已存在 | `merchant_detail_profiles.russian_menu_state` | text | 否 | unknown | yes/no/partial/unknown | 否 | 无 |
| 已存在 | `merchant_detail_profiles.card_payment_state` | text | 否 | unknown | yes/no/partial/unknown | 否 | 无 |
| 已存在 | `merchant_detail_profiles.origin_drive_minutes` | smallint | 是 | null | 0–180 | 否 | 无 |
| 已存在 | `merchant_detail_profiles.checkout_mode` | text | 否 | pay_merchant | pay_merchant/unknown | 否 | 无 |
| 已存在 | `merchant_detail_profiles.metrics_verified_at` | timestamptz | 是 | null | 无 | 否 | 无 |
| 已存在 | `merchant_detail_profile_translations` | table | — | — | PK merchant_id+locale | `translated_name/route_hint/checkout_disclosure` | 无 |
| 已存在 | `merchant_media.scene_type` | text | 否 | gallery | merchant+scene+sort 索引 | caption 现状待确认 | 无 |
| 已存在 | `merchant_media.authorization_status` | text | 否 | pending | authorized/pending/revoked | 否 | 中，版权 |
| 已存在 | `merchant_offerings.portion_hint_code` | text | 是 | null | 建议字典化 | 通过 i18n key | 无 |
| 已存在 | `merchant_offerings.duration_minutes` | integer | 是 | null | >0 | 否 | 无 |
| 已存在 | `merchant_reviews.visit_evidence_type` | text | 是 | null | 三类资格证据 | 否 | 中，需去标识 |
| 已存在 | `merchant_reviews.original_locale` | text | 否 | zh-CN | 追加校验为 app_locale | 否 | 无 |
| 已存在 | `merchant_reviews.ai_translation_status` | text | 否 | none | 三态枚举 | 否 | 无 |
| 已存在 | `merchant_consultation_leads.contact_phone_ciphertext` | bytea | 是 | null | 禁止索引与明文导出 | 否 | 高 |
| 已存在 | `merchant_consultation_leads.expires_at` | timestamptz | 否 | 无 | 到期清理索引 | 否 | 中 |
| 追加建议 | `merchant_consultation_leads.locale` | app_locale | 否 | zh-CN | 普通索引非必需 | 记录提交语言 | 低 |

### 2.3 酒店详情表/字段

| 状态 | 表名.字段 | 类型 | 可空 | 默认 | 索引/约束 | 三语命名 | PII 风险 |
|---|---|---|---|---|---|---|---|
| 已存在 | `hotel_profiles.origin_drive_minutes` | smallint | 是 | null | 0–180 | 否 | 无 |
| 已存在 | `hotel_profiles.parking_vehicle_class` | text | 否 | unknown | car_only/van/trailer/unknown | 否 | 无 |
| 已存在 | `hotel_profiles.russian_frontdesk_state` | text | 否 | unknown | yes/no/partial/unknown | 否 | 无 |
| 已存在 | `hotel_profiles.hot_water_state` | text | 否 | unknown | all_day/limited/unknown | 否 | 无 |
| 已存在 | `hotel_profiles.deposit_refund_mode` | text | 否 | original_route | 固定 original_route | 否 | 无 |
| 已存在 | `hotel_profile_translations.parking_note` | varchar(160) | 是 | null | PK merchant_id+locale | 每 locale 一行 | 无 |
| 已存在 | `hotel_profile_translations.deposit_note` | varchar(240) | 是 | null | PK merchant_id+locale | 每 locale 一行 | 无 |
| 已存在 | `hotel_room_types.driver_room_class` | text | 是 | null | bed/room/hourly | 否 | 无 |
| 已存在 | `hotel_room_types.floor_area_sqm` | numeric(6,2) | 是 | null | >0 | 否 | 无 |
| 已存在 | `hotel_room_types.bathroom_type` | text | 是 | null | private/shared/unknown | 否 | 无 |
| 已存在 | `hotel_order_reviews.original_locale` | text | 否 | zh-CN | 追加校验为 app_locale | 否 | 低，评论脱敏 |
| 已存在 | `hotel_order_reviews.translated_text` | text | 是 | null | 无 | 当前单译文 | 低 |
| 已存在 | `hotel_order_reviews.translation_provider` | text | 是 | null | 供应方白名单待确认 | 否 | 低 |
| 已存在 | `hotel_order_reviews.translation_reviewed` | boolean | 否 | false | 无 | 否 | 无 |
| 追加建议 | `hotel_profiles.registration_material_state` | text | 否 | unknown | passport_only/passport_with_visa/unknown | 否 | 无，禁存证件 |
| 追加建议 | `hotel_profiles.frontdesk_live_mode` | text | 否 | unknown | staffed/call_on_duty/unknown | 否 | 无 |
| 追加建议 | `hotel_room_types.price_updated_at` | timestamptz | 是 | null | 无 | 否 | 无 |

### 2.4 商品详情表/字段

| 状态 | 表名.字段 | 类型 | 可空 | 默认 | 索引/约束 | 三语命名 | PII 风险 |
|---|---|---|---|---|---|---|---|
| 已存在 | `product_detail_profiles.source_item_ref` | text | 否 | 无 | 唯一；不得含敏感查询串 | 否 | 中，来源合规 |
| 已存在 | `product_detail_profiles.source_authorization_status` | text | 否 | pending | authorized/pending/revoked | 否 | 中，版权 |
| 已存在 | `product_detail_profiles.sales_30d` | integer | 是 | null | >=0 | 否 | 无 |
| 已存在 | `product_detail_profiles.quote_generated_at` | timestamptz | 否 | now | 报价窗口约束 | 否 | 无 |
| 已存在 | `product_detail_profiles.quote_expires_at` | timestamptz | 否 | 无 | 过期索引 | 否 | 无 |
| 已存在 | `product_detail_profiles.freight_fen` | bigint | 否 | 0 | >=0 | 否 | 无 |
| 已存在 | `product_detail_profiles.service_fee_fen` | bigint | 否 | 0 | >=0 | 否 | 无 |
| 已存在 | `product_detail_profiles.delivery_days_min/max` | smallint | 是 | null | min<=max | 否 | 无 |
| 已存在 | `product_detail_profiles.delivery_point_type` | text | 否 | hotel_frontdesk | 三态枚举 | 否 | 无 |
| 已存在 | `product_detail_translations` | table | — | — | PK product_id+locale | title/reason/delivery_note | 无 |
| 已存在 | `product_skus` | table | — | — | product+source_sku 唯一 | 译文走子表 | 无 |
| 已存在 | `product_sku_translations` | table | — | — | PK sku_id+locale | label/plain_hint | 无 |
| 已存在 | `product_attributes` | table | — | — | product+attribute_code 唯一 | 译文走子表 | 无 |
| 已存在 | `product_attribute_translations` | table | — | — | PK attribute_id+locale | name/value/unit | 无 |
| 已存在 | `product_disclosures` | table | — | — | product+code 唯一 | 译文走子表 | 无 |
| 已存在 | `product_search_leads.contact_phone_ciphertext` | bytea | 是 | null | 禁止索引与明文导出 | 否 | 高 |
| 已存在 | `product_search_leads.hotel_ref` | uuid | 是 | null | FK merchants | 否 | 中，仅引用 |
| 已存在 | `product_search_leads.expires_at` | timestamptz | 否 | 无 | 到期清理索引 | 否 | 中 |
| 追加建议 | `product_media` | table | — | — | product+sort；仅 authorized 发布 | caption 三语子表 | 中，版权 |
| 追加建议 | `product_reviews` | table | — | — | order 唯一；product+created 索引 | 原文+译文状态 | 中，评论脱敏 |

### 2.5 禁止持久化与处理规则

| 数据 | 规则 |
|---|---|
| 护照、签证、身份证 | 仅页面提示“到店出示”，平台数据库不接收、不上传、不 OCR。 |
| 银行卡、支付密码、验证码 | 仅由支付宝托管；应用日志与数据库不得出现。 |
| 精确经纬度 | 新详情模型不落库；导航使用既有受控 POI/令牌，旧字段治理另案处理。 |
| 完整地址 | 不写入新表；交付只存酒店引用或区域型交付点。 |
| 联系电话 | 商户公开电话可展示；用户电话仅密文、TTL、权限审计。 |
| 自由文本 | note 限长、敏感词扫描、日志脱敏，不用于模型长期记忆。 |

## §3 API 契约

### 3.1 契约总则

- 契约定义集中在 `packages/contracts/src/public/detail.ts` 与 `registry.ts`。
- 注册表存在不等于路由已实现；未在 API 路由中接线的能力标记“待实现”。
- `GET /merchants/:id` 可保留兼容字段，但详情专用字段以 `detailProfile` 为准。
- 商户与商品动作白名单：`call`、`navigate`、`submitLead`；禁止 `book`、`pay`、`cart`。
- 酒店动作可包含 `selectOffer`、`book`，支付仍复用既有酒店订单与支付宝分账链路。
- 翻译缺失必须返回 `translationStatus=fallback_zh`，客户端不得静默伪装完整三语。
- 所有写操作要求 visitor 会话与幂等键；只读端点使用自然幂等。

### 3.2 端点清单

| 端点 method+path | 变更 | 要点 | 错误码策略 |
|---|---|---|---|
| `GET /merchants/:id` | 改造 | 返回 merchant `detailProfile`、授权图集、设施、菜单；不新增交易动作。 | `KTT_1003` 不存在；内部异常 `KTT_9000`。 |
| `GET /merchants/:id/reviews` | 新增 | 司机评价分页；原文、译文、验证态、样本量；空列表合法。 | `KTT_1000/1003/9000` 按冻结语义。 |
| `POST /merchants/:id/recommendations:preview` | 新增 | 仅组合真实 offering；模型失败返回规则结果并标 degraded。 | 校验 `1000`；资源 `1003`；AI 降级 `2401`。 |
| `POST /merchants/:id/leads` | 新增 | 人数、预算、偏好、可选加密电话；不生成订单。 | `1000/1001/1003/1004/1100`。 |
| `GET /hotels/:id/offers` | 改造 | 保持只读、不锁库存；补床位/房间/小时房单位和价格时间戳。 | 校验 `1000`；资源 `1003`；房态不足不用伪造成功。 |
| `GET /hotels/:id/reviews` | 新增 | 仅已完成入住订单；空样本不计算虚假平均分。 | `1000/1003/9000`。 |
| 既有酒店下单/支付端点 | 改造 | 下单前重验 offer；支付宝分账；押金原路退；不新建详情页支付端点。 | 房态 `2001`；状态 `2003`；支付 `2501`。 |
| `GET /products/:id` | 新增 | 报价快照、授权媒体、SKU、参数、交付、披露、动作白名单。 | `1000/1003/2101/2301/9000`。 |
| `GET /products/:id/reviews` | 新增 | 仅完成履约评价；原文与 AI 译文分离。 | `1000/1003/9000`。 |
| `POST /products/:id/leads` | 新增 | `skuId` 与 `skuUncertain` 互斥；只留资，不支付。 | `1000/1001/1003/1004/1100/2102`。 |
| `GET /products/:id/alternatives` | 新增 | 断货或超预算候选；不自动替用户选择。 | `1000/1003/2102/2301`。 |
| `GET /detail-contact-config` | 新增 | 返回受控客服电话与服务时段；号码不写死在文案 key。 | `1000/9000`。 |

### 3.3 错误码冻结策略

| 场景 | 允许错误码 | 禁止做法 |
|---|---|---|
| 参数、互斥、范围错误 | `KTT_1000` | 不新增“SKU 未选”等新码。 |
| 会话缺失或过期 | `KTT_1001` | 不用 `1003` 隐藏认证问题。 |
| 资源不存在 | `KTT_1003` | 不复用为断货、满房或报价过期。 |
| 幂等键冲突 | `KTT_1004` | 不复用为普通业务冲突。 |
| 请求限流 | `KTT_1100` | 不以 `9000` 表达限流。 |
| 酒店房态不足 | `KTT_2001` | 不新增详情页专用满房码。 |
| 报价已过期 | `KTT_2101` | 不继续展示可提交 CTA。 |
| 无商品候选 | `KTT_2102` | 不复用 `1003`。 |
| 商品源不可用 | `KTT_2301` | 不伪造价格、库存、时效。 |
| AI 不可用 | `KTT_2401` | 有规则结果时返回降级数据；不编造建议。 |
| 支付调用失败 | `KTT_2501` | 仅酒店链路使用；商户/商品不得触发。 |
| 内部错误 | `KTT_9000` | 不承载已知业务状态。 |

### 3.4 响应与状态约束

- 评价摘要：`sampleCount=0` 时 `average=null`，不得显示“暂无评价但 5.0 分”。
- 商品报价：`generatedAt`、`expiresAt` 必填；过期后禁止提交旧报价。
- 商品总价：`goodsFen + freightFen + serviceFeeFen = totalFen`，由服务端校验。
- 商户结账：`driverServiceFeeFen` 固定为 0，付款对象为商户。
- 酒店详情：报价只读且不锁房；支付前必须二次校验价格与库存。
- 图片：C 端只返回 `authorizationStatus=authorized`；撤销授权后立即停止投影。
- 导航：新契约不得返回精确坐标或完整地址；既有兼容字段治理待确认。
- 电话：配置与公开电话可返回；用户留资电话永不回显。

## §4 后台表单

### 4.1 表单共则

- 复用 `MerchantProfileEditForm.tsx`、`MerchantSubResources.tsx`、`HotelOpsPage.tsx`、`ProductsPage.tsx` 的既有后台框架。
- 三语文本固定三个并列输入：中文必填；俄语、哈语按发布门槛校验。
- 每个译文记录 `human`、`machine_draft`、`fallback_zh`，机器稿必须可见标记。
- 金额控件可显示元，但提交前转整数分；禁止浮点金额进入 API。
- 媒体必须选择场景和授权状态；`pending/revoked` 不可预览为 C 端已发布。
- 表单不得出现证件号、证件图片、银行卡、验证码、精确坐标、完整地址输入。
- “待确认”必须是显式枚举值，不允许用空字符串代替未知状态。

### 4.2 商户详情表单

| 字段 | 控件 | 校验 | 三语录入 |
|---|---|---|---|
| 中文原名 | 单行文本 | 必填；与门头一致；1–120 字 | `zh-CN` 原文 |
| 俄语名/哈语名 | 并列文本 | 各 1–160 字；可机器稿 | `ru-RU`、`kk-KZ` |
| 清真等级 | 单选 | certified/self_declared/pending/non_halal | 枚举文案走 key |
| 清真证据引用 | 受控引用选择 | 仅内部引用；禁止上传持有人证件 | 否 |
| 最大同桌人数 | 数字步进 | 1–99；未知可空 | 否 |
| 俄语菜单状态 | 单选 | yes/no/partial/unknown | 枚举文案走 key |
| 刷卡状态 | 单选 | yes/no/partial/unknown | 枚举文案走 key |
| 合作区驾车分钟 | 数字步进 | 0–180；记录核验时间 | 否 |
| 营业时间/特殊日期 | 周表+日期例外 | 开闭时间成对；跨午夜显式标记 | 备注三语 |
| 菜品/项目 | 可排序子表 | 名称中文必填；价格为分；时长>0 | 名称/描述三语 |
| 份量提示 | 字典选择 | 只选既有 code；禁止自由生成价格 | key 三语 |
| 场景图片 | 上传+排序 | 场景必选；授权必选；仅 authorized 发布 | caption 三语 |
| 路线提示 | 三语短文本 | 每语≤160；不得写完整地址/坐标 | 三语并列 |
| 结账披露 | 三语短文本 | 每语≤240；必须表达司机服务费 0 | 三语并列 |
| 设施 | 多选 | 只用司机设施白名单 | 标签走 key |
| 公开电话 | 电话文本 | 商家授权；格式校验；可撤销 | 否 |

### 4.3 酒店详情表单

| 字段 | 控件 | 校验 | 三语录入 |
|---|---|---|---|
| 酒店三语名 | 三列文本 | 中文必填；俄/哈可机器稿 | 三语并列 |
| 合作区驾车分钟 | 数字步进 | 0–180；记录核验时间 | 否 |
| 可停车车型 | 单选 | car_only/van/trailer/unknown | 枚举走 key |
| 俄语前台状态 | 单选 | yes/no/partial/unknown | 枚举走 key |
| 热水状态 | 单选 | all_day/limited/unknown | 枚举走 key |
| 柜台值守方式 | 单选 | staffed/call_on_duty/unknown；字段待追加 | 枚举走 key |
| 登记材料提示 | 单选 | 不录证件内容；枚举最终值待确认 | 枚举走 key |
| 入住/退房时间 | 时间选择 | HH:mm；逻辑顺序校验 | 否 |
| 押金金额 | 金额控件 | 整数分；可空；不得浮点 | 否 |
| 押金退款方式 | 只读单选 | 固定 original_route | 说明三语 |
| 支付模式 | 只读/单选 | 线上仅支付宝分账；现状待核验 | 枚举走 key |
| 房型分类 | 单选 | bed/room/hourly | 枚举走 key |
| 房型价格与单位 | 金额+单位 | 分；per_bed/per_room/per_4h | 单位走 key |
| 房型包含项 | 多选+短文本 | 最多 12 项；不得写无法核验承诺 | 三语并列 |
| 库存/余量 | 库存控件 | 非负；小时房库存口径待确认 | 否 |
| 停车/押金说明 | 三语短文本 | 160/240 字上限 | 三语并列 |
| 场景图片 | 上传+排序 | 院门、床位、单间、淋浴优先；须授权 | caption 三语 |

### 4.4 商品详情表单

| 字段 | 控件 | 校验 | 三语录入 |
|---|---|---|---|
| 来源平台引用 | 受控文本 | 必填唯一；不得含敏感查询串 | 否 |
| 来源授权状态 | 单选 | authorized/pending/revoked | 枚举走 key |
| 原始标题 | 只读/文本 | 保留来源原文 | 中文原文 |
| 展示标题 | 三列文本 | 每语必有状态；不可静默伪译 | 三语并列 |
| 商品价 | 金额控件 | 整数分；来源可核验 | 否 |
| 国内运费 | 金额控件 | 整数分；>=0 | 否 |
| 服务费 | 金额控件 | 整数分；规则来源待确认 | 说明三语 |
| 报价有效期 | 日期时间范围 | expires>generated | 否 |
| 30 日销量 | 数字 | >=0；来源时间可追溯 | 否 |
| 交付天数 | 双数字 | 0–90；min<=max | 否 |
| 交付点 | 单选 | hotel_frontdesk/cooperation_zone_point/unknown | 枚举走 key |
| 交付说明 | 三语短文本 | 每语≤240；禁完整地址 | 三语并列 |
| SKU | 可排序子表 | 来源 SKU 唯一；价格分；库存枚举 | label/hint 三语 |
| 规格参数 | 可排序键值表 | code 唯一；单位标准化；最多 20 | name/value 三语 |
| 风险披露 | 可排序折叠项 | code 唯一；requiredAck 显式 | text 三语 |
| 商品媒体 | 上传/来源导入 | 仅授权素材；禁止未确认去水印发布 | caption 三语 |
| 推荐原因 | 三语文本 | 仅可核验事实；每语≤320 | 三语并列 |

## §5 三语 key

### 5.1 命名规范

- 统一格式：`detail.<page>.<module>.<semantic>`。
- 页面：`merchant`、`hotel`、`product`；模块使用 `m01` 至 `m10`。
- 状态：`detail.<page>.state.<state_name>`；错误提示不复制错误码语义。
- 枚举：`detail.enum.<domain>.<value>`，三页共享同一事实口径。
- CTA：`detail.<page>.action.<verb>`；禁止把电话号码、金额、店名写进 key。
- 插值只允许命名参数，如 `{count}`、`{amount}`、`{minutes}`、`{time}`。
- 俄语预留约中文 1.4 倍宽度；哈语不得依赖俄语回退。

### 5.2 商户页 key 分组

| 分组 | 示例前缀 | 估算 |
|---|---|---:|
| 01 图集/授权 | `detail.merchant.m01.*` | 8 |
| 02 身份/评分来源 | `detail.merchant.m02.*` | 8 |
| 03 人均/驾车/营业 | `detail.merchant.m03.*` | 12 |
| 04 清真/桌位/语言/刷卡 | `detail.merchant.m04.*` | 20 |
| 05 菜品/项目/单位 | `detail.merchant.m05.*` | 14 |
| 06 建议/降级/免责声明 | `detail.merchant.m06.*` | 12 |
| 07 结账披露 | `detail.merchant.m07.*` | 8 |
| 08 评价/AI 译 | `detail.merchant.m08.*` | 12 |
| 09 设施 | `detail.merchant.m09.*` | 16 |
| 10 拨号/导航/打车/留资 | `detail.merchant.m10.*` | 12 |
| 状态与空态 | `detail.merchant.state.*` | 14 |

### 5.3 酒店页 key 分组

| 分组 | 示例前缀 | 估算 |
|---|---|---:|
| 01–04 图集/身份/指标/硬条件 | `detail.hotel.m01.*`–`m04.*` | 42 |
| 05 房型/单位/余量 | `detail.hotel.m05.*` | 18 |
| 06 建议 | `detail.hotel.m06.*` | 10 |
| 07 分账/押金/退款 | `detail.hotel.m07.*` | 16 |
| 08–09 评价/设施 | `detail.hotel.m08.*`–`m09.*` | 24 |
| 10 预订/拨号/定位 | `detail.hotel.m10.*` | 12 |
| 状态与空态 | `detail.hotel.state.*` | 16 |

### 5.4 商品页 key 分组

| 分组 | 示例前缀 | 估算 |
|---|---|---:|
| 01–03 图片/价格/标题 | `detail.product.m01.*`–`m03.*` | 30 |
| 04 推荐/降级 | `detail.product.m04.*` | 10 |
| 05 交付三段 | `detail.product.m05.*` | 12 |
| 06 SKU/型号不确定 | `detail.product.m06.*` | 16 |
| 07 参数/单位 | `detail.product.m07.*` | 10 |
| 08 风险披露/确认 | `detail.product.m08.*` | 16 |
| 09 评价/AI 译 | `detail.product.m09.*` | 10 |
| 10 拨号/留资 | `detail.product.m10.*` | 10 |
| 状态与空态 | `detail.product.state.*` | 16 |

### 5.5 数量估算

- 商户页约 136 个 key；酒店页约 138 个；商品页约 130 个。
- 共用枚举、金额、翻译、授权、网络空态约 45 个 key。
- 总量约 449 个 key × 3 locale；最终以去重后的 key 清单为准。

## §6 实施任务 T1…Tn

| 任务 | 改动文件 | 验收命令 |
|---|---|---|
| T1 冻结并校验详情契约 | `packages/contracts/src/public/detail.ts`、`registry.ts`、tests | `pnpm --filter @ktt/contracts check` |
| T2 审计最近五个迁移应用状态 | `packages/db/migrations`、迁移记录 | `pnpm --filter @ktt/db check` |
| T3 追加酒店缺口字段迁移 | 新迁移、hotel repository | `pnpm --filter @ktt/db test` |
| T4 追加商品媒体与评价迁移 | 新迁移、product repository | `pnpm --filter @ktt/db test` |
| T5 校验留资迁移与 TTL | `202611191200_merchant_consultation_leads.sql`、cleanup job | `pnpm --filter @ktt/db test` |
| T6 接线商户详情聚合 | `public-catalog.ts`、merchant projection | `pnpm --filter @ktt/api test` |
| T7 接线商户评价与建议 | public routes、use cases、contracts tests | `pnpm --filter @ktt/api test` |
| T8 接线商户留资 | lead route、repository、限流与清理 | `pnpm --filter @ktt/api test` |
| T9 接线酒店详情投影 | `public-catalog.ts`、`hotels.ts` | `pnpm --filter @ktt/api test` |
| T10 验证酒店分账与退款 | hotel order/payment routes、webhook tests | `pnpm --filter @ktt/api test` |
| T11 接线酒店评价 | hotel review repository、public route | `pnpm --filter @ktt/api test` |
| T12 新增商品只读详情路由 | product route、use case、repository | `pnpm --filter @ktt/api test` |
| T13 接线商品留资与替代品 | product lead/alternative routes | `pnpm --filter @ktt/api test` |
| T14 建立三语后台表单 | admin contracts、routes、pages、i18n | `pnpm --filter @ktt/admin typecheck` |
| T15 重塑商户详情 H5 | `MerchantDetailPage.tsx`、i18n、analytics | `pnpm --filter @ktt/h5 test` |
| T16 重塑酒店详情 H5 | `HotelDetailPage.tsx`、i18n、analytics | `pnpm --filter @ktt/h5 test` |
| T17 新建商品详情 H5 | H5 page、router、i18n、analytics | `pnpm --filter @ktt/h5 test` |
| T18 隐私与日志审计 | DTO、日志、埋点、留资清理 | `pnpm test:security` |
| T19 错误码与 OpenAPI 回归 | contracts tests、OpenAPI snapshot | `pnpm --filter @ktt/contracts check` |
| T20 三语与端到端验收 | locale checker、API/H5 fixtures | `pnpm test && pnpm build` |

### 6.1 任务依赖与发布门槛

- T1、T2 先行；注册表、路由、迁移状态不一致时禁止进入页面开发。
- T3–T5 只能追加迁移；不得编辑已应用 SQL。
- T6–T13 完成后再做 T15–T17；H5 不自行拼接缺失事实。
- T10 必须用支付沙箱证明分账与押金原路退；仅文案或 mock 不算验收。
- T12–T13 必须证明商品详情不调用下单、支付或商户履约状态端点。
- T18 检查请求日志、错误详情、埋点、导出均不含禁存数据。
- T19 发现新错误码、改义或跨语义复用时直接阻断发布。
- 三种 locale 关键 key 检查通过；缺失只允许显式 `fallback_zh`。
- 所有 C 端媒体必须为 authorized；测试 fixture 不含真实敏感数据。

## §7 待拍板问题

1. **商户到店评价资格**：导航事件、前台一次性码、订单绑定三种方案采用哪一种？
2. **清真证据公开范围**：仅展示等级与核验日期，还是允许脱敏证据缩略图？
3. **酒店登记材料枚举**：`passport_with_visa` 是否覆盖全部外籍旅客场景？
4. **酒店小时房模型**：复用夜间库存，还是建立独立库存池与计价日历？
5. **酒店押金交易结构**：与房费同单分账还是独立交易；退款责任主体需确认。
6. **商品媒体授权**：来源图片缓存、中转、裁剪及去水印的授权边界是什么？
7. **商品评价来源**：仅平台完成履约评价，还是允许展示有授权的来源平台评价？
8. **三语发布门槛**：`kk-KZ` 机器稿可否显著标记后上线，还是必须母语校对？

DONE-ARCH-SPEC-v1
