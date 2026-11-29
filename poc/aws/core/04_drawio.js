// awsdiagram の核 4/6: draw.io の XML の書き出し（toDrawio）。
// core/ のファイルは名前の順につないで 1 つの関数に包んで読む（build.py と load_core.mjs）。ファイルどうしは同じ名前の空間を共有する

/* ---------- draw.io の書き出し ---------- */

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** icons.js の data URI を draw.io の書式（";base64" を外す。";" は書式の区切りなので）にする */
const drawioImage = (uri) => uri.replace(";base64,", ",");

/** 配置（layout の戻り値）を draw.io の XML にする。アイコンは公式の SVG を埋め込む（DS-PROCESS-023・DS-CHART-031）。
 *  グループは入れ子（親からの相対座標）、線は画面と同じ折れ点を持つ。文字は Arial 12（DS-TYPE-013） */
/** s を、幅 width（文字の大きさ size で見積もる）に収まるよう、空白の後と全角の括弧の前でだけ分けた行の配列にする。
 *  1 語が幅を超えるときは、その語を 1 行にする（語の途中では切らない。DS-TYPE-014） */
function wrapKeepAll(s, width, size) {
  const words = s.split(/(?<= )|(?=（)/);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (cur && textW((cur + w).trimEnd(), size) > width) {
      lines.push(cur.trimEnd());
      cur = w.trimStart();
    } else cur += w;
  }
  if (cur) lines.push(cur.trimEnd());
  return lines;
}

/** 行が max を超えたら max 行にし、最後の行は残りをつないで幅に収まるところで「…」にする（画面の -webkit-line-clamp と同じ見え方） */
function clampLines(lines, max, width, size) {
  if (lines.length <= max) return lines;
  let last = lines.slice(max - 1).join(" ");
  while (last && textW(`${last}…`, size) > width) last = [...last].slice(0, -1).join("");
  return [...lines.slice(0, max - 1), `${last.trimEnd()}…`];
}

function toDrawio(ir, lay, icons) {
  const D = DIM;
  const boxes = lay.nodes.filter((n) => n.type === "box");
  /** 親: 自分を含む箱のうちいちばん小さいもの。帯は AZ をまたぐので VPC に入れる */
  const parentOf = (n) => {
    let best = null;
    for (const b of boxes) {
      if (b === n || b.x > n.x || b.y > n.y || b.x + b.w < n.x + n.w || b.y + b.h < n.y + n.h) continue;
      if (n.type === "bar" && b.kind !== "vpc") continue;
      if (!best || b.w * b.h < best.w * best.h) best = b;
    }
    return best;
  };
  const FONT = "fontFamily=Arial;fontSize=12;";
  const cells = [];
  const geo = (x, y, w, h) => `<mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/>`;
  const order = [...lay.nodes].sort(
    (a, b) => (a.type === "box" ? 0 : 1) - (b.type === "box" ? 0 : 1) || b.w * b.h - a.w * a.h,
  );
  for (const n of order) {
    const e = ir.entities.get(n.id);
    const p = parentOf(n),
      px = p ? p.x : 0,
      py = p ? p.y : 0,
      pid = p ? esc(p.id) : "1";
    if (n.type === "box") {
      const g = GROUP[n.kind];
      const title =
        n.kind === "az"
          ? n.label
          : n.kind === "vpc"
            ? `VPC ${e.label}（${e.sub}）${n.collapsed ? ` · 資源 ${n.count}` : ""}`
            : [e.label, e.sub].filter(Boolean).join(" · ");
      const st =
        `rounded=0;html=1;whiteSpace=wrap;container=1;collapsible=0;recursiveResize=0;${FONT}fillColor=${g.fill};strokeColor=${g.stroke};` +
        `fontColor=${g.font};dashed=${g.dashed ? 1 : 0};verticalAlign=top;align=left;spacingLeft=${g.icon ? D.groupIcon + 8 : 8};spacingTop=6;`;
      cells.push(
        `<mxCell id="${esc(n.id)}" value="${esc(title)}" style="${st}" vertex="1" parent="${pid}">${geo(n.x - px, n.y - py, n.w, n.h)}</mxCell>`,
      );
      if (g.icon)
        cells.push(
          `<mxCell id="${esc(n.id)}:icon" value="" style="shape=image;aspect=fixed;editable=0;movable=0;image=${drawioImage(icons[g.icon])};" vertex="1" parent="${esc(n.id)}">${geo(0, 0, D.groupIcon, D.groupIcon)}</mxCell>`,
        );
      continue;
    }
    const sv = SERVICE[e.service];
    const bar = n.type === "bar";
    // 種類の行は画面（.res .s）と同じく 11px・2 行まで。空白と全角の括弧の前でだけ分け、分け目を <br> にする
    // （draw.io の折り返しに任せると「ゲート / ウェイ」のように語の途中で折れた。3 行にするとカードの高さをはみ出し、下の口の線が文字を貫いた）
    const sub = clampLines(wrapKeepAll(e.sub || sv.ja, n.w - (bar ? 16 : 4), 11), 2, n.w - (bar ? 16 : 4), 11);
    const label = `<b>${esc(e.label)}</b><br><font style="font-size:11px">${sub.map(esc).join("<br>")}</font>`;
    const st =
      `shape=label;html=1;whiteSpace=wrap;${FONT}image=${drawioImage(icons[sv.icon])};imageWidth=${D.icon};imageHeight=${D.icon};imageAlign=center;` +
      `imageVerticalAlign=top;align=center;verticalAlign=top;spacingTop=${bar ? D.icon + 14 : D.icon + 2};spacingLeft=0;` +
      (bar
        ? "rounded=1;arcSize=4;fillColor=#FFFFFF;strokeColor=#879196;spacing=8;"
        : "fillColor=none;strokeColor=none;");
    cells.push(
      `<mxCell id="${esc(n.id)}" value="${esc(label)}" style="${st}" vertex="1" parent="${pid}">${geo(n.x - px, n.y - py, n.w, n.h)}</mxCell>`,
    );
  }
  const pos = new Map(lay.nodes.map((n) => [n.id, n]));
  for (const ed of lay.edges) {
    const S = pos.get(ed.source),
      T = pos.get(ed.target);
    if (!S || !T || !ed.points) continue;
    const L = LOOK[ed.look];
    const [p0, pN] = [ed.points[0], ed.points[ed.points.length - 1]];
    const rel = (p, n) => `${((p[0] - n.x) / n.w).toFixed(4)}`;
    const relY = (p, n) => `${((p[1] - n.y) / n.h).toFixed(4)}`;
    const st =
      `edgeStyle=none;rounded=1;html=1;${FONT}labelBackgroundColor=#FFFFFF;strokeColor=#545B64;strokeWidth=${L.width};` +
      `exitX=${rel(p0, S)};exitY=${relY(p0, S)};exitPerimeter=0;entryX=${rel(pN, T)};entryY=${relY(pN, T)};entryPerimeter=0;` +
      (L.dash ? `dashed=1;dashPattern=${L.dash};` : "") +
      (L.arrow ? "endArrow=open;endFill=0;endSize=8;" : "endArrow=none;");
    // 札は要求とイベントの線だけ（印刷で読める数に抑える）。ほかの線の内容は画面の詳細欄で読む
    const v = ed.kind !== "request" && ed.kind !== "event" ? "" : ed.label.lines.map(esc).join("<br>");
    const mids = ed.points
      .slice(1, -1)
      .map(([x, y]) => `<mxPoint x="${x}" y="${y}"/>`)
      .join("");
    // 札は画面と同じ位置（線の脇の空いた所）。draw.io の線の札の x は線に沿った位置（-1 が始点・0 が中央・1 が終点）で、
    // そこから札の中心までのずれを offset に書く
    const at = v ? ` x="${(2 * alongPath(ed.points, ed.labelAt) - 1).toFixed(4)}"` : "";
    const b = ed.label.box,
      off = v
        ? `<mxPoint x="${Math.round(b.x + b.w / 2 - ed.labelAt[0])}" y="${Math.round(b.y + b.h / 2 - ed.labelAt[1])}" as="offset"/>`
        : "";
    cells.push(
      `<mxCell id="${esc(ed.id)}" value="${esc(v)}" style="${st}" edge="1" parent="1" source="${esc(ed.source)}" target="${esc(ed.target)}">` +
        `<mxGeometry${at} relative="1" as="geometry">${mids ? `<Array as="points">${mids}</Array>` : ""}${off}</mxGeometry></mxCell>`,
    );
  }
  return `<mxfile host="awsdiagram"><diagram id="aws" name="AWS 構成"><mxGraphModel dx="0" dy="0" grid="1" gridSize="10" page="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/>\n${cells.join("\n")}\n</root></mxGraphModel></diagram></mxfile>\n`;
}
