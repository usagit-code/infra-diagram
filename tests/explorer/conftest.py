"""Explorer（poc/explorer-rf.html）を Chromium で開いて操作する確かめの共通部品。

1 回のテストの実行で HTML を 1 度だけ組み立て（build.py）、テストごとに新しいブラウザの文脈で開く
（localStorage に残ったビューの設定を持ち越さない）。ページのエラーは集めて、テストの終わりに 0 件であることを確かめる。
"""

from __future__ import annotations

import shutil
import subprocess
import sys
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

import pytest
from playwright.sync_api import Browser, Page, sync_playwright
from playwright.sync_api import Error as PlaywrightError

POC = Path(__file__).resolve().parents[2] / "poc"
PAGE = POC / "explorer-rf.html"
# ELK の配置は Web Worker で非同期に終わる。描き終わりを知る印が無いので、操作のたびに決まった時間だけ待つ
SETTLE_MS = 1500


@dataclass(kw_only=True)
class Explorer:
    """開いた Explorer の 1 ページと、そのページで起きたエラー。"""

    page: Page
    errors: list[str] = field(default_factory=list)

    def open(self, view: str = "physical") -> None:
        self.page.goto(f"{PAGE.as_uri()}#{view}")
        self.page.wait_for_selector(".react-flow__node")
        self.settle()

    def settle(self, ms: int = SETTLE_MS) -> None:
        self.page.wait_for_timeout(ms)

    def snapshot(self, value: str) -> None:
        self.page.select_option("#snap", value)
        self.settle(2500)

    def level(self, label: str) -> None:
        self.page.locator(".seg button").filter(has_text=label).click()
        self.settle(2000)

    def cards(self) -> int:
        return self.page.locator(".react-flow__node-card").count()

    def edges(self) -> int:
        return self.page.locator(".react-flow__edge").count()

    def edge_ids(self) -> list[str]:
        ids: list[str] = self.page.eval_on_selector_all(".react-flow__edge", "els => els.map((e) => e.dataset.id)")
        return ids

    def click_edge(self, edge_id: str) -> None:
        self.page.locator(f'.react-flow__edge[data-id="{edge_id}"] .react-flow__edge-interaction').dispatch_event(
            "click"
        )
        self.settle(800)


@pytest.fixture(scope="session")
def built_page() -> Path:
    """poc/explorer-rf/ の部品を 1 枚の HTML にまとめる。"""
    subprocess.run(
        [sys.executable, str(POC / "explorer-rf" / "build.py")],
        check=True,
        capture_output=True,
    )
    return PAGE


@pytest.fixture(scope="session")
def browser() -> Iterator[Browser]:
    with sync_playwright() as p:
        try:
            b = p.chromium.launch()
        except PlaywrightError as err:  # ブラウザが入っていない環境（`uv run playwright install chromium` で入る）
            pytest.skip(f"Chromium を起動できない: {err}")
        yield b
        b.close()


@pytest.fixture
def explorer(built_page: Path, browser: Browser) -> Iterator[Explorer]:
    context = browser.new_context(viewport={"width": 1700, "height": 950})
    page = context.new_page()
    ex = Explorer(page=page)
    page.on("pageerror", lambda e: ex.errors.append(str(e)))
    yield ex
    context.close()
    assert ex.errors == [], f"ページのエラー: {ex.errors[:3]}"


def node_available() -> bool:
    return shutil.which("node") is not None and (POC / "node_modules").is_dir()
