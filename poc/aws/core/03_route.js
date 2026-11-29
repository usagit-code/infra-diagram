// awsdiagram の核 3/6: 線の引き回し: 格子を作り、図形を避けて A* で引く（routeAll）。
// core/ のファイルは名前の順につないで 1 つの関数に包んで読む（build.py と load_core.mjs）。ファイルどうしは同じ名前の空間を共有する

/* ---------- 線の引き回し: 図形の縁から少し離した線で格子を作り、水平と垂直の線だけで A* で引く ----------
 * 費用 = 長さ + 折れ（DS-CHART-029: 折れを少なく）+ 先に引いた線との交差（DS-CHART-018）+ 重なり（同じ端を持つ線どうしは束ねてよい）。
 * 図形（アイコンと帯）は通らない。グループの枠は通ってよい（枠をまたぐのは VPC の中と外をつなぐ線の意味そのもの）。
 * 枠に沿って走る分は長さを (1 + hug) 倍に数え（線と枠を見分けられない）、線の端を含まないグループの見出しを通ると head を足す */

const ROUTE = { margin: 12, bend: 30, cross: 200, overlap: 400, share: 0.6, foreign: 1, hug: 1, head: 120 };
/** 線が避ける図形: アイコンと帯と、閉じた VPC（1 枚の札。見出しの上を線が走らない） */
const isSolid = (n) => n.type !== "box" || n.collapsed;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const center = (n) =>
  n.type === "card" ? { x: n.x + n.w / 2, y: n.y + DIM.icon / 2 } : { x: n.x + n.w / 2, y: n.y + n.h / 2 };

/** 図形の 4 辺の口。カードはアイコンの縁、帯と箱は相手の中心に近い位置（辺の端から 20 内側まで）。stub は格子に乗る点 */
function ports(n, other) {
  const m = ROUTE.margin,
    o = center(other);
  if (n.type === "card") {
    const c = center(n),
      h = DIM.icon / 2;
    return [
      { p: [c.x + h, c.y], s: [n.x + n.w + m, c.y], d: [1, 0] },
      { p: [c.x - h, c.y], s: [n.x - m, c.y], d: [-1, 0] },
      { p: [c.x, n.y], s: [c.x, n.y - m], d: [0, -1] },
      { p: [c.x, n.y + n.h], s: [c.x, n.y + n.h + m], d: [0, 1] },
    ];
  }
  // 閉じた VPC（小さい札）は辺の中央から。開いたグループは相手の位置に寄せる（大きな枠の端から真っすぐ出る）
  const y = n.collapsed ? Math.round(n.y + n.h / 2) : Math.round(clamp(o.y, n.y + 20, n.y + n.h - 20));
  const x = n.collapsed ? Math.round(n.x + n.w / 2) : Math.round(clamp(o.x, n.x + 20, n.x + n.w - 20));
  const sides = [
    { p: [n.x + n.w, y], s: [n.x + n.w + m, y], d: [1, 0] },
    { p: [n.x, y], s: [n.x - m, y], d: [-1, 0] },
  ];
  const ends = [
    { p: [x, n.y], s: [x, n.y - m], d: [0, -1] },
    { p: [x, n.y + n.h], s: [x, n.y + n.h + m], d: [0, 1] },
  ];
  if (!n.collapsed) return [...sides, ...ends];
  // 閉じた VPC: 相手が横に並ぶときだけ横の辺から、上下にあるときは上下の辺の中央から入る（下の段へ幹線から真っすぐ下ろす）
  const beside = o.y >= n.y && o.y <= n.y + n.h,
    above = o.x >= n.x && o.x <= n.x + n.w;
  return [...(beside ? sides : []), ...(!beside || above ? ends : [])];
}

/** 最小ヒープ（A* の開いた集合）。鍵と値を別の配列に持つ（組の配列を作らない）。並べ替えの比べ方は組の配列のときと同じ */
class Heap {
  constructor() {
    this.k = [];
    this.v = [];
  }
  push(key, val) {
    const k = this.k,
      v = this.v;
    k.push(key);
    v.push(val);
    for (let i = k.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [k[p], k[i]] = [k[i], k[p]];
      [v[p], v[i]] = [v[i], v[p]];
      i = p;
    }
  }
  /** いちばん小さい鍵の値を取り出す */
  pop() {
    const k = this.k,
      v = this.v,
      top = v[0],
      lk = k.pop(),
      lv = v.pop();
    if (k.length) {
      k[0] = lk;
      v[0] = lv;
      for (let i = 0; ; ) {
        const l = 2 * i + 1,
          r = l + 1;
        let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
  get size() {
    return this.k.length;
  }
}

/** A* の作業領域: 状態（格子の点 × 向き）ごとの距離と一つ前の状態。線ごとに配列を作り直さず、seen の世代で未訪問を見分ける。
 *  prev は一つ前の状態（0 以上）か、出る口の番号 qi を -(qi + 1) で持つ */
function makeSearchBuf(grid) {
  const n = grid.NX * grid.NY * 4;
  return { dist: new Float64Array(n), prev: new Int32Array(n), seen: new Uint32Array(n), gen: 0 };
}

/** 同じ点・一直線の中間の点を落とす */
function simplify(pts) {
  const p = pts
    .map(([x, y]) => [Math.round(x), Math.round(y)])
    .filter((q, i, a) => i === 0 || q[0] !== a[i - 1][0] || q[1] !== a[i - 1][1]);
  return p.filter(
    (q, i) =>
      i === 0 ||
      i === p.length - 1 ||
      !((p[i - 1][0] === q[0] && q[0] === p[i + 1][0]) || (p[i - 1][1] === q[1] && q[1] === p[i + 1][1])),
  );
}
const segs = (pts) => pts.slice(1).map((q, i) => [pts[i], q]);
/** 軸に沿った線分が四角の内側（m だけ太らせる）を通るか */
function hitsRect([[ax, ay], [bx, by]], r, m) {
  const x0 = Math.min(ax, bx),
    x1 = Math.max(ax, bx),
    y0 = Math.min(ay, by),
    y1 = Math.max(ay, by);
  return x0 < r.x + r.w + m && x1 > r.x - m && y0 < r.y + r.h + m && y1 > r.y - m;
}
/** 2 本の線分の関係: 直交して交わる（cross）か、同じ線の上で重なる（overlap）か */
function relate([[a0, a1], [b0, b1]], [[c0, c1], [d0, d1]]) {
  const aH = a1 === b1,
    cH = c1 === d1;
  const inside = (v, p, q) => v > Math.min(p, q) && v < Math.max(p, q);
  if (aH !== cH) {
    const [h, v] = aH
      ? [
          [a0, a1, b0],
          [c0, c1, d1],
        ]
      : [
          [c0, c1, d0],
          [a0, a1, b1],
        ];
    return inside(v[0], h[0], h[2]) && inside(h[1], v[1], v[2]) ? "cross" : null;
  }
  if (aH && a1 === c1)
    return Math.min(Math.max(a0, b0), Math.max(c0, d0)) - Math.max(Math.min(a0, b0), Math.min(c0, d0)) > 2
      ? "overlap"
      : null;
  if (!aH && a0 === c0)
    return Math.min(Math.max(a1, b1), Math.max(c1, d1)) - Math.max(Math.min(a1, b1), Math.min(c1, d1)) > 2
      ? "overlap"
      : null;
  return null;
}

const DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** 並んだ数の列 a で、v より大きい（gt）か v 以上（ge）の最初の位置 */
function firstOver(a, v, inclusive) {
  let lo = 0,
    hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (inclusive ? a[mid] >= v : a[mid] > v) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** 格子: 図形の縁の外 margin・口の座標・外周に線を引き、間の広いところには中線を足す（並ぶ線が同じ溝を取り合わないように）。
 *  格子の辺の番号は左か上の点の番号（id）。blocked は図形を通る辺で、図形ごとに触れる辺の範囲を二分探索で求めて先に印を付ける
 *  （辺ごとに全部の図形と比べると、大規模の見本で 1,600 万回の比較になった） */
function buildGrid(nodes, portLists, hints = []) {
  const m = ROUTE.margin;
  const solid = nodes.filter(isSolid);
  const X = new Set(),
    Y = new Set();
  for (const n of solid) {
    X.add(n.x - m);
    X.add(n.x + n.w + m);
    Y.add(n.y - m);
    Y.add(n.y + n.h + m);
  }
  // グループの枠と見出しの両側にも線を引く（枠に沿わず、見出しを避けて通る道を用意する）
  for (const r of hints) {
    X.add(r.x - m);
    X.add(r.x + r.w + m);
    Y.add(r.y - m);
    Y.add(r.y + r.h + m);
  }
  for (const q of portLists.flat()) {
    X.add(q.s[0]);
    Y.add(q.s[1]);
  }
  X.add(Math.min(...nodes.map((n) => n.x)) - 3 * m);
  X.add(Math.max(...nodes.map((n) => n.x + n.w)) + 3 * m);
  Y.add(Math.min(...nodes.map((n) => n.y)) - 3 * m);
  Y.add(Math.max(...nodes.map((n) => n.y + n.h)) + 3 * m);
  const thicken = (S) => {
    const v = [...S].sort((a, b) => a - b);
    for (let i = 1; i < v.length; i++) if (v[i] - v[i - 1] > 3 * m) S.add(Math.round((v[i] + v[i - 1]) / 2));
    return [...S].sort((a, b) => a - b);
  };
  const xs = thicken(X),
    ys = thicken(Y),
    NX = xs.length,
    NY = ys.length;
  const id = (i, j) => i * NY + j;
  /** 四角 L < x < R・A < y < B に触れる格子の辺（hitsRect と同じ判定）を f(辺の番号) に渡す。
   *  parts は "h"（水平の辺）・"v"（垂直の辺）・"hv"。closed なら、辺の向きに直交する側の境界の上の辺も含める */
  const eachEdgeIn = (L, R, A, B, parts, f, closed = false) => {
    if (parts.includes("h")) {
      // 水平の辺 (i, j)–(i + 1, j): A < ys[j] < B、xs[i] < R、xs[i + 1] > L
      const j0 = firstOver(ys, A, closed),
        j1 = firstOver(ys, B, !closed);
      const i0 = Math.max(0, firstOver(xs, L, false) - 1),
        i1 = Math.min(NX - 1, firstOver(xs, R, true));
      for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) f(id(i, j));
    }
    if (parts.includes("v")) {
      // 垂直の辺 (i, j)–(i, j + 1): L < xs[i] < R、ys[j] < B、ys[j + 1] > A
      const i0 = firstOver(xs, L, closed),
        i1 = firstOver(xs, R, !closed);
      const j0 = Math.max(0, firstOver(ys, A, false) - 1),
        j1 = Math.min(NY - 1, firstOver(ys, B, true));
      for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) f(id(i, j));
    }
  };
  const blockH = new Uint8Array(NX * NY),
    blockV = new Uint8Array(NX * NY),
    mm = m - 1;
  for (const r of solid) {
    eachEdgeIn(r.x - mm, r.x + r.w + mm, r.y - mm, r.y + r.h + mm, "h", (k) => {
      blockH[k] = 1;
    });
    eachEdgeIn(r.x - mm, r.x + r.w + mm, r.y - mm, r.y + r.h + mm, "v", (k) => {
      blockV[k] = 1;
    });
  }
  const blocked = (i, j, horiz) => (horiz ? blockH : blockV)[id(i, j)] === 1;
  return {
    xs,
    ys,
    NX,
    NY,
    id,
    blocked,
    eachEdgeIn,
    xi: new Map(xs.map((v, i) => [v, i])),
    yi: new Map(ys.map((v, i) => [v, i])),
  };
}

/** 引いた線が使った格子の辺と通った点。次の線の費用（重なり・交差）に使う。同じ端を持つ線どうしは束ねてよい */
function makeUsage(grid) {
  // 格子の辺（used）と点（pass）ごとの、そこを通った線の一覧。番号で引く配列（Map より速い）
  const NN = grid.NX * grid.NY;
  const usedH = new Array(NN),
    usedV = new Array(NN),
    passH = new Array(NN),
    passV = new Array(NN);
  const mark = (arr, k, e) => {
    (arr[k] ||= []).push(e);
  };
  return {
    stepCost(e, i, j, ni, nj, horiz) {
      const shares = (list) =>
        list.every(
          (o) => o.source === e.source || o.target === e.target || o.source === e.target || o.target === e.source,
        );
      const used = (horiz ? usedH : usedV)[horiz ? grid.id(Math.min(i, ni), j) : grid.id(i, Math.min(j, nj))];
      let c = horiz ? Math.abs(grid.xs[ni] - grid.xs[i]) : Math.abs(grid.ys[nj] - grid.ys[j]);
      // 同じ端を持つ線どうしは束ねる（幹線の上を通るほど安い。share は長さに掛ける割合）。端の違う線との重なりは避ける
      if (used) c = shares(used) ? c * ROUTE.share : c + ROUTE.overlap;
      const across = (horiz ? passV : passH)[grid.id(ni, nj)];
      if (across && !shares(across)) c += ROUTE.cross;
      return c;
    },
    record(e, cells) {
      const { NY, id } = grid;
      for (let k = 1; k < cells.length; k++) {
        const a = cells[k - 1],
          b = cells[k],
          ai = Math.floor(a / NY),
          aj = a % NY,
          bi = Math.floor(b / NY),
          bj = b % NY;
        if (aj === bj) {
          mark(usedH, id(Math.min(ai, bi), aj), e);
          mark(passH, a, e);
          mark(passH, b, e);
        } else {
          mark(usedV, id(ai, Math.min(aj, bj)), e);
          mark(passV, a, e);
          mark(passV, b, e);
        }
      }
    },
  };
}

/** 1 本の線を A* で探す。状態は（格子の点, 向き）。出る口の stub から始め、着く口の stub に向き（口の外向きの逆）で入ると折れが要らない。
 *  見つかれば通った格子の点の列と、使った出る口・着く口の番号を返す */
function searchPath(grid, sp, tp, goalCenter, stepCost, buf) {
  const { xs, ys, NX, NY, id, xi, yi } = grid;
  const { dist, prev, seen } = buf,
    gen = ++buf.gen;
  const distOf = (s) => (seen[s] === gen ? dist[s] : Infinity);
  const goal = new Map();
  tp.forEach((q, qi) => {
    if (xi.has(q.s[0]) && yi.has(q.s[1])) goal.set(id(xi.get(q.s[0]), yi.get(q.s[1])), qi);
  });
  const h = (i, j) => Math.abs(xs[i] - goalCenter.x) + Math.abs(ys[j] - goalCenter.y) * 0.5;
  const heap = new Heap();
  sp.forEach((q, qi) => {
    const i = xi.get(q.s[0]),
      j = yi.get(q.s[1]);
    if (i === undefined || j === undefined) return;
    const st = id(i, j) * 4 + DIRS.findIndex(([a, b]) => a === q.d[0] && b === q.d[1]);
    seen[st] = gen;
    dist[st] = 0;
    prev[st] = -(qi + 1);
    heap.push(h(i, j), st);
  });
  let found = null;
  while (heap.size) {
    const st = heap.pop();
    const node = st >> 2,
      di = st & 3,
      i = Math.floor(node / NY),
      j = node % NY,
      g = dist[st];
    if (goal.has(node)) {
      const q = tp[goal.get(node)],
        inDir = DIRS[di];
      const extra = inDir[0] === -q.d[0] && inDir[1] === -q.d[1] ? 0 : ROUTE.bend;
      if (!found || g + extra < found.cost) found = { st, cost: g + extra, qi: goal.get(node) };
    }
    if (found && g >= found.cost) break;
    for (let nd = 0; nd < 4; nd++) {
      const [dx, dy] = DIRS[nd];
      if (dx === -DIRS[di][0] && dy === -DIRS[di][1]) continue;
      const ni = i + dx,
        nj = j + dy;
      if (ni < 0 || nj < 0 || ni >= NX || nj >= NY) continue;
      const horiz = dx !== 0;
      if (grid.blocked(horiz ? Math.min(i, ni) : i, horiz ? j : Math.min(j, nj), horiz)) continue;
      const ng = g + stepCost(i, j, ni, nj, horiz) + (nd === di ? 0 : ROUTE.bend);
      const ns = id(ni, nj) * 4 + nd;
      if (ng < distOf(ns)) {
        seen[ns] = gen;
        dist[ns] = ng;
        prev[ns] = st;
        heap.push(ng + h(ni, nj), ns);
      }
    }
  }
  if (!found) return null;
  const cells = [];
  let st = found.st;
  for (; prev[st] >= 0; st = prev[st]) cells.push(st >> 2);
  cells.push(st >> 2);
  return { cells: cells.reverse(), from: -prev[st] - 1, to: found.qi };
}

/** 札の位置: いちばん長い区間の中点（折れ点に札を置かない。DS-CHART-019） */
function labelPoint(pts) {
  const longest = segs(pts).reduce(
    (mx, s) => {
      const l = Math.abs(s[1][0] - s[0][0]) + Math.abs(s[1][1] - s[0][1]);
      return l > mx.l ? { l, s } : mx;
    },
    { l: -1, s: null },
  ).s;
  return [(longest[0][0] + longest[1][0]) / 2, (longest[0][1] + longest[1][1]) / 2];
}

/** 全部の線を引く。流れと接続を先に（近い順）、選んだときだけ出す点線を後に。各線に points（折れ点）と labelAt を足す */
function routeAll(nodes, edges, ir) {
  const pos = new Map(nodes.map((n) => [n.id, n]));
  const P = new Map(
    edges.map((e) => [
      e.id,
      { s: ports(pos.get(e.source), pos.get(e.target)), t: ports(pos.get(e.target), pos.get(e.source)) },
    ]),
  );
  // 開いたグループの枠と見出し（アイコンと名前の行）。線は枠に沿って走らず（枠と見分けられない）、見出しを通らない
  const open = nodes.filter((n) => n.type === "box" && !n.collapsed);
  const heads = occupiedRects(ir, open).map((r, k) => ({ ...r, id: open[k].id }));
  const grid = buildGrid(
    nodes,
    [...P.values()].flatMap(({ s, t }) => [s, t]),
    [...open, ...heads],
  );
  const usage = makeUsage(grid),
    buf = makeSearchBuf(grid);
  const shutBoxes = nodes.filter((n) => n.collapsed);
  // 枠に沿う辺（hugH・hugV）と、辺が通る見出し（headH・headV）に、グループごとに触れる辺の範囲で先に印を付ける。
  // 枠に沿うのは枠の線から margin 未満。閉じた VPC の上下の口の線の上を横に走る辺も同じ（幹線が VPC のすぐ上を這わない。margin ちょうども含む）
  const M = ROUTE.margin,
    NN = grid.NX * grid.NY;
  const hugH = new Uint8Array(NN),
    hugV = new Uint8Array(NN),
    headH = new Array(NN),
    headV = new Array(NN);
  const setH = (k) => {
      hugH[k] = 1;
    },
    setV = (k) => {
      hugV[k] = 1;
    };
  for (const r of shutBoxes)
    for (const y of [r.y, r.y + r.h]) grid.eachEdgeIn(r.x, r.x + r.w, y - M, y + M, "h", setH, true);
  for (const r of open) {
    for (const y of [r.y, r.y + r.h]) grid.eachEdgeIn(r.x, r.x + r.w, y - M, y + M, "h", setH);
    for (const x of [r.x, r.x + r.w]) grid.eachEdgeIn(x - M, x + M, r.y, r.y + r.h, "v", setV);
  }
  const add = (arr, rid) => (k) => {
    (arr[k] ||= []).push(rid);
  };
  for (const r of heads) {
    grid.eachEdgeIn(r.x - 2, r.x + r.w + 2, r.y - 2, r.y + r.h + 2, "h", add(headH, r.id));
    grid.eachEdgeIn(r.x - 2, r.x + r.w + 2, r.y - 2, r.y + r.h + 2, "v", add(headV, r.id));
  }
  // 見出しの費用は、線の端を含まないグループの見出しだけ（自分のサブネットへ上から入る線は見出しの脇を通ってよい）
  const softCost = (mine) => (i, j, ni, nj, horiz) => {
    const k = horiz ? grid.id(Math.min(i, ni), j) : grid.id(i, Math.min(j, nj));
    const len = horiz ? Math.abs(grid.xs[ni] - grid.xs[i]) : Math.abs(grid.ys[nj] - grid.ys[j]);
    const hd = (horiz ? headH : headV)[k];
    return ((horiz ? hugH : hugV)[k] ? ROUTE.hug * len : 0) + (hd && hd.some((id) => !mine.has(id)) ? ROUTE.head : 0);
  };
  // どちらの端も含まない開いた VPC の中を通る分は、長さを (1 + foreign) 倍に数える（関係の無い VPC を貫かず外を回る）。
  // 格子の辺の片方の点でも中にあれば数える（角を少し削って入る線も、関係の無い VPC に食い込まない）
  const vboxes = nodes.filter((n) => n.kind === "vpc" && !n.collapsed).slice(0, 31);
  const inBox = (b, x, y) => x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h;
  // 格子の点ごとに、中にある開いた VPC の印（ビット）を先に付ける
  const masks = new Int32Array(NN);
  vboxes.forEach((b, bi) => {
    const i0 = firstOver(grid.xs, b.x, false),
      i1 = firstOver(grid.xs, b.x + b.w, true);
    const j0 = firstOver(grid.ys, b.y, false),
      j1 = firstOver(grid.ys, b.y + b.h, true);
    for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) masks[grid.id(i, j)] |= 1 << bi;
  });
  const maskAt = (i, j) => masks[grid.id(i, j)];
  const ownMask = (e) =>
    [e.source, e.target].reduce((m, id) => {
      const c = center(pos.get(id));
      return vboxes.reduce((mm, b, bi) => (inBox(b, c.x, c.y) ? mm | (1 << bi) : mm), m);
    }, 0);
  const foreignCost = (own, i, j, ni, nj, horiz) =>
    (maskAt(i, j) | maskAt(ni, nj)) & ~own
      ? ROUTE.foreign * (horiz ? Math.abs(grid.xs[ni] - grid.xs[i]) : Math.abs(grid.ys[nj] - grid.ys[j]))
      : 0;
  const dist = (e) => {
    const s = center(pos.get(e.source)),
      t = center(pos.get(e.target));
    return Math.abs(s.x - t.x) + Math.abs(s.y - t.y);
  };
  // 閉じた VPC 3 つ以上へ線を出す図形（Transit Gateway など）の線は、遠い VPC から先に引く。近い VPC の線は先に引いた幹線に乗って枝分かれする
  const shutEnd = (e) => [e.source, e.target].find((id) => pos.get(id).collapsed);
  const fan = new Map();
  for (const e of edges) {
    const s = e.look !== "overlay" && shutEnd(e);
    if (s) {
      const o = s === e.source ? e.target : e.source;
      fan.set(o, (fan.get(o) || 0) + 1);
    }
  }
  const trunk = (e) => {
    const s = e.look !== "overlay" && shutEnd(e);
    return s && fan.get(s === e.source ? e.target : e.source) >= 3;
  };
  const key = (e) => (trunk(e) ? -dist(e) - 1e6 : dist(e));
  const order = [...edges].sort(
    (a, b) => Number(a.look === "overlay") - Number(b.look === "overlay") || key(a) - key(b) || (a.id < b.id ? -1 : 1),
  );
  for (const e of order) {
    const { s: sp, t: tp } = P.get(e.id);
    const own = ownMask(e);
    const mine = new Set([e.source, e.target].flatMap((id) => [id, ...ancestors(ir, id)]));
    const sc = softCost(mine);
    const path = searchPath(
      grid,
      sp,
      tp,
      center(pos.get(e.target)),
      (...a) => usage.stepCost(e, ...a) + foreignCost(own, ...a) + sc(...a),
      buf,
    );
    if (path) {
      e.points = simplify([
        sp[path.from].p,
        ...path.cells.map((c) => [grid.xs[Math.floor(c / grid.NY)], grid.ys[c % grid.NY]]),
        tp[path.to].p,
      ]);
      usage.record(e, path.cells);
    } else {
      const a = center(pos.get(e.source)),
        b = center(pos.get(e.target));
      e.points = simplify([
        [a.x, a.y],
        [b.x, a.y],
        [b.x, b.y],
      ]);
    }
    e.labelAt = labelPoint(e.points);
  }
}
