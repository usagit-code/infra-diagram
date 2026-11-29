"""core.js の検査（node）と、JSDoc の型の検査（tsc）を pytest から走らせる。

どちらも `cd poc && npm install` の後で動く。node か node_modules が無ければ飛ばす。
"""

from __future__ import annotations

import subprocess
import sys

import pytest

from .conftest import POC, node_available

pytestmark = pytest.mark.skipif(
    not node_available(),
    reason="node と poc/node_modules が要る（cd poc && npm install）",
)


def test_check_core_passes_hard_constraints() -> None:
    """全ビュー・全粒度で C0〜C6 が通り、同じ入力から同じ配置が出る（違反があれば終了コード 1）。"""
    r = subprocess.run(
        ["node", "explorer-rf/check_core.mjs"],
        cwd=POC,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert r.returncode == 0, r.stdout[-2000:] + r.stderr[-2000:]


def test_core_types_check() -> None:
    """core.js の JSDoc の型が合う。"""
    r = subprocess.run(
        [str(POC / "node_modules" / ".bin" / "tsc"), "-p", "."],
        cwd=POC,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert r.returncode == 0, r.stdout[-2000:]


def test_built_html_matches_parts() -> None:
    """コミットした HTML（explorer-rf.html・aws-explorer.html）が、部品から作り直したものと同じ（ビルドし忘れを落とす）。"""
    r = subprocess.run(
        [sys.executable, "-I", str(POC / "explorer-rf" / "build.py"), "--check"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert r.returncode == 0, r.stderr
