// awsdiagram の核 6/6: 配置の検査（checkLayout）と、外へ見せる名前（globalThis.AwsCore）。
// core/ のファイルは名前の順につないで 1 つの関数に包んで読む（build.py と load_core.mjs）。ファイルどうしは同じ名前の空間を共有する

/** 配置の検査: アイコンと帯が重ならない・親の箱に収まる・線は水平と垂直だけで、図形を通らない。数は交差と重なり */
function checkLayout(ir, lay) {
  const bad = [];
  const pos = new Map(lay.nodes.map((n) => [n.id, n]));
  const solid = lay.nodes.filter(isSolid);
  const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  for (let i = 0; i < solid.length; i++)
    for (let j = i + 1; j < solid.length; j++)
      if (hit(solid[i], solid[j])) bad.push(`重なり: ${solid[i].id} と ${solid[j].id}`);
  const boxes = lay.nodes.filter((n) => n.type === "box");
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i],
        b = boxes[j];
      const inside = (p, q) => p.x >= q.x && p.y >= q.y && p.x + p.w <= q.x + q.w && p.y + p.h <= q.y + q.h;
      if (hit(a, b) && !inside(a, b) && !inside(b, a)) bad.push(`グループの重なり: ${a.id} と ${b.id}`);
    }
  for (const n of lay.nodes) {
    const e = ir.entities.get(n.id);
    const p = e && e.parent && pos.get(e.parent);
    if (p && (n.x < p.x || n.y < p.y || n.x + n.w > p.x + p.w || n.y + n.h > p.y + p.h))
      bad.push(`はみ出し: ${n.id} が ${p.id} の外`);
  }
  let cross = 0,
    over = 0;
  const all = lay.edges.map((e) => segs(e.points));
  lay.edges.forEach((ed, i) => {
    for (const end of [ed.source, ed.target]) if (!pos.has(end)) bad.push(`線の端が描かれていない: ${ed.id}`);
    for (const [[ax, ay], [bx, by]] of all[i]) if (ax !== bx && ay !== by) bad.push(`斜めの線: ${ed.id}`);
    const S = pos.get(ed.source),
      T = pos.get(ed.target);
    const through = solid.filter((n) => n !== S && n !== T && all[i].some((s) => hitsRect(s, n, 0)));
    if (through.length) bad.push(`線が図形を通る: ${ed.id}（${through.map((n) => n.id).join("・")}）`);
    // 交差と重なりは端を共有しない線どうしだけを数える（同じ端から出る線は束ねて幹線にする。分かれ目は交差ではない）
    for (let j = i + 1; j < all.length; j++) {
      const o = lay.edges[j];
      if ([o.source, o.target].some((x) => x === ed.source || x === ed.target)) continue;
      for (const s of all[i])
        for (const t of all[j]) {
          const k = relate(s, t);
          if (k === "cross") cross++;
          else if (k === "overlap") over++;
        }
    }
  });
  return { bad, cross, over };
}

/** @type {any} */ (globalThis).AwsCore = {
  SERVICE,
  GROUP,
  RELATION,
  LOOK,
  DIM,
  AGG_MIN,
  InputError,
  buildIR,
  aggregate,
  focusAccount,
  defaultCollapsed,
  layout,
  toDrawio,
  wrapKeepAll,
  checkLayout,
  ancestors,
  alongPath,
};
