"""ブラウザの図は社外と通信しない: file・data・blob 以外への要求を止めて記録し、要求が 0 件でも図が描けることを確かめる。

ライブラリとアイコンは build.py が HTML に埋め込む（poc/node_modules と poc/aws/icons.js から）。
"""

from __future__ import annotations

import pytest
from playwright.sync_api import Browser, Route

from .conftest import POC

LOCAL_SCHEMES = ("file:", "data:", "blob:")


@pytest.mark.browser
@pytest.mark.parametrize("page_name", ["explorer-rf.html", "aws-explorer.html"])
def test_page_makes_no_network_requests(built_page: object, browser: Browser, page_name: str) -> None:
    context = browser.new_context(viewport={"width": 1400, "height": 900})
    outside: list[str] = []

    def block(route: Route) -> None:
        outside.append(route.request.url)
        route.abort()

    # 外への要求だけを止める（file・blob まで経路に通すと Blob の Web Worker が動かない）。要求の記録は別に全部を見る
    context.route(lambda url: not url.startswith(LOCAL_SCHEMES), block)
    context.on("request", lambda r: None if r.url.startswith(LOCAL_SCHEMES) else outside.append(r.url))
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto((POC / page_name).as_uri())
    page.wait_for_selector(
        ".react-flow__edge", state="attached", timeout=20000
    )  # 線は描けていれば足りる（見えるかは画面の大きさによる）
    context.close()
    assert sorted(set(outside)) == []
    assert errors == []
