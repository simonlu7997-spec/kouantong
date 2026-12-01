# 口岸通 Task 14 —— BGE-M3 CPU 向量服务镜像（ARCH_SPEC §3：Python 3.12 容器；CPU 版 slim 基础镜像）
# 基础镜像 digest 由 Task 14 固定（docker inspect --format={{index .RepoDigests 0}} python:3.12-slim）。
# 模型不打包进镜像：只读挂载 infra/docker/embedding/models/bge-m3（按 SHA256 固定，见 model-manifest.sha256）。
FROM python:3.12-slim@sha256:05cda9777409a9c3ffddd94a4c476b79f0769a0b4857f0c7ed9226b6800b0d6f

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    EMBEDDING_MODEL_NAME=BAAI/bge-m3 \
    EMBEDDING_MODEL_PATH=/models/bge-m3 \
    EMBEDDING_DIM=1024

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY server.py ./

EXPOSE 8081
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8081", "--workers", "1"]
