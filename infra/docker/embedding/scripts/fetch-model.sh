#!/usr/bin/env bash
# 口岸通 Task 14 —— 从 ModelScope（国内可达）拉取 BAAI/bge-m3，按 SHA256 固定。
# 大文件（>16MB）用 PARTS 路 Range 并行下载；该 CDN 单连接约 75-300KB/s，并行可显著提速。
# 并行批次失败会重试；仍失败则退回单流（--retry 5）。
# 用法: PARTS=12 bash infra/docker/embedding/scripts/fetch-model.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${HERE}/models/bge-m3"
MANIFEST="${HERE}/model-manifest.sha256"
BASE="https://modelscope.cn/api/v1/models/BAAI/bge-m3/repo?Revision=master&FilePath="
PARTS="${PARTS:-12}"
PARALLEL_MIN_BYTES="${PARALLEL_MIN_BYTES:-16777216}"

mkdir -p "${DEST}"
sha_of() { shasum -a 256 "$1" | awk '{print $1}'; }
url_for() { printf '%s%s' "$BASE" "$(printf '%s' "$1" | sed 's/ /%20/g')"; }

attempt_parallel() {
  local url="$1" out="$2" size="$3" chunk pids i start end fail
  chunk=$(( (size + PARTS - 1) / PARTS ))
  pids=()
  for ((i=0; i<PARTS; i++)); do
    start=$((i*chunk)); end=$((start+chunk-1))
    [ "$start" -ge "$size" ] && break
    [ "$end" -ge "$size" ] && end=$((size-1))
    curl -fL --retry 4 --retry-delay 2 --retry-all-errors \
      --connect-timeout 20 --speed-limit 2000 --speed-time 90 \
      -r "${start}-${end}" "$url" -o "${out}.p${i}" &
    pids+=($!)
  done
  fail=0
  for pid in "${pids[@]}"; do wait "$pid" || fail=1; done
  [ "$fail" -ne 0 ] && return 1
  : > "${out}"
  for ((i=0; i<PARTS; i++)); do
    [ -f "${out}.p${i}" ] && cat "${out}.p${i}" >> "${out}"
  done
  rm -f "${out}".p*
  return 0
}

fetch_one() {
  local rel="$1" out="$2" url size
  url="$(url_for "$rel")"
  size="$(curl -sIL --max-time 30 "$url" | tr -d '\r' | grep -i '^content-length:' | tail -1 | awk '{print $2}')"
  if [ -n "${size:-}" ] && [ "$size" -gt "$PARALLEL_MIN_BYTES" ]; then
    local attempt
    for attempt in 1 2 3; do
      if attempt_parallel "$url" "$out" "$size"; then return 0; fi
      echo "[warn] parallel attempt ${attempt} failed; retrying"
      rm -f "${out}".p*
      sleep 3
    done
  fi
  echo "[info] single-stream download ${rel}"
  # -C - 断点续传：进程中断后重跑可从已有 .part 继续，避免重复下载数 GB。
  curl -fL -C - --retry 10 --retry-delay 5 --retry-all-errors --connect-timeout 20 \
    "$url" -o "${out}.part"
  mv "${out}.part" "${out}"
}

while read -r hash rel; do
  [ -z "${hash:-}" ] && continue
  out="${DEST}/${rel}"
  mkdir -p "$(dirname "$out")"
  if [ -f "$out" ] && [ "$(sha_of "$out")" = "$hash" ]; then echo "[skip] ${rel}"; continue; fi
  echo "[get ] ${rel} $(date +%H:%M:%S)"
  fetch_one "$rel" "$out"
  actual="$(sha_of "$out")"
  if [ "$actual" != "$hash" ]; then echo "[FAIL] ${rel} sha256 mismatch"; exit 1; fi
  echo "[ ok ] ${rel} $(date +%H:%M:%S)"
done < "$MANIFEST"
echo "模型校验完成"
du -sh "$DEST"
