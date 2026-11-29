// core.js を node で動かし、全ビューの配置の品質とハード制約を出す。
//   cd poc && npm install && node explorer-rf/check_core.mjs
// 終了コード: ハード制約が 1 つでも落ちたら 1。
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ELK = require("elkjs/lib/elk.bundled.js");
const here = fileURLToPath(new URL(".", import.meta.url));
vm.runInThisContext(readFileSync(`${here}core.js`, "utf8"), { filename: "core.js" });
const C = globalThis.NetCore;
const elk = new ELK();

async function lay(ir, view, opt, pins, hint, anchor) {
  const vg = C.project(ir, view, opt);
  const res = vg.manual ? null : C.alignTo(await elk.layout(C.toElk(vg, anchor)), anchor);
  const l = C.finish(vg, res, pins);
  return { vg, l, q: C.quality(l, vg, ir, pins) };
}

const cur = C.adapt(C.rawCurrent()),
  prev = C.adapt(C.rawPrevious());
console.log(`IR: 実体 ${cur.entities.size} / 関係 ${cur.relations.size} / 警告 ${cur.warnings.length}`);
for (const w of cur.warnings) console.log(`  ${w.code} ${w.msg}`);
const cases = [
  ["physical", { level: "device" }],
  ["physical", { level: "overview" }],
  ["physical", { level: "layer" }],
  ["physical", { level: "port" }],
  ["physical", { level: "device", expanded: new Set(["grp:web", "site1-core-01"]) }],
  ["logical", {}],
  ["logical", { vlan: 200 }],
  ["l2", {}],
  ["l3", {}],
  ["security", {}],
  ["service", {}],
  ["service", { expanded: new Set(["pool:web_pool"]) }],
  ["ha", {}],
];
let fail = 0;
const runs = [];
for (const [view, opt] of cases) {
  const t0 = performance.now();
  const { vg, l, q } = await lay(cur, view, opt);
  const ms = Math.round(performance.now() - t0);
  runs.push({ view, opt, l });
  const bad = q.checks.filter((c) => !c.ok);
  fail += bad.length;
  console.log(
    `${view.padEnd(8)} ${JSON.stringify(Object.fromEntries(Object.entries(opt).map(([k, v]) => [k, v instanceof Set ? [...v] : v])))}` +
      ` 節点 ${vg.nodes.length} 線 ${vg.edges.length} | 交差 ${q.crossings} 線×節点 ${q.nodeEdge} ラベル重なり ${q.labelOverlap} 節点重なり ${q.nodeOverlap} 折れ ${q.bends} 長さ ${q.length} | ${ms} ms`,
  );
  for (const c of q.checks)
    console.log(
      `   ${c.ok ? "ok " : "NG "} ${c.id} ${c.name}${c.detail ? `（${c.detail}）` : ""}${c.ok ? "" : ` → ${c.bad.slice(0, 5).join(" / ")}`}`,
    );
  if (q.nodeEdgeList.length) console.log(`   線×節点: ${q.nodeEdgeList.slice(0, 6).join(" / ")}`);
  if (q.labelList.length) console.log(`   ラベル重なり: ${q.labelList.slice(0, 6).join(" / ")}`);
}
// 決定論: 同じ入力から同じ座標
const again = await lay(cur, "physical", { level: "device" });
const same = JSON.stringify(again.l) === JSON.stringify(runs[0].l);
console.log(`決定論（同じ入力で 2 回）: ${same ? "同じ" : "違う"}`);
if (!same) fail++;
// 固定: 1 台を動かして固定し、再配置で動かない
const pin = { "site1-lb-01": { x: 1400, y: 700 } };
const pinned = await lay(cur, "physical", { level: "device" }, pin);
const c6 = pinned.q.checks.find((c) => c.id === "C6");
console.log(`固定: ${c6.ok ? "ok" : "NG"}（site1-lb-01 を 1400,700 に）`);
if (!c6.ok) fail++;
// 差分: 前回 → 現在の和で、変わっていない機器の動き
const d = C.diffIR(prev, cur);
const base = await lay(prev, "physical", { level: "device" });
const un = await lay(d.union, "physical", { level: "device" });
const mv = C.movement(base.l, un.l, d.status);
const un2 = await lay(d.union, "physical", { level: "device" }, {}, null, base.l);
const mv2 = C.movement(base.l, un2.l, d.status);
const ex = await lay(cur, "physical", { level: "device", expanded: new Set(["site1-core-01"]) }, {}, null, runs[0].l);
const mv3 = C.movement(runs[0].l, ex.l, null);
const gx = await lay(d.union, "physical", { level: "device", expanded: new Set(["grp:db"]) }, {}, null, un2.l);
const gx0 = await lay(d.union, "physical", { level: "device", expanded: new Set(["grp:db"]) }, {});
const mv4 = C.movement(un2.l, gx.l, d.status),
  mv4b = C.movement(un2.l, gx0.l, d.status);
const tally = [...d.status.values()].reduce((m, s) => ((m[s] = (m[s] || 0) + 1), m), {});
console.log(`差分: 実体と関係の変化 ${JSON.stringify(tally)}`);
console.log(
  `差分: 変わっていない節点の移動 平均 ${mv.mean} px / 最大 ${mv.max} px（${mv.count} 台）← 並びの手がかりなし`,
);
console.log(
  `差分: 変わっていない節点の移動 平均 ${mv2.mean} px / 最大 ${mv2.max} px（${mv2.count} 台）← 前回の座標から INTERACTIVE。交差 ${un2.q.crossings}`,
);
console.log(
  `開く: db 群を開いたときの移動 平均 ${mv4.mean} px / 最大 ${mv4.max} px（前の座標から INTERACTIVE）・前の座標なし 平均 ${mv4b.mean} px`,
);
console.log(`開く: site1-core-01 のポートを開いたときの移動 平均 ${mv3.mean} px / 最大 ${mv3.max} px（前の座標から）`);
// 大規模（合成）: まとめ方を変えてもハード制約が通る（交差と時間は bench_large.mjs）
const big = C.adapt(C.rawLarge());
const pods = [...big.entities.keys()].filter((id) => id.startsWith("pod:")),
  racks = [...big.entities.keys()].filter((id) => id.startsWith("rack:"));
for (const [name, opt] of [
  ["層", { level: "layer" }],
  ["機器 + 全部開く", { level: "device", expanded: new Set([...pods, ...racks]) }],
  ["機器 + 全部開く・帯なし", { level: "device", expanded: new Set([...pods, ...racks]), mesh: false }],
  ["近所 spine-01", { level: "device", expanded: new Set(pods), focus: "site1-spine-01" }],
]) {
  const { vg, q } = await lay(big, "physical", opt);
  const bad = q.checks.filter((c) => !c.ok);
  fail += bad.length;
  console.log(
    `大規模 ${name.padEnd(14)} 節点 ${vg.nodes.length} 線 ${vg.edges.length} 交差 ${q.crossings} | ${bad.length ? bad.map((c) => `NG ${c.id} ${c.bad.slice(0, 3).join(" / ")}`).join(" ; ") : "制約 ok"}`,
  );
}
// VLAN ごとのトポロジ: 通す線だけ。routed の線（core–fw）は VLAN を通さない
for (const v of [110, 200, 210, 300, 4093]) {
  const { vg, q } = await lay(cur, "l2", { vlan: v });
  const bad = q.checks.filter((c) => !c.ok);
  fail += bad.length;
  console.log(
    `VLAN${v} 節点 ${vg.nodes.length} 線 ${vg.edges.length} | ${vg.nodes.map((n) => n.id).join(" ")} | ${bad.length ? bad.map((c) => `NG ${c.id}`).join(" ") : "制約 ok"}`,
  );
}
const fwLink = [...cur.relations.values()].find(
  (r) => r.kind === "physical-link" && r.sourceId === "site1-core-01" && r.targetId.startsWith("site1-fw"),
);
const lbLink = [...cur.relations.values()].find(
  (r) => r.kind === "physical-link" && [r.sourceId, r.targetId].includes("site1-lb-01"),
);
console.log(
  `線の VLAN: ${fwLink.id} → ${JSON.stringify(C.linkVlans(cur, fwLink))} / ${lbLink.id} → ${JSON.stringify(C.linkVlans(cur, lbLink))}`,
);
if (!C.linkVlans(cur, fwLink).routed) fail++;
// 開いたまとまりの枠に、中に属さないノードや入れ子でない枠が入り込まない
for (const [name, ir, opt] of [
  ["群 3 つ", cur, { level: "device", expanded: new Set(["grp:web", "grp:app", "grp:db"]) }],
  ["組 core", cur, { level: "overview", expanded: new Set(["pair:site1-core-01+site1-core-02"]) }],
  ["pod1 + rack 2 つ", big, { level: "device", expanded: new Set([pods[0], racks[0], racks[1]]) }],
]) {
  const { l } = await lay(ir, "physical", opt);
  const fr = C.framesOf(ir, l, opt.expanded),
    bad = C.frameIntrusions(l, fr);
  if (bad.length || fr.length !== opt.expanded.size) fail++;
  console.log(
    `枠 ${name.padEnd(12)} 枠 ${fr.length} / 開いた ${opt.expanded.size} 入り込み ${bad.length}${bad.length ? ` → ${bad.slice(0, 3).join(" / ")}` : ""}`,
  );
}
let threw = "";
try {
  C.adapt({ devices: [{ id: "x", role: "router?" }], links: [{ a: "x" }], pools: [], virtuals: [] });
} catch (err) {
  threw = String(err.message).split("\n")[0];
}
console.log(`入口の検証（形の違う入力）: ${threw ? `止めた（${threw}）` : "NG 止めなかった"}`);
if (!threw) fail++;
const paths = C.candidatePaths(cur, "site1-edge-01", "web-01");
console.log(
  `接続の候補 site1-edge-01 → web-01: ${paths.length} 本（最短 ${paths[0] ? paths[0].devices.length - 1 : "-"} 段）`,
);
process.exit(fail ? 1 : 0);
