# netdiagram

ネットワークと AWS の構成図を、ブラウザで開閉・選択・検索して調べ、draw.io の XML に書き出す PoC。
入力は利用者が用意したデータで、図には入力にある関係だけを描く（推定の線は描かない）。

## 何があるか

| 図 | 開くファイル | 部品 | 仕様と設計 |
|---|---|---|---|
| ネットワーク（物理と論理） | `poc/explorer-rf.html` | `poc/explorer-rf/` | [docs/spec.md](docs/spec.md)・[docs/design.md](docs/design.md) の 8 節 |
| AWS（awsdiagram） | `poc/aws-explorer.html` | `poc/aws/` | [docs/spec-aws.md](docs/spec-aws.md)・[docs/design.md](docs/design.md) の 9 節 |

AWS の図は見本を URL の `#` で選ぶ（`#large`・`#serverless`・`#multi`・`#vpcshare`）。「draw.io に書き出す」は `.drawio` のファイルを保存する
（claude.ai の Artifact の中では draw.io で編集できる `.drawio.svg`）。複数アカウントの入力では、上の「アカウント」で 1 アカウントの図
（`#multi:111122223333`。ほかのアカウントの共有資源は枠に入れて描く）に切り替えられる。

HTML はどちらも 1 枚で、ライブラリと AWS の公式アイコンを埋め込んである。`file://` で開けて、社外と通信しない。

## 一式を置いて配る・手元のサーバーで見せる

```bash
uv run netdiagram deploy --zip      # dist/site に図・文書・入口のページを置き、dist/netdiagram-site-<版>.zip を作る
uv run netdiagram serve --open      # dist/site を http://127.0.0.1:8765/ で見せる（Ctrl-C で止める）
```

zip を受け取った人は、展開して `netdiagram-site/index.html` を開くだけでよい。使い方は [docs/usage.md](docs/usage.md)、
AWS の構成図の仕様は [docs/spec-aws.md](docs/spec-aws.md)。

## 準備

```bash
uv sync --group dev
uv run playwright install chromium
cd poc && npm ci --ignore-scripts
cd .. && git config core.hooksPath scripts/hooks   # 任意: コミットのたびに gate.sh --fast を打つ
```

## 部品を直したら

1. HTML を作り直す: `uv run python poc/explorer-rf/build.py`
2. 検査をまとめて打つ: `bash scripts/gate.sh`（ブラウザの確かめを含めて 2 分あまり。外すなら `--fast`）
3. JS の整形が崩れていたら: `cd poc && npm run format`

`scripts/gate.sh` は ruff・mypy・pytest を打つ。pytest の中で、配置の検査（`check_core.mjs`・`check_aws.mjs`）、
core.js の型の検査（tsc）、コミットした HTML が部品と同じか（`build.py --check`）も走る。HTML を作り直し忘れると、最後の検査が落ちる。

コードと文書の括弧の中の規則 ID（`DS-`・`JS-` など）は、作者が手元で使っている書き方の規則集の番号です。読むのに要りません。

## 見本のデータ

見本の構成（webco）は架空です。IP アドレスは文書用と私用の範囲（RFC 5737・RFC 1918）、AS 番号は文書用と私用の範囲（RFC 5398 ほか）、
AWS のアカウント ID は AWS の文書の例（111122223333 など）、ドメインは example.com・example.net です。
`samples/webco/` の設定に入っている `S3cr3t-DO-NOT-LEAK` は、秘密が図や書き出しに漏れないことを確かめるための目印で、本物の秘密ではありません。

## ライセンス

コードと文書は MIT License（`LICENSE`）。

AWS の図に埋め込んだアイコンは [AWS Architecture Icons](https://aws.amazon.com/architecture/icons/) で、著作権は Amazon Web Services にあります。
このリポジトリの MIT License の対象ではありません。利用の条件は AWS のページに従ってください。
React・React Flow・elkjs・htm など、HTML に埋め込んだライブラリはそれぞれのライセンスに従います（版は `poc/package.json`）。
