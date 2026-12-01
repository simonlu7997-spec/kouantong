# 住宿支付链路核验（T9）

- 范围：支付宝分账、退款执行、押金原路退。
- 方法：只读代码与测试，不调用真实渠道；结论按「有证据 / 部分 / 缺失」分级。
- 结论先行：**代码链路完整，但真实渠道证据缺失**，最后一公里仍需真实商户跑一笔。

## 1. 分账

| 环节 | 位置 | 状态 | 证据 |
|---|---|---|---|
| 分账计划校验 | `payment-service.ts` `assertSplitPlanBalanced` | 有 | 计划合计必须等于支付金额，否则抛错 |
| 分账执行 | `payment-service.ts:868 executeSplit` | 有 | 幂等抢占用 `updateStatusConditional`，成功/已逆向直接跳过 |
| 并发防重 | 同上 | 有 | 抢占失败即跳过，不重复调渠道 |
| 渠道调用 | `real-provider.ts:189 createSplit` | 有 | 调用 `alipay.trade.order.settle` |
| 分账逆向 | `payment-service.ts:851 reverseSplits` | 有 | 退款成功同事务内执行 |

## 2. 退款

| 环节 | 位置 | 状态 | 证据 |
|---|---|---|---|
| 状态机 | `payment-service.ts:719 refund` | 有 | `succeeded → refund_pending → refunded` |
| 幂等 | 同上 | 有 | 已退款返回 `already_refunded`，不重复调渠道 |
| 渠道调用 | `real-provider.ts:172 refund` | 有 | `alipay.trade.refund` |
| 失败回退 | 同上 | 有 | 渠道失败回退 `succeeded` 并抛 `KTT_2501`，不产生假成功 |
| 事务一致性 | 同上 | 有 | 退款成功、分账逆向、结算标记、审计同一事务 |
| 作业注册 | `bootstrap/payment.ts:131` | 有 | `hotel_order_refund` handler 已装配 |

## 3. 押金

| 环节 | 位置 | 状态 | 证据 |
|---|---|---|---|
| 金额并入支付 | `hotel-orders.ts:146` | 有 | 校验 `totalPayableFen = roomAmountFen + depositFen` |
| 全额退款 | `payment-service.ts:722` | 有 | 缺省 `refundAmountFen = payment.amountFen`（含押金） |
| 部分退款 | 同上 | 部分 | 支持传 `refundAmountFen`，但没有「房费与押金分别退」的独立路径 |
| 退款方式 | `hotel_profiles.deposit_refund_mode` | 有 | 约束只允许 `original_route`，后台改不了现金退 |

## 4. 未闭合项（必须如实上报）

1. **真实渠道证据缺失**：`ALIPAY_PROVIDER` 默认 `stub`，生产配置校验强制 `real`，但仓库内无真实成交/退款流水可证明链路已跑通。P0-18 仍阻塞在沙箱或正式商户配置。
2. **分账接收方账户不全**：5 家宾馆缺 `alipay_account_ref`，在线支付会被 `KTT_1000` 拦下。
3. **部分退款语义未定义**：入住后退部分房费、押金全退的组合没有独立接口，当前只能整单全额退。
4. **`settlementNote` 仍为 null**：分账正式上线前不对外承诺具体到账时间。

## 5. 决策（2026-11-19，陆浩）

- **分账与真实退款链路暂缓**：目前没有可用的支付宝真实商户账户，不进行真实资金验收。
- 影响范围：仅住宿在线支付。商品与商户详情页不涉及支付，不受影响。
- 降级行为：缺 `alipay_account_ref` 的商户继续走「到店现付」，下单时被 `KTT_1000` 拦下并提示切换，不产生资金风险。
- 代码与契约保持不变，等真实账户就绪后按本文 §1–§3 的验收清单重跑即可。

## 6. 结论

- 代码层不需要为 T9 新增实现；分账、退款、押金三条链路都有可指认的实现与事务保证。
- 但「已完整支持」这句话现在还不能说。在真实商户跑通「支付 → 分账 → 拒单 → 退款 → 分账逆向」之前，对外只能表述为「代码就绪，待真实链路验收」。

DONE-AUDIT-T9
