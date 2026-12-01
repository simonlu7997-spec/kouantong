# infra/docker/postgres

PostgreSQL 16 + pgvector 0.8.x 的本地运行目录（ARCH_SPEC §2.1 / §5 / Task 3）。

## 文件

| 文件 | 作用 |
|---|---|
| `initdb/01-extensions.sql` | 首次初始化（空数据目录）时创建 `vector` / `pgcrypto` / `citext` 扩展 |

## 启动与验收

```bash
docker compose up -d postgres
docker compose exec -T postgres psql -U kouantong -d kouantong \
  -c "SELECT extversion FROM pg_extension WHERE extname='vector';"
```

## 磁盘限制说明（预算 3GB，ARCH_SPEC §2.1）

Docker Desktop on macOS 不支持对单个 volume 设定容量上限（`storage_opt` 仅 Linux 驱动生效），
因此本项目用“参数约束 + 轮转 + 巡检”的组合落实磁盘纪律：

1. `docker-compose.yml` 中限制 `max_wal_size=1GB`、`temp_file_limit=256MB`、`max_connections=50`；
2. 容器日志 `json-file` 轮转为 10MB × 3；
3. 数据只存放在命名卷 `kouantong-pgdata`，备份走 `scripts/backup-db.sh`（Task 23）；
4. 巡检：`docker system df -v` 查看卷占用；超过 3GB 时先做 `VACUUM FULL` 评审。

## 镜像固定（digest）

`docker-compose.yml` 中的 `image` 在 Task 3 拉取后固定为 digest：

```
pgvector/pgvector:pg16@sha256:7b822b0aac60967beb1ea5e576b8602c94c300a157d187f385ae3e0da199b90a
```

升级步骤：`docker pull <new-tag>` → `docker inspect --format='{{index .RepoDigests 0}}'` → 手工更新 compose 与本 README → 重启并跑 Task 3 验收命令。
