// 大規模（合成）の入力で、まとめ方ごとの節点・線・交差・時間を測る。
//   cd poc && node explorer-rf/bench_large.mjs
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
const t0 = performance.now();
const ir = C.adapt(C.rawLarge());
console.log(`IR: 実体 ${ir.entities.size} / 関係 ${ir.relations.size} / ${Math.round(performance.now() - t0)} ms`);
const pods = [...ir.entities.values()].filter((e) => e.id.startsWith("pod:")).map((e) => e.id);
const racksAll = [...ir.entities.values()].filter((e) => e.id.startsWith("rack:")).map((e) => e.id);
const racks1 = [...ir.entities.values()].filter((e) => e.parentId === "pod:p01").map((e) => e.id);
const cases = [
  ["層（既定）", { level: "layer" }],
  ["組", { level: "pair" }],
  ["機器", { level: "device" }],
  ["層 + pod 1 を開く", { level: "layer", expanded: new Set(["pod:p01"]) }],
  ["層 + pod 1・rack 1 を開く", { level: "layer", expanded: new Set(["pod:p01", "rack:p01r01"]) }],
  ["機器 + pod 1・rack 1 を開く", { level: "device", expanded: new Set(["pod:p01", "rack:p01r01"]) }],
  ["機器 + pod を全部開く", { level: "device", expanded: new Set(pods) }],
  ["機器 + pod 1 の rack を全部開く", { level: "device", expanded: new Set(["pod:p01", ...racks1]) }],
  ["機器 + pod・rack を全部開く", { level: "device", expanded: new Set([...pods, ...racksAll]) }],
  ["近所: spine-01（機器 + pod 全部）", { level: "device", expanded: new Set(pods), focus: "site1-spine-01" }],
];
// mergeEdges は線ごとにポートを分けているので効かなかった（2026-11-15 に測って 0 差）。帯あり・帯なしを比べる
const variants = [
  ["帯あり", {}],
  ["帯なし", { mesh: false }],
];

for (const [name, opt] of cases) {
  for (const [vn, extra] of variants) {
    const t = performance.now();
    const vg = C.project(ir, "physical", { ...opt, ...extra });
    const tp = performance.now();
    const res = await elk.layout(C.toElk(vg, null));
    const tl = performance.now();
    const l = C.finish(vg, res, {});
    const q = C.quality(l, vg, ir, {});
    const bad = q.checks.filter((c) => !c.ok).map((c) => c.id);
    console.log(
      `${name.padEnd(24)} ${vn.padEnd(10)} 節点 ${String(vg.nodes.length).padStart(4)} 線 ${String(vg.edges.length).padStart(4)} | 交差 ${String(q.crossings).padStart(5)} 線×節点 ${q.nodeEdge} 折れ ${q.bends} | 投影 ${Math.round(tp - t)} ms 配置 ${Math.round(tl - tp)} ms | NG ${bad.join(",") || "なし"}`,
    );
  }
}
