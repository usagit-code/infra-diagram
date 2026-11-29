"""netdiagram のコマンド: 図と文書を 1 つの置き場にまとめ（deploy）、手元のサーバーで見せる（serve）。

    uv run netdiagram deploy                # dist/site に図・文書・入口のページを置く
    uv run netdiagram deploy --zip          # 加えて dist/netdiagram-site-<版>.zip を作る（渡す相手は展開して index.html を開く）
    uv run netdiagram serve                 # dist/site を http://127.0.0.1:8765/ で見せる（Ctrl-C で止める）

図の HTML は 1 枚ずつ自己完結で、社外と通信しない。サーバーはその置き場のファイルを返すだけで、入力のデータを受け取らない
（入力をつなぐ部分は必要になったときに作る。docs/design.md の 1 節）。
"""

from __future__ import annotations

import argparse
import hashlib
import html
import ipaddress
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import urllib.parse
import webbrowser
import zipfile
from dataclasses import dataclass
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from importlib.metadata import version
from pathlib import Path

import markdown

REPO = Path(__file__).resolve().parents[2]
POC = REPO / "poc"
BUILD = POC / "explorer-rf" / "build.py"
DIST = REPO / "dist"
DEFAULT_SITE = DIST / "site"
DEFAULT_PORT = 8765
#: 置き場が自分の作ったものかを見分ける印（無い・中身の違うディレクトリは消さない）
MANIFEST = "manifest.json"
MANIFEST_KIND = "netdiagram-site"
#: zip の中のファイルの時刻（zip が表せる最も古い時刻に固定する）
ZIP_TIME = (1980, 1, 1, 0, 0, 0)
#: 手元だけで待ち受けるときに受け付ける Host の名前（ほかの名前で届いた要求は、別のサイトが名前を 127.0.0.1 に向けたものとして断る）
LOOPBACK_NAMES = frozenset({"127.0.0.1", "localhost", "::1"})

#: 図のページに付ける制限。インラインの script と style、data: と blob:（アイコンと ELK の Worker）だけを許し、外への通信を止める
CSP = (
    "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline'; "
    "img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)


class DeployError(Exception):
    """置き場を作れない理由（部品と HTML が合わない・消してはいけないディレクトリ など）。"""


@dataclass(frozen=True, kw_only=True)
class Manifest:
    """置き場の目録（manifest.json）: 版・元のコミット・ファイルごとの SHA-256。"""

    version: str
    commit: str
    files: dict[str, str]

    def to_json(self) -> str:
        data = {"kind": MANIFEST_KIND, "version": self.version, "commit": self.commit, "files": self.files}
        return json.dumps(data, ensure_ascii=False, indent=2) + "\n"


@dataclass(frozen=True, kw_only=True)
class Diagram:
    """置き場に入れる図の HTML 1 枚。"""

    name: str  #: 置き場でのファイル名
    src: Path
    title: str
    summary: str


@dataclass(frozen=True, kw_only=True)
class Doc:
    """置き場に HTML にして入れる文書 1 つ。"""

    name: str  #: 置き場でのファイル名（.html）
    src: Path
    title: str
    summary: str


DIAGRAMS = (
    Diagram(
        name="aws.html",
        src=POC / "aws-explorer.html",
        title="AWS 構成図",
        summary="アカウント・リージョン・VPC・AZ・サブネットの入れ子と資源の関係。複数アカウント・VPC の共有・draw.io の書き出し",
    ),
    Diagram(
        name="network.html",
        src=POC / "explorer-rf.html",
        title="ネットワーク構成図",
        summary="機器・ポート・LAG の物理の図と、VLAN・IP・BGP の論理の図。開閉・検索・差分",
    ),
)
DOCS = (
    Doc(
        name="usage.html",
        src=REPO / "docs" / "usage.md",
        title="使い方",
        summary="図の開き方・操作・書き出し、置き場の作り方と配り方",
    ),
    Doc(
        name="spec-aws.html",
        src=REPO / "docs" / "spec-aws.md",
        title="仕様: AWS 構成図",
        summary="描くもの・入力の形・受け入れ条件",
    ),
    Doc(
        name="spec.html",
        src=REPO / "docs" / "spec.md",
        title="仕様: ネットワーク構成図",
        summary="物理と論理の図・受け入れ条件",
    ),
    Doc(
        name="design.html", src=REPO / "docs" / "design.md", title="設計", summary="決めたこと・技術の比較・PoC の記録"
    ),
    Doc(name="readme.html", src=REPO / "README.md", title="README（開発者向け）", summary="準備・部品を直したら・検査"),
)

#: 文書のページの見た目（図と同じく外のものを読まない。色は端末の明暗に合わせる）
PAGE_STYLE = """
:root { --fg: #1b1f24; --muted: #57606a; --bg: #ffffff; --line: #d0d7de; --code: #f3f4f6; --link: #0b5cad; }
@media (prefers-color-scheme: dark) {
  :root { --fg: #e6edf3; --muted: #9da7b3; --bg: #0d1117; --line: #30363d; --code: #161b22; --link: #6cb6ff; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg);
  font: 16px/1.8 "Hiragino Sans", "Yu Gothic UI", "Noto Sans JP", system-ui, sans-serif; }
header.top { border-bottom: 1px solid var(--line); padding: 12px 16px; display: flex; gap: 16px; flex-wrap: wrap; align-items: baseline; }
header.top a { color: var(--link); }
main { max-width: 960px; margin: 0 auto; padding: 16px; }
h1 { font-size: 1.6rem; line-height: 1.4; } h2 { font-size: 1.3rem; margin-top: 2em; border-bottom: 1px solid var(--line); }
h3 { font-size: 1.1rem; margin-top: 1.6em; }
a { color: var(--link); }
code, pre { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: .9em; background: var(--code); }
code { padding: 0 .25em; border-radius: 4px; }
pre { padding: 12px; overflow-x: auto; border-radius: 6px; line-height: 1.5; }
pre code { padding: 0; background: none; }
.table-wrap { overflow-x: auto; }
table { border-collapse: collapse; margin: 1em 0; font-size: .92rem; line-height: 1.6; }
th, td { border: 1px solid var(--line); padding: 6px 10px; text-align: left; vertical-align: top; }
th { background: var(--code); }
.muted { color: var(--muted); font-size: .9rem; }
ul.cards { list-style: none; padding: 0; display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); }
ul.cards li { border: 1px solid var(--line); border-radius: 8px; padding: 12px 16px; }
ul.cards a { font-weight: 700; font-size: 1.05rem; }
"""


def _page(title: str, body: str) -> str:
    """文書と入口のページの HTML（ヘッダーに入口へ戻るリンク）。"""
    return (
        '<!doctype html>\n<html lang="ja"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{html.escape(title)} · netdiagram</title><style>{PAGE_STYLE}</style></head>"
        f'<body><header class="top"><a href="index.html">netdiagram</a><span class="muted">{html.escape(title)}</span></header>'
        f"<main>{body}</main></body></html>\n"
    )


def _strip_front_matter(text: str) -> str:
    """先頭の YAML の前置き（--- で囲んだ部分）を外す。"""
    if text.startswith("---\n"):
        end = text.find("\n---\n", 4)
        if end != -1:
            return text[end + 5 :]
    return text


def render_doc(doc: Doc) -> str:
    """Markdown の文書を HTML のページにする。置き場にある文書へのリンク（x.md・x.md#節）は置き場の .html へ付け替える。"""
    names = {d.src.name: d.name for d in DOCS}
    body = markdown.markdown(
        _strip_front_matter(doc.src.read_text(encoding="utf-8")),
        extensions=["tables", "fenced_code", "toc"],
        extension_configs={"toc": {"slugify": _slug}},
    )

    def relink(m: re.Match[str]) -> str:
        target, anchor = m.group(1), m.group(2) or ""
        name = names.get(Path(target).name)
        return f'href="{name}{anchor}"' if name else m.group(0)

    body = re.sub(r'href="((?:\.\./|docs/)?[\w.-]+\.md)(#[^"]*)?"', relink, body)
    body = re.sub(r"(<table>.*?</table>)", r'<div class="table-wrap">\1</div>', body, flags=re.DOTALL)
    return _page(doc.title, body)


def _slug(value: str, separator: str) -> str:
    """見出しのアンカー: 日本語を残し、空白と記号を区切りにする（小文字にし、連続する区切りを 1 つに）。"""
    s = re.sub(r"[^\w\s-]", "", value).strip().lower()
    return re.sub(r"[\s]+", separator, s)


def render_index(ver: str, commit: str) -> str:
    """入口のページ: 図と文書へのリンク、版と元のコミット。"""

    def cards(items: tuple[Diagram, ...] | tuple[Doc, ...]) -> str:
        return "".join(
            f'<li><a href="{html.escape(i.name)}">{html.escape(i.title)}</a><div class="muted">{html.escape(i.summary)}</div></li>'
            for i in items
        )

    body = (
        "<h1>netdiagram</h1>"
        "<p>ネットワークと AWS の構成図を、ブラウザで開閉・選択・検索して調べ、draw.io に書き出す。"
        "図は入力にある関係だけを描き、推定の線は描かない。図のページは 1 枚で完結し、社外と通信しない。</p>"
        f'<h2 id="diagrams">図</h2><ul class="cards">{cards(DIAGRAMS)}</ul>'
        f'<h2 id="docs">文書</h2><ul class="cards">{cards(DOCS)}</ul>'
        f'<p class="muted">版 {html.escape(ver)} · コミット {html.escape(commit)}</p>'
    )
    return _page("入口", body)


def _commit() -> str:
    """いまのコミット（短い形）。git が無い・リポジトリでなければ「不明」。作業ツリーに変更があれば「+変更あり」を付ける。"""
    try:
        head = subprocess.run(
            ["git", "-C", str(REPO), "rev-parse", "--short", "HEAD"], capture_output=True, text=True, check=True
        ).stdout.strip()
        dirty = subprocess.run(
            ["git", "-C", str(REPO), "status", "--porcelain"], capture_output=True, text=True, check=True
        ).stdout.strip()
    except OSError, subprocess.CalledProcessError:
        return "不明"
    return f"{head}+変更あり" if dirty else head


def _check_built(*, rebuild: bool) -> None:
    """図の HTML が部品と合っているか。rebuild なら作り直す（poc/node_modules が要る）。合わなければ DeployError。"""
    args = [sys.executable, str(BUILD)] + ([] if rebuild else ["--check"])
    done = subprocess.run(args, capture_output=True, text=True, check=False)
    if done.returncode != 0:
        hint = "" if rebuild else "（--build を付けると作り直す）"
        raise DeployError(f"図の HTML が部品と合わない{hint}: {done.stderr.strip() or done.stdout.strip()}")


def deploy(site: Path, *, rebuild: bool = False) -> Manifest:
    """site に図・文書・入口のページを置き、manifest の中身を返す。

    いったん隣の作業用ディレクトリに作ってから差し替える。site が既にあり、netdiagram の置き場でない（manifest が無い）なら止める。
    途中で落ちたら作業用ディレクトリを消し、前の置き場はそのまま残す（打ち直せば通る）。
    """
    _check_built(rebuild=rebuild)
    site = site.resolve()
    if site.exists() and not _is_site(site):
        raise DeployError(f"{site} は netdiagram の置き場ではない（{MANIFEST} が無い）ので、上書きしない")
    site.parent.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix=f".{site.name}.", suffix=".new", dir=site.parent))
    try:
        work.chmod(0o755)  # mkdtemp は 0700 で作る。置き場はほかの利用者も読める形にする
        for d in DIAGRAMS:
            shutil.copyfile(d.src, work / d.name)
        for doc in DOCS:
            (work / doc.name).write_text(render_doc(doc), encoding="utf-8", newline="\n")
        ver, commit = version("netdiagram"), _commit()
        (work / "index.html").write_text(render_index(ver, commit), encoding="utf-8", newline="\n")
        files = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(work.iterdir())}
        manifest = Manifest(version=ver, commit=commit, files=files)
        (work / MANIFEST).write_text(manifest.to_json(), encoding="utf-8", newline="\n")
        if site.exists():
            shutil.rmtree(site)
        work.rename(site)
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    return manifest


def _is_site(path: Path) -> bool:
    try:
        return json.loads((path / MANIFEST).read_text(encoding="utf-8")).get("kind") == MANIFEST_KIND
    except OSError, ValueError:
        return False


def make_zip(site: Path, manifest: Manifest) -> Path:
    """site を zip にまとめる（中は netdiagram-site/ の下）。渡す相手は展開して index.html を開くだけでよい。"""
    out = site.parent / f"netdiagram-site-{manifest.version}.zip"
    with zipfile.ZipFile(out, "w") as z:
        for p in sorted(site.iterdir()):
            # 時刻と権限を固定し、同じ置き場からは同じバイト列の zip を作る（渡した物と手元の物をハッシュで比べられる）
            info = zipfile.ZipInfo(f"netdiagram-site/{p.name}", date_time=ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, p.read_bytes())
    return out


class SiteHandler(SimpleHTTPRequestHandler):
    """置き場のファイルだけを返す。外への通信を止める CSP と、キャッシュしない・型を推測させない見出しを付ける。"""

    #: 文字コードを明示する（無いとブラウザが Latin-1 で読み、図の中の日本語の正規表現が壊れる）
    TEXT_TYPES = ("text/", "application/json", "application/javascript")

    def guess_type(self, path: str | os.PathLike[str]) -> str:
        kind = super().guess_type(path)
        return f"{kind}; charset=utf-8" if kind.startswith(self.TEXT_TYPES) else kind

    def send_head(self):  # type: ignore[no-untyped-def]
        """手元だけで待ち受けるときは、Host が手元の名前の要求にだけ返す（DNS リバインディングで図を読まれない）。"""
        allowed = getattr(self.server, "allowed_hosts", None)
        if allowed is not None:
            try:
                name = urllib.parse.urlsplit("//" + self.headers.get("Host", "")).hostname
            except ValueError:
                name = None
            if name not in allowed:
                self.send_error(403, "Forbidden host")
                return None
        return super().send_head()

    def end_headers(self) -> None:
        self.send_header("Content-Security-Policy", CSP)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def list_directory(self, path: str | Path) -> None:  # type: ignore[override]
        """ディレクトリの一覧は出さない（入口は index.html）。"""
        self.send_error(404, "Not Found")


class SiteServer(ThreadingHTTPServer):
    """要求ごとのスレッドを daemon にせず、server_close で終わるまで待つ（終了処理の途中でログを書いて abort しない）。"""

    daemon_threads = False
    #: 受け付ける Host の名前。None なら確かめない（手元の外にも見せる待ち受け）
    allowed_hosts: frozenset[str] | None = None


def make_server(site: Path, host: str, port: int) -> SiteServer:
    """site を返すサーバーを作る（まだ待ち受けない）。site が netdiagram の置き場でなければ DeployError。"""
    if not _is_site(site):
        raise DeployError(f"{site} に置き場が無い（先に netdiagram deploy を打つ）")
    server = SiteServer((host, port), partial(SiteHandler, directory=str(site)))
    if _is_loopback(host):
        server.allowed_hosts = LOOPBACK_NAMES
    return server


def _is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _port(text: str) -> int:
    """--port の値。0〜65535 の整数でなければ argparse の使い方の誤り（終了コード 2）にする。"""
    try:
        port = int(text)
    except ValueError:
        port = -1
    if not 0 <= port <= 65535:
        raise argparse.ArgumentTypeError(f"ポートは 0〜65535 の整数で指定する（受け取った値: {text}）")
    return port


def _stop(signum: int, frame: object) -> None:
    """SIGTERM（kill・サービスの停止）でも Ctrl-C と同じく止める。"""
    raise KeyboardInterrupt


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="netdiagram", description="構成図と文書をまとめて置き、手元のサーバーで見せる"
    )
    sub = parser.add_subparsers(dest="command", required=True)
    p_deploy = sub.add_parser("deploy", help="図・文書・入口のページを置き場に置く")
    p_deploy.add_argument("--site", type=Path, default=DEFAULT_SITE, help=f"置き場（既定 {DEFAULT_SITE}）")
    p_deploy.add_argument(
        "--build", action="store_true", help="図の HTML を部品から作り直してから置く（poc/node_modules が要る）"
    )
    p_deploy.add_argument("--zip", action="store_true", help="置き場を zip にまとめる（渡すとき）")
    p_serve = sub.add_parser("serve", help="置き場を手元のサーバーで見せる")
    p_serve.add_argument("--site", type=Path, default=DEFAULT_SITE, help=f"置き場（既定 {DEFAULT_SITE}）")
    p_serve.add_argument(
        "--host", default="127.0.0.1", help="待ち受けるアドレス（既定 127.0.0.1。ほかの端末に見せるなら 0.0.0.0）"
    )
    p_serve.add_argument(
        "--port", type=_port, default=DEFAULT_PORT, help=f"ポート（既定 {DEFAULT_PORT}。0 なら空いているもの）"
    )
    p_serve.add_argument("--deploy", action="store_true", help="見せる前に deploy する")
    p_serve.add_argument("--open", action="store_true", help="ブラウザで開く")
    args = parser.parse_args(argv)
    try:
        if args.command == "deploy":
            manifest = deploy(args.site, rebuild=args.build)
            print(f"{args.site.resolve()} に置いた（{len(manifest.files)} ファイル・コミット {manifest.commit}）")
            if args.zip:
                print(f"{make_zip(args.site.resolve(), manifest)} を作った（展開して index.html を開く）")
            return 0
        if args.deploy:
            deploy(args.site)
        server = make_server(args.site.resolve(), args.host, args.port)
    except (DeployError, OSError) as err:
        print(f"netdiagram: {err}", file=sys.stderr)
        return 1
    # URL を出す前に受け口を付ける（URL を見てすぐ止める呼び出し側でも Ctrl-C と同じに止まる）
    signal.signal(signal.SIGTERM, _stop)
    host, port = str(server.server_address[0]), int(server.server_address[1])
    url = f"http://{'127.0.0.1' if host == '0.0.0.0' else host}:{port}/"
    # パイプやログへ流しても最初の行がすぐ届くように flush する
    print(f"{url} で見せている（Ctrl-C で止める）", flush=True)
    if not _is_loopback(str(host)):
        print("注意: 手元の外からも開ける。図に入れたデータを見せてよい相手だけの網で使う", file=sys.stderr)
    if args.open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
