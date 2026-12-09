#!/usr/bin/env bash
# 一键复现本次验收走查：
#   1) 启动本机工作台服务（node server.js，数据落在 data/workbench.json）
#   2) 用 Playwright 驱动 Chromium/Chrome 完成三个班组 80 条事项全流程
#   3) 产出 artifacts/metrics.json、打印 PDF、复制文本、截图、PDF 检查结果
# 用法: bash scripts/run-demo.sh   （或 npm run demo）
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
export PORT="${PORT:-4173}"
export HOST="${HOST:-127.0.0.1}"

# 本机（无 root）为 Playwright 自带 Chromium 解压的用户态依赖库；存在则注入
if [ -d /tmp/chrome-libs/usr/lib/aarch64-linux-gnu ]; then
  export LD_LIBRARY_PATH="/tmp/chrome-libs/usr/lib/aarch64-linux-gnu:/tmp/chrome-libs/lib/aarch64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi
export PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1

mkdir -p logs data artifacts/print artifacts/copy artifacts/screenshots

# 若服务未运行则启动；已运行则复用（走查开头会调用 /api/reset 清空台账后重跑）
if ! curl -sf "http://${HOST}:${PORT}/api/health" >/dev/null 2>&1; then
  nohup node "$ROOT/server.js" > "$ROOT/logs/server.log" 2>&1 &
  echo $! > "$ROOT/logs/server.pid"
  for _ in $(seq 1 40); do
    curl -sf "http://${HOST}:${PORT}/api/health" >/dev/null 2>&1 && break
    sleep 0.5
  done
fi

echo "[run-demo] 服务地址 http://${HOST}:${PORT}/ ，开始 Chrome 全流程走查…"
node "$ROOT/scripts/walkthrough.mjs"
echo "[run-demo] 完成。指标见 artifacts/metrics.json，运行日志见 logs/walkthrough-*.log"
