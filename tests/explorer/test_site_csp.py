"""netdiagram serve の CSP（インラインの script・data:・blob: の Worker だけを許す）の下でも、置き場の図が描けること。

ブラウザはセッションで 1 つ（conftest の browser）。sync API を 2 つ開くと、後のほうが asyncio のループの中と見なされて落ちる。
"""

from __future__ import annotations

import shutil
import threading
from collections.abc import Iterator
from pathlib import Path

import pytest
from playwright.sync_api import Browser

from netdiagram import cli

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(shutil.which("node") is None, reason="build.py --check に node_modules の中身が要る"),
]


@pytest.fixture(scope="module")
def server(tmp_path_factory: pytest.TempPathFactory) -> Iterator[str]:
    site = tmp_path_factory.mktemp("deploy") / "site"
    cli.deploy(site)
    srv = cli.make_server(site, "127.0.0.1", 0)
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{srv.server_address[1]}/"
    srv.shutdown()
    srv.server_close()


@pytest.mark.parametrize("page_name", ["aws.html", "network.html"])
def test_diagrams_draw_under_the_server_csp(built_page: Path, browser: Browser, server: str, page_name: str) -> None:
    """違反もページのエラーも出ず、ノードと線が描ける。"""
    context = browser.new_context(viewport={"width": 1600, "height": 1000})
    page = context.new_page()
    problems: list[str] = []
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.on("console", lambda m: problems.append(m.text) if "Content Security Policy" in m.text else None)
    page.goto(server + page_name)
    page.wait_for_selector(".react-flow__node", timeout=15000)
    page.wait_for_timeout(1500)
    assert page.locator(".react-flow__node").count() > 10
    assert page.locator(".react-flow__edge").count() > 5
    context.close()
    assert problems == []
