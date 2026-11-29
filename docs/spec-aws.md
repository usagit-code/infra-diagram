---
summary: "利用者が用意した AWS の構成データを、アカウント・リージョン・VPC・AZ・サブネットの入れ子の構成図にして、ブラウザで開閉・選択・検索し、draw.io に書き出せるようにする"
lifecycle: draft
owner: "netdiagram の開発者"
reviewed: 2026-11-15
---

# 仕様: AWS 構成図（awsdiagram）

振る舞いの正本はテスト（`tests/explorer/test_aws.py`。core は `poc/aws/check_aws.mjs` と `poc/aws/check_random.mjs`）で、この文書はその入口。
設計の経緯・図の決まりの理由・計測は [design.md](design.md) の 9 節。読み手は、図を使う運用担当と、後でコードを直す開発者。

## 目的

AWS の構成を、公式のアイコンと AWS の図の描き方（入れ物の入れ子）で 1 枚の図にし、資源どうしの関係とその根拠をブラウザで確かめられるようにする。
図に描くのは入力にある関係とルートテーブルの経路だけで、推定の線と警告は描かない。同じ図を draw.io のファイルに書き出して、資料に使える。

## 範囲

- 含む:
  - アカウント › リージョン › VPC › AZ › サブネットの入れ子と、その中の資源（サービスの表と公式アイコン。`poc/aws/core/01_model.js` の `SERVICE`）
  - 関係の線: 要求・イベント・複製（矢印つきの実線）、接続・関連付け（矢印の無い実線）、SG で許可した通信・ルートテーブルの経路（点線。選んだときと設定で出す）
  - 1 アカウント・1 リージョンの図、複数アカウント・複数リージョンの図、1 アカウントだけの図、VPC の共有（サブネット共有）
  - VPC の開閉、同じ関係の資源の集約と開閉、検索、選んだ資源と線の詳細（根拠・ルートテーブル・つながりの表）
  - draw.io の書き出し（`.drawio` の保存。claude.ai の Artifact の中では `.drawio.svg`）
- 含まない:
  - AWS の API・`describe-*` の出力・Terraform の state・AWS Config からの取り込み。入力は利用者が加工して渡す（[design.md](design.md) の 1 節）。
    画面は HTML に埋め込んだ見本（5 つ）だけを描く
  - 推定の線・警告・コストや性能の評価
  - 1 アカウントの図での、ほかのアカウントの VPC の中身（共有されたサブネットは描く）
  - 元のデータへの書き戻し

## 仕様

### 画面の構成

- 上の帯: 見本の選択、アカウントの選択（入力のアカウントが 2 つ以上のとき）、検索、「draw.io に書き出す（.drawio）」、「XML を見る…」
- 左の欄: 「表示」（VPC の開閉・点線を常に出す種類）と「凡例」（線 3 種と枠）
- 中央: 図（拡大・縮小・移動。資源と線はクリックか、フォーカスして Enter・スペースで選ぶ）
- 右の欄: 何も選んでいなければ概要（アカウント・リージョン・VPC・サブネット・資源・集約・線の数）と使い方。選ぶとその詳細

見本と見え方は URL の `#` で選ぶ。

| `#` | 見本 |
|---|---|
| （なし） | 小規模（1 アカウント・1 リージョン・3 VPC・Transit Gateway・VPN・Direct Connect） |
| `#large` | 大規模（VPC 8・集約の確かめ。主の VPC のほかは閉じて始まる） |
| `#serverless` | サーバーレス（API Gateway の 3 種・Lambda・DynamoDB・Step Functions など） |
| `#multi` | 2 アカウント・2 リージョン（DR・Aurora Global Database・TGW ピアリング・Direct Connect） |
| `#vpcshare` | VPC の共有（持ち主 1・参加アカウント 2） |
| `#<見本>:<アカウント ID>` | その見本の 1 アカウントだけの図（例 `#multi:111122223333`） |

### 入力の形

1 アカウント・1 リージョンの形と、複数の形の 2 つ。どちらも `label`・`collectedAt`・`outside`（利用者）・`onprem`（社内 DC）・`relations` を持つ。

| 形 | アカウントとリージョンの中身 |
|---|---|
| 1 アカウント・1 リージョン | `account`・`region`（id を持つ 1 つの値）と、`global`・`regional`・`hub`・`vpcs` |
| 複数 | `accounts: [{ id, label, global, regions: [{ id, label, regional, hub, vpcs }] }]` |

- VPC は `azs`・`tiers`・`subnets`（`tier`・`az`・`cidr`・`routeTable`）・`routeTables`・`edge`（インターネットゲートウェイなど）・`resources`（`subnet` か、AZ をまたぐ `span: { tier, azs }`）を持つ
- 関係は `{ kind, from, to, label, basis }`。`kind` は `request`・`event`・`replicate`・`attach`・`allow`。経路（`route`）はルートテーブルから作るので書かない
- RAM の共有: 資源やサブネットの `sharedWith`（共有先のアカウント ID の配列）。参加アカウントが共有されたサブネットに置いた資源は `account`（所有するアカウント ID）
- 次の入力は理由を出して止まる: 端の無い関係、知らないサービス、重複した id、続かない AZ の帯、2 つの形を混ぜた入力、`account` を配列にした入力、
  アカウントやリージョンの id の重複、入力に無いアカウントへの共有、共有していないサブネットに置いた資源

### 配置

- 入れ子: アカウント › リージョン › VPC › AZ（行）× 層（列）のサブネット。利用者と社内 DC は左の列、グローバルのサービスはアカウントの左の列
- 流れは左から右へ。VPC の外でサービスどうしがつながる組は、リージョンの上に流れの格子で並べる
- 複数のアカウント・リージョン: 同じアカウントのリージョンは横に並べ、アカウントは縦に並べる。線はアカウントやリージョンをまたいで引く
- 1 アカウントの図: そのアカウントの中身だけを描き、ほかのアカウントのもの（関係でつながる資源と VPC、RAM で共有された資源、そこから接続の資源だけをたどって
  届く Transit Gateway・Direct Connect・VPN・ピアリング）を右の列の「ほかのアカウント」の枠に所有するアカウントごとに入れる。ほかのアカウントの VPC は閉じた箱で、開けない
- VPC の共有: すべての図では VPC を持ち主の場所に描き、サブネットの見出しに「RAM 共有」、参加アカウントの資源に「所有 <ID>」を出す。参加アカウントの図では、
  共有されたサブネットとその VPC を自分の同じリージョンに「<ID> から共有」の印で描き、持ち主の資源には「所有」を出す。ほかの参加アカウントの資源は描かず、つながるものだけ枠に入れる
- 同じ置き場・同じサービス・同じ所有で、関係の組がすっかり同じ資源が 3 つ以上あれば 1 枚のカード（「web-a × 8」）にまとめる。サブネットの 1 列のカードは 4 枚まで（超えたら折り返す）
- VPC が 4 つ以上なら、資源がいちばん多い VPC のほかを閉じて始める

### 選択と詳細欄

- 資源: 種類・場所・AZ・概要・所有（ほかのアカウントのもの）・RAM の共有先・属性、つながりの表（種類ごと）、選んだ資源の許可と経路の点線
- 線: 根拠（`basis`）と両端の資源。端を押すとその資源を選ぶ
- サブネット: CIDR・層・種別・経路。VPC: 開閉のボタンとルートテーブル。Transit Gateway・社内のルーター: ルートテーブルの表
- Esc か図の余白で選択を外す

### 書き出し

- 「draw.io に書き出す（.drawio）」は、いまの図（VPC の開閉と出している線のとおり）を、公式のアイコンを埋め込んだ draw.io の形で保存する
  - 手元で開いた HTML（`file://`・`netdiagram serve`）: `awsdiagram-<見本>[-<アカウント ID>].drawio`
  - claude.ai の Artifact の中: claude.ai が許す拡張子に合わせて `.drawio.svg`（SVG のルートの `content` 属性に図を入れた形）。draw.io で開くと編集できる
  - 保存できないときは XML のダイアログを開く。「XML を見る…」でいつでも XML を見てコピーできる
- 座標と折れ点は画面と同じ。枠はプリセットの色と 32px のアイコン、文字は Arial 12

### 配置の制約（どの見本・どの見え方でも守る）

| ID | 制約 |
|---|---|
| A1 | アイコン・帯は重ならず、親の箱からはみ出さない。枠どうしは入れ子か離れている |
| A2 | 線は水平と垂直だけで、端のほかの図形を通らない |
| A3 | 同じ入力から同じ配置と同じ XML が出る |
| A4 | 両端が描かれる関係はどれも、ちょうど 1 本の線に入る |
| A5 | 線は入力の関係とルートテーブルの経路だけ |

## 制約と前提

- 1 枚の HTML（`poc/aws-explorer.html`）。`poc/aws/` の `page.html`・`core/`（6 ファイル）・`ui.js`・見本・`icons.js` を `poc/explorer-rf/build.py` でまとめる
- ライブラリ（React 18.3.1・ReactDOM 18.3.1・@xyflow/react 12.3.6・htm 3.1.1）と AWS の公式アイコン（Asset Package）を埋め込み、社外と通信しない。
  `tests/explorer/test_offline.py` が外への要求 0 件を確かめる
- 生成物に秘密（パスワード・鍵・SNMP コミュニティ）を出さない。見本の値は架空で、アカウント ID は AWS の文書の例
- 配置の時間（Chromium の中、2026-11-15）: 小規模 19 ms、大規模の既定 39 ms、VPC 全部開く 266 ms、集約も全部開く 440 ms、サーバーレス 5 ms

## 受け入れ条件

まとめて `bash scripts/gate.sh` で確かめる（準備は [usage.md](usage.md) の「開発者の準備」）。

- [ ] 5 つの見本のどの見え方でも A1〜A5 が通り、形の違う入力は止まる — 確かめるテスト: `tests/explorer/test_aws.py::test_check_aws_passes`（中身は `poc/aws/check_aws.mjs`）
- [ ] 乱数で作った 1 アカウントの入力 24 通りと複数アカウント（VPC の共有を含む）8 通りでも A1〜A4 が通る — 確かめるテスト: `test_check_random_inputs_pass`
- [ ] 最初は実線だけで、点線は選んだときに足す — 確かめるテスト: `test_opens_with_all_vpcs_and_default_lines`
- [ ] カードの名前と種類が切れない、線の札がアイコン・文字・ほかの札と重ならない — 確かめるテスト: `test_card_labels_are_not_cut`・`test_edge_labels_avoid_icons_text_and_each_other`
- [ ] 資源と線をキーボードで選べ、日本語の読み上げの名前が付く — 確かめるテスト: `test_keyboard_selects_resources_and_lines`
- [ ] 資源・線・サブネット・ルーターの詳細に根拠と経路が出る — 確かめるテスト: `test_select_alb_shows_its_lines_and_basis`・`test_edge_shows_basis_and_both_ends`・`test_subnet_shows_its_routes`・`test_router_shows_route_tables`
- [ ] VPC を閉じると線が VPC に付け替わる — 確かめるテスト: `test_collapse_vpc_moves_lines_to_the_vpc`
- [ ] 集約が 1 枚にまとまり、個別に開ける — 確かめるテスト: `test_large_sample_starts_aggregated_with_other_vpcs_closed`・`test_large_aggregate_opens_into_members`
- [ ] 複数アカウントの図と 1 アカウントの図（ほかのアカウントの枠） — 確かめるテスト: `test_multi_account_draws_every_account_and_region`・`test_one_account_view_keeps_shared_resources_in_a_frame`
- [ ] VPC の共有の参加アカウントの図 — 確かめるテスト: `test_vpc_sharing_participant_view`
- [ ] 書き出しは `.drawio` を保存し、中身は XML と同じ。Artifact の中は `.drawio.svg` — 確かめるテスト: `test_drawio_export_is_valid_and_uses_official_icons`・`test_drawio_export_in_artifact_uses_downloads_with_editable_svg`
- [ ] 外への要求 0 件で描ける — 確かめるテスト: `tests/explorer/test_offline.py`
- [ ] どの確かめでもページのエラーが 0 件 — 確かめるテスト: 各フィクスチャ（テストの終わりに確かめる）

## 関連

- 上位の文書: [design.md](design.md) の 9 節（図の決まり・確かめたこと・残り）
- 使い方と配り方: [usage.md](usage.md)
- ネットワークの構成図の仕様: [spec.md](spec.md)
