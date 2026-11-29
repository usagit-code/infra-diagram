/* awsdiagram（PoC）の画面。core（AwsCore）の配置と線の折れ点を React Flow で描き、選択・検索・VPC の開閉・点線の切り替え・
 * draw.io の書き出しを受ける。配置と経路は core が決める（ドラッグでは動かさない）。アイコンは AWS の公式（icons.js）。
 * 右の欄: 何も選んでいなければ概要、資源・グループを選べばその詳細、線を選べば線の根拠と両端の資源。 */
(function () {
  "use strict";
  const { useState, useMemo, useRef, useCallback, useEffect } = React;
  const {
    ReactFlow,
    ReactFlowProvider,
    Background,
    Controls,
    Handle,
    Position,
    BaseEdge,
    EdgeLabelRenderer,
    MarkerType,
  } = window.ReactFlow;
  const html = htm.bind(React.createElement);
  const C = window.AwsCore;
  const ICONS = window.AWS_ICONS || {};

  const BOX_Z = {
    account: -50,
    shared: -50,
    onprem: -50,
    region: -49,
    vpc: -48,
    az: -47,
    "subnet-public": -46,
    "subnet-private": -46,
  };
  const ATTR_JA = {
    records: "レコード",
    rules: "ルール",
    behaviors: "振り分け",
    access: "アクセス",
    lifecycle: "ライフサイクル",
    dns: "DNS 名",
    listeners: "リスナー",
    sg: "セキュリティグループ",
    publicIp: "公開 IP",
    privateIp: "プライベート IP",
    privateDns: "プライベート DNS",
    runtime: "ランタイム",
    memory: "メモリ",
    asg: "Auto Scaling グループ",
    cluster: "クラスター",
    service: "サービス",
    image: "イメージ",
    endpoint: "エンドポイント",
    multiAz: "Multi-AZ",
    port: "ポート",
    ips: "IP",
    purpose: "用途",
    role: "役割",
    routeTable: "ルートテーブル",
    routing: "経路",
    tunnels: "トンネル",
    connection: "接続",
    allowedPrefixes: "許可するプレフィックス",
    bgpAsn: "BGP の AS",
    vif: "仮想インターフェース",
  };
  const KIND_JA = {
    account: "AWS アカウント",
    region: "リージョン",
    vpc: "VPC",
    az: "アベイラビリティーゾーン",
    subnet: "サブネット",
    onprem: "社内のデータセンター",
    shared: "ほかのアカウント",
  };

  /** 見本: 小規模（既定）・大規模（URL の #large）・サーバーレス（#serverless）。切り替えは読み込み直す（状態を持ち越さない） */
  const SAMPLES = {
    small: { ja: "小規模（webco）", data: window.AWS_SAMPLE },
    large: { ja: "大規模（集約の確かめ）", data: window.AWS_SAMPLE_LARGE },
    serverless: { ja: "サーバーレス（API Gateway と Lambda）", data: window.AWS_SAMPLE_SERVERLESS },
    multi: { ja: "2 アカウント・2 リージョン（webco）", data: window.AWS_SAMPLE_MULTI },
    vpcshare: { ja: "VPC の共有（3 アカウント）", data: window.AWS_SAMPLE_VPCSHARE },
  };
  // URL の # は「見本」か「見本:アカウント ID」（1 アカウントの図）。切り替えは読み込み直す
  const [HASH_KEY, HASH_ACCT] = location.hash.slice(1).split(":");
  const SAMPLE_KEY = HASH_KEY !== "small" && SAMPLES[HASH_KEY]?.data ? HASH_KEY : "small";
  /** 入力のすべてのアカウント。2 つ以上なら、1 アカウントの図を選べる */
  let ACCOUNTS = [],
    FOCUS = "";
  let IR = null,
    IR_ERROR = null;
  try {
    const whole = C.buildIR(SAMPLES[SAMPLE_KEY].data);
    ACCOUNTS = [...whole.entities.values()].filter((e) => e.kind === "account");
    FOCUS = ACCOUNTS.length > 1 && ACCOUNTS.some((a) => a.accountId === HASH_ACCT) ? HASH_ACCT : "";
    IR = FOCUS ? C.focusAccount(whole, `acct:${FOCUS}`) : whole;
  } catch (err) {
    IR_ERROR = err;
  }
  /** いま描いている見え方（集約した IR）。App が描くたびに入れ替える。図に出ているものはここから引く */
  let V = null;
  const ent = (id) => V.entities.get(id) || IR.entities.get(id);

  /** 暗い配色か（利用者のアイコンは明暗で版が違う。公式の Light と Dark） */
  function useDark() {
    const read = () => {
      const t = document.documentElement.dataset.theme;
      return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    };
    const [d, setD] = useState(read);
    useEffect(() => {
      const mq = matchMedia("(prefers-color-scheme: dark)");
      const on = () => setD(read());
      mq.addEventListener("change", on);
      const mo = new MutationObserver(on);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      return () => {
        mq.removeEventListener("change", on);
        mo.disconnect();
      };
    }, []);
    return d;
  }
  const iconOf = (service, dark) => {
    const s = C.SERVICE[service];
    return ICONS[dark && s.iconDark ? s.iconDark : s.icon];
  };

  /** 線は core の折れ点で描くので、口は 1 つずつあればよい（React Flow が線を描く条件） */
  function Handles() {
    return [
      html`<${Handle} key="s" id="s" type="source" position=${Position.Right} isConnectable=${false} />`,
      html`<${Handle} key="t" id="t" type="target" position=${Position.Left} isConnectable=${false} />`,
    ];
  }

  /** 資源: 公式のアイコン 48px とその下の 2 行のラベル（DS-CHART-027・DS-TYPE-014）。帯は白い札の上にアイコンとラベル */
  function ResNode({ data }) {
    const { e, cls, bar, dark } = data;
    const sv = C.SERVICE[e.service];
    return html`<div class=${`res ${bar ? "bar" : "card"} ${e.aggregate ? "agg" : ""} ${cls}`} title=${`${sv.ja}: ${e.label}`}>
    <${Handles} />
    <img class="icon" src=${iconOf(e.service, dark)} width="48" height="48" alt="" draggable="false" />
    <span class="t">${e.label}</span><span class="s">${e.sub || sv.ja}</span>
  </div>`;
  }

  function boxTitle(n, e) {
    switch (n.kind) {
      case "account":
        return [e.label, e.sub];
      case "region":
        return [`リージョン ${e.label}`, e.sub];
      case "vpc":
        return [`VPC ${e.label}`, e.sub];
      case "az":
        return [n.label, ""];
      case "onprem":
        return [e.label, ""];
      default:
        return [e.label, e.sub];
    }
  }

  /** グループ: 枠の色と左上のグループのアイコン（32px、拡大縮小しない。DS-LAYOUT-022）。見出しを押すと選ぶ */
  function BoxNode({ data }) {
    const { n, e, cls, onToggle, onPick } = data;
    const [t, s] = boxTitle(n, e);
    const g = C.GROUP[n.kind];
    return html`<div class=${`box k-${n.kind} ${n.collapsed ? "closed" : ""} ${cls}`}>
    <${Handles} />
    <div class="bh" role="button" tabindex="0" onClick=${(ev) => {
      ev.stopPropagation();
      onPick(n.id);
    }}
      onKeyDown=${(ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          ev.stopPropagation();
          onPick(n.id);
        }
      }}>
      ${g.icon ? html`<img class="gi" src=${ICONS[g.icon]} width="32" height="32" alt="" draggable="false" />` : null}
      <span class="bt">${t}</span>${s ? html`<span class="bs mono">${s}</span>` : null}
      ${
        n.kind === "vpc" && !n.foreign
          ? html`<button class=${`tg nodrag${n.collapsed ? " go" : ""}`} onClick=${(ev) => {
              ev.stopPropagation();
              onToggle(n.id);
            }}
        aria-expanded=${!n.collapsed}>${n.collapsed ? "詳細" : "閉じる"}</button>`
          : null
      }
    </div>
    ${n.collapsed ? html`<div class="closedbody">${n.foreign ? `ほかのアカウントの VPC（資源 ${n.count} 個）` : `資源 ${n.count} 個を集約`}</div>` : null}
  </div>`;
  }

  /** 線: core が引いた水平・垂直の折れ線（DS-CHART-029）。角は小さく丸める */
  function pathOf(pts) {
    const r = 6;
    let d = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const [px, py] = pts[i - 1],
        [x, y] = pts[i],
        [nx, ny] = pts[i + 1];
      const a = Math.min(r, (Math.abs(x - px) + Math.abs(y - py)) / 2),
        b = Math.min(r, (Math.abs(nx - x) + Math.abs(ny - y)) / 2);
      const ux = Math.sign(x - px),
        uy = Math.sign(y - py),
        vx = Math.sign(nx - x),
        vy = Math.sign(ny - y);
      d += ` L${x - ux * a},${y - uy * a} Q${x},${y} ${x + vx * b},${y + vy * b}`;
    }
    const [lx, ly] = pts[pts.length - 1];
    return `${d} L${lx},${ly}`;
  }
  function RouteEdge({ id, data, style, markerEnd, interactionWidth }) {
    return html`<${React.Fragment}>
    <${BaseEdge} id=${id} path=${pathOf(data.points)} style=${style} markerEnd=${markerEnd} interactionWidth=${interactionWidth} />
    ${
      data.label
        ? html`<${EdgeLabelRenderer}><div class="elabel" style=${{ transform: `translate(${data.label.box.x}px, ${data.label.box.y}px)`, width: `${data.label.box.w}px`, height: `${data.label.box.h}px` }}>
      ${data.label.lines.map((r, i) => html`<div key=${i}>${r}</div>`)}</div></${EdgeLabelRenderer}>`
        : null
    }
  </${React.Fragment}>`;
  }

  const nodeTypes = { card: ResNode, bar: ResNode, box: BoxNode };
  const edgeTypes = { route: RouteEdge };

  /** 線の見本（凡例）。見た目は 3 種だけ（DS-CHART-016） */
  function Swatch({ look }) {
    const L = C.LOOK[look];
    return html`<svg class=${`sw-line l-${look}`} width="44" height="12" aria-hidden="true"><line x1="2" y1="6" x2=${L.arrow ? 38 : 42} y2="6" stroke-width="2"
    stroke-dasharray=${L.dash || undefined} />${L.arrow ? html`<path d="M33 1 L41 6 L33 11" fill="none" stroke-width="1.6" />` : null}</svg>`;
  }

  const relEnds = (r) => [ent(r.from), ent(r.to)];

  /** AZ はデータの実体ではない（VPC の azs の 1 つ）ので、詳細欄のために組み立てる */
  function azEntity(id) {
    const [, vpcId, az] = id.split(":");
    const subnets = [...IR.entities.values()].filter((e) => e.kind === "subnet" && e.vpc === vpcId && e.az === az);
    return { id, kind: "az", label: az, vpc: vpcId, subnets };
  }

  /** 資源やグループの表の行 */
  function entityRows(e) {
    const sv = e.service ? C.SERVICE[e.service] : null;
    const where = C.ancestors(V, e.id)
      .map((a) => ent(a))
      .filter((a) => a.kind === "vpc" || a.kind === "subnet")
      .map((a) => `${KIND_JA[a.kind]} ${a.label}`)
      .reverse()
      .join(" › ");
    const rows = [
      ["ID", e.id],
      ["種類", sv ? sv.ja : KIND_JA[e.kind]],
      e.aggregate && ["数", `${e.members.length} 個（関係の組が同じものをまとめた）`],
      where && ["場所", where],
      e.az && ["AZ", e.az],
      e.span && ["またがる AZ", e.span.azs.join("・")],
      e.kind === "vpc" || e.kind === "subnet"
        ? ["CIDR", e.cidr ?? e.sub]
        : (e.subRaw ?? e.sub) && ["概要", e.subRaw ?? e.sub],
      e.owner && ["所有", `${ACCOUNTS.find((a) => a.id === e.owner)?.label ?? e.owner}（ほかのアカウント）`],
      e.sharedWith && ["RAM の共有先", e.sharedWith.join("・")],
      e.kind === "subnet" && ["層", e.tierLabel],
      e.kind === "subnet" && [
        "種別",
        e.public ? "パブリック（0.0.0.0/0 がインターネットゲートウェイへ）" : "プライベート",
      ],
      ...Object.entries(e.attrs || {}).map(([k, v]) => [ATTR_JA[k] || k, v]),
    ].filter(Boolean);
    return rows;
  }
  const KV = ({ rows }) =>
    html`<table class="kv"><tbody>${rows.map(([k, v]) => html`<tr key=${k}><th scope="row">${k}</th><td class=${k === "ID" ? "mono" : ""}>${v}</td></tr>`)}</tbody></table>`;

  function EntityHead({ e, dark }) {
    const icon = e.service
      ? iconOf(e.service, dark)
      : C.GROUP[e.kind === "subnet" ? (e.public ? "subnet-public" : "subnet-private") : e.kind]?.icon;
    const src = e.service ? icon : icon ? ICONS[icon] : null;
    return html`<div class="ehead">${src ? html`<img src=${src} width=${e.service ? 40 : 32} height=${e.service ? 40 : 32} alt="" />` : null}
    <div><h2 id="insp-h">${e.label}</h2><div class="muted small">${e.service ? C.SERVICE[e.service].ja : KIND_JA[e.kind]}</div></div></div>`;
  }

  /** 集約の中身: 1 つ選ぶと集約を開いてその資源を選ぶ */
  function Members({ e, onPick }) {
    return html`<h3>まとめたもの（${e.members.length}）</h3><ul class="members">${e.members.map((id) => {
      const m = IR.entities.get(id);
      return html`<li key=${id}><button class="lnk" onClick=${() => onPick(id)}>${m.label}<span class="muted small"> ${m.sub || ""}</span></button></li>`;
    })}</ul>`;
  }

  /** 関係の種類ごとの表の見出し: 相手・中身・設定の列の名前を、その種類の情報に合わせる */
  const REL_COLS = {
    request: { peer: "相手", what: "要求", basis: "設定" },
    event: { peer: "相手", what: "呼び出し", basis: "設定" },
    replicate: { peer: "相手", what: "方式", basis: "設定" },
    attach: { peer: "相手", what: "接続", basis: "設定" },
    allow: { peer: "相手", what: "ポート", basis: "SG の規則" },
    route: { peer: "サブネット", peerOut: "行き先", what: "宛先", basis: "ルートテーブル" },
  };
  /** 関係の「設定」の列: 経路はルートテーブルの ID だけ（宛先と行き先は隣の列にある） */
  const relBasis = (r) => (r.kind === "route" && r.table ? r.table : r.basis);

  /** 関係の行を種類ごとに分ける。集約の関係は同じ種類・相手・内容を 1 行にまとめて件数を出す。
   *  経路は同じ宛先の行を 1 行にし、サブネットとルートテーブルを並べる */
  function relGroups(e) {
    const rows = new Map();
    for (const r of V.relations.filter((x) => x.from === e.id || x.to === e.id)) {
      const out = r.from === e.id,
        peer = out ? r.to : r.from;
      const k =
        r.kind === "route" ? `${r.kind}|${out}|${r.label}|${out ? peer : ""}` : `${r.kind}|${out}|${peer}|${r.label}`;
      if (!rows.has(k)) rows.set(k, { r, out, n: 0, peers: [], tables: [] });
      const row = rows.get(k);
      row.n++;
      if (!row.peers.includes(peer)) row.peers.push(peer);
      if (r.table && !row.tables.includes(r.table)) row.tables.push(r.table);
    }
    const groups = new Map();
    for (const row of rows.values()) {
      const g = `${row.r.kind}|${row.r.kind === "route" ? row.out : ""}`;
      if (!groups.has(g)) groups.set(g, { kind: row.r.kind, out: row.out, rows: [] });
      groups.get(g).rows.push(row);
    }
    return [...groups.values()].sort(
      (a, b) => Object.keys(REL_COLS).indexOf(a.kind) - Object.keys(REL_COLS).indexOf(b.kind),
    );
  }

  /** ルートテーブル（サブネット・VPC のルーター・Transit Gateway などの経路）。行き先と関連付けが図にある実体なら押して選べる */
  function RouteTables({ tables, onPick }) {
    const ref = (id, fallback) => {
      const t = IR.entities.get(id);
      return t
        ? html`<button class="lnk mono" onClick=${() => onPick(id)}>${t.label}</button>`
        : html`<span class="mono">${fallback ?? id}</span>`;
    };
    return tables.map(
      (t) => html`<div key=${t.id} class="rtb"><h3>ルートテーブル ${t.id}</h3>
    ${t.associations?.length ? html`<p class="small">関連付け: ${t.associations.map((a, i) => html`${i ? "、" : ""}${ref(a)}`)}</p>` : null}
    <table class="kv"><thead><tr><th scope="col">宛先</th><th scope="col">行き先</th></tr></thead>
    <tbody>${t.routes.map(([d, to], i) => html`<tr key=${i}><td class="mono">${d}</td><td>${to === "local" ? html`<span class="mono">local（VPC の中）</span>` : ref(to)}</td></tr>`)}</tbody></table></div>`,
    );
  }

  function EntityPanel({ e, dark, onPickRel, onPick, onToggle, collapsed, onExpand }) {
    const groups = relGroups(e),
      nRels = groups.reduce((a, g) => a + g.rows.length, 0);
    const kids =
      e.kind === "az"
        ? e.subnets
        : ["account", "region", "vpc", "subnet", "onprem", "shared"].includes(e.kind) && e.zone !== "shared"
          ? [...V.entities.values()].filter((x) => x.parent === e.id)
          : [];
    return html`<section class="insp" aria-labelledby="insp-h">
    <${EntityHead} e=${e} dark=${dark} />
    ${
      e.kind === "az"
        ? html`<${KV} rows=${[
            ["VPC", IR.entities.get(e.vpc).label],
            ["サブネット", `${e.subnets.length} 個`],
          ]} />`
        : html`<${KV} rows=${entityRows(e)} />`
    }
    ${e.aggregate ? html`<button class="btn" onClick=${() => onExpand(e.id)}>個別に開く</button><${Members} e=${e} onPick=${onPick} />` : null}
    ${e.kind === "vpc" && e.zone !== "shared" ? html`<button class="btn" onClick=${() => onToggle(e.id)}>${collapsed.has(e.id) ? "詳細" : "1 枚に閉じる"}</button>` : null}
    ${
      e.kind === "subnet"
        ? html`<${RouteTables} tables=${[e.routeTable]} onPick=${onPick} />
      <p class="hint">選んでいる間、この表の経路を点線で出す（local の行は線にしない）。</p>`
        : null
    }
    ${
      e.kind === "vpc" && e.routeTables?.length
        ? html`<${RouteTables} tables=${e.routeTables} onPick=${onPick} />
      <p class="hint">VPC のルーターが持つルートテーブル。関連付けたサブネットを押すと、そのサブネットの経路を点線で出す。</p>`
        : null
    }
    ${
      e.kind === "resource" && e.routeTables?.length
        ? html`<${RouteTables} tables=${e.routeTables} onPick=${onPick} />
      <p class="hint">行き先はアタッチメントの相手で、図では接続の線で結んでいる。行き先を押すとその相手を選ぶ。</p>`
        : null
    }
    ${
      kids.length
        ? html`<h3>中にあるもの（${kids.length}）</h3><ul class="kids">${kids.map(
            (k) => html`<li key=${k.id}><button class="lnk" onClick=${() => onPick(k.id)}>
      ${k.label}<span class="muted small"> ${k.service ? C.SERVICE[k.service].ja : KIND_JA[k.kind]}</span></button></li>`,
          )}</ul>`
        : null
    }
    ${
      e.kind !== "az"
        ? html`<h3>つながり（${nRels}）</h3>
    ${
      groups.length
        ? groups.map((g) => {
            const cols = REL_COLS[g.kind];
            return html`<div class="relg" key=${`${g.kind}|${g.out}`}><h4>${C.RELATION[g.kind].ja}${g.kind === "route" ? (g.out ? "（このサブネットから）" : "（この行き先へ）") : ""}（${g.rows.length}）</h4>
      <table class="rels"><thead><tr><th scope="col">${g.out && cols.peerOut ? cols.peerOut : cols.peer}</th><th scope="col">${cols.what}</th><th scope="col">${cols.basis}</th></tr></thead><tbody>
      ${g.rows.map(
        ({
          r,
          out,
          n,
          peers,
          tables,
        }) => html`<tr key=${r.id} class="pickable" tabindex="0" onClick=${() => onPickRel(r)} onKeyDown=${(ev) => {
          if (ev.key === "Enter") onPickRel(r);
        }}>
          <td>${r.kind === "route" ? "" : out ? "→ " : "← "}${peers.map((id) => (V.entities.get(id) || IR.entities.get(id))?.label ?? id).join("、")}</td>
          <td class=${r.kind === "route" || r.kind === "allow" ? "mono" : ""}>${r.label}${n > 1 && r.kind !== "route" ? `（${n} 件）` : ""}</td>
          <td class="muted small">${tables.length ? tables.join("、") : relBasis(r)}</td></tr>`,
      )}</tbody></table></div>`;
          })
        : html`<p class="hint">入力にこのものの関係は無い。</p>`
    }`
        : null
    }
  </section>`;
  }

  /** 線の詳細: 根拠の表と、両端の資源の詳細（端を押すとその資源を選ぶ） */
  function EdgePanel({ edge, dark, onPick }) {
    const rels = edge.rels.map((id) => IR.relations.find((r) => r.id === id));
    const ends = [edge.source, edge.target].map((id) => V.entities.get(id) || azEntity(id));
    const L = C.LOOK[edge.look];
    return html`<section class="insp" aria-labelledby="insp-h">
    <h2 id="insp-h">${ends[0].label} ${L.arrow ? "→" : "―"} ${ends[1].label}</h2>
    <p class="muted"><${Swatch} look=${edge.look} /> ${C.RELATION[edge.kind].ja}${rels.length > 1 ? `（関係 ${rels.length} 件をまとめた線）` : ""}</p>
    <table class="rels"><thead><tr><th scope="col">関係</th><th scope="col">${REL_COLS[edge.kind].what}</th><th scope="col">${REL_COLS[edge.kind].basis}</th></tr></thead><tbody>
      ${rels.map((r) => {
        const [x, y] = [IR.entities.get(r.from), IR.entities.get(r.to)];
        return html`<tr key=${r.id}><td>${x.label} → ${y.label}</td><td>${r.label}</td><td class="small">${relBasis(r)}</td></tr>`;
      })}
    </tbody></table>
    ${ends.map(
      (e, i) => html`<div class="end" key=${e.id}>
      <h3>${i === 0 ? (L.arrow ? "出る側" : "端 1") : L.arrow ? "受ける側" : "端 2"}</h3>
      <button class="endbtn" onClick=${() => onPick(e.id)} aria-label=${`${e.label} を選ぶ`}><${EntityHead} e=${e} dark=${dark} /></button>
      <${KV} rows=${e.kind === "az" ? [["VPC", IR.entities.get(e.vpc).label]] : entityRows(e).filter(([k]) => k !== "種類")} />
    </div>`,
    )}
  </section>`;
  }

  /** 表示の設定: 何を見せるかを決める操作だけを置く（凡例とは分ける。DS-NAV-004） */
  function ViewPanel({ collapsed, setCollapsed, toggleVpc, reveal, overlay, setOverlay, expanded, setExpanded }) {
    const vpcs = [...IR.entities.values()].filter((e) => e.kind === "vpc" && e.zone !== "shared");
    return html`<section aria-labelledby="view-h"><h2 id="view-h">表示</h2>
    <h3 class="sub">VPC の中身</h3>
    <ul class="vpcs">${vpcs.map((v) => {
      const open = !collapsed.has(v.id);
      return html`<li key=${v.id}>
        <button class="lnk" onClick=${() => reveal(v.id)} title="図で選んで寄せる">${v.label}<span class="muted small mono"> ${v.sub}</span></button>
        <button class=${`btn tiny${open ? "" : " go"}`} onClick=${() => toggleVpc(v.id)} aria-pressed=${open} aria-label=${`${v.label} を${open ? "閉じる" : "詳細にする"}`}>${open ? "閉じる" : "詳細"}</button></li>`;
    })}</ul>
    <div class="row"><button class="btn sm" onClick=${() => setCollapsed(new Set())}>すべて詳細</button><button class="btn sm" onClick=${() => setCollapsed(new Set(vpcs.map((v) => v.id)))}>すべて閉じる</button></div>
    ${
      V.groups.length
        ? html`<h3 class="sub">集約（${V.groups.length} 組）</h3>
      <p class="hint">同じ置き場で関係の組が同じ資源を ${C.AGG_MIN} 個から 1 枚にまとめる。開いているのは ${expanded.size} 組。</p>
      <div class="row"><button class="btn sm" onClick=${() => setExpanded(new Set(V.groups.map((g) => g.id)))}>すべて個別に</button><button class="btn sm" onClick=${() => setExpanded(new Set())}>すべてまとめる</button></div>`
        : null
    }
    <h3 class="sub">点線を常に表示</h3>
    ${["allow", "route"].map(
      (k) => html`<label class="ck" key=${k}><input type="checkbox" checked=${overlay.has(k)}
      onChange=${() => setOverlay((s) => toggled(s, k))} /><span>${C.RELATION[k].ja}</span></label>`,
    )}
    <p class="hint">切っていても、資源を選ぶとその資源の分を表示する。</p>
  </section>`;
  }

  /** 凡例: 線の 3 種と枠の 5 種。枠は色だけでなく線の形とグループのアイコンでも見分ける（DS-COLOR-002） */
  const FRAME_LEGEND = [
    ...(FOCUS ? [["shared", "ほかのアカウント（共有元の資源・つながる VPC）"]] : []),
    ["region", "リージョン"],
    ["vpc", "VPC"],
    ["az", "アベイラビリティーゾーン"],
    ["subnet-public", "パブリックサブネット"],
    ["subnet-private", "プライベートサブネット"],
  ];
  function Legend() {
    return html`<section aria-labelledby="legend-h"><h2 id="legend-h">凡例</h2>
    <h3 class="sub">線</h3>
    <ul class="legend">${Object.entries(C.LOOK).map(([k, L]) => html`<li key=${k}><${Swatch} look=${k} /><span>${L.ja}</span></li>`)}</ul>
    <h3 class="sub">枠</h3>
    <ul class="legend">${FRAME_LEGEND.map(([k, ja]) => html`<li key=${k}><span class=${`fr k-${k}`} aria-hidden="true">${C.GROUP[k].icon ? html`<img src=${ICONS[C.GROUP[k].icon]} width="20" height="20" alt="" />` : null}</span><span>${ja}</span></li>`)}</ul>
    <p class="hint">線は入力の関係とルートテーブルの経路だけで、推定の線は無い。</p>
  </section>`;
  }

  function Overview() {
    const all = [...IR.entities.values()];
    const count = (f) => all.filter(f).length;
    const flows = IR.relations.filter((r) => C.RELATION[r.kind].look !== "overlay").length;
    return html`<section class="insp" aria-labelledby="insp-h">
    <h2 id="insp-h">${IR.label}</h2>
    <p class="muted small">取得 ${IR.collectedAt} · アイコン AWS Architecture Icons（${window.AWS_ICONS_RELEASE || "未読込"}）</p>
    <${KV} rows=${[
      [
        "アカウント",
        FOCUS
          ? `${FOCUS} だけ（ほかのアカウントの資源 ${count((e) => e.zone === "shared")} 個）`
          : `${count((e) => e.kind === "account")} 個`,
      ],
      ["リージョン", `${count((e) => e.kind === "region")} 個`],
      ["VPC", `${count((e) => e.kind === "vpc" && e.zone !== "shared")} 個`],
      ["サブネット", `${count((e) => e.kind === "subnet")} 個`],
      ["資源", `${count((e) => e.kind === "resource")} 個`],
      ["集約", `${V.groups.length} 組`],
      ["線（流れと接続）", `${flows} 件`],
      ["点線（許可と経路）", `${IR.relations.length - flows} 件`],
    ]} />
    <h3>使い方</h3>
    <ul class="howto">
      <li>アイコン・線・グループの見出しを押すと、ここに詳細と根拠を出す。</li>
      <li>資源を選ぶと、その資源の許可（SG）と経路を点線で足す。</li>
      <li>VPC の「閉じる」で中身を 1 枚に集約し、線はその VPC に付け替える。「詳細」で中身を出す。</li>
      <li>Esc か図の余白で選択を外す。</li>
    </ul>
  </section>`;
  }

  /** 書き出すファイルの名前（見本と、1 アカウントの図ならそのアカウント） */
  const DRAWIO_NAME = `awsdiagram-${SAMPLE_KEY}${FOCUS ? `-${FOCUS}` : ""}`;
  /** draw.io で編集できる SVG: ルートの content 属性に図の XML を入れる（.drawio.svg の形）。中の絵は案内の 1 行だけ */
  function editableSvg(xml, w, h) {
    // 属性の中の改行は &#10; にする（そのままだと XML の読み手が空白に変える）
    const esc = (t) =>
      t
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\n/g, "&#10;");
    return (
      `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" content="${esc(xml)}">` +
      `<rect width="100%" height="100%" fill="#ffffff"/><text x="16" y="32" font-family="sans-serif" font-size="16">${esc(DRAWIO_NAME)}（draw.io で開くと編集できる）</text></svg>`
    );
  }
  /** draw.io のファイルを保存する。手元で開いた HTML は .drawio をそのまま保存し、claude.ai の Artifact の中は downloads の
   *  能力で .drawio.svg を渡す（Artifact は .drawio の拡張子を許さない）。保存できなければ "unavailable"（呼び出し側が XML を見せる） */
  async function downloadDrawio(xml, lay) {
    const claude = /** @type {any} */ (window).claude;
    if (claude) {
      const dl = await claude.use("downloads");
      if (!dl) return "unavailable";
      try {
        await dl.save({ filename: `${DRAWIO_NAME}.drawio.svg`, data: editableSvg(xml, lay.w, lay.h) });
        return "saved";
      } catch (err) {
        return err && err.code === "declined" ? "declined" : "unavailable";
      }
    }
    const url = URL.createObjectURL(new Blob([xml], { type: "application/xml" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${DRAWIO_NAME}.drawio`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return "saved";
  }

  function DrawioDialog({ xml, onClose }) {
    const ref = useRef(null),
      area = useRef(null);
    useEffect(() => {
      ref.current?.showModal();
    }, []);
    return html`<dialog ref=${ref} class="dlg" onClose=${onClose} aria-labelledby="dlg-h">
    <h2 id="dlg-h">draw.io の XML</h2>
    <p class="hint">いまの図（VPC の開閉と、出している線のとおり）を、公式のアイコンを埋め込んで書いた。ファイルに保存できないときは、全文をコピーし、拡張子 .drawio のファイルに貼って draw.io で開く。</p>
    <textarea id="drawioxml" ref=${area} readonly rows="14" aria-label="draw.io の XML" value=${xml}></textarea>
    <div class="row"><button class="btn" onClick=${() => {
      area.current?.focus();
      area.current?.select();
    }}>全文を選ぶ</button><button class="btn" onClick=${() => ref.current?.close()}>閉じる</button></div>
  </dialog>`;
  }

  /** 集合に入っていれば外し、無ければ入れた新しい集合（React の状態は作り直して渡す） */
  const toggled = (s, k) => {
    const t = new Set(s);
    t.has(k) ? t.delete(k) : t.add(k);
    return t;
  };

  /** 検索: 名前・ID・属性の値の部分一致。選ぶと onPick（閉じた VPC の中なら開いて寄せる） */
  function SearchBox({ onPick }) {
    const [q, setQ] = useState("");
    const results = useMemo(() => {
      const s = q.trim().toLowerCase();
      if (s.length < 2) return [];
      return [...IR.entities.values()]
        .filter((e) =>
          [e.id, e.label, e.sub, ...Object.values(e.attrs || {})].some((v) => v && String(v).toLowerCase().includes(s)),
        )
        .slice(0, 12);
    }, [q]);
    return html`<div class="search" role="search">
    <label for="q" class="lbl">探す</label>
    <input id="q" type="search" placeholder="名前・ID・IP・CIDR" value=${q} onInput=${(ev) => setQ(ev.target.value)} autocomplete="off" />
    ${
      results.length
        ? html`<ul class="results">${results.map(
            (e) => html`<li key=${e.id}><button onClick=${() => {
              setQ("");
              onPick(e.id);
            }}>
      <span class="rk">${e.service ? C.SERVICE[e.service].ja : KIND_JA[e.kind]}</span><span>${e.label}</span><span class="muted mono small">${e.id}</span></button></li>`,
          )}</ul>`
        : null
    }
  </div>`;
  }

  /** core の配置を React Flow のノードにする。グループは見出しだけが押せる（枠の中の資源を押せるように） */
  function toFlowNodes(lay, focus, selId, ctx) {
    return lay.nodes.map((n) => {
      const e = V.entities.get(n.id);
      const on = focus ? focus.nodes.has(n.id) : false;
      const cls = [focus && n.type !== "box" && !on ? "dim" : "", on ? "hl" : "", selId === n.id ? "sel" : ""].join(
        " ",
      );
      const isBox = n.type === "box";
      return {
        id: n.id,
        type: n.type,
        position: { x: n.x, y: n.y },
        draggable: false,
        selectable: false,
        focusable: !isBox,
        // 読み上げの名前（React Flow の既定は付かない）。種類と名前を言う
        ariaLabel: isBox ? undefined : `${C.SERVICE[e.service].ja}: ${e.label}`,
        width: n.w,
        height: n.h,
        style: { width: n.w, height: n.h, pointerEvents: isBox ? "none" : "all" },
        zIndex: isBox ? BOX_Z[n.kind] : 10,
        data: { n, e: e || { label: n.label }, cls, bar: n.type === "bar", ...ctx },
      };
    });
  }

  /** core の線を React Flow の線にする。選んだ線だけ札（関係の内容）を出す */
  function toFlowEdges(edges, focus) {
    return edges.map((ed) => {
      const L = C.LOOK[ed.look];
      const on = focus ? focus.edges.has(ed.id) : false;
      const nameOf = (id) => V.entities.get(id)?.label ?? id;
      return {
        id: ed.id,
        source: ed.source,
        target: ed.target,
        // 読み上げの名前（React Flow の既定は英語の「Edge from … to …」）。関係の種類と両端の名前を言う
        ariaLabel: `${C.RELATION[ed.kind].ja}: ${nameOf(ed.source)} → ${nameOf(ed.target)}`,
        sourceHandle: "s",
        targetHandle: "t",
        type: "route",
        className: `l-${ed.look} ${focus && !on ? "dim" : ""} ${on ? "hl" : ""}`,
        zIndex: on ? 20 : ed.look === "overlay" ? 5 : 1,
        style: {
          stroke: `var(--e-${ed.look})`,
          strokeWidth: on ? L.width + 1 : L.width,
          strokeDasharray: L.dash || undefined,
        },
        markerEnd: L.arrow
          ? { type: MarkerType.Arrow, color: `var(--e-${ed.look})`, width: 14, height: 14, strokeWidth: 1.6 }
          : undefined,
        interactionWidth: 14,
        data: { points: ed.points, label: on ? ed.label : null },
      };
    });
  }

  function App() {
    const dark = useDark();
    const rf = useRef(null);
    const [collapsed, setCollapsed] = useState(() => C.defaultCollapsed(IR)); // VPC が多ければ主の VPC のほかを閉じて始める
    const [expanded, setExpanded] = useState(() => new Set()); // 個別に開いた集約の id
    const view = useMemo(() => C.aggregate(IR, { expanded }), [expanded]);
    V = view;
    const [overlay, setOverlay] = useState(() => new Set()); // 常に出す点線の種類（allow・route）
    const [sel, setSel] = useState(null); // { type: "node" | "edge", id }
    const [xml, setXml] = useState(null);

    const lay = useMemo(() => C.layout(view, { collapsed }), [view, collapsed]);
    const pos = useMemo(() => new Map(lay.nodes.map((n) => [n.id, n])), [lay]);
    const toggleVpc = useCallback((id) => setCollapsed((s) => toggled(s, id)), []);

    const selNode = sel && sel.type === "node" && pos.has(sel.id) ? sel.id : null;
    const shownEdges = useMemo(
      () =>
        lay.edges.filter(
          (ed) =>
            ed.look !== "overlay" ||
            overlay.has(ed.kind) ||
            (selNode && (ed.source === selNode || ed.target === selNode)),
        ),
      [lay, overlay, selNode],
    );
    const selEdge = sel && sel.type === "edge" ? shownEdges.find((e) => e.id === sel.id) : null;
    const focus = useMemo(() => {
      if (selNode && pos.get(selNode).type !== "box") {
        const es = shownEdges.filter((e) => e.source === selNode || e.target === selNode);
        return {
          nodes: new Set([selNode, ...es.flatMap((e) => [e.source, e.target])]),
          edges: new Set(es.map((e) => e.id)),
        };
      }
      if (selEdge) return { nodes: new Set([selEdge.source, selEdge.target]), edges: new Set([selEdge.id]) };
      return null;
    }, [selNode, selEdge, shownEdges, pos]);

    const pick = useCallback((id) => setSel({ type: "node", id }), []);
    const rfNodes = useMemo(
      () => toFlowNodes(lay, focus, sel && sel.id, { dark, onToggle: toggleVpc, onPick: pick }),
      [lay, focus, sel, toggleVpc, pick, dark],
    );
    const rfEdges = useMemo(() => toFlowEdges(shownEdges, focus), [shownEdges, focus]);

    const centerOn = useCallback((id, layNow) => {
      const n = layNow.nodes.find((x) => x.id === id);
      if (n && rf.current)
        rf.current.setCenter(n.x + n.w / 2, n.y + Math.min(n.h, 120) / 2, {
          zoom: Math.max(rf.current.getZoom(), 0.9),
          duration: 300,
        });
    }, []);
    const toggleAgg = useCallback((id) => setExpanded((s) => toggled(s, id)), []);
    /** 閉じた VPC の中や、集約の中のものを選んだら、開いて寄せる */
    const reveal = useCallback(
      (id) => {
        const closed = C.ancestors(IR, id).filter((a) => collapsed.has(a));
        const next = closed.length ? new Set([...collapsed].filter((a) => !closed.includes(a))) : collapsed;
        const g = view.groups.find((x) => !x.expanded && x.members.includes(id));
        const nextExp = g ? new Set([...expanded, g.id]) : expanded;
        if (closed.length) setCollapsed(next);
        if (g) setExpanded(nextExp);
        setSel({ type: "node", id });
        setTimeout(() => centerOn(id, C.layout(C.aggregate(IR, { expanded: nextExp }), { collapsed: next })), 30);
      },
      [collapsed, expanded, view, centerOn],
    );
    const pickRel = useCallback(
      (r) => {
        const e = lay.edges.find((ed) => ed.rels.includes(r.id));
        if (!e) return;
        if (e.look === "overlay" && !overlay.has(e.kind)) setOverlay((s) => new Set([...s, e.kind]));
        setSel({ type: "edge", id: e.id });
      },
      [lay, overlay],
    );

    useEffect(() => {
      const onKey = (ev) => {
        if (ev.key === "Escape" && !document.querySelector("dialog[open]")) setSel(null);
      };
      addEventListener("keydown", onKey);
      return () => removeEventListener("keydown", onKey);
    }, []);

    const selEntity = selNode ? V.entities.get(selNode) || azEntity(selNode) : null;

    return html`<div class="app">
    <header class="top">
      <h1 class="brand"><span class="logo" aria-hidden="true">aws</span>awsdiagram <span class="sub">AWS 構成図（PoC）</span></h1>
      <label class="lbl" for="sample-sel">見本</label>
      <select id="sample-sel" value=${SAMPLE_KEY} onChange=${(ev) => {
        location.hash = ev.target.value === "small" ? "" : ev.target.value;
        location.reload();
      }}>
        ${Object.entries(SAMPLES)
          .filter(([, s]) => s.data)
          .map(([k, s]) => html`<option key=${k} value=${k}>${s.ja}</option>`)}</select>
      ${
        ACCOUNTS.length > 1
          ? html`<label class="lbl" for="acct-sel">アカウント</label>
      <select id="acct-sel" value=${FOCUS} onChange=${(ev) => {
        location.hash = ev.target.value ? `${SAMPLE_KEY}:${ev.target.value}` : SAMPLE_KEY;
        location.reload();
      }}>
        <option value="">すべて</option>
        ${ACCOUNTS.map((a) => html`<option key=${a.id} value=${a.accountId}>${a.accountId}${a.sub ? `（${a.sub}）` : ""} だけ</option>`)}</select>`
          : null
      }
      <span class="muted small">${IR.label} · ${IR.collectedAt}</span>
      <${SearchBox} onPick=${reveal} />
      <button class="btn export" onClick=${() => {
        const x = C.toDrawio(view, { ...lay, edges: shownEdges }, ICONS);
        downloadDrawio(x, lay).then((r) => r === "unavailable" && setXml(x));
      }}>draw.io に書き出す（.drawio）</button>
      <button class="btn" onClick=${() => setXml(C.toDrawio(view, { ...lay, edges: shownEdges }, ICONS))}>XML を見る…</button>
    </header>
    <aside class="left" aria-label="表示と凡例">
      <${ViewPanel} collapsed=${collapsed} setCollapsed=${setCollapsed} toggleVpc=${toggleVpc} reveal=${reveal} overlay=${overlay} setOverlay=${setOverlay} expanded=${expanded} setExpanded=${setExpanded} />
      <${Legend} />
    </aside>
    <main class="canvas" aria-label="AWS の構成図" onKeyDown=${(ev) => {
      // Tab でフォーカスした資源と線を、Enter かスペースで選ぶ（押したときと同じ。グループの見出しは自分で受ける）
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const t = ev.target instanceof Element ? ev.target : null;
      const node = t?.closest(".react-flow__node[data-id]"),
        edge = t?.closest(".react-flow__edge[data-id]");
      if (node && t === node) {
        ev.preventDefault();
        pick(node.getAttribute("data-id"));
      } else if (edge) {
        ev.preventDefault();
        setSel({ type: "edge", id: edge.getAttribute("data-id") });
      }
    }}>
      <${ReactFlow} nodes=${rfNodes} edges=${rfEdges} nodeTypes=${nodeTypes} edgeTypes=${edgeTypes} onInit=${(i) => {
        rf.current = i;
      }}
        fitView fitViewOptions=${{ padding: 0.04 }} minZoom=${0.15} maxZoom=${2} nodesDraggable=${false} nodesConnectable=${false}
        elementsSelectable=${true} onNodeClick=${(_, n) => {
          if (n.type !== "box" || n.data.n.collapsed) pick(n.id);
        }} onEdgeClick=${(_, e) => setSel({ type: "edge", id: e.id })}
        onPaneClick=${() => setSel(null)} proOptions=${{ hideAttribution: false }}>
        <${Background} gap=${20} size=${1} />
        <${Controls} showInteractive=${false} />
      </${ReactFlow}>
    </main>
    <aside class="right" aria-label="詳細">
      ${
        selEntity
          ? html`<${EntityPanel} e=${selEntity} dark=${dark} onPickRel=${pickRel} onPick=${reveal} onToggle=${toggleVpc} collapsed=${collapsed} onExpand=${(
              id,
            ) => {
              toggleAgg(id);
              setSel(null);
            }} />`
          : selEdge
            ? html`<${EdgePanel} edge=${selEdge} dark=${dark} onPick=${reveal} />`
            : html`<${Overview} />`
      }
    </aside>
    ${xml ? html`<${DrawioDialog} xml=${xml} onClose=${() => setXml(null)} />` : null}
  </div>`;
  }

  const rootEl = document.getElementById("root");
  if (IR_ERROR) {
    rootEl.innerHTML = "";
    const p = document.createElement("p");
    p.className = "fatal";
    p.textContent = `入力を読めない: ${IR_ERROR.message}`;
    rootEl.appendChild(p);
  } else {
    ReactDOM.createRoot(rootEl).render(html`<${ReactFlowProvider}><${App} /></${ReactFlowProvider}>`);
  }
})();
