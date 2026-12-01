#!/usr/bin/env bash
# 拉取 BGE-M3 服务基础镜像：优先国内镜像，失败回退 Docker Hub。
set -uo pipefail
MIRRORS="docker.m.daocloud.io docker.1panel.live docker.nju.edu.cn docker.1ms.run docker.xuanyuan.me hub.rat.dev"
for m in $MIRRORS; do
  echo "=== trying $m ==="
  if docker pull "$m/library/python:3.12-slim"; then
    docker tag "$m/library/python:3.12-slim" python:3.12-slim
    echo "PULL_OK_BY=$m"
    exit 0
  fi
done
echo "=== fallback Docker Hub ==="
docker pull python:3.12-slim && echo "PULL_OK_BY=dockerhub"
