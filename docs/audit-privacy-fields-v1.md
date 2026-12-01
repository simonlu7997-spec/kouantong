# 隐私与字段扫描（T18）

- 范围：全部迁移、新增详情页代码、留资写入路径、日志输出。
- 方法：迁移列名扫描 + 代码写入路径追踪 + 日志关键字扫描。
- 结论：**禁持久化项均未出现；留资过期缺少清理作业，属真实缺口。**

## 1. 迁移扫描

| 检查项 | 结果 | 证据 |
|---|---|---|
| 证件号（id_card / passport_no / id_number） | 无 | 全量迁移 0 命中 |
| 银行卡（bank_card / card_no / cvv） | 无 | 0 命中 |
| 验证码（verification_code / sms_code / otp_code） | 无 | 0 命中 |
| 新表是否含敏感列 | 无 | detail_pages / consultation_leads 两个迁移 0 命中 |

## 2. 既有例外（基线遗留，非本次新增）

| 位置 | 内容 | 处置 |
|---|---|---|
| `merchants.address_text` | 完整地址 | ARCH_SPEC 基线遗留，待迁移到区域码 + POI 引用 |
| `merchants.longitude / latitude` | 精确坐标 | 同上；H5 地图仍依赖，T7 已标注为兼容字段 |
| `ride_vehicles.last_latitude / longitude` | 车辆实时位置 | 运营必需，仅司机与调度可见，接单结束后清空 |

## 3. 新代码写入路径

| 场景 | 落库字段 | 是否加密 |
|---|---|---|
| 商户咨询留资 | `merchant_consultation_leads.contact_phone_ciphertext` | AES-256-GCM（`encryptField`） |
| 商品代搜留资 | `product_search_leads.contact_phone_ciphertext` | AES-256-GCM（`encryptField`） |
| 酒店订单联系人 | `hotel_orders.contact_phone_ciphertext` | 领域服务 `protect()` |
| 商户联系人 | `merchants.contact_phone_ciphertext` + `contact_phone_hash` | 领域服务 `protect()` |

- 没有新增明文电话列。
- 留资只存 `hotel_ref` 与 `delivery_point_type`，不存完整地址。
- 审计 `afterData` 只写 `{ fields: [...] }`，不写值。

## 4. 日志扫描

- `apps/api/src` 内无 `log.*` 携带 phone / address / passport / 坐标。
- `server.ts` 已把 `req.body.contactPhone` 列入请求体脱敏字段。

## 5. 未闭合项

1. **留资过期没有清理作业**：`product_search_leads` / `merchant_consultation_leads` 均有 `expires_at`，但仓库内没有对应的 retention job。到期后数据仍完整保留，等于「7 天失效」只停留在语义层，未真正执行。建议补一个幂等作业：把 `status IN ('new','contacted') AND expires_at <= now()` 置为 `expired`，并清空 `contact_phone_ciphertext`。
2. **详情接口仍返回坐标**：`GET /merchants/:id` 与 `GET /hotels/:id` 仍返回 `latitude/longitude`，供既有地图组件使用。迁移到 POI 引用属于单独改造，需前端同步。
3. **缺少自动化守卫**：本次扫描靠一次性脚本，没有固化为测试。建议后续加一条静态检查，禁止新增含敏感列名的迁移。

DONE-AUDIT-T18
