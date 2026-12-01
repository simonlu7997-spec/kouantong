# 独立集成测试库（2026-11-24）

## 为什么

集成测试原先跑在开发库 `kouantong` 上。这个库累积了数月的演示数据（400+ 商户、多轮订单与投放），
把「计数 / 分页 / 上限」类断言拖红，导致无法区分**代码坏了**与**库脏了**。

现在集成测试跑在独立库 `kouantong_test`：结构由迁移保证，内容可随时重建。

## 用法

```bash
pnpm db:prepare-test     # 建库 + 应用全部迁移（幂等）
pnpm test:integration    # 先自动 prepare，再在测试库上跑全部集成测试
```

连接串派生规则：把 `DATABASE_URL` 的库名末段加 `_test`；
需要指定别的库时设置 `KTT_TEST_DATABASE_URL`。**测试脚本不写死口令**，一律从 `.env` 派生。

需要确定性演示数据时（部分用例依赖种子账号/商户）：

```bash
DATABASE_URL=<测试库连接串> node --no-warnings packages/db/scripts/migrate.ts --seed
```

## 迁移

`packages/db/scripts/prepare-test-db.mts` 与开发库共用同一份迁移目录与迁移器，
所以测试库结构永远与开发库一致；新增迁移后跑一次 `pnpm db:prepare-test` 即可。

## 2026-11-24 基线

```text
迁移账本     36 个
结果         43 个文件；10 → 5 个失败文件，20 → 13 条失败用例
已转绿       7 条（promotions 2 / home-feed 1 / leads 2 / conversation-archive 1 / job-queue-retention 1）
```

**13 条已全部修复（根因都不是「缺数据」）**

| 文件 | 条数 | 根因 | 修复 |
|---|---|---|---|
| `profile-memory` | 5 | P2-13 之后写画像必须先有生效同意，测试造访客时未授权 | `newVisitor` 显式调用 `setProfileConsent(true)` |
| `shopping` | 5 | 代搜只认 `internal:dispatchable` 能力标记，测试商家未打标 | 造商家时补 `featureTags` |
| `admin-ops` | 1 | 断言窗口硬编码 2026-10，而数据是本用例现造的 | 窗口改为当天 |
| `payment-idempotency` | 1 | 在线支付要求 `alipay_account_ref`，测试商家为空 | 建商家后写入收款账户 |
| `speech-single-llm` | 1 | `ConversationMessageRepositoryPort` 新增 `findByClientMessageId`，测试 fake 未实现 | 按 canonical fake 补齐实现 |

修复只补前置数据与接口实现，**未放宽任何断言**。

**最终结果**

```text
43 个文件 / 273 条通过 / 1 跳过 / 0 失败
```

单次全量跑受终端执行窗口限制，采用分组验证：5 个改动文件 42 条 + 其余 38 个文件分四组 231 条，全绿。
