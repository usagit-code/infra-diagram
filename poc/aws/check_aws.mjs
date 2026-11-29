// AWS の見本を node で検査する: 入力の検査が通る・全部開いた配置と VPC を 1 つずつ閉じた配置で重なりとはみ出しが無い・
// 同じ入力から同じ配置と XML が出る・形の違う入力は止まる。違反があれば終了コード 1。
//   node poc/aws/check_aws.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { coreSource } from "./load_core.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
globalThis.window = globalThis;
for (const f of [
  "sample.js",
  "sample_large.js",
  "sample_serverless.js",
  "sample_multi.js",
  "sample_vpcshare.js",
  "icons.js",
])
  vm.runInThisContext(readFileSync(`${here}${f}`, "utf8"), { filename: f });
vm.runInThisContext(coreSource(), { filename: "core" });
const C = globalThis.AwsCore;
const SAMPLE = globalThis.AWS_SAMPLE;
const ICONS = globalThis.AWS_ICONS;

let failed = 0;
const ok = (cond, msg) => {
  if (!cond) {
    failed++;
    console.log(`NG ${msg}`);
  }
};

const ir = C.buildIR(SAMPLE);
const vpcs = [...ir.entities.values()].filter((e) => e.kind === "vpc").map((e) => e.id);
const cases = [
  ["全部開く", new Set()],
  ...vpcs.map((v) => [`${v} を閉じる`, new Set([v])]),
  ["全部閉じる", new Set(vpcs)],
];
// 常に出す線（流れと接続）どうしの交差の上限。見本で測った値で、増えたら配置か経路づけが悪くなった（DS-CHART-018）。
// 閉じた VPC を線が避ける図形にしてから、小さい見本は 5 通りとも 0
const MAX_SOLID_CROSS = {
  全部開く: 0,
  "vpc-0prod を閉じる": 0,
  "vpc-0shared を閉じる": 0,
  "vpc-0ana を閉じる": 0,
  全部閉じる: 0,
};
for (const [name, collapsed] of cases) {
  const lay = C.layout(ir, { collapsed });
  const { bad, cross, over } = C.checkLayout(ir, lay);
  for (const b of bad) ok(false, `${name}: ${b}`);
  const solid = C.checkLayout(ir, { ...lay, edges: lay.edges.filter((e) => e.look !== "overlay") });
  ok(
    solid.cross <= MAX_SOLID_CROSS[name],
    `${name}: 常に出す線の交差 ${solid.cross} が上限 ${MAX_SOLID_CROSS[name]} を超えた`,
  );
  const again = C.layout(C.buildIR(SAMPLE), { collapsed });
  ok(JSON.stringify(again) === JSON.stringify(lay), `${name}: 同じ入力から同じ配置が出ない`);
  ok(C.toDrawio(ir, lay, ICONS) === C.toDrawio(ir, again, ICONS), `${name}: 同じ入力から同じ XML が出ない`);
  for (const k of Object.keys(C.SERVICE)) if (!ICONS[C.SERVICE[k].icon]) ok(false, `アイコンが無い: ${k}`);
  console.log(
    `${name}: ノード ${lay.nodes.length}・線 ${lay.edges.length}・交差 ${cross}（常に出す線 ${solid.cross}）・重なり ${over}・大きさ ${lay.w}×${lay.h}`,
  );
}
// draw.io の線の札は画面と同じ位置: 書き出した x（-1〜1）を線の上の点に戻すと labelAt になる
const pointAt = (pts, f) => {
  const ss = pts.slice(1).map((q, i) => [pts[i], q]),
    len = (s) => Math.abs(s[1][0] - s[0][0]) + Math.abs(s[1][1] - s[0][1]);
  let rest = f * ss.reduce((a, s) => a + len(s), 0);
  for (const s of ss) {
    if (rest <= len(s)) {
      const k = len(s) ? rest / len(s) : 0;
      return [s[0][0] + k * (s[1][0] - s[0][0]), s[0][1] + k * (s[1][1] - s[0][1])];
    }
    rest -= len(s);
  }
  return pts[pts.length - 1];
};
{
  const lay = C.layout(ir, {}),
    xml = C.toDrawio(ir, lay, ICONS);
  let labelled = 0;
  for (const m of xml.matchAll(
    /<mxCell id="([^"]+)" value="([^"]*)" style="[^"]*" edge="1"[^>]*><mxGeometry( x="([^"]+)")? relative/g,
  )) {
    if (!m[2]) continue;
    labelled++;
    const e = lay.edges.find((x) => x.id === m[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"'));
    const p = m[4] === undefined ? null : pointAt(e.points, (Number(m[4]) + 1) / 2);
    ok(
      p && Math.abs(p[0] - e.labelAt[0]) + Math.abs(p[1] - e.labelAt[1]) < 1,
      `${m[1]}: draw.io の札の位置が画面と違う`,
    );
  }
  ok(labelled > 0, "draw.io に札のある線が無い");
}
// AZ をまたぐ複製の線は、同じ縦の列にそろえた資源を結ぶので折れずにまっすぐ下りる
for (const e of C.layout(ir, {}).edges.filter((x) => x.kind === "replicate"))
  ok(e.points.length === 2, `${e.id}: 複製の線が ${e.points.length - 2} 回折れる`);
// 関係は、開いた図ではちょうど 1 本の線に入る
const open = C.layout(ir, {});
const counted = open.edges.flatMap((e) => e.rels);
ok(
  counted.length === ir.relations.length && new Set(counted).size === ir.relations.length,
  `関係 ${ir.relations.length} 件のうち線に入ったのは ${new Set(counted).size} 件`,
);

// 大規模の見本: 集約して描く。既定（主の VPC のほかを閉じる）と VPC を全部開いた図で、重なり・はみ出し・図形を通る線が無く、同じ入力から同じ配置が出る。
// 集約は入力の関係だけで決まり、関係はどれも集約した図の線にちょうど 1 回入る（集約どうしの中の関係は無い）
{
  const big = C.buildIR(globalThis.AWS_SAMPLE_LARGE);
  const view = C.aggregate(big, {});
  ok(view.groups.length > 0, "大規模の見本で集約が 1 つもできない");
  ok(
    C.aggregate(C.buildIR(SAMPLE), {}).groups.length === 0,
    "小さい見本で集約ができた（同じ関係の資源が 3 つ以上並ばないので 0 のはず）",
  );
  for (const g of view.groups) {
    const ms = g.members.map((id) => big.entities.get(id));
    ok(new Set(ms.map((m) => `${m.parent}|${m.service}`)).size === 1, `${g.id}: 置き場かサービスの違う資源をまとめた`);
  }
  // 大規模の常に出す線の交差の上限（測った値。端を共有しない線どうしだけを数える）
  const MAX_BIG = { "大規模・既定": 1, "大規模・VPC 全部開く": 13 };
  for (const [name, col] of [
    ["大規模・既定", C.defaultCollapsed(big)],
    ["大規模・VPC 全部開く", new Set()],
  ]) {
    const lay = C.layout(view, { collapsed: col });
    const { bad, cross, over } = C.checkLayout(view, lay);
    for (const b of bad) ok(false, `${name}: ${b}`);
    const solid = C.checkLayout(view, { ...lay, edges: lay.edges.filter((e) => e.look !== "overlay") });
    ok(solid.cross <= MAX_BIG[name], `${name}: 常に出す線の交差 ${solid.cross} が上限 ${MAX_BIG[name]} を超えた`);
    ok(
      JSON.stringify(C.layout(C.aggregate(C.buildIR(globalThis.AWS_SAMPLE_LARGE), {}), { collapsed: col }).nodes) ===
        JSON.stringify(lay.nodes),
      `${name}: 同じ入力から同じ配置が出ない`,
    );
    if (!col.size) {
      const rels = lay.edges.flatMap((e) => e.rels);
      ok(
        rels.length === big.relations.length && new Set(rels).size === big.relations.length,
        `${name}: 関係 ${big.relations.length} 件のうち線に入ったのは ${new Set(rels).size} 件`,
      );
    }
    console.log(
      `${name}: 集約 ${view.groups.length} 組・ノード ${lay.nodes.length}・線 ${lay.edges.length}・交差 ${cross}（常に出す線 ${solid.cross}）・重なり ${over}・大きさ ${lay.w}×${lay.h}`,
    );
  }
  ok(C.defaultCollapsed(C.buildIR(SAMPLE)).size === 0, "VPC が 3 つの見本で最初から VPC を閉じた");
  // ピアリングは、下の段の相手の VPC の上（相手の VPC の左端から右端の間）に置く
  const lay0 = C.layout(view, { collapsed: C.defaultCollapsed(big) }),
    at = new Map(lay0.nodes.map((n) => [n.id, n]));
  for (const e of [...view.entities.values()].filter((x) => x.service === "peering")) {
    const ends = view.relations
      .filter((r) => r.from === e.id || r.to === e.id)
      .map((r) => (r.from === e.id ? r.to : r.from))
      .map((id) => at.get(id))
      .filter((n) => n && n.y > at.get(e.id).y);
    const cx = at.get(e.id).x + at.get(e.id).w / 2;
    ok(
      ends.length > 0 && cx >= Math.min(...ends.map((n) => n.x)) && cx <= Math.max(...ends.map((n) => n.x + n.w)),
      `${e.id}: 下の段の相手の VPC の上に無い`,
    );
  }
}

// サーバーレスの見本: VPC の外でつながるサービスは流れの格子に置く。重なり・はみ出し・図形を通る線が無く、同じ入力から同じ配置が出る。
// 主の流れ（API Gateway → Lambda → DynamoDB → …）は 1 行に左から右へ並び、接続だけの相手（オーソライザー）は親の真下に入る
{
  const sl = C.buildIR(globalThis.AWS_SAMPLE_SERVERLESS),
    lay = C.layout(sl, {});
  const { bad, cross, over } = C.checkLayout(sl, lay);
  for (const b of bad) ok(false, `サーバーレス: ${b}`);
  const solid = C.checkLayout(sl, { ...lay, edges: lay.edges.filter((e) => e.look !== "overlay") });
  // 常に出す線の交差の上限（測った値）
  ok(solid.cross <= 4, `サーバーレス: 常に出す線の交差 ${solid.cross} が上限 4 を超えた`);
  ok(
    JSON.stringify(C.layout(C.buildIR(globalThis.AWS_SAMPLE_SERVERLESS), {})) === JSON.stringify(lay),
    "サーバーレス: 同じ入力から同じ配置が出ない",
  );
  const rels = lay.edges.flatMap((e) => e.rels);
  ok(
    rels.length === sl.relations.length && new Set(rels).size === sl.relations.length,
    `サーバーレス: 関係 ${sl.relations.length} 件のうち線に入ったのは ${new Set(rels).size} 件`,
  );
  const at = new Map(lay.nodes.map((n) => [n.id, n]));
  const chain = ["api-orders", "fn-orders", "ddb-orders", "fn-stream", "eb-bus", "sns-notify", "fn-mailer"].map((id) =>
    at.get(id),
  );
  ok(
    chain.every((n) => n.y === chain[0].y) && chain.every((n, i) => i === 0 || n.x > chain[i - 1].x),
    "サーバーレス: 主の流れが 1 行に左から右へ並ばない",
  );
  for (const [id, parent] of [
    ["cog-users", "api-orders"],
    ["fn-authz", "api-webhook"],
  ])
    ok(
      at.get(id).x === at.get(parent).x && at.get(id).y > at.get(parent).y,
      `サーバーレス: ${id} が ${parent} の真下に無い`,
    );
  console.log(
    `サーバーレス: ノード ${lay.nodes.length}・線 ${lay.edges.length}・交差 ${cross}（常に出す線 ${solid.cross}）・重なり ${over}・大きさ ${lay.w}×${lay.h}`,
  );
}

// 形の違う入力は理由つきで止まる
const broken = [
  ["端の無い関係", (s) => s.relations.push({ kind: "request", from: "users", to: "nowhere" })],
  ["知らないサービス", (s) => s.regional.push({ id: "x", service: "quantum" })],
  ["重複した id", (s) => s.regional.push({ id: "s3-logs", service: "s3" })],
  [
    "続かない AZ の帯",
    (s) => {
      s.vpcs[0].resources[0].span = { tier: "public", azs: ["ap-northeast-1a", "ap-northeast-1d"] };
    },
  ],
  [
    "アカウントが 2 つ",
    (s) => {
      s.account = [s.account, { id: "444455556666" }];
    },
  ],
  [
    "リージョンが 2 つ",
    (s) => {
      s.region = [s.region, { id: "us-west-2" }];
    },
  ],
  [
    "アカウントの id が無い",
    (s) => {
      delete s.account.id;
    },
  ],
];
for (const [name, mutate] of broken) {
  const s = structuredClone(SAMPLE);
  mutate(s);
  let err = null;
  try {
    C.buildIR(s);
  } catch (e) {
    err = e;
  }
  ok(err instanceof C.InputError, `${name}: 入力の誤りで止まらない`);
}

// 大規模の見本で集約を全部開いた図: 1 列に積むカードは 4 枚まで（超えたら列を折り返す）で、決まりの違反が無い
{
  const big = C.buildIR(globalThis.AWS_SAMPLE_LARGE);
  const lay = C.layout(big, { collapsed: new Set() });
  for (const b of C.checkLayout(big, lay).bad) ok(false, `大規模・集約も全部開く: ${b}`);
  const cards = lay.nodes.filter((n) => n.type === "card");
  for (const box of lay.nodes.filter((n) => n.type === "box" && n.kind.startsWith("subnet"))) {
    const cols = new Map();
    for (const n of cards)
      if (n.x >= box.x && n.x < box.x + box.w && n.y >= box.y && n.y < box.y + box.h)
        cols.set(n.x, (cols.get(n.x) || 0) + 1);
    ok(
      Math.max(0, ...cols.values()) <= 4,
      `大規模・集約も全部開く: ${box.id} の 1 列に ${Math.max(...cols.values())} 枚積まれた`,
    );
  }
  console.log(`大規模・集約も全部開く: ノード ${lay.nodes.length}・大きさ ${lay.w}×${lay.h}`);
}

// draw.io のカードの種類の行は、空白の後か全角の括弧の前でだけ分ける（語の途中で切らない。DS-TYPE-014）
for (const s of [SAMPLE, globalThis.AWS_SAMPLE_LARGE, globalThis.AWS_SAMPLE_SERVERLESS]) {
  for (const e of C.buildIR(s).entities.values()) {
    if (e.kind !== "resource") continue;
    const sub = e.sub || C.SERVICE[e.service].ja;
    let pos = 0;
    for (const line of C.wrapKeepAll(sub, C.DIM.nodeW - 4, 11)) {
      const at = sub.indexOf(line, pos);
      ok(
        at >= 0 && (at === 0 || sub[at - 1] === " " || sub[at] === "（"),
        `${e.id}: 種類の行「${line}」が語の途中で切れる`,
      );
      pos = at + line.length;
    }
    // 見本の種類の行は 2 行に収まる（画面も draw.io も 2 行で切るので、見本では何も隠れない）
    ok(C.wrapKeepAll(sub, C.DIM.nodeW - 4, 11).length <= 2, `${e.id}: 種類の行「${sub}」が 3 行になる`);
  }
}

// 2 アカウント・2 リージョンの見本: すべてのアカウントの図と、1 アカウントずつの図（ほかのアカウントの資源は枠に入れて描く）
{
  const MULTI = globalThis.AWS_SAMPLE_MULTI;
  const whole = C.buildIR(MULTI);
  const kinds = (ir, k) => [...ir.entities.values()].filter((e) => e.kind === k).map((e) => e.id);
  ok(
    kinds(whole, "account").length === 2 && kinds(whole, "region").length === 4,
    "複数: アカウント 2・リージョン 4 にならない",
  );
  ok(whole.entities.has("region:111122223333:us-west-2"), "複数: リージョンの id にアカウントが入らない");
  const views = [
    ["すべて", whole, null],
    ["webco-prod だけ", C.focusAccount(whole, "acct:111122223333"), "acct:111122223333"],
    ["webco-network だけ", C.focusAccount(whole, "acct:444455556666"), "acct:444455556666"],
  ];
  // 1 アカウントの図に入るもの: 自分の実体と、ほかのアカウントの資源（関係・RAM の共有・接続の資源をたどって届くもの）
  const SHARED = {
    "webco-prod だけ": ["tgw-0site1", "tgw-0pdx", "dxgw-0site1"],
    "webco-network だけ": ["vpc-0prod", "vpc-0dr"],
  };
  for (const [name, base, focus] of views) {
    if (focus) {
      const sh = [...base.entities.values()]
        .filter((e) => e.zone === "shared")
        .map((e) => e.id)
        .sort();
      ok(
        JSON.stringify(sh) === JSON.stringify([...SHARED[name]].sort()),
        `${name}: ほかのアカウントの資源が ${sh.join("・")}`,
      );
      ok(
        [...base.entities.values()].every((e) => e.inAccount === focus || e.inAccount === null),
        `${name}: ほかのアカウントの実体が枠の外に残った`,
      );
      ok(!base.entities.has("vpc-0insp") || focus === "acct:444455556666", `${name}: 関係の無い検査の VPC が入った`);
    }
    const v = C.aggregate(base, {});
    const vpcIds = [...v.entities.values()].filter((e) => e.kind === "vpc" && e.zone !== "shared").map((e) => e.id);
    for (const [cn, col] of [
      ["全部開く", new Set()],
      ["全部閉じる", new Set(vpcIds)],
    ]) {
      const lay = C.layout(v, { collapsed: col });
      for (const b of C.checkLayout(v, lay).bad) ok(false, `複数・${name}・${cn}: ${b}`);
      const again = C.layout(C.aggregate(focus ? C.focusAccount(C.buildIR(MULTI), focus) : C.buildIR(MULTI), {}), {
        collapsed: col,
      });
      ok(JSON.stringify(again) === JSON.stringify(lay), `複数・${name}・${cn}: 同じ入力から同じ配置が出ない`);
      // 関係はどれも線にちょうど 1 回（両端が描かれる関係だけ）
      const rels = lay.edges.flatMap((e) => e.rels);
      ok(new Set(rels).size === rels.length, `複数・${name}・${cn}: 同じ関係が 2 本の線に入った`);
      if (cn === "全部開く") ok(rels.length === v.relations.length, `複数・${name}: 線にならない関係がある`);
      // 枠は入れ子: リージョンはアカウントの中、ほかのアカウントの枠はどのアカウントの枠とも重ならない
      const pos = new Map(lay.nodes.map((n) => [n.id, n]));
      const inside = (a, b) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
      for (const r of kinds(v, "region"))
        ok(inside(pos.get(r), pos.get(v.entities.get(r).parent)), `複数・${name}: ${r} がアカウントの外`);
      ok(C.toDrawio(v, lay, ICONS).startsWith("<mxfile"), `複数・${name}・${cn}: XML が書けない`);
      console.log(`複数・${name}・${cn}: ノード ${lay.nodes.length}・線 ${lay.edges.length}・大きさ ${lay.w}×${lay.h}`);
    }
  }
  const brokenMulti = [
    ["2 つの形を混ぜる", (s) => (s.vpcs = [])],
    ["アカウントが 2 回", (s) => s.accounts.push(structuredClone(s.accounts[0]))],
    ["空の accounts", (s) => (s.accounts = [])],
    ["同じアカウントにリージョンが 2 回", (s) => s.accounts[0].regions.push({ id: "us-west-2" })],
    ["知らないアカウントへの共有", (s) => (s.accounts[1].regions[0].hub[0].sharedWith = ["999999999999"])],
    ["自分への共有", (s) => (s.accounts[1].regions[0].hub[0].sharedWith = ["444455556666"])],
  ];
  for (const [name, mutate] of brokenMulti) {
    const s = structuredClone(MULTI);
    mutate(s);
    let err = null;
    try {
      C.buildIR(s);
    } catch (e) {
      err = e;
    }
    ok(err instanceof C.InputError, `複数・${name}: 入力の誤りで止まらない`);
  }
  let err = null;
  try {
    C.focusAccount(whole, "acct:000000000000");
  } catch (e) {
    err = e;
  }
  ok(err instanceof C.InputError, "複数: 無いアカウントを選んでも止まらない");
}

// VPC の共有の見本: 持ち主・参加アカウントそれぞれの図で、描くもの・所有の印・決まりを確かめる
{
  const SHARE = globalThis.AWS_SAMPLE_VPCSHARE;
  const whole = C.buildIR(SHARE);
  ok(whole.entities.get("ec2-batch").sub.startsWith("所有 777788889999"), "共有: 参加アカウントの資源に所有の印が無い");
  ok(!whole.entities.get("nat-share-a").owner, "共有: 持ち主の資源に所有の印が付いた");
  const views = {
    すべて: [whole, null],
    持ち主: [C.focusAccount(whole, "acct:444455556666"), null],
    本番: [C.focusAccount(whole, "acct:111122223333"), null],
    バッチ: [C.focusAccount(whole, "acct:777788889999"), null],
  };
  const ids = (ir) => new Set(ir.entities.keys());
  const b = ids(views.バッチ[0]);
  ok(
    ["vpc-0share", "subnet-share-app-a", "subnet-share-app-c", "ec2-batch", "sqs-batch"].every((x) => b.has(x)),
    "共有・バッチ: 共有された VPC・サブネット・自分の資源が無い",
  );
  ok(
    !b.has("subnet-share-public-a") && !b.has("ec2-prod-a"),
    "共有・バッチ: 共有されていないサブネットか、ほかの参加アカウントの資源が入った",
  );
  ok(views.バッチ[0].entities.get("rds-prod")?.zone === "shared", "共有・バッチ: つながる本番の RDS が枠に入らない");
  ok(
    views.バッチ[0].entities.get("nat-share-a")?.zone === "shared",
    "共有・バッチ: 経路の先の NAT ゲートウェイが枠に入らない",
  );
  ok(
    views.バッチ[0].entities.get("vpc-0share").parent === "region:777788889999:ap-northeast-1",
    "共有・バッチ: VPC が自分のリージョンに無い",
  );
  const p = views.本番[0];
  ok(
    p.entities.get("nat-share-a").sub.startsWith("所有 444455556666") && !p.entities.get("ec2-prod-a").owner,
    "共有・本番: 所有の印が違う",
  );
  ok(p.entities.get("ec2-batch")?.zone === "shared", "共有・本番: つながるバッチの EC2 が枠に入らない");
  for (const [name, [base]] of Object.entries(views)) {
    const v = C.aggregate(base, {});
    for (const [cn, col] of [
      ["全部開く", new Set()],
      [
        "全部閉じる",
        new Set([...v.entities.values()].filter((e) => e.kind === "vpc" && e.zone !== "shared").map((e) => e.id)),
      ],
    ]) {
      const lay = C.layout(v, { collapsed: col });
      for (const x of C.checkLayout(v, lay).bad) ok(false, `共有・${name}・${cn}: ${x}`);
      const rels = lay.edges.flatMap((e) => e.rels);
      if (cn === "全部開く") ok(new Set(rels).size === v.relations.length, `共有・${name}: 線にならない関係がある`);
      console.log(`共有・${name}・${cn}: ノード ${lay.nodes.length}・線 ${lay.edges.length}・大きさ ${lay.w}×${lay.h}`);
    }
  }
  const brokenShare = [
    [
      "共有していないサブネットの資源",
      (s) => (s.accounts[0].regions[0].vpcs[0].resources[5].subnet = "subnet-share-data-a"),
    ],
    ["帯の一部が共有されていない", (s) => (s.accounts[0].regions[0].vpcs[0].subnets[0].sharedWith = [])],
    ["VPC の外の資源に account", (s) => (s.accounts[1].regions[0].regional[0].account = "444455556666")],
    ["知らない所有アカウント", (s) => (s.accounts[0].regions[0].vpcs[0].resources[2].account = "999999999999")],
  ];
  for (const [name, mutate] of brokenShare) {
    const s = structuredClone(SHARE);
    mutate(s);
    let err = null;
    try {
      C.buildIR(s);
    } catch (e) {
      err = e;
    }
    ok(err instanceof C.InputError, `共有・${name}: 入力の誤りで止まらない`);
  }
}

console.log(failed ? `違反 ${failed} 件` : "違反なし");
process.exit(failed ? 1 : 0);
