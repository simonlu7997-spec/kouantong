# 口岸通 · 霍尔果斯中亚司机口岸服务（工作代号）

> ⚠️ 本项目与旧的「边小二」游客向导 APP（projects/bian-xiao-er）**完全分离**，独立仓库/独立服务/独立数据库。

面向入境中亚货运司机和贸易商的 AI Native 口岸服务平台：住宿预订 + 购物代搜 + 餐饮休闲+打车服务。

## 开发协议
本项目走**两级模型分工**（见 workspace/SOUL.md）：
- 架构层 = Codex → 产出 `ARCH_SPEC.md`（冻结基线）
- 执行层 = DeepSeek → 按规约写代码，每任务写 `logs/task-<时间戳>.log`

## 目录
```
kouantong/
├── ARCH_SPEC.md      # 架构基线（Codex 产出，冻结后不得擅改）
├── docs/             # 需求原件与设计文档
├── logs/             # 执行日志 logs/task-<时间戳>.log
├── src/              # 源码
├── tests/            # 测试
├── config/           # 配置（密钥走环境变量）
└── artifacts/        # 构建产物
```

## 需求原件
- `docs/source-brief-driver-service.html` — 甲方作战页（2026-10-08 上传，主依据）
- `docs/source-brief-earlier.html` — 早期版本（2026-10-04，参考）
