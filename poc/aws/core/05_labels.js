// awsdiagram の核 5/6: 線の札の置き場所（placeLabels）。
// core/ のファイルは名前の順につないで 1 つの関数に包んで読む（build.py と load_core.mjs）。ファイルどうしは同じ名前の空間を共有する

/* ---------- 線の札: 線の脇（水平の線は上か下、垂直の線は右か左）で、アイコン・文字・グループの見出し・ほかの札と重ならない所に置く ----------
 * 線の上に重ねると線が文字を貫いて読めない（線が札より上に描かれる場合もある）。折れ点は避ける（DS-CHART-019）。
 * 幅は文字数から見積もる（全角は文字の大きさ、半角は 0.6 倍）。見積もりは画面のテストで実寸と比べる */

const LABEL = { font: 11, padX: 6, lineH: 15, padY: 2, gap: 4, clear: 2 };
const textW = (s, size) => [...s].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2000 ? size : size * 0.6), 0);

/** 線の札の文字: 先頭の関係の内容。まとめた線は「ほか n」を足す */
function edgeText(ir, ed) {
  const labels = [...new Set(ed.rels.map((id) => ir.relations.find((r) => r.id === id).label))];
  if (labels.length === 1) return ed.rels.length > 1 ? `${labels[0]}（${ed.rels.length} 件）` : labels[0];
  return `${labels[0]} ほか ${labels.length - 1}`;
}

/** 2 行に分ける位置: 全角の括弧の前か、真ん中にいちばん近い空白・「・」・「の」の後（語の途中で切らない。DS-TYPE-014）。分けられなければ null */
function splitLabel(s) {
  const cuts = [];
  [...s].forEach((ch, i) => {
    if (ch === "（" && i > 0) cuts.push(i);
    if ((ch === " " || ch === "・" || ch === "の") && i > 0 && i < s.length - 1) cuts.push(i + 1);
  });
  if (!cuts.length) return null;
  const half = textW(s, LABEL.font) / 2;
  const i = cuts.reduce((b, c) =>
    Math.abs(textW(s.slice(0, c), LABEL.font) - half) < Math.abs(textW(s.slice(0, b), LABEL.font) - half) ? c : b,
  );
  return [s.slice(0, i).trimEnd(), s.slice(i).trimStart()];
}

/** 図の中で札が避ける四角: カードと帯はアイコンと文字の部分だけ（余白は空き。帯の下の白い部分にも置ける）、グループは見出しの行、閉じた VPC は全体 */
function occupiedRects(ir, nodes) {
  const out = [];
  for (const n of nodes) {
    const e = ir.entities.get(n.id);
    if (n.type === "bar") {
      // 帯: 上に 10px の余白、アイコン 48px、名前と種類（帯の幅で折り返す。画面の .res.bar と同じ）
      const inner = n.w - 16,
        rows = (s, size) => Math.max(1, Math.ceil(textW(s, size) / inner));
      const textH = rows(e.label, 12) * 15 + rows(e.sub || SERVICE[e.service].ja, 11) * 14 + 8;
      out.push({ x: n.x, y: n.y, w: n.w, h: 10 + DIM.icon + 4 + textH });
    } else if (n.type === "box" && n.collapsed) out.push(n);
    else if (n.type === "card") {
      const sv = SERVICE[e.service];
      const tw = Math.min(n.w, Math.max(textW(e.label, 12) * 1.05, textW(e.sub || sv.ja, 11)) + 4);
      out.push({ x: n.x + (n.w - DIM.icon) / 2, y: n.y, w: DIM.icon, h: DIM.icon });
      out.push({ x: n.x + (n.w - tw) / 2, y: n.y + DIM.icon, w: tw, h: n.h - DIM.icon });
    } else if (n.type === "box")
      out.push({
        x: n.x,
        y: n.y,
        w: Math.min(n.w, 48 + textW(`${e?.label ?? n.label ?? ""} ${e?.sub ?? ""}`, 12)),
        h: 30,
      });
  }
  return out;
}

const overlaps = (a, b, m = 0) =>
  a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;

/** 各線に label（lines: 行の配列、box: 札の四角）と labelAt（札に最も近い線の上の点）を付ける */
function placeLabels(ir, nodes, edges) {
  const solid = occupiedRects(ir, nodes),
    placed = [],
    shared = [];
  // 並んで束ねた線は数 px ずれて走るので、線から LABEL.clear * 3 以内を同じ溝とみなす
  const near = LABEL.clear * 3;
  const onPath = (pts, [x, y]) =>
    segs(pts).some(
      ([[x0, y0], [x1, y1]]) =>
        Math.min(x0, x1) - near <= x &&
        x <= Math.max(x0, x1) + near &&
        Math.min(y0, y1) - near <= y &&
        y <= Math.max(y0, y1) + near,
    );
  const lines = edges.flatMap((e) => segs(e.points).map((s) => ({ s, id: e.id })));
  const order = [...edges].sort(
    (a, b) => Number(a.look === "overlay") - Number(b.look === "overlay") || (a.id < b.id ? -1 : 1),
  );
  for (const e of order) {
    const text = edgeText(ir, e);
    // 同じ溝を通る線が同じ文字の札をもう持っていれば、その札を共有する（同じ札を並べない）
    const same = shared.find((q) => q.text === text && onPath(e.points, q.at));
    if (same) {
      e.labelAt = same.at;
      e.label = same.label;
      continue;
    }
    const variants = [[text], splitLabel(text)].filter(Boolean);
    const byLen = segs(e.points)
      .map((s) => ({ s, l: Math.abs(s[1][0] - s[0][0]) + Math.abs(s[1][1] - s[0][1]) }))
      .sort((a, b) => b.l - a.l);
    /** @type {{ cost: number, rows: string[], box: { x: number, y: number, w: number, h: number }, s: number[][], horiz: boolean, c: number } | null} */
    let best = null;
    for (const rows of variants) {
      const w = Math.ceil(Math.max(...rows.map((r) => textW(r, LABEL.font))) + 2 * LABEL.padX),
        h = rows.length * LABEL.lineH + 2 * LABEL.padY;
      byLen.forEach(({ s, l }, rank) => {
        const [[x0, y0], [x1, y1]] = s,
          horiz = y0 === y1,
          lo = horiz ? Math.min(x0, x1) : Math.min(y0, y1),
          hi = horiz ? Math.max(x0, x1) : Math.max(y0, y1);
        const len = horiz ? w : h,
          mid = (lo + hi) / 2;
        // 線に沿った中心の候補: 真ん中、両端に寄せた所（端から折れ点の分だけ離す）と、その間を一定の間隔で
        const step = Math.max(16, (hi - lo) / 40);
        const along = [
          ...new Set(
            [
              mid,
              lo + len / 2 + 8,
              hi - len / 2 - 8,
              ...Array.from({ length: Math.floor((hi - lo) / step) + 1 }, (_, i) => lo + i * step),
            ].map(Math.round),
          ),
        ];
        // 脇（-1 / 1）は線から 1〜3 段離した所まで。どれも空きが無ければ、線をまたいで置く（0。背景で線を隠す）
        const cands = [];
        for (const c of along)
          for (const side of [-1, 1, 0])
            for (const tier of side === 0 ? [0] : [0, 1, 2]) {
              const off = LABEL.gap + tier * (LABEL.lineH + 4);
              const box = horiz
                ? { x: c - w / 2, y: side < 0 ? y0 - off - h : side > 0 ? y0 + off : y0 - h / 2, w, h }
                : { x: side > 0 ? x0 + off : side < 0 ? x0 - off - w : x0 - w / 2, y: c - h / 2, w, h };
              cands.push({ c, side, tier, box });
            }
        // 候補の札がすべて入る四角に触れる図形・札・線だけを先に選ぶ（札に触れるものはこの四角にも触れるので、結果は全部と比べたときと同じ。
        // 候補ごとに全部と比べると、大規模の見本で 5,400 万回の比較になった）
        const x0b = Math.min(...cands.map((q) => q.box.x)),
          y0b = Math.min(...cands.map((q) => q.box.y));
        const all = {
          x: x0b,
          y: y0b,
          w: Math.max(...cands.map((q) => q.box.x + q.box.w)) - x0b,
          h: Math.max(...cands.map((q) => q.box.y + q.box.h)) - y0b,
        };
        const nearSolid = solid.filter((r) => overlaps(all, r, LABEL.clear)),
          nearPlaced = placed.filter((r) => overlaps(all, r, LABEL.clear));
        const nearLines = lines.filter((q) => q.id !== e.id && hitsRect(q.s, all, 0));
        for (const { c, side, tier, box } of cands) {
          if (
            nearSolid.some((r) => overlaps(box, r, LABEL.clear)) ||
            nearPlaced.some((r) => overlaps(box, r, LABEL.clear))
          )
            continue;
          const crossing = nearLines.filter((q) => hitsRect(q.s, box, 0)).length;
          const cost =
            (side === 0 ? 300 : 0) +
            tier * 40 +
            crossing * 100 +
            rank * 20 +
            Math.abs(c - mid) / 10 +
            (side > 0 ? 1 : 0);
          if (!best || cost < best.cost) best = { cost, rows, box, s, horiz, c };
        }
      });
      if (best && best.cost < 300) break;
    }
    if (best) {
      const [[x0, y0], [x1, y1]] = best.s,
        clamp = (v, a, b) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), v));
      e.labelAt = best.horiz ? [clamp(best.c, x0, x1), y0] : [x0, clamp(best.c, y0, y1)];
      e.label = { lines: best.rows, box: best.box };
    } else {
      // 空きが無いときは線の上（いちばん長い区間の中点）に背景つきで置く
      const rows = variants[variants.length - 1],
        w = Math.ceil(Math.max(...rows.map((r) => textW(r, LABEL.font))) + 2 * LABEL.padX),
        h = rows.length * LABEL.lineH + 2 * LABEL.padY;
      e.label = { lines: rows, box: { x: e.labelAt[0] - w / 2, y: e.labelAt[1] - h / 2, w, h } };
    }
    placed.push(e.label.box);
    shared.push({ text, at: e.labelAt, label: e.label });
  }
}

/** 折れ線の上の点 p が、始点から何割の長さの所にあるか（0〜1） */
function alongPath(pts, p) {
  const ss = segs(pts),
    len = (s) => Math.abs(s[1][0] - s[0][0]) + Math.abs(s[1][1] - s[0][1]);
  const total = ss.reduce((a, s) => a + len(s), 0);
  let run = 0;
  for (const s of ss) {
    const [[x1, y1], [x2, y2]] = s;
    if (Math.min(x1, x2) <= p[0] && p[0] <= Math.max(x1, x2) && Math.min(y1, y2) <= p[1] && p[1] <= Math.max(y1, y2)) {
      return total ? (run + Math.abs(p[0] - x1) + Math.abs(p[1] - y1)) / total : 0.5;
    }
    run += len(s);
  }
  return 0.5;
}
