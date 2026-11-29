"""AWS の構成図（poc/aws-explorer.html）の確かめ: core の検査（node）と画面の振る舞い（Chromium）。

数（ノード・線の数）は見本（poc/aws/sample.js）で決まる値。見本を変えたら、画面を見て確かめてから直す。
"""

from __future__ import annotations

import shutil
import subprocess
import xml.etree.ElementTree as ET
from collections.abc import Iterator
from pathlib import Path

import pytest
from playwright.sync_api import Browser, Page

from .conftest import POC, SETTLE_MS

AWS_PAGE = POC / "aws-explorer.html"


@pytest.mark.skipif(shutil.which("node") is None, reason="node が要る")
def test_check_aws_passes() -> None:
    """全部開く・VPC を 1 つずつ閉じる・全部閉じるで重なり・はみ出し・斜めの線・図形を通る線が無く、形の違う入力は止まる。"""
    r = subprocess.run(
        ["node", "aws/check_aws.mjs"], cwd=POC, capture_output=True, text=True, encoding="utf-8", check=False
    )
    assert r.returncode == 0, r.stdout[-2000:] + r.stderr[-2000:]


@pytest.mark.skipif(shutil.which("node") is None, reason="node が要る")
def test_check_random_inputs_pass() -> None:
    """乱数の種から作った形の違う入力 24 通りでも、重なり・はみ出し・斜めの線・図形を通る線が無く、同じ入力から同じ配置が出る。"""
    r = subprocess.run(
        ["node", "aws/check_random.mjs"], cwd=POC, capture_output=True, text=True, encoding="utf-8", check=False
    )
    assert r.returncode == 0, r.stdout[-2000:] + r.stderr[-2000:]


@pytest.fixture
def aws(built_page: Path, browser: Browser) -> Iterator[Page]:
    context = browser.new_context(viewport={"width": 1700, "height": 1000})
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(AWS_PAGE.as_uri())
    page.wait_for_selector(".react-flow__node")
    page.wait_for_timeout(SETTLE_MS)
    yield page
    context.close()
    assert errors == [], f"ページのエラー: {errors[:3]}"


def _counts(page: Page) -> tuple[int, int]:
    return page.locator(".react-flow__node").count(), page.locator(".react-flow__edge").count()


@pytest.mark.browser
def test_opens_with_all_vpcs_and_default_lines(aws: Page) -> None:
    """最初は流れと接続の実線だけ。許可と経路の点線は選んだときに足す。ミニマップは置かない。"""
    assert _counts(aws) == (58, 25)
    assert aws.locator(".box.k-vpc").count() == 3
    assert aws.locator(".react-flow__edge.l-overlay").count() == 0
    assert aws.locator(".react-flow__minimap").count() == 0
    # アイコンは公式の SVG（icons.js の data URI）
    srcs = aws.locator(".res img.icon").evaluate_all("els => els.map(e => e.getAttribute('src'))")
    assert len(srcs) == 34
    assert all(s.startswith("data:image/svg+xml;base64,") for s in srcs)
    assert "使い方" in aws.locator("aside.right").inner_text()


@pytest.mark.browser
def test_card_labels_are_not_cut(aws: Page) -> None:
    """カードの名前と種類は切れない（名前は 1 行、種類は語の途中で改行せず 2 行まで。DS-TYPE-014）。"""
    cut = aws.locator(".res .t, .res .s").evaluate_all(
        "els => els.filter(e => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)"
        ".map(e => e.textContent)"
    )
    assert aws.locator(".res .t, .res .s").count() > 0
    assert cut == []


_LABEL_PROBLEMS_JS = """() => {
  const R = (e) => e.getBoundingClientRect();
  const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const textR = (e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
  const labs = [...document.querySelectorAll('.elabel')];
  const marks = [...document.querySelectorAll('.res img.icon, .res .t, .res .s')];
  const out = [];
  for (const l of labs) {
    const lr = R(l);
    if ([...l.children].some((c) => c.scrollWidth > l.clientWidth + 1)) out.push('はみ出し ' + l.textContent);
    for (const m of marks) if (hit(lr, m.tagName === 'IMG' ? R(m) : textR(m))) out.push(l.textContent + ' × ' + m.textContent);
    for (const o of labs) {
      const same = o.textContent === l.textContent && Math.abs(R(o).left - lr.left) < 1 && Math.abs(R(o).top - lr.top) < 1;
      if (o !== l && !same && hit(lr, R(o))) out.push('札どうし ' + l.textContent);
    }
  }
  return [labs.length, out];
}"""


@pytest.mark.browser
def test_edge_labels_avoid_icons_text_and_each_other(aws: Page) -> None:
    """資源を 1 つずつ選んで出る線の札は、アイコン・資源の文字・ほかの札と重ならず、枠からはみ出さない。札は選んだ線より上に描く。"""
    ids = aws.eval_on_selector_all(
        ".react-flow__node-card, .react-flow__node-bar", "els => els.map(e => e.getAttribute('data-id'))"
    )
    shown, problems = 0, []
    for node_id in ids:
        aws.locator(f'.react-flow__node[data-id="{node_id}"] .res').click(force=True)
        aws.wait_for_timeout(100)
        n, found = aws.evaluate(_LABEL_PROBLEMS_JS)
        shown += n
        problems += [f"{node_id}: {p}" for p in found]
    assert shown > 0
    assert problems == []
    z = aws.locator(".react-flow__edgelabel-renderer").evaluate("e => Number(getComputedStyle(e).zIndex)")
    assert z > 20  # 選んだ線の zIndex（20）より上


@pytest.mark.browser
def test_keyboard_selects_resources_and_lines(aws: Page) -> None:
    """図の資源と線は、フォーカスして Enter かスペースで選べ、読み上げの名前が日本語で付く（DS-A11Y-008）。"""
    alb = aws.locator('.react-flow__node[data-id="alb-web"]')
    assert alb.get_attribute("aria-label") == "Application Load Balancer（Elastic Load Balancing）: web-alb"
    alb.focus()
    aws.keyboard.press("Enter")
    aws.wait_for_timeout(400)
    assert aws.locator(".react-flow__edge.hl").count() == 6
    edge = aws.locator('.react-flow__edge[data-id="e:request|E2EXAMPLE|alb-web"]')
    assert edge.get_attribute("aria-label") == "要求の流れ: www.example.com → web-alb"
    edge.focus()
    aws.keyboard.press(" ")
    aws.wait_for_timeout(400)
    assert aws.locator("aside.right h2").first.inner_text() == "www.example.com → web-alb"


@pytest.mark.browser
def test_select_alb_shows_its_lines_and_basis(aws: Page) -> None:
    aws.locator('.react-flow__node[data-id="alb-web"]').click()
    aws.wait_for_timeout(600)
    assert aws.locator(".react-flow__edge.hl").count() == 6
    panel = aws.locator("aside.right").inner_text()
    assert "リスナー 443 の既定の転送先" in panel
    aws.keyboard.press("Escape")
    aws.wait_for_timeout(300)
    assert aws.locator(".react-flow__edge.hl").count() == 0


@pytest.mark.browser
def test_subnet_shows_its_routes(aws: Page) -> None:
    aws.locator('.react-flow__node[data-id="subnet-0aa"] .bh').click()
    aws.wait_for_timeout(600)
    # 経路 5 行（NAT・TGW 2 行・ピアリング・S3 のエンドポイント）。TGW への 2 行は同じ線 1 本にまとめる
    assert aws.locator(".react-flow__edge.l-overlay").count() == 4
    assert "ルートテーブル rtb-0app-a" in aws.locator("aside.right").inner_text()


@pytest.mark.browser
def test_edge_shows_basis_and_both_ends(aws: Page) -> None:
    """線を選ぶと、右の欄に根拠と両端の資源の詳細を出す。端を押すとその資源を選ぶ。"""
    aws.locator('.react-flow__edge[data-id="e:request|E2EXAMPLE|alb-web"]').click(force=True)
    aws.wait_for_timeout(500)
    panel = aws.locator("aside.right")
    assert panel.locator("h2").first.inner_text() == "www.example.com → web-alb"
    assert "オリジン alb-origin のドメイン名" in panel.inner_text()
    assert panel.locator(".end").count() == 2
    assert "443/HTTPS" in panel.inner_text()  # 受ける側（ALB）の属性
    panel.get_by_role("button", name="web-alb を選ぶ").click()
    aws.wait_for_timeout(400)
    assert aws.locator(".res.sel .t").all_inner_texts() == ["web-alb"]


@pytest.mark.browser
def test_router_shows_route_tables(aws: Page) -> None:
    """経路を持つもの（Transit Gateway・VPC のルーター）を押すと、右の欄にルートテーブルを表で出す。行き先を押すとその実体を選ぶ。"""
    aws.locator('.react-flow__node[data-id="tgw-0hub"] .res').click(force=True)
    aws.wait_for_timeout(300)
    panel = aws.locator("aside.right")
    assert "ルートテーブル tgw-rtb-0main" in panel.inner_text()
    rows = panel.locator(".rtb tbody tr").all_inner_texts()
    assert rows[0].split("\t") == ["10.10.0.0/16", "prod"]
    assert len(rows) == 4
    panel.locator(".rtb tbody tr").first.get_by_role("button", name="prod").click()
    aws.wait_for_timeout(300)
    assert panel.locator("h2").first.inner_text() == "prod"
    assert {"ルートテーブル rtb-0pub", "ルートテーブル rtb-0data"} <= set(panel.locator(".rtb h3").all_inner_texts())
    assert "関連付け: prod-public-a、prod-public-c、prod-public-d" in panel.inner_text()


@pytest.mark.browser
def test_relations_are_grouped_by_kind_with_fitting_headers(aws: Page) -> None:
    """つながりは種類ごとの表に分け、列の見出しをその種類の情報に合わせる。経路は宛先とルートテーブルの ID だけを出す。"""
    aws.locator('.react-flow__node[data-id="pcx-0ana"] .res').click(force=True)
    aws.wait_for_timeout(300)
    groups = aws.locator("aside.right .relg")
    assert groups.locator("h4").all_inner_texts() == [
        "接続・関連付け（2）",
        "ルートテーブルの経路（この行き先へ）（2）",
    ]  # 同じ宛先は 1 行
    assert groups.nth(1).locator("thead th").all_inner_texts() == ["サブネット", "宛先", "ルートテーブル"]
    assert groups.nth(1).locator("tbody tr").first.inner_text().split("\t") == [
        "prod-app-a、prod-app-c、prod-app-d",
        "10.30.0.0/16",
        "rtb-0app-a、rtb-0app-c、rtb-0app-d",
    ]


@pytest.mark.browser
def test_closed_vpc_button_says_detail_and_stands_out(aws: Page) -> None:
    """閉じた VPC のボタンは「詳細」で、アクセントの色で塗る（開いた VPC の「閉じる」は枠だけ）。"""
    aws.get_by_role("button", name="analytics を閉じる").click()
    aws.wait_for_timeout(600)
    btn = aws.locator('.react-flow__node[data-id="vpc-0ana"] .tg')
    assert btn.inner_text() == "詳細"
    assert aws.locator('.react-flow__node[data-id="vpc-0ana"] .closedbody').inner_text() == "資源 1 個を集約"
    closed_bg = btn.evaluate("e => getComputedStyle(e).backgroundColor")
    open_bg = aws.locator('.react-flow__node[data-id="vpc-0prod"] .tg').evaluate(
        "e => getComputedStyle(e).backgroundColor"
    )
    assert closed_bg != open_bg
    assert aws.get_by_role("button", name="analytics を詳細にする").inner_text() == "詳細"


@pytest.mark.browser
def test_group_headers_are_selectable(aws: Page) -> None:
    """AZ・リージョンなどグループの見出しも選べる。"""
    aws.locator('.react-flow__node[data-id="az:vpc-0prod:ap-northeast-1c"] .bh').click()
    aws.wait_for_timeout(400)
    assert aws.locator("aside.right h2").first.inner_text() == "ap-northeast-1c"
    assert "prod-public-c" in aws.locator("aside.right").inner_text()


@pytest.mark.browser
def test_menu_separates_view_and_legend(aws: Page) -> None:
    """左の欄は「表示」（操作）と「凡例」（読むためのもの）に分ける。凡例は線 3 種と枠 5 種。"""
    assert aws.locator("aside.left > section > h2").all_inner_texts() == ["表示", "凡例"]
    assert aws.locator("aside.left .legend li").count() == 8
    assert aws.get_by_role("button", name="全体を表示").count() == 0  # 図の右下の操作と重複していた
    aws.get_by_role("button", name="analytics を閉じる").click()
    aws.wait_for_timeout(600)
    assert aws.locator(".box.k-vpc.closed").count() == 1
    assert aws.get_by_role("button", name="analytics を詳細にする").get_attribute("aria-pressed") == "false"


@pytest.mark.browser
def test_collapse_vpc_moves_lines_to_the_vpc(aws: Page) -> None:
    aws.locator('.react-flow__node[data-id="vpc-0prod"] .tg').click()
    aws.wait_for_timeout(800)
    # 線 17 本: 中だけを結ぶ線は消え、外と結ぶ線は VPC に付け替わる（prod のサブネットから TGW・ピアリングへの経路は VPC の線として残る）
    assert _counts(aws) == (29, 17)
    assert aws.locator(".box.k-vpc.closed").count() == 1
    # 閉じた VPC の中のものを探すと、VPC を開いて選ぶ
    aws.fill("#q", "web-02")
    aws.locator(".results button").first.click()
    aws.wait_for_timeout(800)
    assert aws.locator(".box.k-vpc.closed").count() == 0
    assert aws.locator(".res.sel .t").all_inner_texts() == ["web-02"]


@pytest.mark.browser
def test_drawio_export_is_valid_and_uses_official_icons(aws: Page) -> None:
    """書き出しのボタンは .drawio のファイルを保存する（手元で開いた HTML）。中身は「XML を見る」と同じ。"""
    with aws.expect_download() as info:
        aws.get_by_role("button", name="draw.io に書き出す（.drawio）").click()
    download = info.value
    assert download.suggested_filename == "awsdiagram-small.drawio"
    saved = Path(download.path()).read_text(encoding="utf-8")
    aws.get_by_role("button", name="XML を見る…").click()
    xml = aws.locator("#drawioxml").input_value()
    assert saved == xml
    root = ET.fromstring(xml)
    cells = list(root.iter("mxCell"))
    edges = [c for c in cells if c.get("edge") == "1"]
    assert len(edges) == aws.locator(".react-flow__edge").count()
    styles = " ".join(c.get("style") or "" for c in cells)
    # 公式の SVG を埋め込む（DS-PROCESS-023）。文字は Arial 12（DS-TYPE-013）、矢印は開いた形（DS-CHART-028）
    assert styles.count("image=data:image/svg+xml,") >= 34
    assert "fontFamily=Arial;fontSize=12;" in styles
    assert "endArrow=open" in styles
    # 線は画面と同じ折れ点を持つ（水平と垂直だけ）
    assert any(e.find("mxGeometry/Array") is not None for e in edges)
    ids = {c.get("id") for c in cells}
    assert all(c.get("parent") in ids for c in cells if c.get("parent"))


@pytest.fixture
def aws_large(built_page: Path, browser: Browser) -> Iterator[Page]:
    """大規模の見本（URL の #large）。VPC が 8 つなので、主の VPC のほかは閉じて始まる。"""
    context = browser.new_context(viewport={"width": 1700, "height": 1000})
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(AWS_PAGE.as_uri() + "#large")
    page.wait_for_selector(".react-flow__node")
    page.wait_for_timeout(SETTLE_MS)
    yield page
    context.close()
    assert errors == [], f"ページのエラー: {errors[:3]}"


@pytest.mark.browser
def test_large_sample_starts_aggregated_with_other_vpcs_closed(aws_large: Page) -> None:
    """同じ置き場で関係の組が同じ資源は 1 枚にまとまり、ALB から AZ ごとの集約へ 1 本ずつの線になる。主の VPC のほかは閉じている。"""
    assert aws_large.locator("#sample-sel").input_value() == "large"
    assert aws_large.locator(".box.k-vpc.closed").count() == 7
    assert aws_large.locator(".res.agg .t").all_inner_texts() == [
        "web-a × 8",
        "api-a × 6",
        "worker-a × 4",
        "web-c × 8",
        "api-c × 6",
        "worker-c × 4",
        "web-d × 8",
        "api-d × 6",
        "worker-d × 4",
    ]
    aws_large.locator(".res.agg", has_text="web-a × 8").click()
    aws_large.wait_for_timeout(300)
    panel = aws_large.locator("aside.right")
    assert "まとめたもの（8）" in panel.inner_text()
    assert "TG web:80（8 件）" in panel.inner_text()  # 関係は同じ内容を 1 行にまとめて件数を出す


@pytest.mark.browser
def test_large_aggregate_opens_into_members(aws_large: Page) -> None:
    """「個別に開く」で集約が資源に分かれ、検索で集約の中の資源を選ぶとその集約を開いて選ぶ。"""
    before = aws_large.locator(".react-flow__node").count()
    aws_large.locator(".res.agg", has_text="web-a × 8").click()
    aws_large.get_by_role("button", name="個別に開く").click()
    aws_large.wait_for_timeout(600)
    assert aws_large.locator(".react-flow__node").count() == before + 7
    assert aws_large.locator(".res.agg").count() == 8
    aws_large.fill("#q", "worker-d03")
    aws_large.locator(".results button").first.click()
    aws_large.wait_for_timeout(800)
    assert aws_large.locator(".res.sel .t").all_inner_texts() == ["worker-d03"]
    assert aws_large.locator(".res.agg").count() == 7


@pytest.mark.browser
def test_large_edge_labels_avoid_icons_text_and_each_other(aws_large: Page) -> None:
    """大規模の見本でも、資源を 1 つずつ選んで出る線の札は、アイコン・文字・ほかの札と重ならない。"""
    ids = aws_large.eval_on_selector_all(
        ".react-flow__node-card, .react-flow__node-bar", "els => els.map(e => e.getAttribute('data-id'))"
    )
    problems = []
    for node_id in ids:
        aws_large.locator(f'.react-flow__node[data-id="{node_id}"] .res').click(force=True)
        aws_large.wait_for_timeout(100)
        _, found = aws_large.evaluate(_LABEL_PROBLEMS_JS)
        problems += [f"{node_id}: {p}" for p in found]
    assert problems == []


@pytest.fixture
def aws_serverless(built_page: Path, browser: Browser) -> Iterator[Page]:
    """サーバーレスの見本（URL の #serverless）。API Gateway と Lambda を中心にした形。"""
    context = browser.new_context(viewport={"width": 1700, "height": 1000})
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(AWS_PAGE.as_uri() + "#serverless")
    page.wait_for_selector(".react-flow__node")
    page.wait_for_timeout(SETTLE_MS)
    yield page
    context.close()
    assert errors == [], f"ページのエラー: {errors[:3]}"


@pytest.mark.browser
def test_serverless_sample_draws_api_gateway_patterns(aws_serverless: Page) -> None:
    """API Gateway の 3 種（REST・プライベート・HTTP）と Lambda・DynamoDB・Step Functions・EventBridge・SNS・Cognito・NLB・RDS Proxy が
    公式のアイコンで出る。REST API を選ぶと、プロキシ統合・同期実行・VPC リンク・オーソライザーの線と根拠が出る。"""
    assert aws_serverless.locator("#sample-sel").input_value() == "serverless"
    for name in [
        "orders-api",
        "internal-api",
        "webhook-api",
        "orders-handler",
        "orders",
        "checkout",
        "webco-events",
        "order-notify",
        "webco-users",
        "inventory-nlb",
        "reports-proxy",
    ]:
        assert aws_serverless.locator(".res .t", has_text=name).count() >= 1, name
    assert (
        aws_serverless.locator(".res img[src^='data:image/svg+xml']").count()
        == aws_serverless.locator(".res img").count()
    )
    aws_serverless.locator('.react-flow__node[data-id="api-orders"] .res').click(force=True)
    aws_serverless.wait_for_timeout(300)
    panel = aws_serverless.locator("aside.right").inner_text()
    for text in [
        "POST /orders（Lambda プロキシ）",
        "POST /checkout（同期実行）",
        "/inventory/*（VPC リンク）",
        "オーソライザー cognito-auth",
    ]:
        assert text in panel, text


@pytest.mark.browser
def test_serverless_edge_labels_avoid_icons_text_and_each_other(aws_serverless: Page) -> None:
    ids = aws_serverless.eval_on_selector_all(
        ".react-flow__node-card, .react-flow__node-bar", "els => els.map(e => e.getAttribute('data-id'))"
    )
    problems = []
    for node_id in ids:
        aws_serverless.locator(f'.react-flow__node[data-id="{node_id}"] .res').click(force=True)
        aws_serverless.wait_for_timeout(100)
        _, found = aws_serverless.evaluate(_LABEL_PROBLEMS_JS)
        problems += [f"{node_id}: {p}" for p in found]
    assert problems == []


@pytest.mark.browser
def test_large_drawio_export_is_valid(aws_large: Page) -> None:
    aws_large.get_by_role("button", name="XML を見る…").click()
    root = ET.fromstring(aws_large.locator("#drawioxml").input_value())
    edges = [c for c in root.iter("mxCell") if c.get("edge") == "1"]
    assert len(edges) == aws_large.locator(".react-flow__edge").count()
    assert any("× 8" in (c.get("value") or "") for c in root.iter("mxCell"))


def _open(browser: Browser, fragment: str) -> tuple[Page, list[str]]:
    context = browser.new_context(viewport={"width": 1700, "height": 1000})
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(AWS_PAGE.as_uri() + fragment)
    page.wait_for_selector(".react-flow__node")
    page.wait_for_timeout(SETTLE_MS)
    return page, errors


@pytest.mark.browser
def test_multi_account_draws_every_account_and_region(built_page: Path, browser: Browser) -> None:
    """2 アカウント・2 リージョンの見本（#multi）: アカウントの枠 2・リージョンの枠 4。リージョンをまたぐ複製の線を選べる。"""
    page, errors = _open(browser, "#multi")
    assert page.locator(".box.k-account").count() == 2
    assert page.locator(".box.k-region").count() == 4
    assert page.locator(".box.k-shared").count() == 0
    sel = page.locator("#acct-sel")
    assert sel.input_value() == ""
    assert sel.locator("option").count() == 3
    edge = page.locator('.react-flow__edge[data-id="e:replicate|aurora-site1|aurora-pdx"]')
    assert edge.get_attribute("aria-label") == "複製: orders-primary → orders-secondary"
    edge.focus()
    page.keyboard.press("Enter")
    page.wait_for_timeout(400)
    assert page.locator("aside.right h2").first.inner_text() == "orders-primary → orders-secondary"
    page.context.close()
    assert errors == [], f"ページのエラー: {errors[:3]}"


@pytest.mark.browser
def test_one_account_view_keeps_shared_resources_in_a_frame(built_page: Path, browser: Browser) -> None:
    """1 アカウントの図（#multi:111122223333）: 自分のアカウントの枠は 1 つ。RAM で共有された Transit Gateway と、
    そこからたどる Direct Connect は「ほかのアカウント」の枠に入り、関係の無い検査の VPC は描かない。"""
    page, errors = _open(browser, "#multi:111122223333")
    assert page.locator("#acct-sel").input_value() == "111122223333"
    assert page.locator(".box.k-account").count() == 1
    assert page.locator(".box.k-shared").count() == 1
    for rid in ("tgw-0site1", "tgw-0pdx", "dxgw-0site1", "dx-router"):
        assert page.locator(f'.react-flow__node[data-id="{rid}"]').count() == 1, rid
    assert page.locator('.react-flow__node[data-id="vpc-0insp"]').count() == 0
    page.locator('.react-flow__node[data-id="tgw-0site1"]').focus()
    page.keyboard.press("Enter")
    page.wait_for_timeout(400)
    panel = page.locator("aside.right").inner_text()
    assert "AWS アカウント 444455556666（ほかのアカウント）" in panel
    assert "111122223333" in panel  # RAM の共有先
    # 切り替え: ネットワークのアカウントだけにすると、つながる本番の VPC 2 つが閉じた箱で入る（開く操作は無い）
    page.locator("#acct-sel").select_option("444455556666")
    page.wait_for_selector('.react-flow__node[data-id="vpc-0prod"]')
    page.wait_for_timeout(SETTLE_MS)
    foreign = page.locator(".box.k-vpc.closed")
    assert foreign.count() == 2
    assert "ほかのアカウントの VPC" in foreign.first.inner_text()
    assert foreign.locator(".tg").count() == 0
    page.context.close()
    assert errors == [], f"ページのエラー: {errors[:3]}"


@pytest.mark.browser
def test_single_account_sample_has_no_account_picker(aws: Page) -> None:
    """1 アカウントの入力には、アカウントの切り替えを出さない。"""
    assert aws.locator("#acct-sel").count() == 0


@pytest.mark.browser
def test_drawio_export_in_artifact_uses_downloads_with_editable_svg(built_page: Path, browser: Browser) -> None:
    """claude.ai の Artifact の中（window.claude がある）では、downloads の能力で .drawio.svg を渡す。
    SVG のルートの content 属性に、画面の「XML を見る」と同じ draw.io の XML が入る。window.claude は代役で確かめる。"""
    context = browser.new_context(viewport={"width": 1700, "height": 1000})
    context.add_init_script(
        """window.__saved = [];
        window.claude = { use: async (name) => name === "downloads"
          ? { save: async (req) => { window.__saved.push(req); return { status: "saved" }; } } : null };"""
    )
    page = context.new_page()
    page.goto(AWS_PAGE.as_uri() + "#vpcshare:111122223333")
    page.wait_for_selector(".react-flow__node")
    page.wait_for_timeout(SETTLE_MS)
    page.get_by_role("button", name="draw.io に書き出す（.drawio）").click()
    page.wait_for_function("window.__saved.length === 1")
    saved = page.evaluate("window.__saved[0]")
    assert saved["filename"] == "awsdiagram-vpcshare-111122223333.drawio.svg"
    svg = ET.fromstring(saved["data"].split("\n", 1)[1])
    page.get_by_role("button", name="XML を見る…").click()
    assert svg.get("content") == page.locator("#drawioxml").input_value()
    assert page.locator("dialog[open]").count() == 1  # XML を見るのダイアログだけ（保存できたので自動では開かない）
    context.close()


@pytest.mark.browser
def test_vpc_sharing_participant_view(built_page: Path, browser: Browser) -> None:
    """VPC の共有（#vpcshare）: 参加アカウントの図は、共有された VPC を自分のリージョンに「から共有」の印で描き、
    持ち主の資源には「所有」を出す。ほかの参加アカウントの資源は、つながるものだけ「ほかのアカウント」の枠に入る。"""
    page, errors = _open(browser, "#vpcshare:777788889999")
    vpc = page.locator('.react-flow__node[data-id="vpc-0share"]')
    assert "444455556666 から共有" in vpc.inner_text()
    assert page.locator(".box.k-subnet-private").count() == 2  # アプリのサブネット 2 つだけが共有されている
    assert page.locator('.react-flow__node[data-id="ec2-batch"]').count() == 1
    assert page.locator('.react-flow__node[data-id="ec2-prod-a"]').count() == 0
    assert page.locator(".box.k-shared").count() == 2  # NAT ゲートウェイ（持ち主）と RDS（本番）
    page.locator('.react-flow__node[data-id="subnet-share-app-a"] .bh').focus()
    page.keyboard.press("Enter")
    page.wait_for_timeout(300)
    panel = page.locator("aside.right").inner_text()
    assert "10.2.16.0/21" in panel
    assert "111122223333・777788889999" in panel  # RAM の共有先
    page.context.close()
    assert errors == [], f"ページのエラー: {errors[:3]}"
