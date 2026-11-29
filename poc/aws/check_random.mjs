// 乱数の種から作った形の違う入力（gen_random.mjs）で、配置の決まりを確かめる。見本 3 つの値に合わせた配線の重みが、
// ほかの形でも決まり（重なり・はみ出し・斜めの線・図形を通る線が無い、同じ入力から同じ配置、関係はどれも線にちょうど 1 回）を守るか。
// 交差の数は形ごとに違うので上限を置かず、数だけを出す。違反があれば終了コード 1。
//   node poc/aws/check_random.mjs [種の数（既定 24）]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { coreSource } from "./load_core.mjs";
import { randomInput, randomMultiInput } from "./gen_random.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
globalThis.window = globalThis;
vm.runInThisContext(readFileSync(`${here}icons.js`, "utf8"), { filename: "icons.js" });
vm.runInThisContext(coreSource(), { filename: "core" });
const C = globalThis.AwsCore;
const ICONS = globalThis.AWS_ICONS;

const seeds = Number(process.argv[2] ?? 24);
let failed = 0;
const ok = (cond, msg) => {
  if (!cond) {
    failed++;
    console.log(`NG ${msg}`);
  }
};

const used = new Set();
for (let seed = 1; seed <= seeds; seed++) {
  const raw = randomInput(seed);
  let ir;
  try {
    ir = C.buildIR(raw);
  } catch (err) {
    ok(false, `種 ${seed}: 入力の検査で止まった（${err.message}）`);
    continue;
  }
  for (const e of ir.entities.values()) if (e.service) used.add(e.service);
  const view = C.aggregate(ir, {});
  const vpcs = [...ir.entities.values()].filter((e) => e.kind === "vpc").map((e) => e.id);
  const t0 = performance.now();
  const stats = [];
  for (const [name, collapsed] of [
    ["全部開く", new Set()],
    ["既定", C.defaultCollapsed(ir)],
    ["全部閉じる", new Set(vpcs)],
  ]) {
    const lay = C.layout(view, { collapsed });
    const { bad, cross } = C.checkLayout(view, lay);
    for (const b of bad) ok(false, `種 ${seed}・${name}: ${b}`);
    const again = C.layout(C.aggregate(C.buildIR(randomInput(seed)), {}), { collapsed });
    ok(JSON.stringify(again) === JSON.stringify(lay), `種 ${seed}・${name}: 同じ入力から同じ配置が出ない`);
    ok(C.toDrawio(view, lay, ICONS).startsWith("<mxfile"), `種 ${seed}・${name}: XML が書けない`);
    if (name === "全部開く") {
      // 両端が同じ図形に入る関係（集約の中どうし）は線にならないので、線になるはずの関係だけを数える
      const rels = lay.edges.flatMap((e) => e.rels);
      ok(new Set(rels).size === rels.length, `種 ${seed}: 同じ関係が 2 本の線に入った`);
    }
    stats.push(`${name} 交差 ${cross}`);
  }
  console.log(
    `種 ${seed}: 実体 ${ir.entities.size}・関係 ${ir.relations.length}・${stats.join("・")}・${Math.round(performance.now() - t0)} ms`,
  );
}
// 複数アカウント・複数リージョンの入力: すべての図と、アカウントごとの 1 アカウントの図で同じ決まりを確かめる
for (let seed = 1; seed <= Math.ceil(seeds / 3); seed++) {
  let ir;
  try {
    ir = C.buildIR(randomMultiInput(seed));
  } catch (err) {
    ok(false, `複数・種 ${seed}: 入力の検査で止まった（${err.message}）`);
    continue;
  }
  const accts = [...ir.entities.values()].filter((e) => e.kind === "account").map((e) => e.id);
  const stats = [];
  for (const focus of [null, ...accts]) {
    const name = focus ?? "すべて";
    const v = C.aggregate(focus ? C.focusAccount(ir, focus) : ir, {});
    for (const [cn, collapsed] of [
      ["既定", C.defaultCollapsed(v)],
      ["全部開く", new Set()],
    ]) {
      const lay = C.layout(v, { collapsed });
      const { bad, cross } = C.checkLayout(v, lay);
      for (const b of bad) ok(false, `複数・種 ${seed}・${name}・${cn}: ${b}`);
      const rels = lay.edges.flatMap((e) => e.rels);
      ok(new Set(rels).size === rels.length, `複数・種 ${seed}・${name}・${cn}: 同じ関係が 2 本の線に入った`);
      ok(C.toDrawio(v, lay, ICONS).startsWith("<mxfile"), `複数・種 ${seed}・${name}: XML が書けない`);
      if (cn === "既定") stats.push(`${name} 交差 ${cross}`);
    }
  }
  console.log(`複数・種 ${seed}: 実体 ${ir.entities.size}・関係 ${ir.relations.length}・${stats.join("・")}`);
}
const missing = Object.keys(C.SERVICE).filter(
  (k) =>
    !used.has(k) && !["users", "router", "cgw", "vpn", "dx", "peering", "sfn", "cognito", "ecr", "vpce"].includes(k),
);
ok(missing.length === 0, `生成した入力に出てこないサービス: ${missing.join("・")}`);
console.log(failed ? `違反 ${failed} 件` : "違反なし");
process.exit(failed ? 1 : 0);
