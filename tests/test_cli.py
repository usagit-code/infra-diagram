"""netdiagram のコマンド（deploy・serve）の確かめ。置き場の中身・上書きしない場合・zip・サーバーの見出し。CSP の下で図が描けることは tests/explorer/test_site_csp.py。"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import threading
import urllib.error
import urllib.request
import zipfile
from collections.abc import Iterator
from pathlib import Path

import pytest

from netdiagram import cli

needs_node = pytest.mark.skipif(shutil.which("node") is None, reason="build.py --check に node_modules の中身が要る")


@pytest.fixture(scope="module")
def site(tmp_path_factory: pytest.TempPathFactory) -> Path:
    path = tmp_path_factory.mktemp("deploy") / "site"
    cli.deploy(path)
    return path


@needs_node
def test_deploy_writes_diagrams_docs_index_and_manifest(site: Path) -> None:
    names = {p.name for p in site.iterdir()}
    expected = {d.name for d in cli.DIAGRAMS} | {d.name for d in cli.DOCS} | {"index.html", cli.MANIFEST}
    assert names == expected
    manifest = json.loads((site / cli.MANIFEST).read_text(encoding="utf-8"))
    assert manifest["kind"] == cli.MANIFEST_KIND
    assert set(manifest["files"]) == expected - {cli.MANIFEST}
    for name, digest in manifest["files"].items():
        assert hashlib.sha256((site / name).read_bytes()).hexdigest() == digest, name
    # 図は部品から作った HTML そのもの
    for d in cli.DIAGRAMS:
        assert (site / d.name).read_bytes() == d.src.read_bytes()
    index = (site / "index.html").read_text(encoding="utf-8")
    for name in expected - {"index.html", cli.MANIFEST}:
        assert f'href="{name}"' in index


@needs_node
def test_doc_links_point_to_pages_and_sections_in_the_site(site: Path) -> None:
    """文書の中の相対リンク（x.md・x.md#節）は、置き場のページとその節を指す。"""
    pages = {p.name: p.read_text(encoding="utf-8") for p in site.glob("*.html")}
    ids = {name: set(re.findall(r'id="([^"]+)"', text)) for name, text in pages.items()}
    checked = 0
    for doc in cli.DOCS:
        for href in re.findall(r'href="([^"]+)"', pages[doc.name]):
            if href.startswith(("http://", "https://", "mailto:")):
                continue
            target, _, anchor = href.partition("#")
            target = target or doc.name
            assert target in pages, f"{doc.name} の {href} が置き場に無い"
            if anchor:
                assert anchor in ids[target], f"{doc.name} の {href} の節が無い"
            checked += 1
    assert checked >= 10


@needs_node
def test_deploy_does_not_overwrite_a_directory_it_did_not_make(tmp_path: Path) -> None:
    other = tmp_path / "site"
    other.mkdir()
    (other / "keep.txt").write_text("消さない", encoding="utf-8")
    with pytest.raises(cli.DeployError, match="上書きしない"):
        cli.deploy(other)
    assert (other / "keep.txt").read_text(encoding="utf-8") == "消さない"


@needs_node
def test_deploy_replaces_its_own_site(tmp_path: Path) -> None:
    path = tmp_path / "site"
    cli.deploy(path)
    (path / "stale.html").write_text("古い", encoding="utf-8")
    cli.deploy(path)
    assert not (path / "stale.html").exists()
    assert not (tmp_path / "site.new").exists()


@needs_node
def test_zip_holds_the_site_under_one_folder(site: Path, tmp_path: Path) -> None:
    copy = tmp_path / "site"
    shutil.copytree(site, copy)
    manifest = json.loads((copy / cli.MANIFEST).read_text(encoding="utf-8"))
    out = cli.make_zip(
        copy, cli.Manifest(version=manifest["version"], commit=manifest["commit"], files=manifest["files"])
    )
    with zipfile.ZipFile(out) as z:
        assert sorted(z.namelist()) == sorted(f"netdiagram-site/{p.name}" for p in copy.iterdir())


def test_serve_refuses_a_directory_without_a_site(tmp_path: Path) -> None:
    with pytest.raises(cli.DeployError, match="deploy"):
        cli.make_server(tmp_path, "127.0.0.1", 0)


@pytest.fixture(scope="module")
def server(site: Path) -> Iterator[str]:
    srv = cli.make_server(site, "127.0.0.1", 0)
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{srv.server_address[1]}/"
    srv.shutdown()
    srv.server_close()


@needs_node
def test_server_sends_csp_and_hides_listings(server: str) -> None:
    with urllib.request.urlopen(server) as res:  # / は index.html
        assert res.status == 200
        assert "netdiagram" in res.read().decode("utf-8")
        assert "connect-src 'none'" in res.headers["Content-Security-Policy"]
        assert res.headers["X-Content-Type-Options"] == "nosniff"
        assert res.headers["Cache-Control"] == "no-store"
        assert res.headers["Content-Type"] == "text/html; charset=utf-8"
    for path in ("nope.html", "../pyproject.toml"):
        with pytest.raises(urllib.error.HTTPError) as err:
            urllib.request.urlopen(server + path)
        assert err.value.code == 404


@needs_node
def test_serve_command_prints_url_at_once_and_stops_on_sigterm(site: Path) -> None:
    """コマンドの serve は、パイプへ流しても最初の行（URL）をすぐ出し、SIGTERM で終了コード 0 で止まる。"""
    import subprocess
    import sys

    proc = subprocess.Popen(
        [sys.executable, "-m", "netdiagram.cli", "serve", "--site", str(site), "--port", "0"],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    try:
        assert proc.stdout is not None
        line = proc.stdout.readline()
        m = re.search(r"http://127\.0\.0\.1:\d+/", line)
        assert m, line
        with urllib.request.urlopen(m.group(0) + "aws.html", timeout=10) as res:
            assert res.status == 200
    finally:
        proc.terminate()
        assert proc.wait(10) == 0


@needs_node
def test_failed_deploy_leaves_no_work_directory_and_keeps_the_old_site(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """途中で落ちても作業用のディレクトリを残さず、前の置き場は元のまま。打ち直せば通る（リラン）。"""
    path = tmp_path / "site"
    cli.deploy(path)
    before = (path / cli.MANIFEST).read_bytes()

    def boom(ver: str, commit: str) -> str:
        raise RuntimeError("入口のページを作れない")

    with monkeypatch.context() as patch:
        patch.setattr(cli, "render_index", boom)
        with pytest.raises(RuntimeError):
            cli.deploy(path)
    assert [p.name for p in tmp_path.iterdir()] == ["site"]
    assert (path / cli.MANIFEST).read_bytes() == before
    cli.deploy(path)
    assert [p.name for p in tmp_path.iterdir()] == ["site"]


@needs_node
def test_zip_is_the_same_bytes_whenever_it_is_made(site: Path, tmp_path: Path) -> None:
    """同じ置き場からは、ファイルの時刻が変わっても同じバイト列の zip ができる。"""
    import os

    copy = tmp_path / "site"
    shutil.copytree(site, copy)
    manifest = cli.Manifest(version="0", commit="x", files={})
    first = cli.make_zip(copy, manifest).read_bytes()
    for p in copy.iterdir():
        os.utime(p, (1_000_000_000, 1_000_000_000))
    assert cli.make_zip(copy, manifest).read_bytes() == first


@needs_node
@pytest.mark.parametrize(
    ("host", "status"),
    [
        ("127.0.0.1:{port}", 200),
        ("localhost:{port}", 200),
        ("[::1]:{port}", 200),
        ("evil.example:{port}", 403),
        ("", 403),
    ],
)
def test_loopback_server_answers_only_to_local_host_names(server: str, host: str, status: int) -> None:
    """127.0.0.1 で待ち受けるサーバーは、ほかの名前の Host で届いた要求（DNS リバインディング）に図を返さない。"""
    import http.client

    port = int(server.rsplit(":", 1)[1].rstrip("/"))
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    try:
        conn.putrequest("GET", "/aws.html", skip_host=True)
        conn.putheader("Host", host.format(port=port))
        conn.endheaders()
        res = conn.getresponse()
        body = res.read()
        assert res.status == status
        if status != 200:
            assert b"awsdiagram" not in body
    finally:
        conn.close()


@needs_node
def test_main_deploy_reports_and_returns_exit_codes(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    """main は成功で 0、置けない・見せられない理由は標準エラーに 1 行で出して 1 を返す（トレースバックにしない）。"""
    path = tmp_path / "out" / "site"
    assert cli.main(["deploy", "--site", str(path), "--zip"]) == 0
    out = capsys.readouterr()
    assert "に置いた" in out.out and ".zip を作った" in out.out and out.err == ""
    assert (path / "index.html").is_file()
    assert len(list(path.parent.glob("netdiagram-site-*.zip"))) == 1

    other = tmp_path / "other"
    other.mkdir()
    assert cli.main(["deploy", "--site", str(other)]) == 1
    err = capsys.readouterr()
    assert err.out == "" and err.err.startswith("netdiagram: ") and err.err.count("\n") == 1

    assert cli.main(["serve", "--site", str(tmp_path / "none")]) == 1
    assert "netdiagram deploy" in capsys.readouterr().err


@pytest.mark.parametrize("port", ["99999", "-1", "http", "1.5"])
def test_main_rejects_a_port_out_of_range_as_a_usage_error(port: str, capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as exit_:
        cli.main(["serve", "--port", port])
    assert exit_.value.code == 2
    assert "0〜65535" in capsys.readouterr().err


def test_host_names_seen_as_loopback() -> None:
    assert all(cli._is_loopback(h) for h in ("127.0.0.1", "localhost", "::1", "127.0.0.2"))
    assert not any(cli._is_loopback(h) for h in ("0.0.0.0", "192.168.1.10", "", "example.com"))
