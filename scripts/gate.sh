#!/usr/bin/env bash
# コミット前の検査をまとめて打つ。どれかが落ちたら、そこで止まり終了コード 1 以上を返す。
#   bash scripts/gate.sh            # 全部（ブラウザの確かめを含む。2 分あまり）
#   bash scripts/gate.sh --fast     # ブラウザの確かめ（-m browser）を外す
# 前提: uv と node、poc で `npm ci --ignore-scripts`、`uv run playwright install chromium`
set -euo pipefail
cd "$(dirname "$0")/.."

marker=()
if [[ "${1:-}" == "--fast" ]]; then
  marker=(-m "not browser")
fi

# worktree などで別の venv が有効なとき、その venv で打たない
unset VIRTUAL_ENV
uv run ruff format --check .
# JS の整形（Prettier。版は poc/package.json で固定）。直すなら cd poc && npm run format
(cd poc && npm run --silent format:check)
uv run ruff check .
uv run mypy .
# pytest の中で core の検査（check_core.mjs・check_aws.mjs）、tsc の型検査、HTML と部品の一致（build.py --check）も走る
# 空の配列の展開は macOS の bash 3.2 だと set -u で落ちるので、要素があるときだけ展開する
uv run pytest -q ${marker[@]+"${marker[@]}"}
