"""Explorer の画面の振る舞い（docs/spec.md の「仕様」の表）を、見本の webco と合成の大規模で確かめる。

数（ノード・線の数）は見本のデータで決まる値。見本や投影を変えたら、画面を見て確かめてから直す。
"""

from __future__ import annotations

import itertools
import json

import pytest

from .conftest import Explorer

pytestmark = pytest.mark.browser


@pytest.mark.parametrize(
    ("label", "cards", "edges"),
    [("層", 9, 8), ("組", 9, 8), ("機器", 14, 26), ("ポート", 14, 27)],
)
def test_level_switch_changes_what_is_drawn(explorer: Explorer, label: str, cards: int, edges: int) -> None:
    explorer.open()
    explorer.level(label)
    assert (explorer.cards(), explorer.edges()) == (cards, edges)
    assert explorer.page.locator(".howto.lv dt.on").all_inner_texts() == [label]


def test_isp_ports_are_drawn_without_lines(explorer: Explorer) -> None:
    explorer.open()
    labels = explorer.page.locator(".plabel.ext").all_inner_texts()
    assert labels == ["xe-0/1/0 → ISP-A", "xe-0/1/0 → ISP-B"]
    explorer.page.locator('.react-flow__node[data-id="site1-edge-01"]').click()
    explorer.settle(700)
    row = explorer.page.locator("aside.right tr.extrow").inner_text()
    assert "ISP-A（AS64500・外部）" in row
    assert "eBGP の相手" in row


def test_edge_selection_highlights_one_line(explorer: Explorer) -> None:
    explorer.open()
    eid = next(i for i in explorer.edge_ids() if "site1-fw-01" in i and "site1-core-02" in i)
    explorer.click_edge(eid)
    p = explorer.page
    assert (
        p.locator("g.redge.pick").count(),
        p.locator(".pick-halo").count(),
        p.locator(".card.pickend").count(),
    ) == (1, 1, 2)
    assert p.locator("aside.right .lagbadge").count() == 1
    p.keyboard.press("Escape")
    explorer.settle(400)
    assert (p.locator("g.redge.pick").count(), p.locator("g.redge.dim").count()) == (
        0,
        0,
    )


def test_row_in_inspector_points_to_the_line(explorer: Explorer) -> None:
    explorer.open()
    p = explorer.page
    p.locator('.react-flow__node[data-id="site1-core-01"]').click()
    explorer.settle(700)
    rows = p.locator("aside.right tr.pickable")
    assert rows.count() > 0
    rows.first.click()
    explorer.settle(900)
    assert p.locator("g.redge.pick").count() == 1
    rows.first.press("Enter")
    explorer.settle(500)
    assert p.locator("g.redge.pick").count() == 0
    # 行から示した線は Esc で外れ、選択（詳細欄）は残る
    rows.first.click()
    explorer.settle(600)
    p.keyboard.press("Escape")
    explorer.settle(400)
    assert (
        p.locator("g.redge.pick").count(),
        p.locator("aside.right .insp").count(),
    ) == (0, 1)


def test_expand_and_close_group(explorer: Explorer) -> None:
    explorer.open()
    p = explorer.page
    p.locator('.react-flow__node[data-id="grp:web"] .xbtn').click()
    explorer.settle(2000)
    assert p.locator(".frame").count() == 1
    assert "− 閉じる" in p.locator(".fh").inner_text()
    p.locator(".fh button").click()
    explorer.settle(2000)
    assert p.locator(".frame").count() == 0
    assert p.locator('.react-flow__node[data-id="grp:web"]').count() == 1


def test_search_moves_to_the_group(explorer: Explorer) -> None:
    explorer.open()
    p = explorer.page
    p.fill("#q", "web-03")
    explorer.settle(300)
    assert p.locator(".results li").count() >= 1
    p.locator(".results button").first.click()
    explorer.settle(2500)
    assert p.locator(".card.sel .t").all_inner_texts() == ["web-01〜06"]
    p.fill("#q", "w")
    explorer.settle(300)
    assert p.locator(".results li").count() == 0


def test_pin_undo_redo_and_unpin(explorer: Explorer) -> None:
    explorer.open()
    p = explorer.page
    box = p.locator('.react-flow__node[data-id="site1-core-01"]').bounding_box()
    assert box is not None
    p.mouse.move(box["x"] + 30, box["y"] + 20)
    p.mouse.down()
    p.mouse.move(box["x"] + 130, box["y"] + 60, steps=8)
    p.mouse.up()
    explorer.settle(800)
    assert p.locator(".pinchip").all_inner_texts() == ["固定 1 台"]
    p.locator('button[aria-label="元に戻す"]').click()
    explorer.settle(800)
    assert p.locator(".pinchip").count() == 0
    p.locator('button[aria-label="やり直す"]').click()
    explorer.settle(800)
    assert p.locator(".pinchip").count() == 1
    p.locator(".tbtn").filter(has_text="固定を外す").click()
    explorer.settle(1500)
    assert p.locator(".pinchip").count() == 0


def test_view_definition_json(explorer: Explorer) -> None:
    explorer.open()
    p = explorer.page
    p.locator('button[aria-label="ビューの設定（JSON）"]').click()
    view = json.loads(p.locator("#viewjson").input_value())
    assert view["kind"] == "physical"
    assert view["filters"] == {
        "evidence": ["observed", "configured"],
        "level": "device",
    }


def test_diff_then_current_keeps_the_page(explorer: Explorer) -> None:
    """固定して外した後、差分で機器を選んでから現在へ戻しても、画面が消えない（直した不具合の回帰テスト）。

    固定を外すと固定の値が空のオブジェクトに替わる。スナップショットを切り替えると固定の値が変わったと見なされ、
    前のスナップショットの配置の結果で描き直す。そのとき切り替え後の IR と組み合わせて例外になっていた。
    """
    explorer.open()
    p = explorer.page
    box = p.locator('.react-flow__node[data-id="site1-core-01"]').bounding_box()
    assert box is not None
    p.mouse.move(box["x"] + 30, box["y"] + 20)
    p.mouse.down()
    p.mouse.move(box["x"] + 130, box["y"] + 60, steps=8)
    p.mouse.up()
    explorer.settle(800)
    p.locator(".tbtn").filter(has_text="固定を外す").click()
    explorer.settle(1500)
    explorer.snapshot("diff")
    assert "追加" in p.locator("aside.right section").last.inner_text()
    p.locator(".card.diff-changed, .card.diff-added").first.click()
    explorer.settle(500)
    assert (
        "前回から変わった欄" in p.locator("aside.right .insp").inner_text()
        or p.locator("aside.right .insp h2").count() == 1
    )
    explorer.snapshot("cur")
    assert p.locator(".tabs button").count() == 2


def test_logical_view_and_vlan_topology(explorer: Explorer) -> None:
    explorer.open("logical")
    p = explorer.page
    assert (explorer.cards(), explorer.edges()) == (21, 42)
    p.locator(".vlist .chip").filter(has_text="VLAN200").click()
    explorer.settle(2000)
    assert explorer.cards() == 7
    p.locator(".vlist .chip").filter(has_text="VLAN4093").click()
    explorer.settle(1500)
    assert p.locator(".loading").all_inner_texts() == ["VLAN4093 を通す物理の線は、入力の設定と LLDP には無い。"]


def test_old_hash_opens_logical(explorer: Explorer) -> None:
    explorer.open("l3")
    assert explorer.page.locator(".tabs button.on").all_inner_texts() == ["論理"]


def test_thick_lines_are_drawn_first_and_legend_matches(explorer: Explorer) -> None:
    """太い線から描く（細い線が上に見える）。凡例の見本は図の線と同じ太さ。"""
    explorer.open()
    explorer.snapshot("large")
    p = explorer.page
    widths: list[float] = p.eval_on_selector_all(
        ".react-flow__edge .react-flow__edge-path",
        "els => els.map((e) => parseFloat(e.style.strokeWidth))",
    )
    assert widths == sorted(widths, reverse=True)
    legend: list[float] = p.eval_on_selector_all(
        ".legend .spd line",
        "els => els.map((e) => parseFloat(e.getAttribute('stroke-width')))",
    )
    assert legend and set(legend) <= set(widths)


def test_headings_and_table_headers(explorer: Explorer) -> None:
    """見出しは h1 → h2 → h3 の順（DS-NAV-015）。詳細欄の表には見出しセルがある（DS-A11Y-010）。"""
    explorer.open()
    p = explorer.page
    p.locator('.react-flow__node[data-id="site1-edge-01"]').click()
    explorer.settle(700)
    levels: list[int] = p.eval_on_selector_all("h1,h2,h3,h4,h5,h6", "els => els.map((e) => Number(e.tagName[1]))")
    assert levels[0] == 1
    assert all(b - a <= 1 for a, b in itertools.pairwise(levels))
    without_th = p.eval_on_selector_all("table", "ts => ts.filter((t) => !t.querySelector('th')).length")
    assert without_th == 0


def test_zoom_shows_only_ips_that_fit(explorer: Explorer) -> None:
    """拡大するとポートの IP を出す。出した IP はほかの文字に重ならない。"""
    explorer.open()
    p = explorer.page
    assert p.locator(".plabel .pip.fit").count() == 0
    for _ in range(3):
        p.locator(".react-flow__controls-zoomin").click()
        explorer.settle(300)
    explorer.settle(800)
    overlaps = p.evaluate(
        """() => { const r = [...document.querySelectorAll('.plabel')].filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.getBoundingClientRect());
        let n = 0; for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) { const a = r[i], b = r[j];
          if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) n++; } return n; }"""
    )
    assert p.locator(".plabel .pip.fit").count() > 0
    assert overlaps == 0
