// awsdiagram の核 2/6: 配置（layout）: VPC の中の段組み、VPC と Transit Gateway の並び、流れの格子、VPC の外の段。
// core/ のファイルは名前の順につないで 1 つの関数に包んで読む（build.py と load_core.mjs）。ファイルどうしは同じ名前の空間を共有する

/** 複数の AZ にまたがる帯を段に積む。AZ の範囲が重なる帯は別の段にする */
function stackBars(bars, azs) {
  const out = [];
  for (const e of bars) {
    const lo = azs.indexOf(e.span.azs[0]),
      hi = lo + e.span.azs.length - 1;
    let lane = 0;
    while (out.some((u) => u.lane === lane && u.lo <= hi && lo <= u.hi)) lane++;
    out.push({ e, lane, lo, hi });
  }
  return out;
}

/** VPC 1 つの中身（VPC の左上からの座標）。AZ が行、層が列。閉じた VPC は箱 1 つ。
 *  entry は外から入る線の高さ: AZ が 2 つ以上なら最初の 2 つの帯の間（カードの無い溝） */
/** サブネットの 1 列に積むカードの上限。超えたら列を折り返す。見本の集約した図は 1 列に最大 3 枚なので、4 以上なら見本の図は変わらない。
 *  値は大規模の見本で集約を全部開いた図を 4・5・6・8 で振って決めた（4 で高さ 10,668 → 4,720px、常に出す線の交差は 6 の 63 に対して 45。
 *  docs/design.md の 9 節） */
const STACK_MAX = 4;

function layoutVpc(ir, vpc, collapsed) {
  const D = DIM;
  const kids = [...ir.entities.values()].filter((e) => e.vpc === vpc.id);
  if (collapsed)
    return {
      w: D.collapsedW,
      h: D.collapsedH,
      items: [],
      count: kids.filter((e) => e.kind === "resource").length,
      entry: D.collapsedH / 2,
    };
  const items = [];
  const subnets = kids.filter((e) => e.kind === "subnet");
  const tiers = vpc.tiers.filter((t) => subnets.some((s) => s.tier === t.id));
  const subnetOf = (az, t) => subnets.find((s) => s.az === az && s.tier === t);
  const inSubnet = (s) => (s ? kids.filter((e) => e.zone === "subnet" && e.parent === s.id) : []);
  // 縁のもの: VPC の外とつながるもの（ゲートウェイ型のエンドポイント）は上の段、ほか（インターネットゲートウェイ）は左の列
  const edge = kids.filter((e) => e.zone === "vpc-edge");
  const outside = (e) => neighbors(ir, e.id).some((n) => ir.entities.get(n).vpc !== vpc.id);
  const topEdge = edge.filter(outside),
    leftEdge = edge.filter((e) => !outside(e));
  // 帯は列の右端（次の層の資源へ水平に届く）。サブネットの中の資源は帯の左に縦に積む
  const bars = new Map(
    tiers.map((t) => [
      t.id,
      stackBars(
        kids.filter((e) => e.zone === "span" && e.span.tier === t.id),
        vpc.azs,
      ),
    ]),
  );
  const nLanes = (t) => bars.get(t).reduce((m, u) => Math.max(m, u.lane + 1), 0);
  // 同じ層で AZ をまたいでつながる資源（primary とスタンバイ・レプリカ）は同じ縦の列（スロット）にそろえ、線を AZ の境でまっすぐ下ろす。
  // そうでない資源は 1 つの列に縦に積む（帯からの水平の線が、隣の資源を通らない）
  const slot = new Map(
    tiers.map((t) => [
      t.id,
      slotsOf(
        ir,
        vpc.azs.flatMap((az) => inSubnet(subnetOf(az, t.id))),
      ),
    ]),
  );
  const rawDepth = (az, t) => {
    const c = new Map();
    for (const e of inSubnet(subnetOf(az, t)))
      c.set(slot.get(t).of.get(e.id), (c.get(slot.get(t).of.get(e.id)) || 0) + 1);
    return Math.max(0, ...c.values());
  };
  // 1 列に積む枚数が STACK_MAX を超える層は、スロットを fold 列に折り返す（集約を全部開くと 1 列に 18 枚積まれ、図の高さが 1 万 px を超えた）。
  // 折り返す層でも、どの AZ のサブネットも同じ列の数と段の数にする（AZ の行で同じ形。DS-LAYOUT-014）
  const fold = new Map(
    tiers.map((t) => {
      const d = Math.max(0, ...vpc.azs.map((az) => rawDepth(az, t.id)));
      const f = Math.max(1, Math.ceil(d / STACK_MAX));
      return [t.id, { f, per: Math.max(1, Math.ceil(d / f)) }];
    }),
  );
  const nSlots = (t) => slot.get(t).n * fold.get(t).f;
  const depth = (az, t) => Math.min(rawDepth(az, t), fold.get(t).per);
  const stackH = (n) => (n ? n * D.nodeH + (n - 1) * D.gap : 0);
  // 資源（カード）が無く帯だけの層は、帯をサブネットの見出し（と最初の列なら AZ の見出し）の幅だけ右へずらす（帯が AZ をまたいで見出しを隠さない）
  const reserve = tiers.map((t, ti) =>
    nSlots(t.id)
      ? 0
      : Number(
          Math.max(
            0,
            ...subnets
              .filter((s) => s.tier === t.id)
              .map((s) => 48 + textW(`${s.label} ${s.sub ?? ""}`, 12) - D.pad + D.gap),
            ...(ti === 0 ? vpc.azs.map((az) => 16 + textW(az, 12) - D.azPad - D.pad + D.gap) : []),
          ).toFixed(0),
        ),
  );
  const colW = tiers.map((t, ti) =>
    Math.max(
      D.subnetMinW,
      reserve[ti] +
        2 * D.pad +
        nLanes(t.id) * (D.barW + D.gap) +
        (nSlots(t.id) ? nSlots(t.id) * (D.nodeW + D.gap) - D.gap : -D.gap),
    ),
  );
  const rowH = vpc.azs.map((az) => D.subHead + Math.max(D.nodeH, ...tiers.map((t) => stackH(depth(az, t.id)))) + D.pad);
  const x0 = D.pad + (leftEdge.length ? D.nodeW + D.gap : 0);
  const bandW = 2 * D.azPad + sum(colW) + (tiers.length - 1) * D.gap;
  const colX = tiers.map((_, i) => x0 + D.azPad + sum(colW.slice(0, i)) + i * D.gap);
  const y0 = D.head + (topEdge.length ? D.nodeH + D.gap : 0);
  const bandH = rowH.map((h) => D.azHead + h + D.azPad);
  const rowY = vpc.azs.map((_, i) => y0 + sum(bandH.slice(0, i)) + i * D.gap);
  vpc.azs.forEach((az, ai) => {
    items.push({
      id: `az:${vpc.id}:${az}`,
      type: "box",
      kind: "az",
      label: az,
      x: x0,
      y: rowY[ai],
      w: bandW,
      h: bandH[ai],
    });
    tiers.forEach((t, ti) => {
      const s = subnetOf(az, t.id);
      if (!s) return;
      const box = {
        id: s.id,
        type: "box",
        kind: s.public ? "subnet-public" : "subnet-private",
        x: colX[ti],
        y: rowY[ai] + D.azHead,
        w: colW[ti],
        h: rowH[ai],
      };
      items.push(box);
      const used = new Map();
      for (const e of inSubnet(s)) {
        const k = slot.get(t.id).of.get(e.id),
          n = used.get(k) || 0,
          { f, per } = fold.get(t.id);
        used.set(k, n + 1);
        const col = k * f + Math.floor(n / per),
          i = n % per;
        items.push({
          id: e.id,
          type: "card",
          x: colX[ti] + D.pad + col * (D.nodeW + D.gap),
          y: box.y + D.subHead + i * (D.nodeH + D.gap),
          w: D.nodeW,
          h: D.nodeH,
        });
      }
    });
  });
  tiers.forEach((t, ti) => {
    const itemsW = nSlots(t.id) * (D.nodeW + D.gap);
    for (const { e, lane, lo, hi } of bars.get(t.id)) {
      const x = colX[ti] + D.pad + reserve[ti] + lane * (D.barW + D.gap) + itemsW;
      const y = rowY[lo] + D.azHead + D.subHead - 6,
        y1 = rowY[hi] + D.azHead + rowH[hi] - D.pad + 6;
      items.push({ id: e.id, type: "bar", x, y, w: D.barW, h: y1 - y });
    }
  });
  topEdge.forEach((e, i) =>
    items.push({
      id: e.id,
      type: "card",
      x: x0 + D.azPad + i * (D.nodeW + D.gap),
      y: D.head,
      w: D.nodeW,
      h: D.nodeH,
    }),
  );
  const leftY = (i) =>
    rowY[Math.min(i, rowY.length - 1)] +
    D.azHead +
    D.subHead +
    (i >= rowY.length ? (i - rowY.length + 1) * (D.nodeH + D.gap) : 0);
  leftEdge.forEach((e, i) => items.push({ id: e.id, type: "card", x: D.pad, y: leftY(i), w: D.nodeW, h: D.nodeH }));
  const bottom = rowY[rowY.length - 1] + bandH[bandH.length - 1];
  const w = Math.max(x0 + bandW + D.pad, D.pad + topEdge.length * (D.nodeW + D.gap) + x0);
  const entry = rowY.length > 1 ? rowY[1] - D.gap / 2 : (y0 + bottom) / 2;
  return { w, h: bottom + D.pad, items, entry };
}

/** 層の中の資源をスロット（縦の列）に分ける。AZ をまたぐ関係でつながる組ごとに 1 列。そうした組が無い層は全部を 1 列に積む */
function slotsOf(ir, list) {
  const ids = new Set(list.map((e) => e.id)),
    azOf = new Map(list.map((e) => [e.id, ir.entities.get(e.parent).az]));
  const root = new Map(list.map((e) => [e.id, e.id]));
  const find = (x) => (root.get(x) === x ? x : find(root.get(x)));
  let linked = false;
  for (const r of ir.relations) {
    if (!ids.has(r.from) || !ids.has(r.to) || azOf.get(r.from) === azOf.get(r.to)) continue;
    root.set(find(r.from), find(r.to));
    linked = true;
  }
  const of = new Map(),
    order = [];
  for (const e of list) {
    const k = linked ? find(e.id) : "all";
    if (!order.includes(k)) order.push(k);
    of.set(e.id, order.indexOf(k));
  }
  return { of, n: order.length };
}

/** 並べたい中心の位置（want）に近づけ、重ならないよう左から詰める。つながる相手が描かれていないもの（want が null）は後ろに並べる */
function pack(list, start, gapW) {
  let cursor = start;
  return [...list]
    .sort((a, b) => (a.want ?? Infinity) - (b.want ?? Infinity))
    .map((it) => {
      const x = it.want === null ? cursor : Math.max(Math.round(it.want - it.w / 2), cursor);
      cursor = x + it.w + gapW;
      return Object.assign(it, { x });
    });
}

const mean = (xs) => (xs.length ? sum(xs) / xs.length : null);

/** 置いた図形の表。置く順が描く順（後のものが上）になる */
function makeCanvas() {
  const nodes = [],
    pos = new Map();
  const put = (n) => {
    nodes.push(n);
    pos.set(n.id, n);
    return n;
  };
  return {
    nodes,
    pos,
    put,
    card: (id, x, y) => put({ id, type: "card", x, y, w: DIM.nodeW, h: DIM.nodeH }),
    cx: (id) => {
      const n = pos.get(id);
      return n ? n.x + n.w / 2 : null;
    },
  };
}

/** リージョンの中（左上が 0, 0）: 主の VPC（資源がいちばん多い）→ 接続 → ほかの VPC。接続の列は、社内 DC とつながるもの → それとつながるもの → ほか */
/** VPC の外でサービスどうしがつながる組（API Gateway → Lambda → DynamoDB など）の格子。流れの向き（要求・イベント・接続の from → to）に
 *  左から右へ層を取り（いちばん長い道のり）、元から順に 1 本の流れを同じ行に置く（DS-LAYOUT-007: 左 → 右、DS-LAYOUT-014: 流れを 1 行に）。
 *  返すのは id → { col, row } と行と列の数。組が無ければ空 */
function flowGrid(ir) {
  const reg = [...ir.entities.values()].filter((e) => e.zone === "regional"),
    regIds = new Set(reg.map((e) => e.id));
  const rels = ir.relations.filter(
    (r) => RELATION[r.kind].look !== "overlay" && regIds.has(r.from) && regIds.has(r.to) && r.from !== r.to,
  );
  const inG = new Set(rels.flatMap((r) => [r.from, r.to]));
  const G = reg.filter((e) => inG.has(e.id)).map((e) => e.id);
  const cells = new Map();
  if (!G.length) return { cells, cols: 0, rows: 0 };
  const out = new Map(G.map((id) => [id, []])),
    indeg = new Map(G.map((id) => [id, 0]));
  for (const r of rels) {
    if (!out.get(r.from).some((o) => o.to === r.to)) {
      out.get(r.from).push({ to: r.to, attach: RELATION[r.kind].look === "attach" });
      indeg.set(r.to, indeg.get(r.to) + 1);
    }
  }
  // 層: いちばん長い道のり（輪があっても G の数で打ち切る）
  const col = new Map(G.map((id) => [id, 0]));
  // 接続だけで結ばれた相手（オーソライザー・ユーザープール）は親と同じ列の真下に置く。層は流れ（要求・イベント）だけで決める
  const flowIn = new Set(rels.filter((r) => RELATION[r.kind].look !== "attach").map((r) => r.to));
  const attachOnly = new Map(
    rels.filter((r) => RELATION[r.kind].look === "attach" && !flowIn.has(r.to)).map((r) => [r.to, r.from]),
  );
  for (let k = 0; k < G.length; k++) {
    for (const r of rels)
      if (!attachOnly.has(r.to) && col.get(r.to) < col.get(r.from) + 1 && col.get(r.from) + 1 < G.length)
        col.set(r.to, col.get(r.from) + 1);
    for (const [id, parent] of attachOnly) col.set(id, col.get(parent));
  }
  // 下流の深さ（その先に続く層の数）。子は流れ（要求・イベント）の深いものから置き、接続（オーソライザーなど）は後に回す。主の流れが元と同じ行に並ぶ
  const depth = new Map();
  const deep = (id, seen = new Set()) => {
    if (depth.has(id)) return depth.get(id);
    if (seen.has(id)) return 0;
    seen.add(id);
    const d = Math.max(0, ...out.get(id).map((o) => 1 + deep(o.to, seen)));
    depth.set(id, d);
    return d;
  };
  for (const id of G) out.get(id).sort((a, b) => a.attach - b.attach || deep(b.to) - deep(a.to));
  // 元（入ってくる線が組の中に無い）から順に、子を同じ行に続けて置く。外（入口・利用者・VPC）から要求を受ける元を先に
  const fromOutside = (id) =>
    ir.relations.some((r) => r.to === id && !regIds.has(r.from) && RELATION[r.kind].look !== "overlay");
  const sources = G.filter((id) => indeg.get(id) === 0).sort((a, b) => fromOutside(b) - fromOutside(a));
  const used = new Map();
  const free = (c, r) => !(used.get(c) || new Set()).has(r);
  const place = (id, minRow) => {
    if (cells.has(id)) return;
    let r = minRow;
    while (!free(col.get(id), r)) r++;
    cells.set(id, { col: col.get(id), row: r });
    if (!used.has(col.get(id))) used.set(col.get(id), new Set());
    used.get(col.get(id)).add(r);
    out.get(id).forEach((o) => place(o.to, r));
  };
  for (const s of sources) place(s, 0);
  for (const id of G) place(id, 0);
  return {
    cells,
    cols: Math.max(...[...cells.values()].map((c) => c.col)) + 1,
    rows: Math.max(...[...cells.values()].map((c) => c.row)) + 1,
  };
}
const gridHeight = (grid) => (grid.rows ? grid.rows * (DIM.nodeH + DIM.gap * 2) : 0);

function placeVpcsAndHub(ir, cv, collapsed, grid) {
  const D = DIM,
    all = [...ir.entities.values()];
  const vpcs = all.filter((e) => e.kind === "vpc" && e.zone !== "shared");
  const size = (v) => all.filter((e) => e.vpc === v.id && e.kind === "resource").length;
  const main = vpcs.reduce((a, b) => (size(b) > size(a) ? b : a), vpcs[0]);
  const L = new Map(vpcs.map((v) => [v.id, layoutVpc(ir, v, collapsed.has(v.id))]));
  const putVpc = (v, x, y) => {
    const l = L.get(v.id);
    cv.put({
      id: v.id,
      type: "box",
      kind: "vpc",
      x,
      y,
      w: l.w,
      h: l.h,
      collapsed: collapsed.has(v.id),
      count: l.count,
    });
    for (const it of l.items) cv.put(Object.assign({}, it, { x: x + it.x, y: y + it.y }));
  };
  const mainY = D.head + D.pad + gridHeight(grid) + D.nodeH + D.gap * 2;
  // VPC の無いリージョン（Transit Gateway だけのリージョンなど）は、接続の列を VPC の段の位置から置く
  if (main) putVpc(main, D.pad, mainY);
  const mainL = main ? L.get(main.id) : { w: 0, h: -D.big, entry: D.icon / 2 };
  const opIds = new Set(all.filter((e) => e.zone === "onprem").map((e) => e.id));
  const hub = all.filter((e) => e.zone === "hub");
  const near = (e, set) => neighbors(ir, e.id).some((n) => set.has(n));
  const c0 = hub.filter((e) => near(e, opIds)),
    c0s = new Set(c0.map((e) => e.id));
  const c1 = hub.filter((e) => !c0s.has(e.id) && near(e, c0s)),
    c1s = new Set(c1.map((e) => e.id));
  const c2 = hub.filter((e) => !c0s.has(e.id) && !c1s.has(e.id));
  const hubY = mainY + mainL.h + D.big;
  [c0, c1, c2]
    .filter((c) => c.length)
    .forEach((col, ci) =>
      col.forEach((e, j) => cv.card(e.id, D.pad + ci * (D.nodeW + D.big), hubY + j * (D.nodeH + D.gap))),
    );
  const hubH = Math.max(0, ...[c0, c1, c2].map((c) => stackHeight(c.length)));
  // ほかの VPC: つながる接続の位置の下に。主の VPC の幅を超えるなら段を折り返す（横に長くなりすぎない）
  const others = vpcs
    .filter((v) => v !== main)
    .map((v) => ({
      v,
      w: L.get(v.id).w,
      want: mean(
        neighbors(ir, v.id)
          .map(cv.cx)
          .filter((x) => x !== null),
      ),
    }))
    .sort((a, b) => (a.want ?? Infinity) - (b.want ?? Infinity)); // つながる相手の位置の順（同じなら入力の順）
  // 閉じた VPC だけなら 1 段に並べる（折り返すと上の段の間を線が抜けて交わる）。開いた VPC の幅で主の VPC を超えるときに折り返す
  const maxW = Math.max(mainL.w, others.filter((o) => collapsed.has(o.v.id)).length * (D.collapsedW + D.big) + D.big);
  const rows = [[]];
  for (const o of others) {
    const row = rows[rows.length - 1];
    if (row.length && sum(row.map((r) => r.w + D.big)) + o.w > maxW) rows.push([o]);
    else row.push(o);
  }
  let y = hubY + hubH + D.big;
  for (const row of rows.filter((r) => r.length)) {
    for (const r of pack(row, D.pad, D.big)) putVpc(r.v, r.x, y);
    y += Math.max(...row.map((r) => L.get(r.v.id).h)) + D.big;
  }
  // 3 列目の接続（ピアリングなど）は、下の段の相手の真上へ右に寄せる（Transit Gateway から下の段へ向かう線をまたがない）
  const otherIds = new Set(vpcs.filter((v) => v !== main).map((v) => v.id));
  for (const e of c2) {
    const n = cv.pos.get(e.id),
      want = mean(
        neighbors(ir, e.id)
          .filter((id) => otherIds.has(id))
          .map(cv.cx)
          .filter((x) => x !== null),
      );
    if (want === null) continue;
    const x = Math.max(n.x, Math.round(want - D.nodeW / 2));
    const clash = cv.nodes.some(
      (m) =>
        m !== n &&
        m.type !== "box" &&
        m.y < n.y + n.h &&
        n.y < m.y + m.h &&
        m.x < x + n.w + D.gap &&
        x < m.x + m.w + D.gap,
    );
    if (!clash) n.x = x;
  }
  return { anchorY: mainY + mainL.entry - D.icon / 2, hubY };
}
const stackHeight = (n) => (n ? n * (DIM.nodeH + DIM.gap) - DIM.gap : 0);

/** AWS の外の入口（リージョンの左の列）。VPC へ要求を送るもの（CloudFront）を入口の高さに、ほかを上下に交互に */
function placeGlobal(ir, cv, anchorY) {
  const D = DIM;
  const glob = [...ir.entities.values()].filter((e) => e.zone === "global");
  const gx = -(D.big + D.nodeW);
  // 入口: VPC か流れの格子へ要求を送るもの（CloudFront）。格子へ送るなら送り先と同じ高さに置く（線が水平に届く）
  const target = (e) =>
    ir.relations.find(
      (r) => r.from === e.id && r.kind === "request" && (ir.entities.get(r.to).vpc || cv.pos.has(r.to)),
    );
  const anchor = glob.find(target) || glob[0];
  if (anchor && target(anchor) && !ir.entities.get(target(anchor).to).vpc) anchorY = cv.pos.get(target(anchor).to).y;
  if (anchor) cv.card(anchor.id, gx, anchorY);
  glob
    .filter((e) => e !== anchor)
    .forEach((e, i) =>
      cv.card(e.id, gx, anchorY + (i % 2 === 0 ? -1 : 1) * (Math.floor(i / 2) + 1) * (D.nodeH + D.gap * 2)),
    );
  return { glob, gx, anchorY };
}

/** リージョンの外枠とアカウントの外枠。中身を置いてから大きさを決める */
function placeRegionAndAccount(ir, cv, glob, gx) {
  const D = DIM,
    all = [...ir.entities.values()];
  const regionW = Math.max(...cv.nodes.map((n) => n.x + n.w)) + D.pad;
  const regionH = Math.max(...cv.nodes.map((n) => n.y + n.h)) + D.pad;
  cv.put({
    id: all.find((e) => e.kind === "region").id,
    type: "box",
    kind: "region",
    x: 0,
    y: 0,
    w: regionW,
    h: regionH,
  });
  const gTop = Math.min(0, ...glob.map((e) => cv.pos.get(e.id).y)),
    gBottom = Math.max(regionH, ...glob.map((e) => cv.pos.get(e.id).y + D.nodeH));
  const ax = gx - D.pad,
    ay = gTop - D.head - D.pad;
  cv.put({
    id: all.find((e) => e.kind === "account").id,
    type: "box",
    kind: "account",
    x: ax,
    y: ay,
    w: regionW + D.pad - ax,
    h: gBottom + D.pad - ay,
  });
  return ax;
}

/** 左の列: 利用者は入口と同じ高さ、社内 DC の機器はつながる接続と同じ高さ */
function placeOutside(ir, cv, ox, anchorY, hubY) {
  const D = DIM,
    all = [...ir.entities.values()];
  all.filter((e) => e.zone === "outside").forEach((e, i) => cv.card(e.id, ox, anchorY + i * (D.nodeH + D.gap)));
  const onprem = all.find((e) => e.kind === "onprem");
  if (!onprem) return;
  let lastY = -Infinity;
  const ops = all.filter((e) => e.zone === "onprem");
  const ys = ops.map((e) => {
    const want =
      mean(
        neighbors(ir, e.id)
          .map((n) => cv.pos.get(n)?.y)
          .filter((y) => y !== undefined),
      ) ?? hubY;
    lastY = Math.max(want, lastY + D.nodeH + D.gap);
    return lastY;
  });
  ops.forEach((e, i) => cv.card(e.id, ox, ys[i]));
  const top = Math.min(...ys) - D.head,
    bottom = Math.max(...ys) + D.nodeH + D.pad;
  cv.put({
    id: onprem.id,
    type: "box",
    kind: "onprem",
    x: ox - D.pad,
    y: top,
    w: D.nodeW + 2 * D.pad,
    h: bottom - top,
  });
}

/** 共有元の枠（1 アカウントの図だけ）: アカウントの枠の右の列。資源はつながる相手と同じ高さに（社内 DC の列と同じ置き方）。
 *  相手がまだ置かれていない資源（共有元の中でだけつながる Direct Connect など）は、相手を置いてから続けて置く。
 *  ほかのアカウントの VPC は閉じた VPC の箱にする */
function placeShared(ir, cv) {
  const D = DIM,
    all = [...ir.entities.values()];
  const boxes = all.filter((e) => e.kind === "shared");
  if (!boxes.length) return;
  const x = Math.max(...cv.nodes.map((n) => n.x + n.w)) + D.big + D.pad;
  const size = (e) => (e.kind === "vpc" ? { w: D.collapsedW, h: D.collapsedH } : { w: D.nodeW, h: D.nodeH });
  const colW = Math.max(...all.filter((e) => e.zone === "shared").map((e) => size(e).w));
  // 枠の見出し（共有元のアカウント）が 1 行に収まる幅
  const titleW = (b) => D.groupIcon + 16 + textW([b.label, b.sub].filter(Boolean).join(" · "), 12) - 2 * D.pad;
  let bottomOfLast = -Infinity;
  for (const b of boxes) {
    const rest = all.filter((e) => e.parent === b.id);
    const placed = [];
    let next = bottomOfLast === -Infinity ? -Infinity : bottomOfLast + D.big + D.head;
    const wantOf = (e) =>
      mean(
        neighbors(ir, e.id)
          .map((n) => cv.pos.get(n))
          .filter((n) => n !== undefined)
          .map((n) => (n.type === "card" ? n.y : n.y + n.h / 2 - size(e).h / 2)),
      );
    while (rest.length) {
      // 置いた相手とつながるものから、相手の高さの順に。どれもつながらなければ残りの先頭を続けて置く
      const ready = rest.filter((e) => wantOf(e) !== null).sort((p, q) => wantOf(p) - wantOf(q));
      for (const e of ready.length ? ready : [rest[0]]) {
        const { w, h } = size(e);
        const want = wantOf(e);
        const y = Math.round(want === null ? (next === -Infinity ? 0 : next) : Math.max(want, next));
        if (e.kind === "vpc")
          cv.put({ id: e.id, type: "box", kind: "vpc", x, y, w, h, collapsed: true, count: e.count, foreign: true });
        else cv.card(e.id, x, y);
        placed.push({ y, h });
        next = y + h + D.gap;
        rest.splice(rest.indexOf(e), 1);
      }
    }
    const top = Math.min(...placed.map((p) => p.y)) - D.head,
      bottom = Math.max(...placed.map((p) => p.y + p.h)) + D.pad;
    const w = Math.ceil(Math.max(colW, titleW(b))) + 2 * D.pad;
    cv.put({ id: b.id, type: "box", kind: "shared", x: x - D.pad, y: top, w, h: bottom - top });
    bottomOfLast = bottom;
  }
}

/** 部分の IR: keep を満たす実体と、両端がその中にある関係 */
function subIR(ir, keep) {
  const entities = new Map([...ir.entities].filter(([, e]) => keep(e)));
  return Object.assign({}, ir, {
    entities,
    relations: ir.relations.filter((r) => entities.has(r.from) && entities.has(r.to)),
  });
}

/** リージョン 1 つの中身（左上が 0, 0 のリージョンの枠まで）。1 アカウント・1 リージョンの図と同じ手順で、入口（グローバル）を置く前に並べる */
function layoutRegion(ir, region, collapsed) {
  const D = DIM;
  const sub = subIR(ir, (e) => e.inRegion === region.id || e.zone === "onprem" || e.kind === "onprem");
  const cv = makeCanvas();
  const grid = flowGrid(sub);
  const { anchorY, hubY } = placeVpcsAndHub(sub, cv, collapsed, grid);
  for (const [id, c] of grid.cells)
    cv.card(id, D.pad + c.col * (D.nodeW + D.big), D.head + D.pad + c.row * (D.nodeH + D.gap * 2));
  const ownerX = (id) => cv.cx(id) ?? cv.cx(ancestors(sub, id).find((a) => cv.pos.has(a)));
  const reg = [...sub.entities.values()]
    .filter((e) => e.zone === "regional" && !grid.cells.has(e.id))
    .map((e) => ({
      e,
      w: D.nodeW,
      want: mean(
        neighbors(sub, e.id)
          .map(ownerX)
          .filter((x) => x !== null),
      ),
    }));
  for (const r of pack(reg, D.pad, D.gap)) cv.card(r.e.id, r.x, D.head + D.pad + gridHeight(grid));
  // 上の段（流れの格子・リージョンのサービス）が無いリージョンは、空いた分だけ中身を上へ詰める
  const lift = cv.nodes.length ? Math.min(...cv.nodes.map((n) => n.y)) - D.head - D.pad : 0;
  for (const n of cv.nodes) n.y -= lift;
  const w = Math.max(D.nodeW + 2 * D.pad, ...cv.nodes.map((n) => n.x + n.w)) + D.pad;
  const h = Math.max(D.head + D.nodeH + D.pad, ...cv.nodes.map((n) => n.y + n.h)) + D.pad;
  cv.put({ id: region.id, type: "box", kind: "region", x: 0, y: 0, w, h });
  // VPC の無いリージョンは、入口（グローバルの列）をリージョンの上の段にそろえる
  const hasVpc = [...sub.entities.values()].some((e) => e.kind === "vpc");
  return { cv, anchorY: hasVpc ? anchorY - lift : D.head + D.pad, hubY: hubY - lift, w, h };
}

/** 複数のアカウント・リージョン: 同じアカウントのリージョンは横に並べて上をそろえ、グローバルの列をアカウントの左に置き、
 *  アカウントは縦に並べる。利用者と社内 DC は全体の左の列、共有元の枠は右の列。線は全体の IR で引く */
function layoutMulti(ir, collapsed) {
  const D = DIM,
    all = [...ir.entities.values()];
  const cv = makeCanvas();
  let y0 = 0,
    first = null;
  for (const acct of all.filter((e) => e.kind === "account")) {
    const acv = makeCanvas();
    let x = 0,
      anchor = null;
    for (const region of all.filter((e) => e.kind === "region" && e.parent === acct.id)) {
      const r = layoutRegion(ir, region, collapsed);
      for (const n of r.cv.nodes) acv.put(Object.assign({}, n, { x: n.x + x }));
      if (!anchor) anchor = { anchorY: r.anchorY, hubY: r.hubY };
      x += r.w + D.big;
    }
    const asub = subIR(ir, (e) => e.inAccount === acct.id);
    const { glob } = placeGlobal(asub, acv, anchor ? anchor.anchorY : D.head);
    const gTop = Math.min(0, ...glob.map((e) => acv.pos.get(e.id).y));
    const left = Math.min(...acv.nodes.map((n) => n.x)) - D.pad,
      top = gTop - D.head - D.pad;
    const right = Math.max(...acv.nodes.map((n) => n.x + n.w)) + D.pad,
      bottom = Math.max(...acv.nodes.map((n) => n.y + n.h)) + D.pad;
    acv.put({ id: acct.id, type: "box", kind: "account", x: left, y: top, w: right - left, h: bottom - top });
    // アカウントの枠の左を 0 にそろえ、前のアカウントの下に置く
    const dx = -left,
      dy = y0 - top;
    for (const n of acv.nodes) cv.put(Object.assign({}, n, { x: n.x + dx, y: n.y + dy }));
    if (!first && anchor) first = { anchorY: anchor.anchorY + dy, hubY: anchor.hubY + dy };
    y0 += bottom - top + D.big;
  }
  placeShared(ir, cv);
  const ox = Math.min(...cv.nodes.map((n) => n.x)) - D.big - D.nodeW - D.pad;
  // 利用者は、つながる相手（入口）の高さに。相手が無ければ最初のアカウントの入口の高さ
  const userY = mean(
    all
      .filter((e) => e.zone === "outside")
      .flatMap((e) => neighbors(ir, e.id))
      .map((n) => cv.pos.get(n)?.y)
      .filter((y) => y !== undefined),
  );
  placeOutside(ir, cv, ox, userY ?? (first ? first.anchorY : 0), first ? first.hubY : 0);
  return finish(ir, cv);
}

/** 関係を線にする: 端が閉じた VPC の中なら VPC に付け替え、同じ端・同じ種類の関係を 1 本にまとめる */
function mergeEdges(ir, pos) {
  const visible = (id) => (pos.has(id) ? id : ancestors(ir, id).find((a) => pos.has(a)));
  const edges = new Map();
  for (const r of ir.relations) {
    const s = visible(r.from),
      t = visible(r.to);
    if (!s || !t || s === t) continue;
    const key = `${r.kind}|${s}|${t}`;
    if (!edges.has(key))
      edges.set(key, { id: `e:${key}`, kind: r.kind, look: RELATION[r.kind].look, source: s, target: t, rels: [] });
    edges.get(key).rels.push(r.id);
  }
  return [...edges.values()];
}

/** 最初に閉じておく VPC: VPC が 4 つ以上なら、主の VPC（資源がいちばん多い）のほかを閉じる（全部を開くと図が広がりすぎる） */
function defaultCollapsed(ir) {
  const all = [...ir.entities.values()],
    vpcs = all.filter((e) => e.kind === "vpc" && e.zone !== "shared");
  if (vpcs.length < 4) return new Set();
  const size = (v) => all.filter((e) => e.vpc === v.id && e.kind === "resource").length;
  const main = vpcs.reduce((a, b) => (size(b) > size(a) ? b : a), vpcs[0]);
  return new Set(vpcs.filter((v) => v !== main).map((v) => v.id));
}

/** 全体を配置する。opt.collapsed は閉じる VPC の id の集合。座標は左上を (margin, margin) に寄せた絶対座標 */
function layout(ir, opt) {
  const D = DIM,
    collapsed = (opt && opt.collapsed) || new Set();
  const nRegions = [...ir.entities.values()].filter((e) => e.kind === "region").length;
  if (nRegions !== 1) return layoutMulti(ir, collapsed);
  const cv = makeCanvas();
  const grid = flowGrid(ir);
  const { anchorY: vpcAnchorY, hubY } = placeVpcsAndHub(ir, cv, collapsed, grid);
  // VPC の外でサービスどうしがつながる組は、リージョンの上に流れの格子で
  for (const [id, c] of grid.cells)
    cv.card(id, D.pad + c.col * (D.nodeW + D.big), D.head + D.pad + c.row * (D.nodeH + D.gap * 2));
  const { glob, gx, anchorY } = placeGlobal(ir, cv, vpcAnchorY);
  // ほかの VPC の外のサービス（格子の下、VPC の上の段）: つながる相手の真上に。入口を置いてから並べる（CloudFront の下の S3 を左に寄せる）
  const ownerX = (id) => cv.cx(id) ?? cv.cx(ancestors(ir, id).find((a) => cv.pos.has(a)));
  const reg = [...ir.entities.values()]
    .filter((e) => e.zone === "regional" && !grid.cells.has(e.id))
    .map((e) => ({
      e,
      w: D.nodeW,
      want: mean(
        neighbors(ir, e.id)
          .map(ownerX)
          .filter((x) => x !== null),
      ),
    }));
  for (const r of pack(reg, D.pad, D.gap)) cv.card(r.e.id, r.x, D.head + D.pad + gridHeight(grid));
  const ax = placeRegionAndAccount(ir, cv, glob, gx);
  placeShared(ir, cv);
  placeOutside(ir, cv, ax - D.big - D.nodeW, anchorY, hubY);
  return finish(ir, cv);
}

/** 置き終えた図形を左上 (margin, margin) に寄せ、線を引いて札を置く */
function finish(ir, cv) {
  const D = DIM;
  const { nodes } = cv;
  const minX = Math.min(...nodes.map((n) => n.x)),
    minY = Math.min(...nodes.map((n) => n.y));
  for (const n of nodes) {
    n.x += D.margin - minX;
    n.y += D.margin - minY;
  }
  const edges = mergeEdges(ir, cv.pos);
  routeAll(nodes, edges, ir);
  placeLabels(ir, nodes, edges);
  return {
    nodes,
    edges,
    w: Math.max(...nodes.map((n) => n.x + n.w)) + D.margin,
    h: Math.max(...nodes.map((n) => n.y + n.h)) + D.margin,
  };
}
