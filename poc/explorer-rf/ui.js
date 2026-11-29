/* netdiagram Explorer（React Flow 版）の画面。core（NetCore）の投影と配置を React Flow で描き、操作を受ける。 */
(function () {
  "use strict";
  const { useState, useEffect, useMemo, useRef, useCallback, createContext, useContext } = React;
  const RF = window.ReactFlow;
  const {
    ReactFlow,
    ReactFlowProvider,
    Background,
    Controls,
    Handle,
    Position,
    BaseEdge,
    EdgeLabelRenderer,
    getSmoothStepPath,
    applyNodeChanges,
    MarkerType,
  } = RF;
  const html = htm.bind(React.createElement);
  const C = window.NetCore;

  const VIEWS = [
    ["physical", "物理"],
    ["logical", "論理"],
  ];
  // セキュリティ・サービス・冗長のビューは、物理と論理を仕上げてから戻す（投影は core.js に残す。docs/design.md の「後で戻すビュー」）
  const OLD_HASH = { l2: "logical", l3: "logical" };
  const EV_JA = { observed: "観測", configured: "設定", display: "表示のまとめ", unknown: "不明" };
  /** 一度に描くノードの上限。超える展開は理由を出して断る（ELK の配置と DOM の重さを抑える） */
  const NODE_LIMIT = 250;
  /** 図を簡易表示にする倍率（これより小さい）と、ポートの IP を出す倍率（これより大きい） */
  const ZOOM_FAR = 0.42,
    ZOOM_NEAR = 1.25;
  /** 重ねる順: 開いたまとまりの枠（大きいほど下）・強調した線・枠の見出し（「− 閉じる」） */
  const Z = { frameBase: -100, focusEdge: 900, frameHead: 1000 };
  /** 詳細欄の行から選んだ線へ寄せるときの余白と倍率 */
  const FIT = { scale: 1.25, pad: 80, maxZoom: 1.2, minZoom: 0.2 };
  /** 戻すの履歴の上限 */
  const HISTORY_MAX = 60;
  /** 図に描くノードが多いときは、見えている所だけを描く */
  const VISIBLE_ONLY_OVER = 120;
  const SPEED_ORDER = ["1g", "10g", "25g", "40g", "100g"];
  const KIND_JA = {
    "physical-link": "物理の線",
    "l2-membership": "VLAN の所属",
    "subnet-attachment": "サブネットへの接続",
    "l3-neighbor": "ルーティングの隣接",
    "ha-heartbeat": "HA の線",
    "ha-keepalive": "keepalive",
    "policy-reference": "ポリシーの参照",
    "nat-reference": "NAT の参照",
    "service-ingress": "サービスの入口",
    "vip-to-pool": "Virtual Server → Pool",
    "pool-to-member": "Pool → メンバー",
  };
  const LEVELS = [
    ["layer", "層", "同じ役割で相手がほぼ同じ機器を 1 つに"],
    ["overview", "組", "vPC・HA などの組を 1 つに"],
    ["device", "機器", "1 台ずつ。LAG とサーバーの群はまとめる"],
    ["port", "ポート", "LAG をメンバーのポートに分ける"],
  ];
  const LOGICAL_KINDS = [
    ["l2-membership", "VLAN の所属（L2）"],
    ["subnet-attachment", "IP とサブネット（L3）"],
    ["l3-neighbor", "ルーティングの隣接（BGP）"],
  ];

  /** 動きを減らす設定なら 0 ms */
  const motionMs = (ms) => (matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : ms);
  /** 行を押せるようにする（クリック・Enter・Space） */
  const pressable = (go) => ({
    onClick: go,
    onKeyDown: (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        go();
      }
    },
  });

  /* ---------- 配置のエンジン（Web Worker。使えなければメインスレッド） ---------- */
  const withTimeout = (p, ms) =>
    Promise.race([p, new Promise((_, ng) => setTimeout(() => ng(new Error("timeout")), ms))]);
  /** ELK の本体（page.html に埋め込んだ elk-worker.min.js の文）。社外から読まない */
  const elkWorkerSource = () => document.getElementById("elk-worker-src").textContent;
  /** 主のスレッドで ELK の本体を動かす。本体は module.exports に FakeWorker を出す（elkjs の elk.bundled.js と同じ仕組み） */
  function mainThreadWorker() {
    if (!window.__elkModule) {
      const s = document.createElement("script");
      s.textContent = `window.__elkModule = { exports: {} }; (function (module, exports) {${elkWorkerSource()}\n})(window.__elkModule, window.__elkModule.exports);`;
      document.head.appendChild(s);
    }
    return window.__elkModule.exports.Worker;
  }
  async function makeEngine() {
    const Api = window.ELK;
    try {
      if (typeof Worker === "undefined" || !Api) throw new Error("Worker なし");
      const url = URL.createObjectURL(new Blob([elkWorkerSource()], { type: "text/javascript" }));
      const elk = new Api({ workerFactory: () => new Worker(url) });
      await withTimeout(elk.layout({ id: "probe", children: [{ id: "a", width: 10, height: 10 }], edges: [] }), 15000);
      return { elk, mode: "Web Worker" };
    } catch (err) {
      const FakeWorker = mainThreadWorker();
      return {
        elk: new Api({ workerFactory: () => new FakeWorker() }),
        mode: "メインスレッド（Worker が使えなかった）",
      };
    }
  }

  /* ---------- 保存（この閲覧者のブラウザだけ。失敗しても動く） ---------- */
  const store = {
    get(k, d) {
      try {
        const v = localStorage.getItem(`netdiagram-rf:${k}`);
        return v ? JSON.parse(v) : d;
      } catch {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(`netdiagram-rf:${k}`, JSON.stringify(v));
      } catch {
        /* 保存できない環境 */
      }
    },
  };

  /* ---------- 記号 ---------- */
  const ICON = {
    isp: "M8 25 C3 25 3 17 9 17 C9 10 19 9 21 14 C24 10 31 12 30 18 C35 18 35 25 30 25 Z",
    edge: "M19 6 a13 13 0 1 0 0.01 0 M12 12 L16 16 M26 26 L22 22 M26 12 L22 16 M12 26 L16 22",
    firewall: "M6 8 H32 V30 H6 Z M6 15 H32 M6 22 H32 M14 8 V15 M24 15 V22 M14 22 V30",
    core: "M6 8 H32 V30 H6 Z M11 15 H26 l-3 -3 M27 23 H12 l3 3",
    lb: "M6 8 H32 V30 H6 Z M10 19 H17 M17 19 L27 12 M17 19 H27 M17 19 L27 26",
    access: "M6 11 H32 V27 H6 Z M11 17 H25 M27 21 H13",
    server: "M11 6 H27 V32 H11 Z M14 12 H24 M14 17 H24",
    unknown: "M19 6 a13 13 0 1 0 0.01 0 M15 15 a4 4 0 1 1 5 4 v3 M19 27 v1",
    vlan: "M6 12 H32 M6 19 H32 M6 26 H32 M12 9 V29",
    subnet: "M6 19 H32 M10 19 V11 M19 19 V11 M28 19 V11 M14 19 V27 M24 19 V27",
    zone: "M19 5 L31 10 V18 C31 25 26 30 19 33 C12 30 7 25 7 18 V10 Z",
    policy: "M10 6 H24 L29 11 V32 H10 Z M14 18 L18 22 L25 14",
    nat: "M7 13 H28 l-4 -4 M31 25 H10 l4 4",
    "virtual-server": "M19 6 a13 13 0 1 0 0.01 0 M19 12 a7 7 0 1 0 0.01 0 M19 18 v2",
    rack: "M9 5 H29 V33 H9 Z M9 12 H29 M9 19 H29 M9 26 H29 M13 8.5 H16 M13 15.5 H16 M13 22.5 H16",
    mesh: "M5 9 H33 M5 29 H33 M9 9 L29 29 M29 9 L9 29 M19 9 V29 M9 9 V29 M29 9 V29",
    pool: "M8 10 H30 V15 H8 Z M8 17 H30 V22 H8 Z M8 24 H30 V29 H8 Z",
    "pool-member": "M11 6 H27 V32 H11 Z M14 12 H24",
    client: "M19 6 a13 13 0 1 0 0.01 0 M6 19 H32 M19 6 C12 12 12 26 19 32 C26 26 26 12 19 6",
    ha: "M5 10 H16 V28 H5 Z M22 10 H33 V28 H22 Z M16 16 H22 M16 22 H22",
  };
  function iconKey(n) {
    if (n.type === "container") return "rack";
    if (n.type === "mesh") return "mesh";
    if (n.type === "group") return "server";
    if (n.type === "member-group") return "pool-member";
    if (n.type === "pair" || n.role === "server") return n.role;
    return ICON[n.role] ? n.role : ICON[n.type] ? n.type : "unknown";
  }
  function Icon({ k, size }) {
    return html`<svg viewBox="0 0 38 38" width=${size || 22} height=${size || 22} aria-hidden="true"><path d=${ICON[k] || ICON.unknown} fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" /></svg>`;
  }

  /* ---------- 文脈（ノードと線の部品が読む） ---------- */
  const Ctx = createContext(null);

  const SIDE_POS = { NORTH: Position.Top, SOUTH: Position.Bottom, EAST: Position.Right, WEST: Position.Left };
  const SIDE_TYPE = { NORTH: "target", WEST: "target", SOUTH: "source", EAST: "source" };
  const CLOUD_PATH = "M22 56 H80 A16 16 0 0 0 84 25 A20 20 0 0 0 47 11 A17 17 0 0 0 19 24 A16 16 0 0 0 22 56 Z";
  const DIFF_BADGE = { added: "+ 追加", removed: "− 削除", changed: "Δ 変更" };
  const DIFF_MARK = { added: "+ ", removed: "− ", changed: "Δ " };

  /**
   * 機器・まとめたノードのカード。LAG の印は図に描かない（描ける所だけ描くと、ほかが LAG でないと読まれる）。
   * LAG かどうかは線を選んだ詳細欄で示す。
   */
  function CardNode({ id, data }) {
    const ctx = useContext(Ctx);
    const n = data.n;
    const st = ctx.statusOfNode(n);
    // 強調した線の端の機器では、その線のポートだけを強め、ほかのポートは薄くする
    const isEnd = !!ctx.focusEdge && ctx.pickEnds.has(id);
    const cls = [
      "card",
      `k-${n.type}`,
      `r-${n.role}`,
      n.external ? "ext" : "",
      ctx.sel && ctx.sel.type === "node" && ctx.sel.id === id ? "sel" : "",
      ctx.dimNode(n) ? "dim" : "",
      isEnd ? "pickend" : "",
      ctx.pathNodes.has(id) ? "onpath" : "",
      n.pinned ? "pinned" : "",
      st ? `diff-${st}` : "",
      ctx.flash === id ? "flash" : "",
    ]
      .filter(Boolean)
      .join(" ");
    // 外部（ISP）は雲の形にして、文字を雲の中に書く
    const cloud = n.role === "isp";
    const pon = (pid) => (!isEnd ? "" : ctx.pickPorts.has(pid) ? "pon" : "poff");
    // ハンドルは枠線の内側（padding box）から測られる。ELK のポート座標は外形から測るので、枠線の幅だけ戻す。
    // ずれると線の端がハンドルと合わず、ELK の経路を捨てて smoothstep で描いてしまう（線が 1 本の横線に重なって見える）。雲は枠線が無いので 0
    const [bl, bt] = cloud ? [0, 0] : n.type === "mesh" || n.type === "container" ? [2, 2] : [4, 1];
    return html`<div class=${cloud ? `${cls} cloud` : cls} style=${{ width: n.w, height: n.h, paddingLeft: n.padW, paddingRight: n.padE, paddingTop: n.padN, paddingBottom: n.padS }}>
    ${cloud ? html`<svg class="cloudbg" viewBox="0 0 100 60" preserveAspectRatio="none" aria-hidden="true"><path d=${CLOUD_PATH} vector-effect="non-scaling-stroke" /></svg>` : null}
    ${n.ports.map(
      (
        p,
      ) => html`<${Handle} key=${p.id} id=${p.id} type=${SIDE_TYPE[p.side]} position=${SIDE_POS[p.side]} isConnectable=${false}
      className=${`port side-${p.side} ${p.ext ? "ext" : ""} ${pon(p.id)}`} style=${{ left: p.x - bl, top: p.y - bt, right: "auto", bottom: "auto", transform: "none", width: 8, height: 8 }} />`,
    )}
    ${n.ports.filter((p) => p.label).map((p) => html`<span key=${`l-${p.id}`} class=${`plabel side-${p.side} ${p.ext ? "ext" : ""} ${pon(p.id)}`} style=${plabelPos(p)} title=${p.short !== p.label ? p.label : undefined}>${p.short || p.label}${p.ip ? html`<span class="pip">${p.ip}</span>` : null}</span>`)}
    <span class="txt">
      <span class="t">${n.title}</span>
      <span class="s">${n.sub}</span>
    </span>
    <span class="badges">
      ${
        C.AGG_TYPES.has(n.type)
          ? html`<button type="button" class="xbtn nodrag nopan" title=${n.type === "mesh" ? "帯を外して線を 1 本ずつ描く" : "中の機器を 1 台ずつ描く"}
        onClick=${(ev) => {
          ev.stopPropagation();
          ctx.onAction("expand", n.type === "member-group" ? n.entityId : n.id);
        }}>＋ 詳細</button>`
          : null
      }
      ${n.internal ? html`<span class="ibadge" title="まとめた内側の線（描いていない）">内 ${n.internal}</span>` : null}
      ${n.pinned ? html`<span class="pbadge" title="位置を固定した">固定</span>` : null}
      ${st ? html`<span class=${`dbadge d-${st}`}>${DIFF_BADGE[st]}</span>` : null}
    </span>
  </div>`;
  }
  /** 拡大したときに、ポート名の横の IP を出してよいかを 1 つずつ決める。
   *  ホスト名・機種名・バッジ・ほかのポート名と、すでに出すと決めた IP に重ならず、カードの内側に収まるものだけに .fit を付ける */
  function fitPips(root) {
    if (!root) return;
    const ov = (a, b) => a.left < b.right + 2 && b.left < a.right + 2 && a.top < b.bottom && b.top < a.bottom;
    for (const card of root.querySelectorAll(".card")) {
      const pips = [...card.querySelectorAll(".plabel .pip")];
      if (!pips.length) continue;
      pips.forEach((p) => p.classList.remove("fit"));
      const labels = [...card.querySelectorAll(".plabel")];
      const base = labels.map((l) => l.getBoundingClientRect());
      const obst = [...card.querySelectorAll(".txt .t, .txt .s, .badges > *")].map((e) => e.getBoundingClientRect());
      const cr = card.getBoundingClientRect();
      pips.forEach((p) => p.classList.add("fit"));
      const full = labels.map((l) => l.getBoundingClientRect());
      pips.forEach((p) => p.classList.remove("fit"));
      const taken = base.slice();
      labels.forEach((l, i) => {
        const p = l.querySelector(".pip");
        if (!p) return;
        const f = full[i];
        const inside =
          f.left >= cr.left - 1 && f.right <= cr.right + 1 && f.top >= cr.top - 1 && f.bottom <= cr.bottom + 1;
        if (inside && !obst.some((o) => ov(f, o)) && !taken.some((k, j) => j !== i && ov(f, k))) {
          p.classList.add("fit");
          taken[i] = f;
        }
      });
    }
  }
  function plabelPos(p) {
    const cx = p.x + 4,
      cy = p.y + 4;
    switch (p.side) {
      case "NORTH":
        return { left: cx, top: 3, transform: "translateX(-50%)" };
      case "SOUTH":
        return { left: cx, bottom: 3, transform: "translateX(-50%)" };
      case "EAST":
        return { right: 6, top: cy, transform: "translateY(-50%)", textAlign: "right" };
      default:
        return { left: 6, top: cy, transform: "translateY(-50%)" };
    }
  }
  function HaGroupNode({ data }) {
    const n = data.n;
    return html`<div class="hagroup" style=${{ width: n.w, height: n.h }}>
    <div class="hg-head"><b>${n.title}</b>${n.badges.map((b) => html`<span key=${b} class="chip-s">${b}</span>`)}</div>
    <div class="hg-note">${n.sub}</div>
  </div>`;
  }
  /** 開いたまとまりの枠。見出しの「− 閉じる」で閉じる（枠の内側はクリックを下のノードと線へ通す） */
  function FrameNode() {
    return html`<div class="frame"></div>`;
  }
  function FrameHeadNode({ data }) {
    const ctx = useContext(Ctx);
    const f = data.f;
    return html`<div class="fh"><b>${f.title}</b><span class="muted">${f.count}</span>
    <button type="button" class="nodrag nopan" title="開いた詳細を閉じて 1 つに戻す" onClick=${(ev) => {
      ev.stopPropagation();
      ctx.onAction("expand", f.agg);
    }}>− 閉じる</button></div>`;
  }
  const nodeTypes = { card: CardNode, haGroup: HaGroupNode, frame: FrameNode, frameHead: FrameHeadNode };

  function roundedPath(pts, r) {
    if (pts.length < 2) return "";
    let d = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const p0 = pts[i - 1],
        p1 = pts[i],
        p2 = pts[i + 1];
      const l1 = Math.hypot(p1.x - p0.x, p1.y - p0.y),
        l2 = Math.hypot(p2.x - p1.x, p2.y - p1.y),
        k = Math.min(r, l1 / 2, l2 / 2);
      const a = { x: p1.x - ((p1.x - p0.x) / (l1 || 1)) * k, y: p1.y - ((p1.y - p0.y) / (l1 || 1)) * k };
      const b = { x: p1.x + ((p2.x - p1.x) / (l2 || 1)) * k, y: p1.y + ((p2.y - p1.y) / (l2 || 1)) * k };
      d += ` L ${a.x} ${a.y} Q ${p1.x} ${p1.y} ${b.x} ${b.y}`;
    }
    const z = pts[pts.length - 1];
    return `${d} L ${z.x} ${z.y}`;
  }
  /** ELK の経路で線を描く。端がハンドルとずれたら（ドラッグ中など）smoothstep に切り替える。data-routed はどちらで描いたか（検査用） */
  function RoutedEdge(props) {
    const { id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd, markerStart } =
      props;
    const ctx = useContext(Ctx);
    const e = data.e;
    const pts = e.points,
      a = pts[0],
      b = pts[pts.length - 1];
    const fresh =
      Math.abs(a.x - sourceX) < 1.5 &&
      Math.abs(a.y - sourceY) < 1.5 &&
      Math.abs(b.x - targetX) < 1.5 &&
      Math.abs(b.y - targetY) < 1.5;
    let d, lx, ly;
    if (fresh) {
      d = roundedPath(pts, 7);
      lx = e.labelAt ? e.labelAt.x : (a.x + b.x) / 2;
      ly = e.labelAt ? e.labelAt.y : (a.y + b.y) / 2;
    } else {
      [d, lx, ly] = getSmoothStepPath({
        sourceX,
        sourceY,
        sourcePosition,
        targetX,
        targetY,
        targetPosition,
        borderRadius: 7,
      });
    }
    const st = ctx.statusOfEdge(e);
    const cls = [
      "redge",
      `s-${e.style}`,
      e.speedKey ? `sp-${e.speedKey}` : "",
      e.accent ? "accent" : "",
      ctx.sel && ctx.sel.type === "edge" && ctx.sel.id === id ? "sel" : "",
      ctx.hlEdges.has(id) ? "hl" : "",
      ctx.focusEdge === id ? "pick" : "",
      ctx.pathEdges.has(id) ? "onpath" : "",
      ctx.dimEdge(e) ? "dim" : "",
      st ? `diff-${st}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const dash = e.style === "dashed" ? "8 6" : e.style === "dotted" ? "2 5" : undefined;
    return html`<g class=${cls} data-routed=${fresh ? "elk" : "fallback"}>
    ${ctx.focusEdge === id ? html`<path d=${d} class="pick-halo" fill="none" />` : null}
    ${e.style === "double" ? html`<path d=${d} class="dbl-outer" style=${{ strokeWidth: e.width + 4 }} fill="none" />` : null}
    <${BaseEdge} id=${id} path=${d} markerEnd=${markerEnd} markerStart=${markerStart} interactionWidth=${16} style=${{ strokeWidth: e.style === "double" ? 1.6 : e.width, strokeDasharray: dash }} />
    ${
      e.label
        ? html`<${EdgeLabelRenderer}>
      <button type="button" class=${`elabel nodrag nopan ${cls}`} style=${{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
        onClick=${(ev) => {
          ev.stopPropagation();
          ctx.selectEdge(id);
        }}>${DIFF_MARK[st] || ""}${e.label}</button>
    </${EdgeLabelRenderer}>`
        : null
    }
  </g>`;
  }
  const edgeTypes = { routed: RoutedEdge };

  /* ---------- 引き出し（Inspector） ---------- */
  /** 帯域の見本。図の線と同じ色・同じ太さで描く */
  function SpeedSwatch({ k, w }) {
    return html`<svg class=${`spd sp-${k}`} width="26" height="8" viewBox="0 0 26 8" aria-hidden="true"><line x1="0" y1="4" x2="26" y2="4" stroke-width=${w} /></svg>`;
  }
  function KV({ rows }) {
    return html`<dl class="kv">${rows.filter(Boolean).map(([k, v]) => html`<${React.Fragment} key=${k}><dt>${k}</dt><dd>${v}</dd></${React.Fragment}>`)}</dl>`;
  }
  function DiffBox({ items }) {
    if (!items.length) return null;
    return html`<div class="diffbox"><b>前回から変わった欄</b><ul>${items.map(([k, c]) => html`<li key=${k} class="mono">${c}</li>`)}</ul></div>`;
  }
  /** 線（束）が通す VLAN。両端のポートの設定から決めた（C.linkVlans） */
  function vlanText(ir, rels) {
    const E = ir.entities;
    const all = rels.map((r) => C.linkVlans(ir, r));
    if (all.every((x) => x.routed)) return "なし（routed ポート）";
    if (all.every((x) => x.vlans === null)) return "不明（両端ともポートの設定が入力に無い）";
    const tags = [...new Set(all.flatMap((x) => x.vlans || []))].sort((a, b) => a - b);
    if (!tags.length) return "なし（両端で共通の VLAN が無い）";
    // 1 VLAN を 1 行に。先頭に数を書く
    return html`<div class="vlist-d"><div class="vcount">${tags.length} 個</div>${tags.map((t) => {
      const v = E.get(`vlan:${t}`);
      const nm = v ? [...new Set(Object.values(v.attributes.names))].join(" / ") : "";
      return html`<div key=${t} class="vrow"><b class="mono">VLAN${t}</b>${nm ? html`<span class="muted"> ${nm}</span>` : null}</div>`;
    })}</div>`;
  }
  /** 線の両端の LAG を、端ごとに 1 行「機器 Po20 = Eth1/2 + …（LACP · vPC 20）」で並べる。同じ vPC 番号の 2 台は相手からは 1 つの LAG に見える */
  function lagText(lag) {
    return html`<div class="vlist-d">${lag.ends.map((x) => {
      const extra = [x.lacp ? "LACP" : null, x.vpc ? `vPC ${x.vpc}` : null].filter(Boolean).join(" · ");
      return html`<div key=${`${x.dev}|${x.lag}`} class="vrow"><span class="mono">${x.dev} <b>${x.lag}</b></span>${x.members ? html`<span class="mono muted"> = ${x.members.join(" + ")}</span>` : null}${extra ? html`<span class="muted">（${extra}）</span>` : null}</div>`;
    })}</div>`;
  }
  /** pick があれば行をクリック（Enter・Space）で図のその線を示す。図に無い線（近所に絞った・組の内側）は押せない */
  function linkRow(ir, r, pick) {
    const E = ir.entities;
    const pn = (id) => (id ? E.get(id).label : "（不明）");
    const end = (dev, ifId) => {
      const f = C.portFacts(ir, ifId);
      return html`<td><div class="mono">${dev} ${pn(ifId)}${f.lag ? html`<span class="muted"> (${f.lag})</span>` : null}</div>
      ${f.ip ? html`<div class="pf mono">${f.ip}</div>` : null}${f.vlan ? html`<div class="pf">${f.vlan}</div>` : null}${f.vrf ? html`<div class="pf">VRF ${f.vrf}</div>` : null}</td>`;
    };
    const cells = html`${end(r.sourceId, r.sourcePortId)}${end(r.targetId, r.targetPortId)}<td>${C.SPEED[r.attributes.speedMbps] || "—"}</td>`;
    if (!pick) return html`<tr key=${r.id}>${cells}</tr>`;
    const on = pick.rel === r.id;
    if (!pick.edgeOf(r.id)) return html`<tr key=${r.id} class="nodrawn" title="この線は今の図に無い">${cells}</tr>`;
    return html`<tr key=${r.id} class=${`pickable ${on ? "on" : ""}`} tabIndex=${0} aria-pressed=${on} title="図でこの線を示す" ...${pressable(() => pick.set(on ? null : r.id))}>${cells}</tr>`;
  }
  function LinkTable({ ir, rels, pick, children }) {
    return html`<table class="tbl"><thead><tr><th scope="col">A</th><th scope="col">B</th><th scope="col">速度</th></tr></thead><tbody>${rels.map((r) => linkRow(ir, r, pick))}${children}</tbody></table>`;
  }

  const EmptyInspector =
    () => html`<div class="insp-empty"><p>ノード・線・ラベルをクリックすると、ここに詳細を出します。</p>
  <ul class="hints"><li>＋ 詳細: まとめたノードを 1 台ずつ（メッシュの帯は線を 1 本ずつ）描く。枠の「− 閉じる」で戻す</li><li>ダブルクリック（機器）: ポートを開く</li><li>Shift + クリック（物理）: 2 台の間の接続の候補</li><li>ドラッグ: 位置を固定（元のデータは変えない）</li></ul></div>`;
  /** 選んだものに合う欄へ振り分ける: 線 / メッシュの帯 / まとめたノード / 機器 / サーバーの群 / そのほかの実体 */
  function Inspector({ ir, lay, sel, onAction, status, changes, pick }) {
    if (!sel) return html`<${EmptyInspector} />`;
    if (sel.type === "edge") return html`<${EdgePanel} ir=${ir} lay=${lay} id=${sel.id} changes=${changes} />`;
    const n = lay.nodes.find((x) => x.id === sel.id);
    if (n && n.type === "mesh") return html`<${MeshPanel} n=${n} ir=${ir} lay=${lay} onAction=${onAction} />`;
    if (n && AGG_KIND_JA[n.type])
      return html`<${AggPanel} n=${n} ir=${ir} lay=${lay} onAction=${onAction} pick=${pick} />`;
    const ent = ir.entities.get(n ? n.entityId : sel.id);
    if (!ent) return html`<p class="muted">このノードは今のビューに無い。</p>`;
    const st = status.get(ent.id);
    const head = html`<div class="insp-head"><span class="kind">${ent.kind === "device" ? C.ROLE_JA[ent.attributes.role] : ent.kind}</span><h2 class="mono">${ent.label}</h2>
    <div class="row">${ent.vendor && C.VENDOR_JA[ent.vendor] ? html`<span class="vendor">${C.VENDOR_JA[ent.vendor]}</span>` : null}${st ? html`<span class=${`dbadge d-${st}`}>${st}</span>` : null}</div></div>`;
    const diff = html`<${DiffBox} items=${(changes.get(ent.id) || []).map((c) => [c, c])} />`;
    if (ent.kind === "device")
      return html`<${DevicePanel} ir=${ir} n=${n} ent=${ent} head=${head} diff=${diff} onAction=${onAction} pick=${pick} />`;
    if (ent.kind === "server-group") return html`<${ServerGroupPanel} ir=${ir} ent=${ent} head=${head} />`;
    return html`<${EntityPanel} ir=${ir} n=${n} ent=${ent} head=${head} diff=${diff} onAction=${onAction} />`;
  }

  /** 線（束）の詳細。物理の線は LAG・VLAN・両端のポートの表を出す */
  function EdgePanel({ ir, lay, id, changes }) {
    const e = lay.edges.find((x) => x.id === id);
    if (!e) return html`<p class="muted">この線は今のビューに無い。</p>`;
    const rels = e.relIds.map((rid) => ir.relations.get(rid));
    const isPhys = e.kind === "physical-link";
    // LAG は図に描かず、ここで示す（粒度に関係なく、ポートの設定で決める）
    const lag = isPhys ? C.lagInfo(ir, e.relIds) : null;
    const end = (x) => x.replace(/^(pair|grp|layer|mesh):/, "");
    return html`<div>
    <div class="insp-head"><span class="kind">${KIND_JA[e.kind] || e.kind}</span><h2 class="mono">${end(e.source)} – ${end(e.target)}</h2>
      ${lag ? html`<div class="row"><span class=${`lagbadge ${lag.any ? "on" : ""}`}>${lag.label}</span></div>` : null}</div>
    <${KV} rows=${[
      e.speedText ? ["帯域", html`<${SpeedSwatch} k=${e.speedKey} w=${e.width} />${e.speedText}`] : null,
      e.notes && e.notes.length ? ["用途", e.notes.join("・")] : null,
      lag && lag.any ? ["LAG", lagText(lag)] : null,
      isPhys ? ["VLAN", vlanText(ir, rels)] : null,
      ["本数", `${rels.length} 本${rels.length > 1 ? "（束ねて 1 本で描いた）" : ""}`],
      ["向き", e.directed ? "あり（設定の向き）" : "なし"],
    ]} />
    ${
      isPhys
        ? html`<${LinkTable} ir=${ir} rels=${rels} />`
        : html`<ul class="rels">${rels.map((r) => {
            const a = r.attributes;
            return html`<li key=${r.id}><span class="mono">${r.id}</span>${a.via ? ` · ${a.via}` : ""}${a.nat ? ` · NAT ${a.nat}` : ""}${a.by ? ` · ${a.by}` : ""}${a.selection ? ` · ${a.selection}` : ""}${a.ip ? ` · ${a.ip}` : ""}</li>`;
          })}</ul>`
    }
    <${DiffBox} items=${rels.flatMap((r) => (changes.get(r.id) || []).map((c) => [r.id + c, c]))} />
  </div>`;
  }

  /** 機器の詳細: 機種・ポートと相手（ISP 向けのポートも）・LAG・L3・冗長・VLAN・受けるサービス */
  function DevicePanel({ ir, n, ent, head, diff, onAction, pick }) {
    const E = ir.entities,
      R = [...ir.relations.values()],
      a = ent.attributes;
    const phys = R.filter((r) => r.kind === "physical-link" && (r.sourceId === ent.id || r.targetId === ent.id));
    // 外部（ISP）向けのポート: 同じサブネットに ISP の相手のアドレスがある。物理の相手は LLDP に無い
    const extRows = C.externalPorts(ir).filter((x) => x.devId === ent.id);
    const children = [...E.values()].filter((e) => e.parentId === ent.id);
    const ifs = children.filter((e) => e.kind === "interface" && e.attributes.ip);
    const lags = children.filter((e) => e.kind === "lag");
    const ha = R.filter((r) => r.kind === "ha-membership" && r.sourceId === ent.id).map((r) => E.get(r.targetId));
    const vlans = R.filter((r) => r.kind === "l2-membership" && r.sourceId === ent.id).map(
      (r) => `${E.get(r.targetId).label}（${r.attributes.via}）`,
    );
    const svcs = a.role === "lb" ? [...E.values()].filter((e) => e.kind === "virtual-server") : [];
    const isDevNode = n && n.type === "device";
    return html`<div>${head}
    <${KV} rows=${[
      a.model ? ["機種", `${C.VENDOR_JA[ent.vendor]} ${a.model}`] : null,
      a.os ? ["OS", a.os] : null,
      ["役割", C.ROLE_JA[a.role]],
      a.pair ? ["組", a.pair] : null,
      a.bgpAs ? ["AS", a.bgpAs] : null,
      a.asn ? ["AS", `${a.asn}（外部）`] : null,
      a.group ? ["群", a.group] : null,
    ]} />
    ${diff}
    <h3>ポートと相手</h3>
    ${phys.length ? html`<p class="hint">行を選ぶと図でその線を示します（束ねて描いた線は束ごと）。もう一度選ぶと戻ります。</p>` : null}
    <${LinkTable} ir=${ir} rels=${phys} pick=${pick}>
      ${extRows.map(
        (
          x,
        ) => html`<tr key=${x.relId} class="extrow"><td><div class="mono">${ent.id} ${x.port}</div><div class="pf mono">${x.ip}</div></td>
        <td><div><b>${x.ispLabel}</b>${x.asn ? html`<span class="muted">（AS${x.asn}・外部）</span>` : null}</div><div class="pf mono">${x.peerIp}</div>${x.bgp ? html`<div class="pf">eBGP の相手</div>` : null}<div class="pf">物理の相手は LLDP に無い（線は描かない）</div></td><td>—</td></tr>`,
      )}
    </${LinkTable}>
    ${lags.length ? html`<h3>LAG</h3><ul class="rels">${lags.map((l) => html`<li key=${l.id}><b class="mono">${l.label}</b> = ${l.attributes.members.join(" + ")}${l.attributes.vpc ? ` · vPC ${l.attributes.vpc}` : ""}${l.attributes.note ? ` · ${l.attributes.note}` : ""}</li>`)}</ul>` : null}
    ${
      ifs.length
        ? html`<h3>L3</h3><table class="tbl"><thead><tr><th scope="col">ポート</th><th scope="col">IP</th><th scope="col">VRF · 説明</th></tr></thead><tbody>${ifs.map(
            (i) => {
              const x = i.attributes;
              return html`<tr key=${i.id}><th scope="row" class="mono">${i.label}</th><td class="mono">${x.ip}</td><td>${x.vrf ? `VRF ${x.vrf}` : ""}${x.vrf && x.descr ? " · " : ""}${x.descr || ""}</td></tr>`;
            },
          )}</tbody></table>`
        : null
    }
    ${
      a.floating
        ? html`<p class="muted">浮動 Self IP（traffic-group-1）: ${Object.entries(a.floating)
            .map(([k, v]) => `${k} ${v}`)
            .join(" · ")}</p>`
        : null
    }
    ${ha.length ? html`<h3>冗長</h3>${ha.map((g) => html`<p key=${g.id}><b>${g.label}</b> — ${g.attributes.note}</p>`)}` : null}
    ${vlans.length ? html`<h3>VLAN</h3><p class="mono small">${vlans.join(" · ")}</p>` : null}
    ${svcs.length ? html`<h3>この組で受けるサービス</h3><ul class="rels">${svcs.map((v) => html`<li key=${v.id}><b>${v.label}</b> ${v.attributes.dest}</li>`)}</ul>` : null}
    ${isDevNode && a.role !== "server" && a.role !== "isp" ? html`<button class="btn" onClick=${() => onAction("expand", n.id)}>${n.ports.some((p) => p.key.startsWith("lag:")) ? "LAG をほどいてポートを出す" : "ポートを開く / 閉じる"}</button>` : null}
    ${isDevNode ? html`<button class="btn" onClick=${() => onAction("focus", n.id)}>この機器と直接の相手だけを見る</button>` : null}
  </div>`;
  }

  function ServerGroupPanel({ ir, ent, head }) {
    return html`<div>${head}<p class="muted">ホスト名の語頭で、表示のためにまとめた。線は 1 本ずつ LLDP で確かめたもの。</p>
    <table class="tbl"><thead><tr><th scope="col">ホスト名</th><th scope="col">IP（bond0）</th></tr></thead><tbody>${ent.attributes.members.map((m) => html`<tr key=${m}><th scope="row" class="mono">${m}</th><td class="mono">${C.hostIp(ir, m) || "—"}</td></tr>`)}</tbody></table></div>`;
  }

  /** 実体の種類ごとに詳細に出す欄 */
  const ENTITY_ROWS = {
    vlan: (a) => [
      ["タグ", a.tag],
      [
        "名前",
        Object.entries(a.names)
          .map(([k, v]) => `${C.VENDOR_JA[k]}: ${v}`)
          .join(" · "),
      ],
      ["サブネット", a.net],
    ],
    subnet: (a) => [["CIDR", a.cidr]],
    zone: (a) => [["インターフェース", a.interfaces.join(" · ")]],
    policy: (a) => [
      ["動作", "許可（permit）"],
      ["範囲", `${a.from} → ${a.to}`],
      ["一致", `application ${a.match.application}`],
      ["送信元・宛先", "入力に無い"],
    ],
    "nat-rule": (a) => [
      ["一致", a.match],
      ["変換", a.to],
    ],
    "virtual-server": (a) => [
      ["VIP", a.dest],
      ["公開アドレス", a.pub || "なし（内部）"],
      ["置き場", `${a.hostedOn} · ${a.trafficGroup}`],
    ],
    pool: (a) => [
      ["振り分け", a.mode],
      ["監視", a.monitor],
      ["メンバー", `${a.memberCount} 台`],
      ["状態", a.status],
    ],
    "pool-member": (a) => [
      ["ホスト", a.host],
      ["アドレス", `${a.addr}:${a.port}`],
      ["状態", "不明（監視の結果は入力に無い）"],
    ],
    client: (a) => [["根拠", a.basis]],
    "ha-group": (a) => [
      ["種類", a.groupKind],
      ["方式", a.mode],
      ["状態", a.state],
      ["メンバー", a.members.join(" · ")],
    ],
  };
  const ENTITY_NOTICE = {
    policy: "設定の許可を表す。通信できることの保証ではない（経路・NAT・相手の状態は見ていない）。",
    "virtual-server": "default pool だけを描いた。iRule と LTM policy は入力に無い。",
  };
  /** 関係の一覧に出す上限 */
  const REL_LIST_MAX = 40;
  function EntityPanel({ ir, n, ent, head, diff, onAction }) {
    const E = ir.entities,
      a = ent.attributes;
    const rels = [...ir.relations.values()].filter((r) => r.sourceId === ent.id || r.targetId === ent.id);
    const rows = ENTITY_ROWS[ent.kind];
    return html`<div>${head}${ENTITY_NOTICE[ent.kind] ? html`<p class="notice">${ENTITY_NOTICE[ent.kind]}</p>` : null}<${KV} rows=${rows ? rows(a) : []} />${diff}
    ${ent.kind === "ha-group" ? html`<p>${a.note}</p>` : null}
    <h3>関係（${rels.length}）</h3><ul class="rels">${rels.slice(0, REL_LIST_MAX).map((r) => html`<li key=${r.id}><span class="kind-s">${KIND_JA[r.kind] || r.kind}</span> <span class="mono">${r.sourceId === ent.id ? "→ " + (E.get(r.targetId) || {}).label : "← " + (E.get(r.sourceId) || {}).label}</span></li>`)}</ul>
    ${n && (n.type === "pool" || n.type === "member-group") ? html`<button class="btn" onClick=${() => onAction("expand", n.entityId)}>メンバーを開く / 閉じる</button>` : null}
  </div>`;
  }

  /** まとめたノード（メッシュの帯・役割の層・pod / rack・組・群）の種類の名前 */
  const AGG_KIND_JA = {
    mesh: "メッシュの帯",
    layer: "役割の層",
    container: "まとまり（pod・rack）",
    pair: "組（vPC など）",
    group: "サーバーの群",
  };
  const speedsOf = (rels) => {
    const m = {};
    for (const r of rels) {
      const s = C.SPEED[r.attributes.speedMbps] || "—";
      m[s] = (m[s] || 0) + 1;
    }
    return Object.entries(m)
      .map(([s, c]) => `${s} × ${c}`)
      .join(" · ");
  };
  function ExpandButton({ n, onAction }) {
    return html`<button type="button" class="btn" onClick=${() => onAction("expand", n.type === "member-group" ? n.entityId : n.id)}>＋ 詳細（${n.type === "mesh" ? "線を 1 本ずつ" : "1 台ずつ"}描く）</button>`;
  }
  /** 詳細欄の幅（約 340px）にマトリクスで収まる下の数。超えたら上ごとの数にまとめる */
  const MESH_MATRIX_MAX = 4;
  /** メッシュの帯の詳細: 上 × 下のつながりの表。マスは帯域（LLDP で確かめた線）、無い組は「—」 */
  function MeshPanel({ n, ir, lay, onAction }) {
    const E = ir.entities;
    const conn = new Map();
    for (const r of ir.relations.values())
      if (r.kind === "physical-link")
        for (const k of [`${r.sourceId}|${r.targetId}`, `${r.targetId}|${r.sourceId}`]) {
          if (!conn.has(k)) conn.set(k, []);
          conn.get(k).push(r);
        }
    // 帯の端は機器のこともまとめたノード（pod・組）のこともある。まとめたノードは中の機器に展開して数える
    const nodeOf = (id) => lay.nodes.find((v) => v.id === id);
    const devsOf = (id) => {
      const x = nodeOf(id);
      return x && (x.members || x.entityIds) ? x.members || x.entityIds : [id];
    };
    const nameOf = (id) => {
      const x = nodeOf(id);
      return (x && x.title ? x.title : id).replace(/^site1-/, "");
    };
    const cell = (a, b) => devsOf(a).flatMap((x) => devsOf(b).flatMap((y) => conn.get(`${x}|${y}`) || []));
    const portName = (pid) => (E.get(pid) ? E.get(pid).label : "");
    const pairs = n.meshA.length * n.meshB.length,
      ok = pairs - n.missing.length;
    const summary = html`<table class="tbl"><thead><tr><th scope="col">上</th><th scope="col">つながる下</th><th scope="col">帯域</th></tr></thead><tbody>${n.meshA.map(
      (a) => {
        const rs = n.meshB.flatMap((b) => cell(a, b));
        const cnt = n.meshB.filter((b) => cell(a, b).length).length;
        return html`<tr key=${a}><th scope="row" class="mono">${nameOf(a)}</th><td>${cnt} / ${n.meshB.length}</td><td>${speedsOf(rs)}</td></tr>`;
      },
    )}</tbody></table>`;
    const matrix = html`<div class="mx-wrap"><table class="tbl mx"><thead><tr><th scope="col"></th>${n.meshB.map((b) => html`<th key=${b} scope="col" class="mono">${nameOf(b)}</th>`)}</tr></thead>
    <tbody>${n.meshA.map(
      (a) =>
        html`<tr key=${a}><th scope="row" class="mono">${nameOf(a)}</th>${n.meshB.map((b) => {
          const rs = cell(a, b);
          const sp = [...new Set(rs.map((r) => C.SPEED[r.attributes.speedMbps] || "✓"))].join("/");
          return html`<td key=${b} class=${rs.length ? "on" : "off"} title=${rs
            .slice(0, 20)
            .map((r) => `${r.sourceId} ${portName(r.sourcePortId)} – ${r.targetId} ${portName(r.targetPortId)}`)
            .join(
              "\n",
            )}>${rs.length ? (rs.length > 1 ? html`${sp}<span class="muted"> ×${rs.length}</span>` : sp) : "—"}</td>`;
        })}</tr>`,
    )}</tbody></table></div>`;
    return html`<div><div class="insp-head"><span class="kind">${AGG_KIND_JA.mesh}</span><h2>${n.title}</h2></div>
    <div class="aggsum"><div><b>${ok}</b><span>/ ${pairs} 組がつながる</span></div><div><b>${n.meshA.length + n.meshB.length}</b><span>本で描いた（1 本ずつなら ${pairs} 本）</span></div></div>
    <h3>つながり（上 × 下）</h3>
    ${n.meshB.length > MESH_MATRIX_MAX ? summary : matrix}
    ${n.missing.length ? html`<p class="small">つながっていない組: <span class="mono">${n.missing.map(([x, y]) => `${x} – ${y}`).join(" · ")}</span></p>` : null}
    <${ExpandButton} n=${n} onAction=${onAction} /></div>`;
  }
  /** まとめた機器の表に出す上限 */
  const AGG_LIST_MAX = 40;
  const countBy = (xs, key) =>
    xs.reduce((m, x) => {
      const k = key(x);
      if (k) m[k] = (m[k] || 0) + 1;
      return m;
    }, {});
  /** まとめたノード（層・pod/rack・組・群）の詳細。何をまとめたか → 外とのつながり → まとめた機器 の順に表で見せる */
  function AggPanel({ n, ir, lay, onAction, pick }) {
    const E = ir.entities,
      R = ir.relations;
    const devs = (n.members || n.entityIds || []).map((m) => E.get(m)).filter(Boolean);
    const byRole = countBy(devs, (d) => d.attributes.role);
    const byModel = countBy(devs, (d) => [d.attributes.model, d.attributes.os].filter(Boolean).join(" · "));
    // 外とのつながり: 図で描いた線を相手ごとにまとめる（行を選ぶと図でその線を示す）
    const peers = new Map();
    for (const e of lay.edges)
      if (e.source === n.id || e.target === n.id) {
        const other = e.source === n.id ? e.target : e.source;
        const on = lay.nodes.find((x) => x.id === other);
        const p = peers.get(other) || { name: on ? on.title : other, rels: [] };
        p.rels.push(...e.relIds.map((id) => R.get(id)).filter(Boolean));
        peers.set(other, p);
      }
    const nOut = [...peers.values()].reduce((s, p) => s + p.rels.length, 0);
    const peerRow = (id, p) => {
      const rel = p.rels[0] && p.rels[0].id;
      if (!pick || !rel)
        return html`<tr key=${id}><th scope="row" class="mono">${p.name}</th><td>${p.rels.length}</td><td>${speedsOf(p.rels)}</td></tr>`;
      const on = !!pick.rel && p.rels.some((r) => r.id === pick.rel);
      return html`<tr key=${id} class=${`pickable ${on ? "on" : ""}`} tabIndex=${0} aria-pressed=${on} ...${pressable(() => pick.set(on ? null : rel))}>
      <th scope="row" class="mono">${p.name}</th><td>${p.rels.length}</td><td>${speedsOf(p.rels)}</td></tr>`;
    };
    // まとめた機器の 2 列目は入力にある情報だけ（IP があれば IP、無ければ機種 · OS）。どちらも無ければホスト名だけを並べる
    const ipOf = (d) => C.hostIp(ir, d.id);
    const col = devs.some(ipOf) ? "IP" : devs.some((d) => d.attributes.model || d.attributes.os) ? "機種 · OS" : null;
    const second = (d) =>
      (col === "IP" ? ipOf(d) : [d.attributes.model, d.attributes.os].filter(Boolean).join(" · ")) || "—";
    return html`<div><div class="insp-head"><span class="kind">${AGG_KIND_JA[n.type]}</span><h2>${n.title}</h2></div>
    <div class="aggsum"><div><b>${devs.length}</b><span>台をまとめた</span></div><div><b>${nOut}</b><span>本が外へ</span></div>${n.internal ? html`<div><b>${n.internal}</b><span>本は内側（描いていない）</span></div>` : null}</div>
    <${KV} rows=${[
      [
        "役割",
        Object.entries(byRole)
          .map(([r, c]) => `${C.ROLE_JA[r] || r} ${c} 台`)
          .join(" · "),
      ],
      Object.keys(byModel).length
        ? [
            "機種",
            html`<div class="vlist-d">${Object.entries(byModel).map(([k, c]) => html`<div key=${k} class="vrow">${k} <span class="muted">× ${c}</span></div>`)}</div>`,
          ]
        : null,
    ]} />
    ${
      peers.size
        ? html`<h3>外とのつながり</h3>
      ${pick ? html`<p class="hint">行を選ぶと図でその線を示します。</p>` : null}
      <table class="tbl"><thead><tr><th scope="col">相手</th><th scope="col">本数</th><th scope="col">帯域</th></tr></thead><tbody>${[...peers.entries()].map(([id, p]) => peerRow(id, p))}</tbody></table>`
        : null
    }
    <h3>まとめた機器</h3>
    <table class="tbl"><thead><tr><th scope="col">ホスト名</th>${col ? html`<th scope="col">${col}</th>` : null}</tr></thead><tbody>${devs
      .slice(0, AGG_LIST_MAX)
      .map(
        (d) => html`<tr key=${d.id}><th scope="row" class="mono">${d.id}</th>
      ${col ? html`<td class=${col === "IP" ? "mono" : ""}>${second(d)}</td>` : null}</tr>`,
      )}</tbody></table>
    ${devs.length > AGG_LIST_MAX ? html`<p class="small muted">ほか ${devs.length - AGG_LIST_MAX} 台（「＋ 詳細」で開くと 1 台ずつ見られます）</p>` : null}
    <${ExpandButton} n=${n} onAction=${onAction} /></div>`;
  }

  /* ---------- 状態と配置のフック ---------- */
  function boundsOf(ns) {
    if (!ns.length) return null;
    const x0 = Math.min(...ns.map((n) => n.x)),
      y0 = Math.min(...ns.map((n) => n.y)),
      x1 = Math.max(...ns.map((n) => n.x + n.w)),
      y1 = Math.max(...ns.map((n) => n.y + n.h));
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }
  const devCount = (ir) =>
    Object.entries(
      countBy(
        [...ir.entities.values()].filter((e) => e.kind === "device"),
        (d) => d.attributes.role,
      ),
    )
      .map(([r, c]) => `${C.ROLE_JA[r]} ${c}`)
      .join(" · ");
  const viewOfHash = () => {
    const h = OLD_HASH[location.hash.slice(1)] || location.hash.slice(1);
    return VIEWS.some(([v]) => v === h) ? h : null;
  };
  const EMPTY_PINS = Object.freeze({});
  const EMPTY_MAP = new Map();
  const INIT = {
    level: "device",
    expanded: [],
    openBundles: [],
    focus: null,
    evidence: ["observed", "configured"],
    l3Kinds: ["subnet-attachment", "l3-neighbor"],
    pins: {},
    scope: "site1-fw-01",
    vlan: null,
    logicalKinds: ["l2-membership", "subnet-attachment", "l3-neighbor"],
  };
  /**
   * 前の図の座標から始めてよい範囲（表示・スナップショット・粒度・近所・VLAN）。
   * 同じ鍵の中の開閉では前の図に合わせ、鍵が変わったら全体を合わせ直す
   */
  const contextKey = (view, snap, opt) =>
    `${view}|${snap}|${view === "physical" ? `${opt.level}|${opt.focus || ""}` : view === "logical" ? `vlan ${opt.vlan || ""}` : ""}`;
  const toOpt = (s, view) => ({
    level: s.level,
    expanded: new Set(s.expanded),
    openBundles: new Set(s.openBundles),
    evidence: new Set(s.evidence),
    l3Kinds: new Set(s.l3Kinds),
    scope: s.scope,
    focus: view === "physical" ? s.focus : null,
    vlan: view === "logical" ? s.vlan || null : null,
    logicalKinds: new Set(s.logicalKinds || INIT.logicalKinds),
  });

  /** ビューの設定（粒度・開閉・固定など）と、戻す・やり直すの履歴。設定はこの閲覧者のブラウザに残す */
  function useViewState() {
    // 根拠の絞り込みは保存したものを使わず、毎回すべてに戻す
    const [vs, setVs] = useState(() => ({ ...INIT, ...store.get("view", {}), evidence: ["observed", "configured"] }));
    const hist = useRef({ past: [], future: [] });
    useEffect(() => {
      store.set("view", vs);
    }, [vs]);
    const update = useCallback(
      (fn) =>
        setVs((s) => {
          hist.current.past.push(s);
          if (hist.current.past.length > HISTORY_MAX) hist.current.past.shift();
          hist.current.future = [];
          return fn(s);
        }),
      [],
    );
    const undo = useCallback(
      () =>
        setVs((s) => {
          const p = hist.current.past.pop();
          if (!p) return s;
          hist.current.future.push(s);
          return p;
        }),
      [],
    );
    const redo = useCallback(
      () =>
        setVs((s) => {
          const f = hist.current.future.pop();
          if (!f) return s;
          hist.current.past.push(s);
          return f;
        }),
      [],
    );
    return { vs, update, undo, redo, canUndo: hist.current.past.length > 0, canRedo: hist.current.future.length > 0 };
  }

  /**
   * 配置（ELK）と、React Flow に渡すノード・線。投影の入力が変わったときだけ ELK を呼び、古い世代の結果は捨てる（8.6）。
   * 固定だけが変わったら ELK は呼ばない（ほかのノードを動かさない）。
   */
  function useLayout({ engine, ir, view, ctxKey, opt, pins, relayoutTick, freshLayout, pendingFocus, rf }) {
    const [lay, setLay] = useState(null);
    const [rfNodes, setRfNodes] = useState([]);
    const [baseEdges, setBaseEdges] = useState([]);
    const pinsRef = useRef(pins);
    pinsRef.current = pins;
    const gen = useRef(0);
    const lastRes = useRef(null);
    const lastLay = useRef({});
    const needFit = useRef(false);
    const fitKey = useRef("");
    // 寄せる範囲は配置の座標から計算する（画面外のノードは描かず大きさが測られないので fitView は使わない）
    useEffect(() => {
      if (!needFit.current || !rf.current || !lay || !lay.nodes) return;
      const only = needFit.current === true ? null : new Set(needFit.current);
      needFit.current = false;
      const b = boundsOf(only ? lay.nodes.filter((n) => only.has(n.id)) : lay.nodes);
      if (b) setTimeout(() => rf.current && rf.current.fitBounds(b, { padding: only ? 0.25 : 0.08, duration: 0 }), 20);
    }, [rfNodes]);

    useEffect(() => {
      if (!engine || !engine.elk) return;
      const g = ++gen.current;
      const vg = C.project(ir, view, opt);
      // 前の図の座標から始めるのは、同じ文脈の中で開閉したときだけ
      const prevLay = lastLay.current[view] && lastLay.current[view].ctxKey === ctxKey ? lastLay.current[view] : null;
      const anchor = prevLay && !freshLayout.current ? prevLay : null;
      freshLayout.current = false;
      (async () => {
        try {
          let res = null,
            note = null;
          if (!vg.manual) {
            // 前の図があれば、合わせた配置と作り直しの両方を作り、交差の少ない方を選ぶ（chooseLayout）
            const stable = anchor ? C.alignTo(await engine.elk.layout(C.toElk(vg, anchor)), anchor) : null;
            if (g !== gen.current) return;
            const fresh = await engine.elk.layout(C.toElk(vg, null));
            const chosen = C.chooseLayout(vg, stable, fresh, pinsRef.current);
            res = chosen.res;
            note = chosen.note;
          }
          if (g !== gen.current) return;
          lastRes.current = { ir, vg, res, prev: prevLay, note, ctxKey, expanded: opt.expanded };
          place(true);
        } catch (err) {
          if (g === gen.current) setLay({ error: String(err) });
        }
      })();
    }, [engine, ir, view, opt, relayoutTick]);
    useEffect(() => {
      if (lastRes.current) place(false);
    }, [pins]);

    function place(isNew) {
      // IR は配置した時点のものを使う。スナップショットを切り替えた直後は、画面の ir と配置の結果（vg）が別のスナップショットのことがある
      const { ir, vg, res, prev, note } = lastRes.current;
      const l = C.finish(vg, res, pinsRef.current);
      // 物理のポートには、その口の IP を添える（拡大したときに収まるものだけ出す）
      if (vg.view === "physical")
        for (const nd of l.nodes)
          if (nd.type === "device")
            for (const p of nd.ports)
              if (p.key.startsWith("if:")) {
                const ifEnt = ir.entities.get(`if:${nd.id}:${p.key.slice(3)}`);
                if (ifEnt && ifEnt.attributes.ip) p.ip = ifEnt.attributes.ip;
              }
      setLay(l);
      if (isNew) {
        l.ctxKey = lastRes.current.ctxKey;
        lastLay.current[view] = l;
      }
      // 開いたまとまりは枠で囲む（配置の後に外接矩形で作る。大きい枠ほど下に敷く）。枠の見出し（「− 閉じる」）は線より上に置く
      const frames = vg.view === "physical" ? C.framesOf(ir, l, lastRes.current.expanded || new Set()) : [];
      const still = { draggable: false, selectable: false, focusable: false };
      setRfNodes([
        ...frames
          .sort((a, b) => b.size - a.size)
          .map((f, i) => ({
            id: f.id,
            type: "frame",
            position: { x: f.x, y: f.y },
            ...still,
            zIndex: Z.frameBase + i,
            className: "frame-node",
            width: f.w,
            height: f.h,
            style: { width: f.w, height: f.h },
            data: { f },
          })),
        ...frames.map((f) => ({
          id: `${f.id}:head`,
          type: "frameHead",
          position: { x: f.x, y: f.y },
          ...still,
          zIndex: Z.frameHead,
          className: "frame-head-node",
          data: { f },
        })),
        ...l.nodes.map((n) => ({
          id: n.id,
          type: n.type === "ha-group" ? "haGroup" : "card",
          position: n.parent ? { x: n.rx, y: n.ry } : { x: n.x, y: n.y },
          parentId: n.parent || undefined,
          extent: n.parent ? "parent" : undefined,
          draggable: view !== "ha",
          selectable: n.type !== "ha-group",
          width: n.w,
          height: n.h,
          data: { n },
        })),
      ]);
      const arrow = { type: MarkerType.ArrowClosed, width: 16, height: 16 };
      setBaseEdges(
        C.drawOrder(l.edges).map((e) => ({
          id: e.id,
          source: e.source,
          target: e.target,
          sourceHandle: e.sp,
          targetHandle: e.tp,
          type: "routed",
          data: { e },
          markerEnd: e.directed && !e.reversed ? arrow : undefined,
          markerStart: e.directed && e.reversed ? { ...arrow, orient: "auto-start-reverse" } : undefined,
        })),
      );
      if (!isNew) return;
      // 文脈を変えたら全体を合わせ直す。開く・閉じるでは合わせ直さない（見ていた所を保つ）。検索で移る途中なら、寄せは検索の側で行う
      if (fitKey.current !== lastRes.current.ctxKey) {
        fitKey.current = lastRes.current.ctxKey;
        needFit.current = true;
      } else if (pendingFocus.current) {
        /* 検索の側で寄せる */
      } else if (prev) {
        // 開いた・閉じたとき: 作り直したなら全体に、前の図に合わせたなら新しく出たノードに寄せる
        const had = new Set(prev.nodes.map((n) => n.id));
        const added = l.nodes.filter((n) => !had.has(n.id)).map((n) => n.id);
        if (note) needFit.current = true;
        else if (added.length) needFit.current = added;
      }
    }

    const onNodesChange = useCallback(
      (ch) =>
        setRfNodes((ns) =>
          applyNodeChanges(
            ch.filter((c) => c.type === "position" || c.type === "dimensions"),
            ns,
          ),
        ),
      [],
    );
    return { lay, rfNodes, baseEdges, onNodesChange };
  }

  /**
   * 選択と強調: 選んだノード・線、詳細欄の行で選んだ関係（pick）、2 台の間の接続の候補（Shift + クリック）。
   * pick は選択に結び付けて持つので、選択が変われば外れる
   */
  function useSelection({ ir, lay, view, rf, canvasRef }) {
    const [sel, setSel] = useState(null);
    const [pathPair, setPathPair] = useState([]);
    const [pathIdx, setPathIdx] = useState(-1);
    const clear = useCallback(() => {
      setSel(null);
      setPathPair([]);
    }, []);
    const onNodeClick = useCallback(
      (ev, node) => {
        if (node.type === "frame" || node.type === "frameHead") return;
        if (ev.shiftKey && view === "physical" && sel && sel.type === "node") {
          setPathPair([sel.id, node.id]);
          setPathIdx(-1);
          return;
        }
        setSel({ type: "node", id: node.id });
        setPathPair([]);
      },
      [view, sel],
    );
    const selectEdge = useCallback((id) => {
      setSel({ type: "edge", id });
      setPathPair([]);
    }, []);

    // 接続の候補（物理の線だけ。保証ではない）
    const paths = useMemo(() => {
      if (pathPair.length !== 2 || !lay) return [];
      const devOf = (nid) => {
        const n = lay.nodes.find((x) => x.id === nid);
        return n ? (n.type === "group" ? n.members[0] : n.type === "pair" ? n.entityIds[0] : n.entityId) : null;
      };
      const a = devOf(pathPair[0]),
        b = devOf(pathPair[1]);
      if (!a || !b || a === b) return [];
      return C.candidatePaths(ir, a, b, 8);
    }, [pathPair, lay, ir]);
    const { pathEdges, pathNodes } = useMemo(() => {
      const pe = new Set(),
        pn = new Set();
      if (!lay || !paths.length) return { pathEdges: pe, pathNodes: pn };
      const use = pathIdx >= 0 ? [paths[pathIdx]] : paths;
      const rels = new Set(use.flatMap((p) => p.relations));
      const devs = new Set(use.flatMap((p) => p.devices));
      for (const e of lay.edges) if (e.relIds.some((r) => rels.has(r))) pe.add(e.id);
      for (const n of lay.nodes)
        if (
          devs.has(n.entityId) ||
          (n.members || []).some((m) => devs.has(m)) ||
          (n.entityIds || []).some((m) => devs.has(m))
        )
          pn.add(n.id);
      return { pathEdges: pe, pathNodes: pn };
    }, [paths, pathIdx, lay]);

    // 詳細欄の「ポートと相手」で選んだ関係（relation ID）と、それを描いた線
    const [picked, setPicked] = useState({ sel: null, rel: null });
    const pickRel = picked.sel === sel ? picked.rel : null;
    const setPickRel = useCallback((rel) => setPicked({ sel, rel }), [sel]);
    const edgeOfRel = useMemo(() => {
      const m = new Map();
      if (lay && lay.edges) for (const e of lay.edges) for (const r of e.relIds || []) if (!m.has(r)) m.set(r, e.id);
      return m;
    }, [lay]);
    const pickEdge = pickRel ? edgeOfRel.get(pickRel) || null : null;
    const pick = useMemo(
      () => ({ rel: pickRel, set: setPickRel, edgeOf: (r) => edgeOfRel.get(r) || null }),
      [pickRel, setPickRel, edgeOfRel],
    );
    // 強調する線: 詳細欄の行で選んだ線か、図でクリックした線。どちらも同じ見た目（一番上に太く描き、ほかを薄くし、両端の機器に枠）
    const focusEdge = pickEdge || (sel && sel.type === "edge" ? sel.id : null);
    // 詳細欄の行から選んだときだけ、両端のノードが入るように寄せる（図でクリックした線は見えているので動かさない）
    useEffect(() => {
      if (!pickEdge || !lay || !rf.current) return;
      const e = lay.edges.find((x) => x.id === pickEdge);
      if (!e) return;
      const ends = lay.nodes.filter((n) => n.id === e.source || n.id === e.target);
      const xs = [...e.points.map((p) => p.x), ...ends.flatMap((n) => [n.x, n.x + n.w])],
        ys = [...e.points.map((p) => p.y), ...ends.flatMap((n) => [n.y, n.y + n.h])];
      const x0 = Math.min(...xs),
        x1 = Math.max(...xs),
        y0 = Math.min(...ys),
        y1 = Math.max(...ys);
      const box = canvasRef.current;
      const W = box ? box.clientWidth : 1000,
        H = box ? box.clientHeight : 700;
      const zoom = Math.min(
        FIT.maxZoom,
        Math.max(FIT.minZoom, Math.min(W / ((x1 - x0) * FIT.scale + FIT.pad), H / ((y1 - y0) * FIT.scale + FIT.pad))),
      );
      rf.current.setCenter((x0 + x1) / 2, (y0 + y1) / 2, { zoom, duration: motionMs(450) });
    }, [pickEdge, lay]);
    const [pickEnds, pickPorts] = useMemo(() => {
      const s = new Set(),
        ps = new Set();
      const e = focusEdge && lay ? lay.edges.find((x) => x.id === focusEdge) : null;
      if (e) {
        s.add(e.source);
        s.add(e.target);
        ps.add(e.sp);
        ps.add(e.tp);
      }
      return [s, ps];
    }, [focusEdge, lay]);

    // 選んだノードにつながる線と、その相手
    const { hlEdges, neighbor } = useMemo(() => {
      const h = new Set(),
        nb = new Set();
      if (lay && sel && sel.type === "node") {
        nb.add(sel.id);
        for (const e of lay.edges)
          if (e.source === sel.id || e.target === sel.id) {
            h.add(e.id);
            nb.add(e.source);
            nb.add(e.target);
          }
      }
      return { hlEdges: h, neighbor: nb };
    }, [lay, sel]);
    return {
      sel,
      setSel,
      clear,
      onNodeClick,
      selectEdge,
      pathPair,
      pathIdx,
      setPathIdx,
      paths,
      pathEdges,
      pathNodes,
      pick,
      pickRel,
      setPickRel,
      focusEdge,
      pickEnds,
      pickPorts,
      hlEdges,
      neighbor,
    };
  }

  /**
   * 検索: 当たりを選ぶと、閉じた pod・rack を外から順に開き、ビューを切り替え、そのノードへ寄せて光らせる。
   * 配置が出来上がるまで pendingFocus に持って待つ
   */
  function useSearch({
    ir,
    index,
    vs,
    view,
    update,
    tooBig,
    onAction,
    setNotice,
    setView,
    setSel,
    lay,
    rf,
    pendingFocus,
  }) {
    const [q, setQ] = useState("");
    const [flash, setFlash] = useState(null);
    const [focusTick, setFocusTick] = useState(0);
    const exactFocus = useRef(false);
    const results = useMemo(() => {
      const t = q.trim().toLowerCase();
      if (t.length < 2) return [];
      return index.filter((x) => VIEWS.some(([v]) => v === x.view) && x.text.includes(t)).slice(0, 9);
    }, [q, index]);
    const go = (hit) => {
      setQ("");
      let target = hit.kind === "interface" || hit.kind === "lag" ? hit.owner : hit.id;
      if (hit.kind === "pool-member") {
        const pool = `pool:${hit.id.split(":")[1]}`;
        if (!vs.expanded.includes(pool)) onAction("expand", pool);
      }
      const dev = ir.entities.get(target);
      // 機器が閉じた pod・rack の中にあれば、外から順に開く（上限を超えるなら開かずにまとまりへ移る）
      if (dev && hit.view === "physical") {
        const need = C.chainOf(ir, dev.id).filter((c) => !vs.expanded.includes(c));
        if (need.length) {
          const next = { ...vs, expanded: [...vs.expanded, ...need], focus: null };
          if (!tooBig(next)) {
            update(() => next);
            exactFocus.current = true;
          } else setNotice(`${dev.id} を出すとノードが上限を超えるので、まとまりを示した。`);
        }
      }
      if (dev && dev.attributes && dev.attributes.group && !vs.expanded.includes(`grp:${dev.attributes.group}`))
        target = `grp:${dev.attributes.group}`;
      if (hit.view !== view) {
        location.hash = hit.view;
        setView(hit.view);
      }
      pendingFocus.current = target;
      setFocusTick((t) => t + 1);
    };
    useEffect(() => {
      const t = pendingFocus.current;
      if (!t || !lay || !rf.current) return;
      // 開いている途中なら、まとまりではなく機器そのものが出るまで待つ
      const exact = lay.nodes.find((x) => x.id === t || x.entityId === t || (x.entityIds || []).includes(t));
      const n = exact || (exactFocus.current ? null : lay.nodes.find((x) => (x.members || []).includes(t)));
      if (!n) return;
      pendingFocus.current = null;
      exactFocus.current = false;
      setSel({ type: "node", id: n.id });
      setFlash(n.id);
      setTimeout(() => setFlash(null), 1600);
      rf.current.setCenter(n.x + n.w / 2, n.y + n.h / 2, {
        zoom: Math.min(1.1, Math.max(0.5, 900 / (n.w + 300))),
        duration: motionMs(500),
      });
    }, [lay, focusTick]);
    return { q, setQ, results, go, flash };
  }

  /* ---------- 本体 ---------- */
  function LeftPanel({ view, vs, ir, lay, update, onAction }) {
    const levelOn = (k) => vs.level === k || (k === "overview" && vs.level === "pair");
    const kinds = vs.logicalKinds || INIT.logicalKinds;
    // 凡例の帯域は、今の図にある線から取る（色も太さも図と同じ）
    const speeds = SPEED_ORDER.map((k) => (lay && lay.edges ? lay.edges.find((e) => e.speedKey === k) : null)).filter(
      Boolean,
    );
    return html`<aside class="left">
    ${
      view === "physical"
        ? html`<section><h2>粒度</h2><div class="seg">${LEVELS.map(([k, l]) => html`<button key=${k} type="button" class=${levelOn(k) ? "on" : ""} aria-pressed=${vs.level === k} onClick=${() => onAction("level", k)}>${l}</button>`)}</div>
      <dl class="howto lv">${LEVELS.map(([k, l, d]) => html`<${React.Fragment} key=${k}><dt class=${levelOn(k) ? "on" : ""}>${l}</dt><dd>${d}</dd></${React.Fragment}>`)}</dl></section>`
        : null
    }
    ${
      view === "physical"
        ? html`<section><h2>操作</h2><dl class="howto">
      <dt>クリック</dt><dd>機器・線・まとまりの詳細を右に出す</dd>
      <dt>＋ 詳細</dt><dd>まとめたものを 1 台ずつ開く。枠の「− 閉じる」で戻す</dd>
      <dt>ドラッグ</dt><dd>その位置に固定する</dd>
      <dt>Esc</dt><dd>選択を外す</dd></dl></section>`
        : null
    }
    ${
      view === "logical" && !vs.vlan
        ? html`<section><h2>描くもの</h2>${LOGICAL_KINDS.map(
            ([
              k,
              l,
            ]) => html`<label key=${k} class="ck"><input type="checkbox" id=${`lk-${k}`} checked=${kinds.includes(k)}
      onChange=${() =>
        update((s) => {
          const cur = s.logicalKinds || INIT.logicalKinds;
          return { ...s, logicalKinds: cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k] };
        })} />${l}</label>`,
          )}</section>`
        : null
    }
    ${
      view === "logical"
        ? html`<section><h2>VLAN ごとのトポロジ</h2><div class="vlist">
      <button type="button" class=${`chip ${!vs.vlan ? "on" : ""}`} onClick=${() => update((s) => ({ ...s, vlan: null }))}>全体（論理構成）</button>
      ${[...ir.entities.values()]
        .filter((e) => e.kind === "vlan")
        .sort((a, b) => a.attributes.tag - b.attributes.tag)
        .map(
          (v) => html`<button key=${v.id} type="button" class=${`chip ${vs.vlan === v.attributes.tag ? "on" : ""}`}
        onClick=${() => update((s) => ({ ...s, vlan: v.attributes.tag }))}><b class="mono">${v.label}</b> ${[...new Set(Object.values(v.attributes.names))].join(" / ")}</button>`,
        )}</div>
      ${vs.vlan ? html`<p class="hint">この VLAN を通す物理の線だけを描く。通すかは両端のポートの設定（access・trunk の allowed vlan・tagged）で決めた。</p>` : null}</section>`
        : null
    }
    <section class="legend"><h2>凡例</h2>
      ${speeds.length ? html`<ul class="speeds" aria-label="帯域の色と太さ">${speeds.map((x) => html`<li key=${x.speedKey}><${SpeedSwatch} k=${x.speedKey} w=${x.width} />${x.speedKey.toUpperCase()}</li>`)}</ul>` : null}
      ${
        view === "logical" && !vs.vlan
          ? html`<svg viewBox="0 0 200 92" width="200" height="92" role="img" aria-label="線の凡例">
        <line x1="4" y1="10" x2="44" y2="10" class="lg solid" /><text x="52" y="14">IP で接続</text>
        <line x1="4" y1="30" x2="44" y2="30" class="lg dashed" /><text x="52" y="34">VLAN の所属（IP なし）</text>
        <line x1="4" y1="50" x2="44" y2="50" class="lg dashed accent" /><text x="52" y="54">ルーティングの隣接</text>
        <rect x="4" y="66" width="40" height="18" rx="3" class="lg-port" /><text x="52" y="79">VLAN・サブネット</text>
      </svg>`
          : html`<svg viewBox="0 0 200 64" width="200" height="64" role="img" aria-label="線の凡例">
        <line x1="4" y1="10" x2="44" y2="10" class="lg solid" /><text x="52" y="14">物理の線</text>
        <rect x="4" y="25" width="40" height="10" rx="3" class="lg-mesh" /><text x="52" y="34">メッシュの帯</text>
        <rect x="4" y="46" width="10" height="10" class="lg-port" /><text x="22" y="55">ポート</text>
      </svg><p class="hint">LAG かどうかは、線を選ぶと詳細に出ます。</p>`
      }
    </section>
  </aside>`;
  }
  /** 図の右上の道具: 戻す・やり直す / 整え直す / 固定の数と外す / 設定の書き出し。押せないものは出さないか無効にする */
  function CanvasBar({ vh, nPins, onRelayout, onUnpin, onJson }) {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    return html`<div class="canvas-bar" role="toolbar" aria-label="図の操作">
    <div class="grp"><button type="button" class="ibtn" onClick=${vh.undo} disabled=${!vh.canUndo} aria-label="元に戻す" title=${`元に戻す（${mac ? "⌘Z" : "Ctrl+Z"}）`}>↶</button>
      <button type="button" class="ibtn" onClick=${vh.redo} disabled=${!vh.canRedo} aria-label="やり直す" title=${`やり直す（${mac ? "⇧⌘Z" : "Ctrl+Shift+Z"}）`}>↷</button></div>
    <div class="grp"><button type="button" class="tbtn" onClick=${onRelayout} title="固定した機器はそのままで、ほかを並べ直す">整え直す</button>
      ${nPins ? html`<span class="pinchip" title="ドラッグで固定した機器">固定 ${nPins} 台</span><button type="button" class="tbtn" onClick=${onUnpin}>固定を外す</button>` : null}</div>
    <div class="grp"><button type="button" class="ibtn" onClick=${onJson} aria-label="ビューの設定（JSON）" title="ビューの設定（JSON）を見る・写す">{ }</button></div>
  </div>`;
  }
  function JsonDialog({ viewDef, onClose }) {
    const copy = (e) => {
      const t = document.getElementById("viewjson");
      navigator.clipboard
        .writeText(t.value)
        .then(() => {
          e.target.textContent = "写した";
        })
        .catch(() => {
          t.select();
          e.target.textContent = "選択した（⌘C で写す）";
        });
    };
    return html`<div class="modal" role="dialog" aria-modal="true" aria-label="ビューの設定" onClick=${(e) => {
      if (e.target.classList.contains("modal")) onClose();
    }}>
    <div class="dialog"><h2>ビューの設定（ViewDefinition）</h2><p class="hint">座標と開閉だけ。ネットワークの元のデータには書き戻さない。</p>
      <textarea id="viewjson" readonly rows="16" value=${JSON.stringify(viewDef, null, 2)}></textarea>
      <div class="row"><button type="button" class="btn" onClick=${copy}>写す</button>
      <button type="button" class="btn ghost" onClick=${onClose}>閉じる</button></div></div></div>`;
  }
  /** 差分の状態を、関係の束（線）について 1 つにまとめる */
  function edgeStatus(status, e) {
    const s = e.relIds.map((r) => status.get(r)).filter(Boolean);
    if (!s.length) return null;
    if (s.every((x) => x === "removed")) return "removed";
    if (s.includes("added")) return "added";
    return s.includes("changed") || s.includes("removed") ? "changed" : null;
  }

  function App() {
    const [engine, setEngine] = useState(null);
    const [view, setView] = useState(() => viewOfHash() || "physical");
    const [snap, setSnap] = useState("cur");
    const vh = useViewState();
    const { vs, update, undo, redo } = vh;
    const [notice, setNotice] = useState(null);
    const [showJson, setShowJson] = useState(false);
    const [relayoutTick, setRelayoutTick] = useState(0);
    const [zoomCls, setZoomCls] = useState("");
    const rf = useRef(null);
    const canvasRef = useRef(null);
    const freshLayout = useRef(false);
    const pendingFocus = useRef(null);

    useEffect(() => {
      makeEngine()
        .then(setEngine)
        .catch((err) => setEngine({ error: String(err) }));
    }, []);
    useEffect(() => {
      const f = () => {
        const v = viewOfHash();
        if (v) setView(v);
      };
      addEventListener("hashchange", f);
      return () => removeEventListener("hashchange", f);
    }, []);

    const irs = useMemo(() => {
      const cur = C.adapt(C.rawCurrent()),
        prev = C.adapt(C.rawPrevious());
      const d = C.diffIR(prev, cur);
      return { cur, prev, d };
    }, []);
    // 大規模（合成）は選んだときだけ作る（JS-PERF-012）
    const large = useMemo(() => (snap === "large" ? C.adapt(C.rawLarge()) : null), [snap]);
    const ir = snap === "cur" ? irs.cur : snap === "prev" ? irs.prev : snap === "large" ? large : irs.d.union;
    const status = snap === "diff" ? irs.d.status : EMPTY_MAP;
    const changes = snap === "diff" ? irs.d.changes : EMPTY_MAP;
    const index = useMemo(() => C.searchIndex(ir), [ir]);

    const opt = useMemo(
      () => toOpt(vs, view),
      [
        vs.level,
        vs.expanded,
        vs.openBundles,
        vs.evidence,
        vs.l3Kinds,
        vs.scope,
        vs.focus,
        vs.vlan,
        vs.logicalKinds,
        view,
      ],
    );
    const ctxKey = contextKey(view, snap, opt);
    const pinKey = `${snap}:${view}`; // 固定はスナップショットとビューごと（別のスナップショットへ持ち越さない）
    const pins = vs.pins[pinKey] || EMPTY_PINS;

    const { lay, rfNodes, baseEdges, onNodesChange } = useLayout({
      engine,
      ir,
      view,
      ctxKey,
      opt,
      pins,
      relayoutTick,
      freshLayout,
      pendingFocus,
      rf,
    });

    const onNodeDragStop = useCallback(
      (_, node) => {
        update((s) => ({
          ...s,
          pins: {
            ...s.pins,
            [pinKey]: {
              ...(s.pins[pinKey] || {}),
              [node.id]: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
            },
          },
        }));
      },
      [pinKey, update],
    );

    // 開く前に投影だけ作り、ノードが上限を超えるなら開かずに理由を出す
    const tooBig = (next) => {
      const n = C.project(ir, view, toOpt(next, view)).nodes.length;
      return n > NODE_LIMIT ? n : 0;
    };
    const onAction = useCallback(
      (kind, arg) => {
        if (kind === "expand") {
          const opening = !vs.expanded.includes(arg);
          const next = { ...vs, expanded: opening ? [...vs.expanded, arg] : vs.expanded.filter((x) => x !== arg) };
          const big = opening && tooBig(next);
          if (big) {
            setNotice(
              `開くとノードが ${big} 個になり、上限 ${NODE_LIMIT} を超えるので開かなかった。中の機器を選んで「直接の相手だけを見る」か、検索で 1 台に絞ってください。`,
            );
            return;
          }
          setNotice(null);
          update(() => next);
        }
        if (kind === "focus") update((s) => ({ ...s, focus: s.focus === arg ? null : arg }));
        if (kind === "level") {
          const big = tooBig({ ...vs, level: arg });
          if (big) {
            setNotice(`この粒度ではノードが ${big} 個になり、上限 ${NODE_LIMIT} を超えるので切り替えなかった。`);
            return;
          }
          setNotice(null);
          update((s) => ({ ...s, level: arg }));
        }
        if (kind === "openBundle")
          update((s) => ({
            ...s,
            openBundles: s.openBundles.includes(arg) ? s.openBundles.filter((x) => x !== arg) : [...s.openBundles, arg],
          }));
      },
      [update, vs, ir, view],
    );

    const onNodeDoubleClick = useCallback(
      (_, node) => {
        if (node.type === "frame" || node.type === "frameHead") return;
        const n = node.data.n;
        if (
          n.type === "pair" ||
          n.type === "group" ||
          n.type === "container" ||
          n.type === "layer" ||
          n.type === "mesh"
        )
          return onAction("expand", n.id);
        if (n.type === "pool" || n.type === "member-group") return onAction("expand", n.entityId);
        if (view === "physical" && n.type === "device") return onAction("expand", n.id);
      },
      [onAction, view],
    );

    const S = useSelection({ ir, lay, view, rf, canvasRef });
    const {
      sel,
      setSel,
      clear,
      pick,
      pickRel,
      setPickRel,
      focusEdge,
      pickEnds,
      pickPorts,
      pathEdges,
      pathNodes,
      hlEdges,
      neighbor,
      selectEdge,
    } = S;
    const search = useSearch({
      ir,
      index,
      vs,
      view,
      update,
      tooBig,
      onAction,
      setNotice,
      setView,
      setSel,
      lay,
      rf,
      pendingFocus,
    });

    // 強調した線を一番上に描く
    const rfEdges = useMemo(
      () => baseEdges.map((x) => (x.id === focusEdge ? { ...x, zIndex: Z.focusEdge } : x)),
      [baseEdges, focusEdge],
    );

    const ctx = useMemo(
      () => ({
        sel,
        flash: search.flash,
        pathEdges,
        pathNodes,
        hlEdges,
        selectEdge,
        onAction,
        focusEdge,
        pickEnds,
        pickPorts,
        statusOfNode: (n) =>
          status.get(n.entityId) || (n.entityIds || []).map((x) => status.get(x)).find(Boolean) || null,
        statusOfEdge: (e) => edgeStatus(status, e),
        dimNode: (n) =>
          focusEdge
            ? !pickEnds.has(n.id)
            : (pathNodes.size > 0 && !pathNodes.has(n.id)) || (neighbor.size > 0 && !neighbor.has(n.id)),
        dimEdge: (e) =>
          focusEdge
            ? e.id !== focusEdge
            : (pathEdges.size > 0 && !pathEdges.has(e.id)) || (hlEdges.size > 0 && !hlEdges.has(e.id)),
      }),
      [
        sel,
        search.flash,
        pathEdges,
        pathNodes,
        hlEdges,
        selectEdge,
        onAction,
        status,
        neighbor,
        focusEdge,
        pickEnds,
        pickPorts,
      ],
    );

    useEffect(() => {
      const f = (ev) => {
        if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
        if (ev.key === "Escape") {
          if (pickRel) setPickRel(null);
          else clear();
        }
        if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "z") {
          ev.preventDefault();
          ev.shiftKey ? redo() : undo();
        }
      };
      addEventListener("keydown", f);
      return () => removeEventListener("keydown", f);
    }, [undo, redo, pickRel, setPickRel, clear]);

    // 拡大したら、収まる IP だけを出す（描き直し・開閉のたびと、動かし終えたとき。大きい図は見えるカードだけ描くので）
    const runFit = useCallback(() => requestAnimationFrame(() => fitPips(canvasRef.current)), []);
    useEffect(() => {
      if (zoomCls === "lod-near") {
        const id = runFit();
        return () => cancelAnimationFrame(id);
      }
    }, [zoomCls, rfNodes]);

    const switchView = (v) => {
      location.hash = v;
      setView(v);
      clear();
    };
    const viewDef = {
      id: `${view}-local`,
      kind: view,
      scopeEntityId: view === "security" ? vs.scope : undefined,
      snapshotId: ir.snapshotId,
      visibleRelationKinds: view === "logical" ? vs.logicalKinds : undefined,
      filters: { evidence: vs.evidence, level: view === "physical" ? vs.level : undefined },
      expandedEntityIds: vs.expanded,
      openBundles: vs.openBundles,
      pinnedPositions: pins,
      layoutDirection: lay ? lay.direction : "DOWN",
      layoutRevision: relayoutTick,
      layoutEngine: "elkjs 0.9.3 layered",
    };
    const relayout = () => {
      freshLayout.current = false;
      setRelayoutTick((t) => t + 1);
    };
    const unpin = () => {
      freshLayout.current = true;
      update((s) => ({ ...s, pins: { ...s.pins, [pinKey]: {} } }));
      setRelayoutTick((t) => t + 1);
    };
    const right = !!sel || snap === "diff";

    return html`<${Ctx.Provider} value=${ctx}><div class=${`app ${right ? "" : "no-right"}`}>
    <header class="top">
      <h1 class="brand"><span class="logo"><${Icon} k="core" size=${20} /></span>netdiagram <span class="sub">Explorer</span></h1>
      <label class="snap"><span class="lbl">スナップショット</span>
        <select id="snap" value=${snap} onChange=${(e) => {
          setSnap(e.target.value);
          setSel(null);
        }}>
          <option value="cur">2026-11-15（現在）</option><option value="prev">2026-11-08（前回）</option><option value="diff">差分（前回 → 現在）</option><option value="large">大規模（合成）</option>
        </select></label>
      <nav class="tabs" aria-label="ビュー">${VIEWS.map(([v, l]) => html`<button key=${v} type="button" class=${v === view ? "on" : ""} aria-current=${v === view ? "page" : undefined} onClick=${() => switchView(v)}>${l}</button>`)}</nav>
      <div class="search">
        <label class="lbl" for="q">探す</label><input id="q" type="search" placeholder="ホスト名・IP・ポート・VLAN" value=${search.q} onInput=${(e) => search.setQ(e.target.value)} />
        ${search.results.length ? html`<ul class="results">${search.results.map((r) => html`<li key=${r.id}><button type="button" onClick=${() => search.go(r)}><span class="rk">${r.kind}</span><span class="mono">${r.label}</span>${r.owner ? html`<span class="muted"> · ${r.owner}</span>` : null}</button></li>`)}</ul>` : null}
      </div>
    </header>

    <${LeftPanel} view=${view} vs=${vs} ir=${ir} lay=${lay} update=${update} onAction=${onAction} />

    <main class=${`canvas ${zoomCls}`} ref=${canvasRef}>
      ${!engine ? html`<div class="loading">配置のエンジン（ELK）を読み込んでいます…</div>` : engine.error ? html`<div class="loading bad">ELK を読み込めなかった: ${engine.error}</div>` : null}
      ${lay && lay.error ? html`<div class="loading bad">配置に失敗した: ${lay.error}（前の図を残す）</div>` : null}
      ${lay && lay.nodes && !lay.nodes.length ? html`<div class="loading">${view === "logical" && vs.vlan ? `VLAN${vs.vlan} を通す物理の線は、入力の設定と LLDP には無い。` : "このスナップショットの入力には、このビューに描く関係が無い。"}</div>` : null}
      <${ReactFlow} nodes=${rfNodes} edges=${rfEdges} nodeTypes=${nodeTypes} edgeTypes=${edgeTypes} onInit=${(i) => {
        rf.current = i;
      }}
        onNodesChange=${onNodesChange} onNodeDragStop=${onNodeDragStop} onNodeClick=${S.onNodeClick} onNodeDoubleClick=${onNodeDoubleClick}
        onEdgeClick=${(_, e) => selectEdge(e.id)} onPaneClick=${clear}
        onMove=${(_, vp) => {
          const c = vp.zoom < ZOOM_FAR ? "lod-far" : vp.zoom > ZOOM_NEAR ? "lod-near" : "";
          if (c !== zoomCls) setZoomCls(c);
        }}
        onMoveEnd=${(_, vp) => {
          if (vp.zoom > ZOOM_NEAR) runFit();
        }}
        onlyRenderVisibleElements=${rfNodes.length > VISIBLE_ONLY_OVER} nodesConnectable=${false} edgesFocusable=${true} elementsSelectable=${true} zoomOnDoubleClick=${false} minZoom=${0.15} maxZoom=${2.5} proOptions=${{ hideAttribution: false }}>
        <${Background} gap=${22} size=${1.2} />
        <${Controls} showInteractive=${false} position="bottom-left" />
      </${ReactFlow}>
      <${CanvasBar} vh=${vh} nPins=${Object.keys(pins).length} onRelayout=${relayout} onUnpin=${unpin} onJson=${() => setShowJson(true)} />
      ${
        view === "physical" && (vs.expanded.length || vs.focus)
          ? html`<div class="canvas-tools">
        ${vs.focus ? html`<button type="button" class="btn sm" onClick=${() => onAction("focus", vs.focus)}>全体の表示に戻る（いまは ${vs.focus} の近所）</button>` : null}
        ${vs.expanded
          .filter((x) => x.startsWith("mesh:"))
          .map(
            (x) =>
              html`<button key=${x} type="button" class="btn sm" onClick=${() => onAction("expand", x)}>${x
                .slice(5)
                .split(">")
                .map((r) => C.ROLE_JA[r] || r)
                .join(" × ")} の線を帯に戻す</button>`,
          )}
        ${vs.expanded.length ? html`<button type="button" class="btn sm" onClick=${() => update((s) => ({ ...s, expanded: [], focus: null }))}>開いた詳細をすべて閉じる</button>` : null}</div>`
          : null
      }
      <div class="meta">収集 ${ir.collectedAt || "—"} · ${ir.snapshotId}${snap === "diff" ? `（${ir.label}）` : ""} · ${snap === "large" ? `合成（${devCount(ir)}）` : "見本（架空の webco）"}</div>
      ${notice ? html`<div class="notice-float" role="status"><span>${notice}</span><button type="button" class="btn sm ghost" onClick=${() => setNotice(null)}>閉じる</button></div>` : null}
      ${lay && lay.banner ? html`<div class="banner">${lay.banner}</div>` : null}
      ${
        S.pathPair.length === 2
          ? html`<div class="pathbox"><b>接続の候補 ${S.paths.length} 本</b>（物理の線だけをたどった最短。通信できることの保証ではない）
        <div class="chips">${S.paths.map((p, i) => html`<button key=${i} type="button" class=${`chip ${S.pathIdx === i ? "on" : ""}`} onClick=${() => S.setPathIdx(S.pathIdx === i ? -1 : i)}>${i + 1}: ${p.devices.join(" → ")}</button>`)}</div></div>`
          : null
      }
    </main>

    ${
      right
        ? html`<aside class="right">
      ${sel ? html`<div class="right-head"><button type="button" class="btn sm ghost" onClick=${clear} aria-label="詳細を閉じる">閉じる ×</button></div>` : null}
      ${sel ? html`<section class="insp"><${Inspector} ir=${ir} lay=${lay || { nodes: [], edges: [] }} sel=${sel} onAction=${onAction} status=${status} changes=${changes} pick=${pick} /></section>` : null}
      ${
        snap === "diff"
          ? html`<section><h2>差分</h2><p class="small">${Object.entries(countBy([...status.values()], (s) => s))
              .map(([k, v]) => `${k === "added" ? "追加" : k === "removed" ? "削除" : "変更"} ${v}`)
              .join(" · ")}（実体と関係。ID で突き合わせた）</p></section>`
          : null
      }
    </aside>`
        : null
    }

    ${showJson ? html`<${JsonDialog} viewDef=${viewDef} onClose=${() => setShowJson(false)} />` : null}
  </div></${Ctx.Provider}>`;
  }

  ReactDOM.createRoot(document.getElementById("root")).render(
    html`<${ReactFlowProvider}><${App} /></${ReactFlowProvider}>`,
  );
})();
