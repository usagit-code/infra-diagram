"""ブラウザの図の部品を 1 枚の HTML にまとめる。

python3 poc/explorer-rf/build.py          # 書く
python3 poc/explorer-rf/build.py --check  # 書かずに、コミットした HTML が部品から作り直したものと同じかだけを見る（違えば終了コード 1）

- ネットワーク: poc/explorer-rf/ → poc/explorer-rf.html
- AWS: poc/aws/ → poc/aws-explorer.html

ライブラリは poc/node_modules（package-lock.json で版を固定。先に `npm ci --ignore-scripts`）から埋め込み、図は社外と通信しない。
"""

from __future__ import annotations

import argparse
import sys
from dataclasses import dataclass
from pathlib import Path

POC = Path(__file__).resolve().parents[1]
RF_CSS = POC / "explorer-rf" / "vendor" / "xyflow-react-12.3.6.css"
NODE_MODULES = POC / "node_modules"
#: 両方の図で埋め込むライブラリ: 印 → node_modules の中のパス
VENDOR = {
    "/*__VENDOR_REACT__*/": "react/umd/react.production.min.js",
    "/*__VENDOR_REACT_DOM__*/": "react-dom/umd/react-dom.production.min.js",
    "/*__VENDOR_XYFLOW__*/": "@xyflow/react/dist/umd/index.js",
    "/*__VENDOR_HTM__*/": "htm/dist/htm.umd.js",
}
#: ネットワークの図だけが使う ELK（配置のエンジン）
VENDOR_ELK = {
    "/*__VENDOR_ELK_API__*/": "elkjs/lib/elk-api.js",
    "/*__VENDOR_ELK_WORKER__*/": "elkjs/lib/elk-worker.min.js",
}


@dataclass(frozen=True, kw_only=True)
class Page:
    """1 枚の HTML: 型紙（page.html）の印を、部品のファイルの中身で置き換える。"""

    src: Path
    out: Path
    #: 印 → src の中のファイル名か、"/" で終わるディレクトリ（中の .js を名前の順につないで 1 つの関数に包む）
    scripts: dict[str, str]
    vendor: dict[str, str]  # 印 → node_modules の中のパス


PAGES = (
    Page(
        src=POC / "explorer-rf",
        out=POC / "explorer-rf.html",
        scripts={"/*__CORE__*/": "core.js", "/*__UI__*/": "ui.js"},
        vendor=VENDOR | VENDOR_ELK,
    ),
    Page(
        src=POC / "aws",
        out=POC / "aws-explorer.html",
        scripts={
            "/*__SAMPLE__*/": "sample.js",
            "/*__SAMPLE_LARGE__*/": "sample_large.js",
            "/*__SAMPLE_SERVERLESS__*/": "sample_serverless.js",
            "/*__SAMPLE_MULTI__*/": "sample_multi.js",
            "/*__SAMPLE_VPCSHARE__*/": "sample_vpcshare.js",
            "/*__ICONS__*/": "icons.js",
            "/*__CORE__*/": "core/",
            "/*__UI__*/": "ui.js",
        },
        vendor=VENDOR,
    ),
)


def _script_body(path: Path) -> str:
    """<script> に埋め込む中身を読む。HTML の解析を乱す並び（</script と <!--）があれば止める。"""
    if not path.is_file():
        raise SystemExit(f"{path} が無い（poc で npm ci --ignore-scripts を打つ）")
    body = path.read_text(encoding="utf-8")
    lowered = body.lower()
    if "</script" in lowered or "<!--" in lowered:
        raise SystemExit(f"{path} の中身に </script か <!-- がある")
    return body


def _wrap_parts(directory: Path) -> str:
    """directory の .js を名前の順につなぎ、1 つの関数に包む（aws/load_core.mjs の coreSource と同じ形）。"""
    files = sorted(p for p in directory.iterdir() if p.suffix == ".js")
    if not files:
        raise SystemExit(f"{directory} に .js が無い")
    parts = "\n".join(_script_body(p) for p in files)
    return f'(function () {{\n"use strict";\n{parts}\n}})();\n'


def render(page: Page) -> str:
    """page を組み立てた HTML を返す。印がちょうど 1 つでない、外の URL から読む、なら止める。"""
    text = (page.src / "page.html").read_text(encoding="utf-8")
    parts = {"/*__RF_CSS__*/": RF_CSS.read_text(encoding="utf-8")}
    for mark, name in page.scripts.items():
        parts[mark] = _wrap_parts(page.src / name) if name.endswith("/") else _script_body(page.src / name)
    for mark, rel in page.vendor.items():
        parts[mark] = _script_body(NODE_MODULES / rel)
    for mark, body in parts.items():
        if text.count(mark) != 1:
            raise SystemExit(f"{page.src.name}/page.html に {mark} がちょうど 1 つ無い")
        text = text.replace(mark, body)
    for needle in ('src="http', 'href="http', "@import url(http"):
        if needle in (page.src / "page.html").read_text(encoding="utf-8"):
            raise SystemExit(f"{page.src.name}/page.html が外の URL から読む（{needle}）")
    return text


def build(page: Page) -> int:
    """page を組み立てて書き、書いたバイト数を返す。"""
    text = render(page)
    page.out.write_text(text, encoding="utf-8", newline="\n")
    return len(text.encode("utf-8"))


def stale(page: Page) -> bool:
    """書いてある HTML が、部品から作り直したものと違う（無いときも違う）なら True。"""
    if not page.out.is_file():
        return True
    return page.out.read_text(encoding="utf-8") != render(page)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="ブラウザの図の部品を 1 枚の HTML にまとめる")
    parser.add_argument("--check", action="store_true", help="書かずに、HTML が部品と合っているかだけを見る")
    args = parser.parse_args(argv)
    if args.check:
        old = [page.out for page in PAGES if stale(page)]
        for out in old:
            print(f"{out} が部品と合わない（python3 poc/explorer-rf/build.py で作り直す）", file=sys.stderr)
        return 1 if old else 0
    for page in PAGES:
        print(f"{page.out} {build(page)} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
