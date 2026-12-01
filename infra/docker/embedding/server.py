"""口岸通 BGE-M3 向量服务（CPU 容器，ARCH_SPEC §3 向量选型 / §7.8 EmbeddingPort）。

- 模型：BAAI/bge-m3（dense，1024 维），从 ModelScope 按 SHA256 固定后只读挂载到 /models/bge-m3。
- 接口：
    GET  /health -> {"model": "BAAI/bge-m3", "dimensions": 1024, "ready": true}
    POST /embed  -> {"model": ..., "dimensions": 1024, "embeddings": [[...]]}
- 池化：CLS（last_hidden_state[:,0]）+ L2 归一化（余弦检索可直接用点积）。
"""
import os
import threading
from typing import List, Optional

import torch
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from transformers import AutoModel, AutoTokenizer

MODEL_NAME = os.environ.get("EMBEDDING_MODEL_NAME", "BAAI/bge-m3")
MODEL_PATH = os.environ.get("EMBEDDING_MODEL_PATH", "/models/bge-m3")
EMBEDDING_DIM = int(os.environ.get("EMBEDDING_DIM", "1024"))
MAX_LENGTH = int(os.environ.get("EMBEDDING_MAX_LENGTH", "512"))
MAX_BATCH = int(os.environ.get("EMBEDDING_MAX_BATCH", "64"))
THREADS = int(os.environ.get("EMBEDDING_THREADS", str(os.cpu_count() or 4)))

torch.set_num_threads(max(1, THREADS))

app = FastAPI(title="kouantong-embedding", version="1.0.0")
_lock = threading.Lock()
_state = {"ready": False, "tokenizer": None, "model": None, "error": None}


def _load() -> None:
    try:
        tokenizer = AutoTokenizer.from_pretrained(MODEL_PATH, local_files_only=True)
        model = AutoModel.from_pretrained(MODEL_PATH, local_files_only=True)
        model.eval()
        _state["tokenizer"] = tokenizer
        _state["model"] = model
        _state["ready"] = True
        print(f"[embedding] loaded {MODEL_NAME} from {MODEL_PATH}", flush=True)
    except Exception as exc:  # noqa: BLE001
        _state["error"] = str(exc)
        _state["ready"] = False
        print(f"[embedding] load failed: {exc}", flush=True)


@app.on_event("startup")
def startup() -> None:
    _load()


class EmbedRequest(BaseModel):
    texts: List[str]
    locale: Optional[str] = None


def _embed(texts: List[str]) -> List[List[float]]:
    tokenizer = _state["tokenizer"]
    model = _state["model"]
    with torch.no_grad():
        batch = tokenizer(
            texts, padding=True, truncation=True, max_length=MAX_LENGTH, return_tensors="pt"
        )
        output = model(**batch)
        dense = torch.nn.functional.normalize(output.last_hidden_state[:, 0], p=2, dim=1)
        return dense.to(torch.float32).cpu().numpy().tolist()


@app.get("/health")
def health() -> dict:
    return {
        "model": MODEL_NAME,
        "dimensions": EMBEDDING_DIM,
        "ready": bool(_state["ready"]),
        "error": _state["error"],
    }


@app.get("/ready")
def ready() -> dict:
    return health()


@app.post("/embed")
def embed(request: EmbedRequest) -> dict:
    if not _state["ready"]:
        raise HTTPException(status_code=503, detail={"model": MODEL_NAME, "ready": False, "error": _state["error"]})
    if len(request.texts) > MAX_BATCH:
        raise HTTPException(
            status_code=400,
            detail={"message": "texts 超过单次上限", "maxBatch": MAX_BATCH},
        )
    with _lock:
        embeddings = _embed(request.texts)
    return {"model": MODEL_NAME, "dimensions": EMBEDDING_DIM, "embeddings": embeddings}
