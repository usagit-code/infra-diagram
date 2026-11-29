/* netdiagram Explorer（React Flow 版）の core。DOM に依存しない（ブラウザと node の両方で動く）。
 *
 *   入力（topology.json 相当）→ adapt（検証つき）→ Visual Graph IR
 *     → project（ビューごとの純関数）→ toElk → ELK layered → finish（同じ段の線・ラベルの置き場）
 *     → quality（品質の指標とハード制約）
 *
 * 見本は架空の webco 東京 DC（samples/webco/ と同じ構成）。PoC のために足した異常は「PoC 用」と書いた。
 * 型は JSDoc に書き、TypeScript で検査する（cd poc && npx tsc -p .。tsconfig.json は strict ではない）。
 */
// @ts-check
/**
 * @typedef {"observed" | "configured" | "display" | "unknown"} Evidence 根拠。線になるのは observed（show）と configured（設定）だけ
 * @typedef {{ id: string, kind: string, label: string, parentId?: string, vendor?: string, evidence: Evidence, attributes: Record<string, any> }} Entity
 * @typedef {{ id: string, kind: string, sourceId: string, targetId: string, sourcePortId?: string, targetPortId?: string, directed?: boolean, evidence: Evidence, attributes: Record<string, any> }} Relation
 * @typedef {{ id: string, code: string, sev: "bad" | "warn" | "muted", msg: string, refs: string[] }} IrWarning 入力の異常（画面には出さない）
 * @typedef {object} IR Visual Graph IR。adapt の出力
 * @property {string} snapshotId
 * @property {string} collectedAt
 * @property {string} label
 * @property {string} schemaVersion
 * @property {Map<string, Entity>} entities
 * @property {Map<string, Relation>} relations
 * @property {IrWarning[]} warnings
 * @property {Map<string, number[]>} [_vlanDef] linkVlans の作り置き
 * @property {ExternalPort[]} [_ext] externalPorts の作り置き
 *
 * @typedef {"NORTH" | "SOUTH" | "EAST" | "WEST"} Side
 * @typedef {object} Port カードの辺のポート
 * @property {string} id `<ノード ID>::<key>`
 * @property {string} key if:・lag:・rng:・to:・mesh:・ext: で始まる
 * @property {string} label 全文（範囲の表記を含む）
 * @property {string} [short] カードに出す短い表記
 * @property {Side} side
 * @property {string[]} edges このポートに付く線の ID
 * @property {string} [lag] LAG の名前（LAG のポートか、LAG のメンバー）
 * @property {{ key: string, label: string }[]} [covers] メッシュの帯の端で、1 つにまとめたポート
 * @property {ExternalPort} [ext] 外部（ISP）向けのポート
 * @property {string} [ip] 画面で足す（拡大時に出す IP）
 * @property {number} [x] 配置の後: カードの左上からの位置
 * @property {number} [y]
 *
 * @typedef {object} ViewNode 投影のノード（カード）
 * @property {string} id
 * @property {string} type device・group・container・layer・pair・mesh・vlan・subnet・pool など
 * @property {string | null} entityId
 * @property {string[]} [entityIds]
 * @property {string[]} [members] まとめた機器
 * @property {number} tier 役割の段
 * @property {[number, string]} order 同じ段の中の並び
 * @property {string} title
 * @property {string} sub
 * @property {string} role
 * @property {any} ports 投影の途中は Map、finishNodes の後は Port[]
 * @property {number} [internal] まとめた内側の線の本数（描かない）
 * @property {number} [w]
 * @property {number} [h]
 *
 * @typedef {object} ViewEdge 投影の線
 * @property {string} id
 * @property {string} kind 関係の種類
 * @property {string} source
 * @property {string} target
 * @property {string} sp 端のポートの ID
 * @property {string} tp
 * @property {string[]} relIds この線に入れた関係（束なら複数）
 * @property {boolean} peer 同じ段どうし
 * @property {string} style solid・dashed・dotted・double
 * @property {number} width
 * @property {string} [speedKey]
 * @property {string} [speedText]
 * @property {string} [label]
 * @property {string[]} [notes]
 * @property {"up" | "down" | null} [meshHalf]
 * @property {{ x: number, y: number }[]} [points] 配置の後
 *
 * @typedef {{ view: string, direction: "DOWN" | "RIGHT", nodes: ViewNode[], edges: ViewEdge[], hidden: Record<string, number>, manual?: boolean, focus?: string, vlan?: number, [k: string]: any }} ViewGraph
 * @typedef {{ level?: "layer" | "overview" | "pair" | "device" | "port", expanded?: Set<string>, openBundles?: Set<string>, evidence?: Set<string>, focus?: string | null, vlan?: number | null, mesh?: boolean, [k: string]: any }} ProjectOptions
 *
 * @typedef {object} ExternalPort 外部（ISP）向けのポート
 * @property {string} relId subnet-attachment の関係
 * @property {string} devId
 * @property {string} portId
 * @property {string} port ポート名
 * @property {string} ip 自分の IP
 * @property {string} net サブネットの実体 ID
 * @property {string} ispId
 * @property {string} ispLabel
 * @property {number | null} asn
 * @property {string} peerIp ISP の側の IP
 * @property {boolean} bgp ISP と BGP の隣接がある
 *
 * @typedef {{ dev: string, lag: string, members: string[] | null, lacp: boolean, vpc: number | null }} LagEnd
 * @typedef {{ label: string, any: boolean, ends: LagEnd[] }} LagInfo
 * @typedef {{ devices: Record<string, any>[], links: Record<string, any>[], pools: any[], virtuals: any[], containers?: any[], [k: string]: any }} RawTopology
 */
(function (G) {
  "use strict";

  /* ------------------------------------------------------------------ 1. 入力 */

  const L = (a, pa, b, pb, speed, src, o) => Object.assign({ a, pa, b, pb, speed, src }, o || {});
  const SERVERS = [
    ...[1, 2, 3, 4, 5, 6].map((i) => ({ id: `web-0${i}`, ip: `10.2.0.${20 + i}`, group: "web", vlan: 200 })),
    ...[1, 2, 3, 4].map((i) => ({ id: `app-0${i}`, ip: `10.2.1.${20 + i}`, group: "app", vlan: 210 })),
    ...[1, 2].map((i) => ({ id: `db-0${i}`, ip: `10.3.0.${20 + i}`, group: "db", vlan: 300 })),
  ];
  const VLANS = [
    { id: 110, names: { cisco: "lb-external", f5: "external" }, net: "10.1.10.0/24" },
    { id: 200, names: { cisco: "web", f5: "internal" }, net: "10.2.0.0/24" },
    { id: 210, names: { cisco: "app", f5: "app" }, net: "10.2.1.0/24" },
    { id: 300, names: { cisco: "db" }, net: "10.3.0.0/24" },
    { id: 4093, names: { f5: "ha" }, net: "192.168.255.0/30" },
  ];

  /** 現在（2026-11-15）の見本の入力 @returns {RawTopology} */
  function rawCurrent() {
    const core = (i) => ({
      id: `site1-core-0${i}`,
      role: "core",
      vendor: "cisco",
      model: "N9K-C93180YC-FX",
      os: "NX-OS 10.3(4a)",
      pair: `site1-core-0${3 - i}`,
      reason: "SVI（interface Vlan）を 4 つ持つ",
      l3: {
        "Eth1/51": `10.254.0.${i === 1 ? 9 : 11}/31`,
        "Eth1/52": `10.254.0.${i === 1 ? 13 : 15}/31`,
        Vlan110: `10.1.10.${i + 1}/24`,
        Vlan200: `10.2.0.${i + 1}/24`,
        Vlan210: `10.2.1.${i + 1}/24`,
        Vlan300: `10.3.0.${i + 1}/24`,
      },
      lags: {
        Po1: { members: ["Eth1/49", "Eth1/50"], note: "vPC peer-link" },
        Po111: { members: ["Eth1/11"], vpc: 111 },
        Po112: { members: ["Eth1/12"], vpc: 112 },
        Po10: { members: ["Eth1/1"], vpc: 10 },
        Po20: { members: ["Eth1/2"], vpc: 20 },
      },
      l2: [
        [110, "SVI Vlan110"],
        [200, "SVI Vlan200"],
        [210, "SVI Vlan210"],
        [300, "SVI Vlan300"],
      ],
      vpc: { domain: 10, keepalive: { src: `10.90.0.${10 + i}`, dst: `10.90.0.${13 - i}` } },
      // ポートの設定（samples/webco/site1-core-0N/show_running-config.txt）。trunk に allowed vlan の行は無い
      ports: {
        ...Object.fromEntries(
          ["Eth1/1", "Eth1/2", "Eth1/11", "Eth1/12", "Eth1/49", "Eth1/50", "Po1", "Po10", "Po20", "Po111", "Po112"].map(
            (n) => [n, { mode: "trunk" }],
          ),
        ),
        "Eth1/51": { mode: "routed" },
        "Eth1/52": { mode: "routed" },
        mgmt0: { mode: "routed", vrf: "management", ip: `10.90.0.${10 + i}/24` },
      },
    });
    const lb = (i) => ({
      id: `site1-lb-0${i}`,
      role: "lb",
      vendor: "f5",
      model: "BIG-IP i5800",
      os: "TMOS 17.1.1.3",
      pair: `site1-lb-0${3 - i}`,
      reason: "機種が BIG-IP",
      l3: {
        "external (self)": `10.1.10.${10 + i}/24`,
        "internal (self)": `10.2.0.${10 + i}/24`,
        "app (self)": `10.2.1.${10 + i}/24`,
        "ha (self)": `192.168.255.${i}/30`,
      },
      floating: { external: "10.1.10.10/24", internal: "10.2.0.10/24", app: "10.2.1.10/24" },
      lags: { to_core: { members: ["1.1", "1.2"], lacp: true } },
      l2: [
        [110, "tagged to_core"],
        [200, "tagged to_core"],
        [210, "tagged to_core"],
        [4093, "untagged 1.3"],
      ],
      // net vlan の interfaces（samples/webco/site1-lb-0N/tmsh_list.txt）
      ports: { to_core: { mode: "tagged", vlans: [110, 200, 210] }, 1.3: { mode: "untagged", vlans: [4093] } },
    });
    const tor = (i) => ({
      id: `site1-tor-0${i}`,
      role: "access",
      vendor: "cisco",
      model: "C9300-48T",
      os: "IOS-XE 17.9",
      pair: `site1-tor-0${3 - i}`,
      reason: "LLDP の隣接の過半がサーバー",
      lags: { [`Po${i}0`]: { members: ["Te1/1/1", "Te1/1/2"], note: "uplink to core vPC" } },
      l2: [
        [200, `trunk Po${i}0・access`],
        [210, `trunk Po${i}0・access`],
        [300, `trunk Po${i}0・access`],
      ],
      // samples/webco/site1-tor-0N/show_running-config.txt。access の VLAN はポートごと（Gi1/0/1-6 は 200、7-10 は 210、11-12 は 300）
      ports: {
        [`Po${i}0`]: { mode: "trunk" },
        "Te1/1/1": { mode: "trunk" },
        "Te1/1/2": { mode: "trunk" },
        ...Object.fromEntries(SERVERS.map((s, n) => [`Gi1/0/${n + 1}`, { mode: "access", vlans: [s.vlan] }])),
      },
    });
    const fw = (i) => ({
      id: `site1-fw-0${i}`,
      role: "firewall",
      vendor: "juniper",
      model: "SRX4200",
      os: "Junos 23.4R2-S3",
      pair: `site1-fw-0${3 - i}`,
      reason: "設定に security zones がある",
      l3: {
        "xe-0/0/0": `10.254.0.${2 * (i - 1) + 1}/31`,
        "xe-0/0/1": `10.254.0.${4 + 2 * (i - 1) + 1}/31`,
        "xe-0/0/2": `10.254.254.${i - 1}/31`,
        "xe-0/0/3": `10.254.0.${8 + 4 * (i - 1)}/31`,
        "xe-0/0/4": `10.254.0.${10 + 4 * (i - 1)}/31`,
      },
      descr: { "xe-0/0/2": `HA to site1-fw-0${3 - i}` },
      ports: Object.fromEntries(
        ["xe-0/0/0", "xe-0/0/1", "xe-0/0/2", "xe-0/0/3", "xe-0/0/4"].map((n) => [n, { mode: "routed" }]),
      ),
      zones: { untrust: ["xe-0/0/0.0", "xe-0/0/1.0"], trust: ["xe-0/0/3.0", "xe-0/0/4.0"] },
      policies: [{ name: "allow-web", from: "untrust", to: "trust", match: { application: "junos-https" } }],
      nat: [
        { name: "www", from: "untrust", match: "192.0.2.10/32", to: "10.1.10.100/32" },
        { name: "api", from: "untrust", match: "192.0.2.11/32", to: "10.1.10.101/32" },
      ],
    });
    const edge = (i) => ({
      id: `site1-edge-0${i}`,
      role: "edge",
      vendor: "juniper",
      model: "MX204",
      os: "Junos 23.4R2-S3",
      pair: `site1-edge-0${3 - i}`,
      reason: `外部 AS ${i === 1 ? 64500 : 64501} と eBGP の隣接がある`,
      l3: {
        "xe-0/0/0": `10.254.0.${4 * (i - 1)}/31`,
        "xe-0/0/1": `10.254.0.${4 * (i - 1) + 2}/31`,
        "xe-0/0/2": `10.254.255.${i - 1}/31`,
        "xe-0/1/0": i === 1 ? "203.0.113.2/30" : "198.51.100.2/30",
        "lo0.0": `10.255.0.${i}/32`,
      },
      ports: Object.fromEntries(["xe-0/0/0", "xe-0/0/1", "xe-0/0/2", "xe-0/1/0"].map((n) => [n, { mode: "routed" }])),
      bgp: {
        as: 65010,
        peers: [
          {
            peer: i === 1 ? "isp-a" : "isp-b",
            type: "external",
            as: i === 1 ? 64500 : 64501,
            addr: i === 1 ? "203.0.113.1" : "198.51.100.1",
          },
          { peer: `site1-edge-0${3 - i}`, type: "internal", addr: `10.254.255.${2 - i}` },
        ],
      },
    });
    const devices = [
      {
        id: "isp-a",
        role: "isp",
        vendor: "other",
        label: "ISP-A",
        external: true,
        asn: 64500,
        l3: { "(相手)": "203.0.113.1/30" },
      },
      {
        id: "isp-b",
        role: "isp",
        vendor: "other",
        label: "ISP-B",
        external: true,
        asn: 64501,
        l3: { "(相手)": "198.51.100.1/30" },
      },
      edge(1),
      edge(2),
      fw(1),
      fw(2),
      core(1),
      core(2),
      lb(1),
      lb(2),
      tor(1),
      tor(2),
      ...SERVERS.map((s) => ({
        id: s.id,
        role: "server",
        vendor: "other",
        group: s.group,
        mgmt: `${s.ip}/24`,
        l2: [[s.vlan, "ToR の access ポート（ToR の設定と LLDP）"]],
        fromLldp: true,
      })),
    ];
    const links = [
      L("site1-edge-01", "xe-0/0/0", "site1-fw-01", "xe-0/0/0", 10000, "lldp2"),
      L("site1-edge-01", "xe-0/0/1", "site1-fw-02", "xe-0/0/0", 10000, "lldp2"),
      L("site1-edge-02", "xe-0/0/0", "site1-fw-01", "xe-0/0/1", 10000, "lldp2"),
      L("site1-edge-02", "xe-0/0/1", "site1-fw-02", "xe-0/0/1", 10000, "lldp2"),
      L("site1-edge-01", "xe-0/0/2", "site1-edge-02", "xe-0/0/2", 10000, "lldp2", { note: "iBGP" }),
      L("site1-fw-01", "xe-0/0/2", "site1-fw-02", "xe-0/0/2", 10000, "lldp2", { note: "HA" }),
      L("site1-fw-01", "xe-0/0/3", "site1-core-01", "Eth1/51", 10000, "lldp2"),
      L("site1-fw-01", "xe-0/0/4", "site1-core-02", "Eth1/51", 10000, "lldp2"),
      L("site1-fw-02", "xe-0/0/3", "site1-core-01", "Eth1/52", 10000, "lldp2"),
      L("site1-fw-02", "xe-0/0/4", "site1-core-02", "Eth1/52", 10000, "lldp2"),
      L("site1-core-01", "Eth1/49", "site1-core-02", "Eth1/49", 100000, "lldp2", { note: "vPC peer-link" }),
      L("site1-core-01", "Eth1/50", "site1-core-02", "Eth1/50", 100000, "lldp2", { note: "vPC peer-link" }),
      L("site1-core-01", "Eth1/11", "site1-lb-01", "1.1", 10000, "lldp1"),
      L("site1-core-02", "Eth1/11", "site1-lb-01", "1.2", 10000, "lldp1"),
      L("site1-core-01", "Eth1/12", "site1-lb-02", "1.1", 10000, "lldp1"),
      L("site1-core-02", "Eth1/12", "site1-lb-02", "1.2", 10000, "lldp1"),
      L("site1-core-01", "Eth1/1", "site1-tor-01", "Te1/1/1", 10000, "lldp2"),
      L("site1-core-02", "Eth1/1", "site1-tor-01", "Te1/1/2", 10000, "lldp2"),
      L("site1-core-01", "Eth1/2", "site1-tor-02", "Te1/1/1", 10000, "lldp2"),
      L("site1-core-02", "Eth1/2", "site1-tor-02", "Te1/1/2", 10000, "lldp2"),
      ...SERVERS.flatMap((s, n) => [
        L("site1-tor-01", `Gi1/0/${n + 1}`, s.id, "eth0", 1000, "lldp1"),
        L("site1-tor-02", `Gi1/0/${n + 1}`, s.id, "eth1", 1000, "lldp1"),
      ]),
      // PoC 用に足した見本の異常: 台帳に無い機器が LLDP に出た（samples/webco には無い）
      L("site1-edge-02", "xe-0/0/3", "oob-sw-01", "Gi0/48", 1000, "lldp1"),
    ];
    const pools = [
      {
        name: "web_pool",
        mode: "round-robin",
        monitor: "http",
        members: SERVERS.filter((s) => s.group === "web").map((s) => [s.ip, 80, s.id]),
      },
      {
        name: "api_pool",
        mode: "least-connections-member",
        monitor: "tcp",
        members: SERVERS.filter((s) => s.group === "app").map((s) => [s.ip, 8080, s.id]),
      },
    ];
    const virtuals = [
      { name: "vs_www_https", dest: "10.1.10.100:443", pool: "web_pool", pub: "192.0.2.10", nat: "www" },
      { name: "vs_api_https", dest: "10.1.10.101:443", pool: "api_pool", pub: "192.0.2.11", nat: "api" },
      { name: "vs_app_internal", dest: "10.2.0.200:8080", pool: "api_pool", pub: null },
    ];
    return {
      schemaVersion: "0.1",
      snapshotId: "webco-site1-20261115",
      collectedAt: "2026-11-15 09:00",
      label: "2026-11-15（現在）",
      devices,
      links,
      pools,
      virtuals,
    };
  }

  /**
   * 大規模の合成データ（PoC 用）。spine-leaf: spine 4 台、pod × rack の leaf の組、rack ごとのサーバー。
   * 入れ子のまとまり（pod・rack）は台帳の命名規則から決める想定（表示のためのまとまりで、ネットワークの事実ではない）。
   * @param {{ pods?: number, racks?: number, servers?: number }} [o]
   * @returns {RawTopology}
   */
  function rawLarge(o) {
    const P = (o && o.pods) || 6,
      RK = (o && o.racks) || 8,
      S = (o && o.servers) || 20,
      SP = 4;
    const base = rawCurrent();
    const keep = new Set([
      "isp-a",
      "isp-b",
      "site1-edge-01",
      "site1-edge-02",
      "site1-fw-01",
      "site1-fw-02",
      "site1-lb-01",
      "site1-lb-02",
    ]);
    const devices = base.devices.filter((d) => keep.has(d.id)).map((d) => (d.role === "lb" ? { ...d, l2: [] } : d));
    const links = base.links.filter((l) => keep.has(l.a) && keep.has(l.b));
    const pad = (n) => String(n).padStart(2, "0");
    const spine = (i) => `site1-spine-${pad(i)}`;
    const sport = (k) => `Eth${1 + Math.floor(k / 48)}/${(k % 48) + 1}`;
    for (let i = 1; i <= SP; i++)
      devices.push({
        id: spine(i),
        role: "core",
        vendor: "cisco",
        model: "N9K-C9508",
        os: "NX-OS 10.3(4a)",
        reason: "leaf の上流（合成）",
      });
    for (const f of [1, 2])
      for (let i = 1; i <= SP; i++)
        links.push(L(`site1-fw-0${f}`, `xe-0/0/${2 + i}`, spine(i), `Eth9/${f}`, 10000, "lldp2"));
    for (const [lb, a, b] of [
      ["site1-lb-01", 1, 2],
      ["site1-lb-02", 3, 4],
    ]) {
      links.push(L(spine(a), "Eth9/3", lb, "1.1", 10000, "lldp1"));
      links.push(L(spine(b), "Eth9/3", lb, "1.2", 10000, "lldp1"));
    }
    const containers = [];
    let k = 0;
    for (let p = 1; p <= P; p++) {
      containers.push({ id: `pod:p${pad(p)}`, label: `pod p${pad(p)}` });
      for (let r = 1; r <= RK; r++) {
        const rk = `rack:p${pad(p)}r${pad(r)}`,
          tag = `p${pad(p)}r${pad(r)}`;
        containers.push({ id: rk, label: `rack ${tag}`, parent: `pod:p${pad(p)}` });
        const la = `site1-${tag}-leaf-a`,
          lb = `site1-${tag}-leaf-b`;
        for (const [id, pr] of [
          [la, lb],
          [lb, la],
        ]) {
          devices.push({
            id,
            role: "access",
            vendor: "cisco",
            model: "N9K-C93180YC-FX",
            os: "NX-OS 10.3(4a)",
            pair: pr,
            container: rk,
            reason: "LLDP の隣接の過半がサーバー",
            lags: { Po1: { members: ["Eth1/53", "Eth1/54"], note: "vPC peer-link" } },
          });
          for (let i = 1; i <= SP; i++) links.push(L(spine(i), sport(k), id, `Eth1/${48 + i}`, 100000, "lldp2"));
          k++;
        }
        links.push(
          L(la, "Eth1/53", lb, "Eth1/53", 100000, "lldp2", { note: "vPC peer-link" }),
          L(la, "Eth1/54", lb, "Eth1/54", 100000, "lldp2", { note: "vPC peer-link" }),
        );
        for (let n = 1; n <= S; n++) {
          const sid = `${tag}-s${pad(n)}`;
          devices.push({
            id: sid,
            role: "server",
            vendor: "other",
            group: tag,
            container: rk,
            mgmt: `10.${p}.${r}.${10 + n}/24`,
            fromLldp: true,
          });
          links.push(L(la, `Eth1/${n}`, sid, "eth0", 25000, "lldp1"), L(lb, `Eth1/${n}`, sid, "eth1", 25000, "lldp1"));
        }
      }
    }
    return {
      schemaVersion: "0.1",
      snapshotId: `synthetic-large-p${P}r${RK}s${S}`,
      collectedAt: "（合成）",
      label: `大規模（合成）pod ${P} × rack ${RK} × サーバー ${S}`,
      devices,
      links,
      pools: [],
      virtuals: [],
      containers,
    };
  }

  /** 前回（2026-11-08）の見本。差分を見せるために現在から作る（PoC 用の想定） */
  function rawPrevious() {
    const r = JSON.parse(JSON.stringify(rawCurrent()));
    r.snapshotId = "webco-site1-20261108";
    r.collectedAt = "2026-11-08 09:00";
    r.label = "2026-11-08（前回）";
    r.links = r.links.filter((l) => !(l.a === "site1-tor-02" && l.b === "db-02") && l.b !== "oob-sw-01");
    for (const l of r.links) if (l.a === "site1-core-02" && l.pa === "Eth1/12") l.speed = 1000;
    r.devices.push({
      id: "site1-tor-03",
      role: "access",
      vendor: "cisco",
      model: "C9300-48T",
      os: "IOS-XE 17.6",
      reason: "LLDP の隣接の過半がサーバー",
    });
    r.links.push(L("site1-core-01", "Eth1/3", "site1-tor-03", "Te1/1/1", 10000, "lldp2"));
    r.pools[0].members = r.pools[0].members.filter((m) => m[2] !== "web-06");
    return r;
  }

  /* ------------------------------------------------------------------ 2. IR（adapt） */

  const TIER = { isp: 0, edge: 1, firewall: 2, unknown: 2, core: 3, access: 4, lb: 4, server: 5 };
  const ROLE_ORDER = { isp: 0, edge: 1, firewall: 2, unknown: 3, core: 4, access: 5, lb: 6, server: 7 };
  const GROUP_ORDER = { "grp:web": "1", "grp:app": "2", "grp:db": "3" };
  const ROLE_JA = {
    isp: "ISP",
    edge: "エッジ",
    firewall: "ファイアウォール",
    core: "コア",
    lb: "ロードバランサー",
    access: "アクセス",
    server: "サーバー",
    unknown: "台帳に無い機器",
  };
  const VENDOR_JA = { juniper: "Juniper", cisco: "Cisco", f5: "F5", other: "" };
  /** 線の情報源。設定と show の出力から確かめたものだけを受け付ける（推定・台帳の手入力の線は IR に入れない） */
  const EVIDENCE_OF_SRC = { lldp2: ["observed", "LLDP（両側）", 2], lldp1: ["observed", "LLDP（片側だけ）", 1] };
  const CERTAIN = new Set(["observed", "configured"]);
  const RELATION_KINDS = new Set([
    "physical-link",
    "lag-member",
    "l2-membership",
    "subnet-attachment",
    "l3-neighbor",
    "ha-membership",
    "ha-heartbeat",
    "ha-keepalive",
    "zone-membership",
    "policy-reference",
    "nat-reference",
    "service-ingress",
    "vip-to-pool",
    "pool-to-member",
    "contains",
  ]);

  function ip4(s) {
    const [a, b, c, d] = s.split(".").map(Number);
    return ((a << 24) >>> 0) + (b << 16) + (c << 8) + d;
  }
  function netOf(cidr) {
    const [addr, len] = cidr.split("/");
    const n = Number(len);
    const mask = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
    const v = (ip4(addr) & mask) >>> 0;
    return `${[v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join(".")}/${n}`;
  }
  const pairKey = (x, y) => (x < y ? `${x}~${y}` : `${y}~${x}`);

  /** 入口の検証（JS-IO-002）: 形が違えば、どこが違うかを書いて止める。誤った「正常な図」を描かない */
  function validateRaw(raw) {
    const errs = [];
    const need = (cond, msg) => {
      if (!cond) errs.push(msg);
    };
    need(raw && typeof raw === "object", "入力がオブジェクトでない");
    if (errs.length) throw new Error(errs.join("\n"));
    for (const k of ["devices", "links", "pools", "virtuals"]) need(Array.isArray(raw[k]), `${k} が配列でない`);
    (raw.devices || []).forEach((d, i) => {
      need(typeof d.id === "string" && d.id, `devices[${i}].id が無い`);
      need(d.role in TIER, `devices[${i}].role ${d.role} は知らない役割`);
    });
    (raw.links || []).forEach((l, i) => {
      for (const k of ["a", "b", "src"]) need(typeof l[k] === "string" && l[k], `links[${i}].${k} が無い`);
      need(typeof l.speed === "number", `links[${i}].speed が数でない`);
    });
    if (errs.length) throw new Error(`topology の形が違う（${errs.length} 件）:\n${errs.slice(0, 20).join("\n")}`);
  }

  /**
   * 入力（topology.json 相当）を Visual Graph IR にする。入口で形を検証し（validateRaw）、設定と show の出力で確かめた関係だけを入れる。
   * 段: 機器 → VLAN → 物理の線 → L3（サブネット・BGP）→ 冗長 → セキュリティ → LTM のサービス → 参照の検査
   * @param {object} raw
   * @returns {IR}
   */
  function adapt(raw) {
    validateRaw(raw);
    const b = irBuilder();
    addDevices(b, raw);
    addVlans(b, raw);
    addPhysicalLinks(b, raw);
    addL3(b, raw);
    addHa(b, raw);
    addSecurity(b, raw);
    addServices(b, raw);
    checkRefs(b);
    return {
      snapshotId: raw.snapshotId,
      collectedAt: raw.collectedAt,
      label: raw.label,
      schemaVersion: raw.schemaVersion,
      entities: b.E,
      relations: b.R,
      warnings: b.warnings,
    };
  }

  /** IR を組み立てる道具: 実体と関係の表、重複の検出、入力の異常の記録（warnings。画面には出さず、検査の出力に出す） */
  function irBuilder() {
    const E = new Map(),
      R = new Map(),
      warnings = [];
    const warn = (code, sev, msg, refs) =>
      warnings.push({ id: `w${warnings.length + 1}`, code, sev, msg, refs: refs || [] });
    const addE = (e) => {
      if (E.has(e.id)) {
        warn("W-DUP-ID", "bad", `ID が重複した: ${e.id}`, [e.id]);
        return E.get(e.id);
      }
      e.attributes = e.attributes || {};
      E.set(e.id, e);
      return e;
    };
    const addR = (r) => {
      if (!RELATION_KINDS.has(r.kind))
        warn("W-UNKNOWN-KIND", "warn", `知らない関係の種類 ${r.kind}（捨てずに残した）`, [r.id]);
      if (R.has(r.id)) {
        warn("W-DUP-ID", "bad", `ID が重複した: ${r.id}`, [r.id]);
        return R.get(r.id);
      }
      r.attributes = r.attributes || {};
      R.set(r.id, r);
      return r;
    };
    const iface = (dev, name, attrs) => {
      const id = `if:${dev}:${name}`;
      const e =
        E.get(id) ||
        addE({ id, kind: "interface", label: name, parentId: dev, evidence: "configured", attributes: {} });
      Object.assign(e.attributes, attrs || {});
      return id;
    };
    return { E, R, warnings, warn, addE, addR, iface };
  }

  /** まとまり（pod・rack）・機器・サーバー群・インターフェース・LAG */
  function addDevices(b, raw) {
    const { E, addE, addR, iface } = b;
    const groups = {};
    for (const c of raw.containers || [])
      addE({
        id: c.id,
        kind: "container",
        label: c.label,
        parentId: c.parent,
        evidence: "display",
        attributes: { level: c.id.split(":")[0], members: [] },
      });
    const portCfg = (o) => ({
      mode: o.mode,
      vlans: o.vlans || null,
      vrf: o.vrf || null,
      ...(o.ip ? { ip: o.ip } : {}),
    });
    for (const d of raw.devices) {
      addE({
        id: d.id,
        kind: "device",
        label: d.label || d.id,
        vendor: d.vendor,
        evidence: d.fromLldp ? "observed" : "configured",
        attributes: {
          role: d.role,
          tier: TIER[d.role],
          model: d.model || "",
          os: d.os || "",
          pair: d.pair || null,
          reason: d.reason || "",
          external: !!d.external,
          asn: d.asn || null,
          container: d.container || null,
          group: d.group || null,
          vpc: d.vpc || null,
          floating: d.floating || null,
          bgpAs: d.bgp ? d.bgp.as : null,
        },
      });
      for (let c = d.container; c && E.has(c); c = E.get(c).parentId) E.get(c).attributes.members.push(d.id);
      if (d.group) {
        const gid = `grp:${d.group}`;
        if (!groups[gid]) {
          groups[gid] = addE({
            id: gid,
            kind: "server-group",
            label: `${d.group} 群`,
            parentId: d.container || undefined,
            evidence: "display",
            attributes: { role: "server", tier: 5, members: [], basis: "ホスト名の語頭でまとめた表示" },
          });
        }
        groups[gid].attributes.members.push(d.id);
        addR({ id: `contains:${gid}:${d.id}`, kind: "contains", sourceId: gid, targetId: d.id, evidence: "display" });
      }
      for (const [name, ip] of Object.entries(d.l3 || {})) iface(d.id, name, { ip, descr: (d.descr || {})[name] });
      for (const [name, o] of Object.entries(d.ports || {})) if (!(d.lags || {})[name]) iface(d.id, name, portCfg(o));
      if (d.mgmt) {
        const e = E.get(iface(d.id, "mgmt (LLDP)", { ip: d.mgmt, descr: "ToR の LLDP の Management Address" }));
        e.evidence = "observed";
      }
      for (const [lag, o] of Object.entries(d.lags || {})) {
        addE({
          id: `lag:${d.id}:${lag}`,
          kind: "lag",
          label: lag,
          parentId: d.id,
          vendor: d.vendor,
          evidence: "configured",
          attributes: {
            members: o.members,
            note: o.note || "",
            vpc: o.vpc || null,
            lacp: !!o.lacp,
            ...((d.ports || {})[lag] ? portCfg(d.ports[lag]) : {}),
          },
        });
        for (const m of o.members) {
          const ifId = iface(d.id, m, { lag });
          addR({
            id: `lagm:${d.id}:${m}`,
            kind: "lag-member",
            sourceId: ifId,
            targetId: `lag:${d.id}:${lag}`,
            evidence: "configured",
          });
        }
      }
    }
  }

  /** VLAN と、機器の VLAN の所属（l2-membership） */
  function addVlans(b, raw) {
    for (const v of VLANS)
      b.addE({
        id: `vlan:${v.id}`,
        kind: "vlan",
        label: `VLAN${v.id}`,
        evidence: "configured",
        attributes: { tag: v.id, names: v.names, net: v.net },
      });
    for (const d of raw.devices)
      for (const [vid, via] of d.l2 || []) {
        b.addR({
          id: `l2:${d.id}:${vid}`,
          kind: "l2-membership",
          sourceId: d.id,
          targetId: `vlan:${vid}`,
          evidence: "configured",
          attributes: { via },
        });
      }
  }

  /** 物理の線。情報源が設定・show でない線は入れない（推定の線を描かない）。LLDP にだけ出た機器は不明の機器として足す */
  function addPhysicalLinks(b, raw) {
    const { E, R, warn, addE, addR, iface } = b;
    for (const l of raw.links) {
      if (!EVIDENCE_OF_SRC[l.src]) {
        warn(
          "W-NOT-CERTAIN",
          "bad",
          `${l.a}:${l.pa} ↔ ${l.b}:${l.pb} は情報源 ${l.src} で、設定・show の出力で確かめていないので描かない`,
          [],
        );
        continue;
      }
      for (const [dev, port] of [
        [l.a, l.pa],
        [l.b, l.pb],
      ]) {
        if (!E.has(dev)) {
          addE({
            id: dev,
            kind: "device",
            label: dev,
            vendor: "other",
            evidence: "observed",
            attributes: { role: "unknown", tier: TIER.unknown, unknownDevice: true },
          });
          warn(
            "W-UNKNOWN-DEVICE",
            "bad",
            `${dev} は台帳にも設定にも無い。${l.a} の LLDP にだけ出た（PoC 用に足した見本の異常）`,
            [dev],
          );
        }
        if (port) iface(dev, port, {});
      }
      const ka = `${l.a}|${l.pa}`,
        kb = `${l.b}|${l.pb}`;
      const [s, sp, t, tp] = ka <= kb ? [l.a, l.pa, l.b, l.pb] : [l.b, l.pb, l.a, l.pa];
      const [evidence, how, sides] = EVIDENCE_OF_SRC[l.src];
      const r = addR({
        id: `pl:${s}|${sp}~${t}|${tp}`,
        kind: "physical-link",
        sourceId: s,
        targetId: t,
        sourcePortId: sp ? `if:${s}:${sp}` : undefined,
        targetPortId: tp ? `if:${t}:${tp}` : undefined,
        evidence,
        attributes: { speedMbps: l.speed, how, sides, note: l.note || "", net: l.net || "" },
      });
      if (sides === 1) r.attributes.seenFrom = l.a;
    }
    const oneSided = [...R.values()].filter(
      (r) => r.kind === "physical-link" && r.attributes.sides === 1 && E.get(r.targetId).attributes.role === "lb",
    );
    if (oneSided.length)
      warn(
        "W-ONESIDED",
        "warn",
        `LB の LLDP を取っていない。上流側の LLDP（show）だけで ${oneSided.length} 本を引いた`,
        oneSided.map((r) => r.id),
      );
  }

  /** L3: インターフェースの IP からサブネットを作り、BGP の隣接を両側の設定で数える */
  function addL3(b, raw) {
    const { E, R, addE, addR } = b;
    for (const e of [...E.values()])
      if (e.kind === "interface" && e.attributes.ip) {
        const net = netOf(e.attributes.ip);
        const nid = `net:${net}`;
        if (!E.has(nid))
          addE({ id: nid, kind: "subnet", label: net, evidence: "configured", attributes: { cidr: net } });
        addR({
          id: `sa:${e.id}`,
          kind: "subnet-attachment",
          sourceId: e.parentId,
          sourcePortId: e.id,
          targetId: nid,
          evidence: e.evidence === "observed" ? "observed" : "configured",
          attributes: { ip: e.attributes.ip },
        });
      }
    for (const d of raw.devices)
      for (const p of (d.bgp || {}).peers || []) {
        const id = `bgp:${pairKey(d.id, p.peer)}`;
        const r =
          R.get(id) ||
          addR({
            id,
            kind: "l3-neighbor",
            sourceId: d.id < p.peer ? d.id : p.peer,
            targetId: d.id < p.peer ? p.peer : d.id,
            evidence: "configured",
            attributes: { proto: "BGP", type: p.type, sides: 0 },
          });
        r.attributes.sides += 1;
        if (p.type === "external") {
          r.attributes.peerAs = p.as;
          r.attributes.peerAddr = p.addr;
        }
      }
  }

  /** HA（意味の違う冗長を 1 つにまとめない。5.1） */
  const HA_KIND = {
    edge: {
      kind: "redundant-pair",
      label: "冗長の組（iBGP）",
      note: "HA の機能ではない。2 台が別々に経路を持ち、iBGP でつなぐ",
      evidence: "configured",
    },
    firewall: { kind: "none" }, // HA の設定（chassis cluster など）が入力に無い。説明文の「HA to …」だけでは組と言わない
    core: {
      kind: "vpc",
      label: "vPC ドメイン 10",
      note: "peer-link は Po1。keepalive は設定にある（mgmt 経由。物理の線は入力に無い）",
      evidence: "configured",
    },
    lb: {
      kind: "traffic-group",
      label: "traffic-group-1",
      note: "浮動 Self IP は traffic-group-1。HA 用の VLAN ha（1.3）と Self IP は両機の設定にある。1.3 どうしの物理の線と、device group・Active / Standby の状態は入力に無い",
      evidence: "configured",
    },
    access: {
      kind: "none",
      label: "冗長の機能なし",
      note: "コアの vPC へ 2 本ずつ上がる。ToR どうしはつながっていない",
      evidence: "configured",
    },
  };
  function addHa(b, raw) {
    const { E, R, addE, addR } = b;
    const pairs = {};
    for (const d of raw.devices)
      if (d.pair && E.has(d.pair))
        pairs[pairKey(d.id, d.pair)] = [d.id < d.pair ? d.id : d.pair, d.id < d.pair ? d.pair : d.id, d.role];
    for (const [a, c, role] of Object.values(pairs)) {
      const h = HA_KIND[role];
      if (!h || h.kind === "none") continue;
      const gid = `ha:${role}`;
      addE({
        id: gid,
        kind: "ha-group",
        label: h.label,
        evidence: h.evidence,
        attributes: {
          groupKind: h.kind,
          note: h.note,
          members: [a, c],
          mode: role === "lb" ? "入力に無い" : role === "core" ? "vPC" : "—",
          state: "入力に無い",
        },
      });
      for (const m of [a, c])
        addR({ id: `ham:${gid}:${m}`, kind: "ha-membership", sourceId: m, targetId: gid, evidence: h.evidence });
      for (const r of [...R.values()])
        if (r.kind === "physical-link" && pairKey(r.sourceId, r.targetId) === pairKey(a, c)) {
          addR({
            id: `hb:${r.id}`,
            kind: "ha-heartbeat",
            sourceId: r.sourceId,
            targetId: r.targetId,
            sourcePortId: r.sourcePortId,
            targetPortId: r.targetPortId,
            evidence: r.evidence,
            attributes: {
              via: r.attributes.note || "",
              link: r.id,
              how: r.attributes.how,
              role: role === "core" ? "peer-link" : role === "edge" ? "iBGP" : "HA",
            },
          });
        }
      if (role === "core") {
        const va = E.get(a).attributes.vpc.keepalive;
        addR({
          id: `ka:${gid}`,
          kind: "ha-keepalive",
          sourceId: a,
          targetId: c,
          evidence: "configured",
          attributes: { via: `keepalive ${va.src} ↔ ${va.dst}`, physical: "入力に無い" },
        });
      }
      if (role === "lb")
        addR({
          id: `hav:${gid}`,
          kind: "ha-keepalive",
          sourceId: a,
          targetId: c,
          evidence: "configured",
          attributes: { via: "VLAN ha（tag 4093・1.3）· Self IP 192.168.255.1 ↔ .2/30", physical: "入力に無い" },
        });
    }
  }

  /** セキュリティ（SRX の zone と policy。許可は到達の保証ではない） */
  function addSecurity(b, raw) {
    const { addE, addR, iface } = b;
    for (const d of raw.devices)
      if (d.zones) {
        for (const [z, ifs] of Object.entries(d.zones)) {
          const zid = `zone:${d.id}:${z}`;
          addE({
            id: zid,
            kind: "zone",
            label: z,
            parentId: d.id,
            evidence: "configured",
            attributes: { interfaces: ifs },
          });
          for (const i of ifs)
            addR({
              id: `zm:${d.id}:${i}`,
              kind: "zone-membership",
              sourceId: iface(d.id, i.replace(/\.0$/, ""), {}),
              targetId: zid,
              evidence: "configured",
              attributes: { unit: i },
            });
        }
        for (const p of d.policies) {
          const pid = `pol:${d.id}:${p.from}>${p.to}:${p.name}`;
          addE({
            id: pid,
            kind: "policy",
            label: p.name,
            parentId: d.id,
            evidence: "configured",
            attributes: { from: p.from, to: p.to, match: p.match, action: "permit" },
          });
          addR({
            id: `pr:${pid}:from`,
            kind: "policy-reference",
            sourceId: `zone:${d.id}:${p.from}`,
            targetId: pid,
            directed: true,
            evidence: "configured",
            attributes: { role: "from" },
          });
          addR({
            id: `pr:${pid}:to`,
            kind: "policy-reference",
            sourceId: pid,
            targetId: `zone:${d.id}:${p.to}`,
            directed: true,
            evidence: "configured",
            attributes: { role: "to" },
          });
        }
        for (const n of d.nat) {
          const nid = `nat:${d.id}:${n.name}`;
          addE({
            id: nid,
            kind: "nat-rule",
            label: `static NAT ${n.name}`,
            parentId: d.id,
            evidence: "configured",
            attributes: { match: n.match, to: n.to },
          });
          addR({
            id: `nr:${nid}`,
            kind: "nat-reference",
            sourceId: `zone:${d.id}:${n.from}`,
            targetId: nid,
            directed: true,
            evidence: "configured",
            attributes: { role: "from zone" },
          });
        }
      }
  }

  /** LTM のサービス（Virtual Server → Pool → メンバー。物理の線にしない） */
  function addServices(b, raw) {
    const { E, warn, addE, addR } = b;
    if (raw.virtuals.some((v) => v.nat))
      addE({
        id: "cl:untrust",
        kind: "client",
        label: "zone untrust（static NAT）",
        evidence: "configured",
        attributes: { basis: "site1-fw-01 / 02 の static NAT の変換先が VIP と一致する（設定の値の突き合わせ）" },
      });
    for (const p of raw.pools) {
      const pid = `pool:${p.name}`;
      addE({
        id: pid,
        kind: "pool",
        label: p.name,
        vendor: "f5",
        evidence: "configured",
        attributes: {
          mode: p.mode,
          monitor: p.monitor,
          memberCount: p.members.length,
          status: "不明（監視の状態は入力に無い）",
        },
      });
      const byIp = new Map(
        [...E.values()]
          .filter((e) => e.kind === "interface" && e.label === "mgmt (LLDP)")
          .map((e) => [e.attributes.ip.split("/")[0], e.parentId]),
      );
      for (const [ip, port] of p.members) {
        const mid = `pm:${p.name}:${ip}:${port}`;
        const host = byIp.get(ip) || null; // LLDP の Management Address と一致したときだけ名前を付ける
        addE({
          id: mid,
          kind: "pool-member",
          label: `${ip}:${port}`,
          vendor: "f5",
          evidence: "configured",
          attributes: {
            host,
            hostBasis: host ? "LLDP の Management Address と一致" : "一致する LLDP が無い",
            addr: ip,
            port,
            status: "入力に無い",
          },
        });
        addR({
          id: `ptm:${mid}`,
          kind: "pool-to-member",
          sourceId: pid,
          targetId: mid,
          directed: true,
          evidence: "configured",
        });
      }
    }
    for (const v of raw.virtuals) {
      const vid = `vs:${v.name}`;
      addE({
        id: vid,
        kind: "virtual-server",
        label: v.name,
        vendor: "f5",
        evidence: "configured",
        attributes: {
          dest: v.dest,
          hostedOn: "site1-lb-01 / site1-lb-02",
          trafficGroup: "traffic-group-1",
          pub: v.pub,
        },
      });
      addR({
        id: `v2p:${vid}`,
        kind: "vip-to-pool",
        sourceId: vid,
        targetId: `pool:${v.pool}`,
        directed: true,
        evidence: "configured",
        attributes: { selection: "default pool（iRule・policy は入力に無い）" },
      });
      if (v.nat) {
        addR({
          id: `ing:${vid}`,
          kind: "service-ingress",
          sourceId: "cl:untrust",
          targetId: vid,
          directed: true,
          evidence: "configured",
          attributes: { nat: `${v.pub} → ${v.dest.split(":")[0]}`, by: "site1-fw-01 / 02 の static NAT" },
        });
      } else {
        warn("W-NO-CALLER", "muted", `${v.name} の呼び出し元は設定に無いので、入口の線を描かない`, [vid]);
      }
    }
    if (E.has("ha:lb"))
      warn("W-HA-STATE", "muted", "HA の Active / Standby の状態は入力に無い（show の実行時の状態を取っていない）", [
        "ha:lb",
      ]);
  }

  /** 参照の検査（6.4）: 関係の端が実体にあること、自分に戻らないこと */
  function checkRefs(b) {
    for (const r of b.R.values()) {
      for (const k of ["sourceId", "targetId", "sourcePortId", "targetPortId"])
        if (r[k] && !b.E.has(r[k])) b.warn("W-DANGLING", "bad", `${r.id} の ${k} ${r[k]} が無い`, [r.id]);
      if (r.sourceId === r.targetId && r.kind !== "contains")
        b.warn("W-SELF-LOOP", "bad", `${r.id} が自分に戻る`, [r.id]);
    }
  }

  /**
   * 2 つの IR の差（ID で突き合わせる）。現在の IR に前回だけのものを足した和を返す
   * @param {IR} prev
   * @param {IR} cur
   * @returns {{ union: IR, status: Map<string, "added" | "removed" | "changed">, changes: Map<string, string[]> }}
   */
  function diffIR(prev, cur) {
    const status = new Map(),
      changes = new Map();
    const strip = (o) => JSON.stringify(o, (k, v) => (k === "members" && Array.isArray(v) ? v.length : v));
    const cmp = (A, B) => {
      for (const [id, b] of B) {
        const a = A.get(id);
        if (!a) status.set(id, "added");
        else if (strip(a.attributes) !== strip(b.attributes) || a.evidence !== b.evidence) {
          status.set(id, "changed");
          changes.set(
            id,
            Object.keys({ ...a.attributes, ...b.attributes })
              .filter((k) => strip(a.attributes[k]) !== strip(b.attributes[k]))
              .map((k) => `${k}: ${fmt(a.attributes[k])} → ${fmt(b.attributes[k])}`),
          );
        }
      }
      for (const id of A.keys()) if (!B.has(id)) status.set(id, "removed");
    };
    const fmt = (v) => (v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));
    cmp(prev.entities, cur.entities);
    cmp(prev.relations, cur.relations);
    const entities = new Map(cur.entities),
      relations = new Map(cur.relations);
    for (const [id, e] of prev.entities) if (!entities.has(id)) entities.set(id, e);
    for (const [id, r] of prev.relations) if (!relations.has(id)) relations.set(id, r);
    const union = { ...cur, entities, relations, warnings: cur.warnings, label: `${prev.label} → ${cur.label}` };
    return { union, status, changes };
  }

  /* ------------------------------------------------------------------ 3. 投影 */

  const SPEED = { 1000: "1G", 10000: "10G", 25000: "25G", 40000: "40G", 100000: "100G" };
  const SPEED_KEY = { 1000: "1g", 10000: "10g", 25000: "25g", 40000: "40g", 100000: "100g" };
  /** 帯域ごとの線の太さ（px） */
  const SPEED_WIDTH = { 1000: 1.2, 10000: 1.8, 25000: 2.4, 40000: 3.0, 100000: 3.8, other: 1.2 };
  /** 開ける（「＋ 詳細」を出す）まとめたノードの種類。画面（ui.js）もここを使う */
  const AGG_TYPES = new Set(["group", "container", "layer", "pair", "mesh", "member-group"]);
  /**
   * カードの大きさの見積もり（px）。DOM に依存しないので文字の幅は textWidth（11px の文字の見積もり）で測る。
   * 題名は 13px、2 行目は 11px で描くので、textWidth に titleScale・subScale を掛ける。
   */
  const CARD = {
    minW: 210,
    ewLabelW: 330,
    h: 74,
    hEW: 82,
    padLabelEW: 70,
    padEW: 14,
    padLabelNS: 18,
    padNS: 8,
    minPitch: 56,
    charW: 6.6,
    pitchPad: 18,
    titleScale: 1.25,
    subScale: 1.05,
    textGap: 10,
    aggBadgeW: 64,
    internalBadgeW: 22,
    digitW: 7,
    badgeGap: 14,
    meshH: 46,
    meshMinW: 260,
    meshTitlePad: 200,
  };
  const portNum = (name) => {
    const m = /^(.*?)(\d+)$/.exec(name);
    return m ? [m[1], Number(m[2])] : [name, NaN];
  };
  /** Gi1/0/1, Gi1/0/2, … を Gi1/0/1-6 にまとめる（並びが続くときだけ） */
  function compressPorts(names) {
    const u = [...new Set(names)].sort((x, y) => {
      const [px, nx] = portNum(x),
        [py, ny] = portNum(y);
      return px === py ? nx - ny : px < py ? -1 : 1;
    });
    const out = [];
    let run = null;
    for (const n of u) {
      const [p, k] = portNum(n);
      if (run && run.p === p && run.end + 1 === k) {
        run.end = k;
        continue;
      }
      if (run) out.push(run);
      run = { p, start: k, end: k, name: n };
    }
    if (run) out.push(run);
    return out
      .map((r) =>
        Number.isNaN(r.start) ? r.name : r.start === r.end ? `${r.p}${r.start}` : `${r.p}${r.start}-${r.end}`,
      )
      .join(", ");
  }

  function evidenceStyle(ev) {
    return ev === "unknown" ? "dotted" : "solid";
  }

  /**
   * 物理の投影。混線を減らすために、上から順に 4 つの粒度でまとめる。
   *   layer: 同じ役割の機器で、つながる相手がほぼ同じもの（重なり 50% 以上）を 1 つにする（フルメッシュを相手ごとに 1 本の束にする）
   *   pair : 組（pair）を 1 つにする
   *   device: LAG とサーバー群をまとめる
   *   port : すべてのポートを出す
   * どの粒度でも、入れ子のまとまり（pod・rack）は開いたものだけ中を出す。opt.expanded に入れた ID は、その粒度でもまとめない。
   * ISP は物理の線が入力に無いので線を引かない。ISP と同じサブネットのポートだけをカードに出す（externalPorts）。
   *
   * 段: physicalScope（どの機器をどのノードにまとめるか）→ mergeLayers → physicalNodes → routeLinks（線ごとの端のポート）
   *   → compressRanges → bundleLinks → mergeMeshes → physicalEdges → addExternalPorts
   * @param {IR} ir
   * @param {ProjectOptions} opt
   * @returns {ViewGraph}
   */
  function projectPhysical(ir, opt) {
    const sc = physicalScope(ir, opt);
    const { layerOf, notes } = sc.level === "layer" ? mergeLayers(sc) : { layerOf: new Map(), notes: [] };
    const nm = physicalNodes(sc, layerOf);
    const items = routeLinks(sc, nm);
    compressRanges(items);
    const bundles = bundleLinks(nm, items);
    const { pre, meshNotes } =
      opt.mesh !== false ? mergeMeshes(sc, nm.nodes, bundles) : { pre: bundles, meshNotes: [] };
    const edges = physicalEdges(nm.nodes, pre);
    addExternalPorts(sc, nm);
    return finishNodes({
      view: "physical",
      direction: "DOWN",
      nodes: [...nm.nodes.values()],
      edges,
      hidden: sc.hidden,
      layerNotes: notes,
      meshNotes,
    });
  }

  /** カードの 2 行目: 機種と OS（役割の名前は出さない。役割はカードの左端の色） */
  function modelOs(d) {
    return [d.attributes.model, d.attributes.os].filter(Boolean).join(" · ") || VENDOR_JA[d.vendor] || "";
  }
  /** まとめたノード（組・層・pod・rack）の ID。この端はポートを分けず、相手ごとに 1 つの口にする */
  const AGG_NODE = /^(pair|layer|pod|rack):/;
  /** まとめた相手（群・pod・rack・組・層）。そこへ向かう個別のポートは範囲の表記に縮める */
  const TO_AGG = /^(grp|pod|rack|pair|layer):/;

  /** 物理の投影の共通の文脈: 粒度・開いたもの・描く線と、機器をどのまとまりへ入れるか（baseOf） */
  function physicalScope(ir, opt) {
    const E = ir.entities,
      level = opt.level === "overview" ? "pair" : opt.level || "device",
      expanded = opt.expanded || new Set(),
      openB = opt.openBundles || new Set();
    const ev = opt.evidence || new Set(["observed", "configured"]);
    const isDev = (e) => !!e && e.kind === "device" && e.attributes.role !== "isp";
    const devs = [...E.values()].filter(isDev);
    const chainCache = new Map();
    const chain = (id) => {
      if (chainCache.has(id)) return chainCache.get(id);
      const out = [];
      for (let c = E.get(id).attributes.container; c && E.has(c); c = E.get(c).parentId) out.unshift(c);
      chainCache.set(id, out);
      return out;
    };
    const pairOf = (d) => {
      const p = d.attributes.pair;
      return p && E.has(p) ? (d.id < p ? `${d.id}+${p}` : `${p}+${d.id}`) : null;
    };
    const baseOf = (id) => {
      const d = E.get(id);
      for (const c of chain(id)) if (!expanded.has(c)) return c;
      if (d.attributes.group && !expanded.has(`grp:${d.attributes.group}`)) return `grp:${d.attributes.group}`;
      if ((level === "pair" || level === "layer") && pairOf(d) && !expanded.has(`pair:${pairOf(d)}`))
        return `pair:${pairOf(d)}`;
      return id;
    };
    const rels = [...ir.relations.values()].filter(
      (r) => r.kind === "physical-link" && isDev(E.get(r.sourceId)) && isDev(E.get(r.targetId)),
    );
    return {
      ir,
      E,
      level,
      expanded,
      openB,
      isDev,
      devs,
      baseOf,
      rels,
      vis: rels.filter((r) => ev.has(r.evidence)),
      hidden: { evidence: rels.filter((r) => !ev.has(r.evidence)).length },
    };
  }

  /** 役割の層をまとめる（相手の重なりを数えて決める。決めた理由を notes に残す） */
  const LAYER_OVERLAP_MIN = 0.5;
  function mergeLayers(sc) {
    const { E, devs, baseOf, vis, expanded } = sc;
    const roleOfNode = (nid) =>
      nid.startsWith("pair:")
        ? E.get(nid.slice(5).split("+")[0]).attributes.role
        : E.has(nid) && E.get(nid).kind === "device"
          ? E.get(nid).attributes.role
          : null;
    const layerOf = new Map(),
      notes = [],
      nb = new Map();
    for (const r of vis) {
      const a = baseOf(r.sourceId),
        b = baseOf(r.targetId);
      if (a === b) continue;
      (nb.get(a) || nb.set(a, new Set()).get(a)).add(b);
      (nb.get(b) || nb.set(b, new Set()).get(b)).add(a);
    }
    const byRole = new Map();
    for (const nid of [...new Set(devs.map((d) => baseOf(d.id)))]) {
      const role = roleOfNode(nid);
      if (role && role !== "server" && role !== "unknown")
        (byRole.get(role) || byRole.set(role, []).get(role)).push(nid);
    }
    for (const [role, list] of byRole) {
      if (list.length < 2 || expanded.has(`layer:${role}`)) continue;
      const inSet = new Set(list);
      const sets = list.map((id) => new Set([...(nb.get(id) || [])].filter((x) => !inSet.has(x))));
      const union = new Set(sets.flatMap((x) => [...x]));
      const inter = [...union].filter((x) => sets.every((st) => st.has(x)));
      const ratio = union.size ? inter.length / union.size : 1;
      if (ratio >= LAYER_OVERLAP_MIN) {
        for (const id of list) layerOf.set(id, `layer:${role}`);
        notes.push({
          role,
          merged: true,
          count: list.length,
          ratio,
          partial: [...union].filter((x) => !inter.includes(x)),
        });
      } else notes.push({ role, merged: false, count: list.length, ratio });
    }
    return { layerOf, notes };
  }

  /** 機器ごとに入るノード（nodeOf）と、ノードの表（nodes）を作る */
  function physicalNodes(sc, layerOf) {
    const { E, devs, baseOf } = sc;
    const nodeOf = (id) => {
      const b = baseOf(id);
      return layerOf.get(b) || b;
    };
    const nodes = new Map();
    const membersOf = (nid) => devs.filter((d) => nodeOf(d.id) === nid).map((d) => d.id);
    const ensureNode = (nid) => {
      if (nodes.has(nid)) return nodes.get(nid);
      const n = physicalNode(E, nid, membersOf);
      n.ports = new Map();
      n.internal = 0;
      nodes.set(nid, n);
      return n;
    };
    for (const d of devs) ensureNode(nodeOf(d.id));
    return { nodes, nodeOf, ensureNode };
  }
  /** ノードの ID の頭（grp・pod・rack・layer・pair・機器）で、カードの題名と 2 行目を決める */
  function physicalNode(E, nid, membersOf) {
    if (nid.startsWith("grp:")) {
      const ms = E.get(nid).attributes.members;
      return {
        id: nid,
        type: "group",
        entityId: nid,
        tier: 5,
        order: [ROLE_ORDER.server, GROUP_ORDER[nid] || nid],
        title: ms.length > 1 ? `${ms[0]}〜${ms[ms.length - 1].split("-").pop()}` : ms[0],
        sub: `サーバー ${ms.length} 台`,
        role: "server",
        vendor: "",
        members: ms,
      };
    }
    if (nid.startsWith("pod:") || nid.startsWith("rack:")) {
      const c = E.get(nid);
      const ms = c.attributes.members;
      const leaf = ms.filter((m) => E.get(m).attributes.role !== "server").length;
      return {
        id: nid,
        type: "container",
        entityId: nid,
        tier: 4,
        order: [ROLE_ORDER.access, nid],
        title: c.label,
        sub: `leaf ${leaf} · サーバー ${ms.length - leaf} 台`,
        role: "access",
        vendor: "",
        members: ms,
      };
    }
    if (nid.startsWith("layer:")) {
      const role = nid.slice(6);
      const ms = membersOf(nid);
      const d = E.get(ms[0]);
      return {
        id: nid,
        type: "layer",
        entityId: ms[0],
        entityIds: ms,
        members: ms,
        tier: d.attributes.tier,
        order: [ROLE_ORDER[role], nid],
        title: `${ROLE_JA[role]} ×${ms.length}`,
        sub: [...new Set(ms.map((m) => modelOs(E.get(m))))].join(" / "),
        role,
        vendor: d.vendor,
      };
    }
    if (nid.startsWith("pair:")) {
      const [a, b] = nid.slice(5).split("+");
      const d = E.get(a);
      return {
        id: nid,
        type: "pair",
        entityId: a,
        entityIds: [a, b],
        members: [a, b],
        tier: d.attributes.tier,
        order: [ROLE_ORDER[d.attributes.role], nid],
        title: `${a} / ${b.replace(/^.*-([^-]+)$/, "$1")}`,
        sub: `${modelOs(d)} × 2`,
        role: d.attributes.role,
        vendor: d.vendor,
      };
    }
    const d = E.get(nid);
    return {
      id: nid,
      type: "device",
      entityId: nid,
      tier: d.attributes.tier,
      order: [ROLE_ORDER[d.attributes.role], nid],
      title: d.label,
      sub: d.attributes.unknownDevice
        ? "LLDP の隣接に出た機器（設定は入力に無い）"
        : d.attributes.role === "server"
          ? `サーバー · ${d.attributes.group}`
          : modelOs(d),
      role: d.attributes.role,
      vendor: d.vendor,
      unknownDevice: !!d.attributes.unknownDevice,
    };
  }

  /** 1) 関係ごとに、どのノードのどの鍵（ポート）へ出すかを決める。同じノードの中の線は数えるだけ（internal） */
  function routeLinks(sc, nm) {
    const { E, level, expanded, openB, vis } = sc;
    const lagOf = (ifId) => (ifId && E.get(ifId) ? E.get(ifId).attributes.lag || null : null);
    const ifName = (ifId) => (ifId ? E.get(ifId).label : "?");
    const keyAt = (dev, ifId, self, other) => {
      if (AGG_NODE.test(self)) return { key: `to:${other}`, label: "" };
      if (!ifId) return { key: "?", label: "ポート不明" };
      const lag = lagOf(ifId);
      if (lag && !(level === "port" || expanded.has(dev))) return { key: `lag:${lag}`, label: lag, lag };
      return { key: `if:${ifName(ifId)}`, label: ifName(ifId), ...(lag ? { lagOf: lag } : {}) };
    };
    const items = [];
    for (const r of vis) {
      const ns = nm.nodeOf(r.sourceId),
        nt = nm.nodeOf(r.targetId);
      if (ns === nt) {
        nm.ensureNode(ns).internal++;
        continue;
      }
      let ks = keyAt(r.sourceId, r.sourcePortId, ns, nt),
        kt = keyAt(r.targetId, r.targetPortId, nt, ns);
      // 束を開いた（openBundles）ときは、両端を個別のポートに戻す
      if (openB.has(`b:${ns}:${ks.key}~${nt}:${kt.key}`) && !AGG_NODE.test(ns) && !AGG_NODE.test(nt)) {
        ks = { key: `if:${ifName(r.sourcePortId)}`, label: ifName(r.sourcePortId) };
        kt = { key: `if:${ifName(r.targetPortId)}`, label: ifName(r.targetPortId) };
      }
      items.push({ r, ns, nt, ks, kt });
    }
    return items;
  }

  /** 2) まとめた相手へ向かうポートは範囲の表記に縮める（Gi1/0/1-6） */
  function compressRanges(items) {
    const groupsOfRange = new Map();
    for (const it of items)
      for (const side of ["s", "t"]) {
        const self = side === "s" ? it.ns : it.nt,
          other = side === "s" ? it.nt : it.ns,
          k = side === "s" ? it.ks : it.kt;
        if (!TO_AGG.test(other) || k.lag || AGG_NODE.test(self) || !k.key.startsWith("if:")) continue;
        const g = `${self}>${other}`;
        (groupsOfRange.get(g) || groupsOfRange.set(g, []).get(g)).push([it, side]);
      }
    for (const [g, list] of groupsOfRange) {
      const label = compressPorts(list.map(([it, side]) => (side === "s" ? it.ks.label : it.kt.label)));
      for (const [it, side] of list) {
        const nk = { key: `rng:${g.split(">")[1]}`, label };
        if (side === "s") it.ks = nk;
        else it.kt = nk;
      }
    }
  }

  /** 3) 束（同じ 2 つのポートの間の線）にまとめる。devs は束の両端で実際につながる機器（層の k/n 台の表記に使う） */
  function bundleLinks(nm, items) {
    const { nodes, nodeOf } = nm;
    const bundles = new Map();
    for (const it of items) {
      const [a, ka, b, kb] = orderEnds(nodes.get(it.ns), it.ks, nodes.get(it.nt), it.kt);
      const id = `e:${a.id}:${ka.key}~${b.id}:${kb.key}`;
      let e = bundles.get(id);
      if (!e) {
        e = {
          id,
          source: a.id,
          target: b.id,
          ka,
          kb,
          relIds: [],
          speeds: new Set(),
          evidences: new Set(),
          notes: new Set(),
          devs: new Map([
            [a.id, new Set()],
            [b.id, new Set()],
          ]),
        };
        bundles.set(id, e);
      }
      e.relIds.push(it.r.id);
      e.speeds.add(it.r.attributes.speedMbps);
      e.evidences.add(it.r.evidence);
      if (it.r.attributes.note) e.notes.add(it.r.attributes.note);
      e.devs
        .get(it.ns)
        .add(
          it.ns === a.id
            ? a.id === nodeOf(it.r.sourceId)
              ? it.r.sourceId
              : it.r.targetId
            : it.ns === nodeOf(it.r.sourceId)
              ? it.r.sourceId
              : it.r.targetId,
        );
      e.devs.get(it.nt).add(nodeOf(it.r.targetId) === it.nt ? it.r.targetId : it.r.sourceId);
    }
    return [...bundles.values()];
  }

  /**
   * 4) 完全に近い二部のメッシュ（spine × leaf など）を帯 1 つに通す。A×B 本の線が A+B 本になる。
   *    欠けた組は線にせず帯の注記に書く（無い線を描かない）。opt.expanded に mesh:<役割>><役割> を入れると帯を外す。
   */
  const MESH_FILL_MIN = 0.75;
  function mergeMeshes(sc, nodes, bundles) {
    let pre = bundles;
    const meshNotes = [];
    const byPair = new Map();
    for (const e of pre) {
      const a = nodes.get(e.source),
        b = nodes.get(e.target);
      if (a.tier === b.tier || a.type === "group" || b.type === "group") continue;
      const k = `${a.role}>${b.role}`;
      (byPair.get(k) || byPair.set(k, []).get(k)).push(e);
    }
    for (const [k, list] of byPair) {
      const mid = `mesh:${k}`;
      const A = [...new Set(list.map((e) => e.source))].sort(),
        B = [...new Set(list.map((e) => e.target))].sort();
      const pairs = new Set(list.map((e) => `${e.source}|${e.target}`));
      if (A.length < 2 || B.length < 2 || list.length <= A.length + B.length) continue;
      const ratio = pairs.size / (A.length * B.length);
      const missing = [];
      for (const x of A) for (const y of B) if (!pairs.has(`${x}|${y}`)) missing.push([x, y]);
      if (ratio < MESH_FILL_MIN || sc.expanded.has(mid)) {
        meshNotes.push({
          id: mid,
          merged: false,
          ratio,
          a: A.length,
          b: B.length,
          reason: sc.expanded.has(mid) ? "開いた" : "欠けが 25% を超える",
        });
        continue;
      }
      nodes.set(mid, meshNode(nodes, k, A, B, pairs, missing));
      meshNotes.push({ id: mid, merged: true, ratio, a: A.length, b: B.length, missing: missing.length });
      const inMesh = new Set(list);
      pre = pre.filter((e) => !inMesh.has(e));
      for (const x of A)
        pre.push(
          meshHalf(
            list.filter((e) => e.source === x),
            x,
            mid,
            "up",
          ),
        );
      for (const y of B)
        pre.push(
          meshHalf(
            list.filter((e) => e.target === y),
            y,
            mid,
            "down",
          ),
        );
    }
    return { pre, meshNotes };
  }
  function meshNode(nodes, k, A, B, pairs, missing) {
    const mid = `mesh:${k}`,
      [ra, rb] = k.split(">");
    const na = nodes.get(A[0]),
      nb = nodes.get(B[0]);
    const devsOf = (id) => nodes.get(id).members || [id];
    const bus = {
      id: mid,
      type: "mesh",
      entityId: null,
      tier: (na.tier + nb.tier) / 2,
      order: [ROLE_ORDER[ra] + 0.5, mid],
      role: "mesh",
      vendor: "",
      title: `${ROLE_JA[ra]} ${A.length} × ${ROLE_JA[rb]} ${B.length} のメッシュ`,
      sub: missing.length
        ? `欠け ${missing.length} 組: ${missing
            .slice(0, 3)
            .map(([x, y]) => `${x.replace(/^pair:/, "")}–${y.replace(/^pair:/, "")}`)
            .join("、")}${missing.length > 3 ? " ほか" : ""}`
        : `全 ${pairs.size} 組がつながる`,
      members: [...A, ...B].flatMap(devsOf),
      meshA: A,
      meshB: B,
      missing,
      ports: new Map(),
      internal: 0,
      fixedH: CARD.meshH,
    };
    bus.minW = Math.max(CARD.meshMinW, Math.round(textWidth(bus.title) + CARD.meshTitlePad)); // 「＋ 詳細」と題が重ならない幅
    return bus;
  }
  /** メッシュの帯の上り（端 → 帯）か下り（帯 → 端）の 1 本。もとの束の関係をすべて持つ */
  function meshHalf(es, end, mid, half) {
    const merge = (side) => {
      const keys = es.map((e) => (side === "a" ? e.ka : e.kb));
      const covers = [...new Map(keys.map((x) => [x.key, x])).values()];
      const label = covers.every((x) => x.key.startsWith("to:")) ? "" : compressPorts(covers.map((x) => x.label));
      return covers.length === 1 ? covers[0] : { key: `mesh:${mid}`, label, covers };
    };
    const one = {
      relIds: es.flatMap((e) => e.relIds),
      speeds: new Set(es.flatMap((e) => [...e.speeds])),
      evidences: new Set(es.flatMap((e) => [...e.evidences])),
      notes: new Set(),
      meshHalf: half,
    };
    if (half === "up")
      return {
        ...one,
        id: `e:${end}:${mid}`,
        source: end,
        target: mid,
        ka: merge("a"),
        kb: { key: `to:${end}`, label: "" },
        devs: new Map([
          [end, new Set()],
          [mid, new Set()],
        ]),
      };
    return {
      ...one,
      id: `e:${mid}:${end}`,
      source: mid,
      target: end,
      ka: { key: `to:${end}`, label: "" },
      kb: merge("b"),
      devs: new Map([
        [mid, new Set()],
        [end, new Set()],
      ]),
    };
  }

  /** 5) 束を描く線にする。ポートはここで付ける（付けた順がカードの上のポートの並びになる） */
  function physicalEdges(nodes, pre) {
    const edges = [];
    for (const e of pre) {
      const a = nodes.get(e.source),
        b = nodes.get(e.target);
      const evidence = [...e.evidences].includes("configured") ? "configured" : "observed";
      const n = e.relIds.length;
      const peer = a.tier === b.tier;
      // まとめた層の側で、何台が実際にこの相手へつながるか（全台でなければ k/n と書く）
      const part = [a, b]
        .filter((x) => x.type === "layer" && e.devs.get(x.id).size < x.members.length)
        .map((x) => `${ROLE_JA[x.role]} ${e.devs.get(x.id).size}/${x.members.length} 台`);
      const sp = addPort(a, e.ka, peer ? "EAST" : "SOUTH", e.id),
        tp = addPort(b, e.kb, peer ? "WEST" : "NORTH", e.id);
      // 帯域は文字にせず線の色と太さで出す（speedStyle）。用途のメモ（iBGP・HA など）と LAG は線に書かず、選んだ線の詳細に出す
      edges.push({
        id: e.id,
        kind: "physical-link",
        source: a.id,
        target: b.id,
        sp,
        tp,
        relIds: e.relIds.sort(),
        evidence,
        style: "solid",
        peer,
        ...speedStyle([...e.speeds]),
        label:
          `${n > 1 && !((e.ka && e.ka.lag) || (e.kb && e.kb.lag)) ? `×${n}` : ""}${part.length ? ` · ${part.join("・")}` : ""}`.replace(
            /^ · /,
            "",
          ),
        notes: [...e.notes],
        meshHalf: e.meshHalf || null,
      });
    }
    return edges;
  }

  /** 6) 外部（ISP）向けのポートをカードの上辺に出す。線は引かない（物理の相手は LLDP に無い） */
  function addExternalPorts(sc, nm) {
    const short = sc.level === "pair" || sc.level === "layer";
    for (const x of externalPorts(sc.ir)) {
      if (!sc.isDev(sc.E.get(x.devId))) continue;
      const n = nm.nodes.get(nm.nodeOf(x.devId));
      if (!n) continue;
      const pid = addPort(
        n,
        {
          key: `ext:${x.portId}`,
          label: `${short ? `${x.devId.replace(/^.*-([^-]+)$/, "$1")} ` : ""}${x.port} → ${x.ispLabel}`,
        },
        "NORTH",
        null,
      );
      const p = n.ports.get(pid);
      p.edges = [];
      p.ext = x;
    }
  }

  /**
   * 外部（ISP）向けのポート: 自分のインターフェースと ISP の相手のアドレスが同じサブネットにあり、そのポートに物理の線が無い（設定で確かめた事実）。
   * 物理の投影（カードの口）と機器の詳細（「ポートと相手」の行）の両方がここを使う。結果は IR ごとに 1 回だけ作る。
   * @param {IR} ir
   * @returns {ExternalPort[]}
   */
  function externalPorts(ir) {
    if (ir._ext) return ir._ext;
    const E = ir.entities,
      R = [...ir.relations.values()];
    const isIsp = (d) => !!d && d.attributes.role === "isp";
    const atts = R.filter((r) => r.kind === "subnet-attachment");
    const ispAtt = new Map();
    for (const r of atts) if (isIsp(E.get(r.sourceId)) && !ispAtt.has(r.targetId)) ispAtt.set(r.targetId, r);
    const physPorts = new Set(
      R.filter((r) => r.kind === "physical-link").flatMap((r) => [r.sourcePortId, r.targetPortId]),
    );
    const bgp = new Set(R.filter((r) => r.kind === "l3-neighbor").map((r) => pairKey(r.sourceId, r.targetId)));
    const out = [];
    for (const r of atts) {
      const peer = ispAtt.get(r.targetId),
        d = E.get(r.sourceId);
      if (!peer || !d || d.kind !== "device" || isIsp(d) || physPorts.has(r.sourcePortId)) continue;
      const isp = E.get(peer.sourceId),
        pe = r.sourcePortId ? E.get(r.sourcePortId) : null;
      out.push({
        relId: r.id,
        devId: d.id,
        portId: r.sourcePortId,
        port: pe ? pe.label : "",
        ip: r.attributes.ip,
        net: r.targetId,
        ispId: isp.id,
        ispLabel: isp.label,
        asn: isp.attributes.asn || null,
        peerIp: peer.attributes.ip,
        bgp: bgp.has(pairKey(d.id, isp.id)),
      });
    }
    ir._ext = out;
    return out;
  }

  /**
   * 物理の線（束）が LAG かを、両端のポートの設定から決める。図には描かず、選んだ線の詳細に出す。
   *   どちらかの端のポートが LAG のメンバーなら LAG。「LAG ではない」と言えるのは、LAG でない線の両端のポートの設定が入力にあるときだけ。
   * @param {IR} ir
   * @param {string[]} relIds
   * @returns {LagInfo}
   */
  function lagInfo(ir, relIds) {
    const E = ir.entities;
    const rels = relIds.map((id) => ir.relations.get(id)).filter(Boolean);
    const lagAt = (pid) => (pid && E.get(pid) ? E.get(pid).attributes.lag || null : null);
    const isLag = (r) => !!(lagAt(r.sourcePortId) || lagAt(r.targetPortId));
    const n = rels.filter(isLag).length;
    const known = rels
      .filter((r) => !isLag(r))
      .every((r) => {
        const v = linkVlans(ir, r);
        return v.routed || v.vlans !== null;
      });
    const label =
      n === rels.length
        ? "LAG"
        : n
          ? `一部が LAG（${n} / ${rels.length} 本）`
          : known
            ? "LAG ではない"
            : "LAG かは不明（ポートの設定が入力に無い）";
    const seen = new Set(),
      ends = [];
    for (const r of rels)
      for (const [dev, pid] of [
        [r.sourceId, r.sourcePortId],
        [r.targetId, r.targetPortId],
      ]) {
        const lag = lagAt(pid),
          k = `${dev}|${lag}`;
        if (!lag || seen.has(k)) continue;
        seen.add(k);
        const l = E.get(`lag:${dev}:${lag}`),
          a = l ? l.attributes : {};
        ends.push({ dev, lag, members: a.members || null, lacp: !!a.lacp, vpc: a.vpc || null });
      }
    return { label, any: n > 0, ends };
  }

  /** サーバーの IP（bond0 の設定）。無ければ null */
  function hostIp(ir, devId) {
    const f = ir.entities.get(`if:${devId}:bond0`);
    return f ? f.attributes.ip || null : null;
  }

  /**
   * 帯域から線の太さ・色の鍵・詳細に出す文字を決める。色だけで区別させない（DS-COLOR-002）ので、帯域ごとに太さも変える。
   * @param {number[]} speedsMbps 束に入った線の帯域
   */
  function speedStyle(speedsMbps) {
    const top = Math.max(...speedsMbps);
    return {
      width: SPEED_WIDTH[top] || SPEED_WIDTH.other,
      speedKey: SPEED_KEY[top] || "other",
      speedText: [...new Set(speedsMbps)]
        .sort((x, y) => x - y)
        .map((s) => SPEED[s] || `${s}M`)
        .join("/"),
    };
  }

  /** 選んだノードと、線でつながるノードだけを残す（近所だけを見る） */
  function focusOn(vg, id) {
    if (!id || !vg.nodes.some((n) => n.id === id)) return vg;
    const keep = new Set([id]);
    for (const e of vg.edges)
      if (e.source === id || e.target === id) {
        keep.add(e.source);
        keep.add(e.target);
      }
    const edges = vg.edges.filter((e) => keep.has(e.source) && keep.has(e.target));
    const used = new Set(edges.flatMap((e) => [e.sp, e.tp]));
    const nodes = vg.nodes
      .filter((n) => keep.has(n.id))
      .map((n) => {
        const m = { ...n, ports: n.ports.filter((p) => used.has(p.id)) };
        sizeNode(m);
        return m;
      });
    return { ...vg, nodes, edges, focus: id, hidden: { ...vg.hidden, focus: vg.nodes.length - nodes.length } };
  }

  /** 上の段を source に。同じ段なら並びの先を source に（東西のポート） */
  function orderEnds(a, ka, b, kb) {
    if (a.tier !== b.tier) return a.tier < b.tier ? [a, ka, b, kb] : [b, kb, a, ka];
    return cmpOrder(a, b) <= 0 ? [a, ka, b, kb] : [b, kb, a, ka];
  }
  function cmpOrder(a, b) {
    return (
      a.tier - b.tier || a.order[0] - b.order[0] || (a.order[1] < b.order[1] ? -1 : a.order[1] > b.order[1] ? 1 : 0)
    );
  }
  function addPort(node, k, side, edgeId) {
    const id = `${node.id}::${k.key}`;
    let p = node.ports.get(id);
    if (!p) {
      p = {
        id,
        key: k.key,
        label: k.label,
        side,
        edges: [],
        ...(k.covers ? { covers: k.covers } : {}),
        ...(k.lag || k.lagOf ? { lag: k.lag || k.lagOf } : {}),
      };
      node.ports.set(id, p);
    }
    p.edges.push(edgeId);
    return id;
  }
  /** カードに出すポートの表記。範囲が 2 つを超えたら最初の範囲と残りの数にする（全文は p.label に残し、C4 と詳細で使う） */
  const PORT_LABEL_MAX = 22;
  function shortPortLabel(label) {
    if (label.length <= PORT_LABEL_MAX) return label;
    const parts = label.split(", ");
    return parts.length > 1 ? `${parts[0]} ほか ${parts.length - 1}` : `${label.slice(0, PORT_LABEL_MAX - 1)}…`;
  }
  function finishNodes(vg) {
    for (const n of vg.nodes) {
      n.ports = [...n.ports.values()];
      sizeNode(n);
    }
    vg.nodes.sort(cmpOrder);
    return vg;
  }
  /** ポートの数と表記からカードの大きさを決める（近所の表示でポートを絞ったあとにも呼ぶ） */
  function sizeNode(n) {
    for (const p of n.ports) p.short = shortPortLabel(p.label);
    const cnt = (s) => n.ports.filter((p) => p.side === s).length;
    const labeled = (s) => n.ports.some((p) => p.side === s && p.label);
    const widest = Math.max(0, ...n.ports.map((p) => p.short.length));
    const pitch = Math.max(CARD.minPitch, widest * CARD.charW + CARD.pitchPad);
    const ew = cnt("EAST") || cnt("WEST");
    n.padE = labeled("EAST") ? CARD.padLabelEW : CARD.padEW;
    n.padW = labeled("WEST") ? CARD.padLabelEW : CARD.padEW;
    n.padN = labeled("NORTH") ? CARD.padLabelNS : CARD.padNS;
    n.padS = labeled("SOUTH") ? CARD.padLabelNS : CARD.padNS;
    // 「＋ 詳細」と「内 n」はカードの中の題名の右に置く（角に浮かせると上辺のポートと重なる）。題名と並んで収まる幅を取る
    const badgeW =
      (AGG_TYPES.has(n.type) ? CARD.aggBadgeW : 0) +
      (n.internal ? CARD.internalBadgeW + String(n.internal).length * CARD.digitW : 0);
    const textW =
      Math.max(textWidth(n.title || "") * CARD.titleScale, textWidth(n.sub || "") * CARD.subScale) + CARD.textGap;
    n.w = Math.round(
      Math.max(
        n.minW || CARD.minW,
        labeled("EAST") || labeled("WEST") ? CARD.ewLabelW : 0,
        pitch * (Math.max(cnt("NORTH"), cnt("SOUTH")) + 1),
        badgeW ? n.padW + textW + badgeW + n.padE + CARD.badgeGap : 0,
      ),
    );
    n.h = n.fixedH || n.h || (ew ? CARD.hEW : CARD.h);
    n.pitch = pitch;
  }

  /** 論理の投影で使う: 線ごとに専用のポートを付ける */
  function logicalEdge(vg, nodes, src, dst, o) {
    const a = nodes.get(src),
      b = nodes.get(dst);
    if (!a || !b) return;
    const id = o.id;
    const peer = a.tier === b.tier;
    const [x, y] = peer ? (cmpOrder(a, b) <= 0 ? [a, b] : [b, a]) : a.tier < b.tier ? [a, b] : [b, a];
    const sideS = vg.direction === "RIGHT" ? (peer ? "SOUTH" : "EAST") : peer ? "EAST" : "SOUTH";
    const sideT = vg.direction === "RIGHT" ? (peer ? "NORTH" : "WEST") : peer ? "WEST" : "NORTH";
    const sp = addPort(x, { key: `e:${id}:s`, label: o.sLabel || "" }, sideS, id),
      tp = addPort(y, { key: `e:${id}:t`, label: o.tLabel || "" }, sideT, id);
    vg.edges.push(
      Object.assign(
        {
          source: x.id,
          target: y.id,
          sp,
          tp,
          peer,
          reversed: x.id !== src,
          style: o.style || "dashed",
          width: o.width || 1.6,
        },
        o,
      ),
    );
  }
  function devNode(E, id, tier, extra) {
    const d = E.get(id);
    return Object.assign(
      {
        id,
        type: d.kind === "server-group" ? "group" : "device",
        entityId: id,
        tier,
        order: [ROLE_ORDER[d.attributes.role] ?? 9, GROUP_ORDER[id] || id],
        title: d.kind === "server-group" ? `${id.slice(4)} 群` : d.label,
        sub:
          d.kind === "server-group"
            ? `サーバー ${d.attributes.members.length} 台`
            : d.attributes.external
              ? `AS${d.attributes.asn}（外部）`
              : modelOs(d),
        role: d.attributes.role,
        vendor: d.vendor,
        external: d.attributes.external,
        ports: new Map(),
      },
      extra || {},
    );
  }

  /**
   * 1 本の物理の線が通す VLAN を、両端のポートの設定から決める。
   *   access・tagged・untagged・trunk の allowed vlan は書かれた VLAN。trunk で allowed vlan の行が無いときは、
   *   既定で全 VLAN を許すので、その機器に定義した VLAN（l2-membership）を通す。
   *   両端に設定があれば共通部分、片端だけならその端の設定。routed ポート（no switchport・IP あり）は VLAN を通さない。
   * 返り値: { routed, vlans: number[] | null（両端とも設定が入力に無い）, ends: [端の説明, 端の説明] }
   */
  function linkVlans(ir, r) {
    const E = ir.entities;
    if (!ir._vlanDef) {
      ir._vlanDef = new Map();
      for (const x of ir.relations.values())
        if (x.kind === "l2-membership")
          (ir._vlanDef.get(x.sourceId) || ir._vlanDef.set(x.sourceId, []).get(x.sourceId)).push(
            E.get(x.targetId).attributes.tag,
          );
    }
    const side = (devId, ifId) => {
      const i = ifId && E.get(ifId);
      if (!i) return null;
      const a = i.attributes,
        lag = a.lag ? E.get(`lag:${devId}:${a.lag}`) : null;
      const cfg = a.mode ? a : lag && lag.attributes.mode ? lag.attributes : null;
      if (!cfg) return a.ip ? { routed: true, how: "routed" } : null;
      if (cfg.mode === "routed") return { routed: true, how: "routed" };
      if (cfg.vlans) return { set: new Set(cfg.vlans), how: `${cfg.mode} ${cfg.vlans.join(",")}` };
      if (cfg.mode === "trunk")
        return {
          set: new Set(ir._vlanDef.get(devId) || []),
          how: "trunk（allowed vlan の指定なし = 機器に定義した VLAN）",
        };
      return null;
    };
    const s = side(r.sourceId, r.sourcePortId),
      t = side(r.targetId, r.targetPortId);
    const ends = [s ? s.how : null, t ? t.how : null];
    if ((s && s.routed) || (t && t.routed)) return { routed: true, vlans: [], ends };
    const sets = [s, t].filter(Boolean).map((x) => x.set);
    if (!sets.length) return { routed: false, vlans: null, ends };
    return {
      routed: false,
      vlans: [...sets[0]].filter((v) => sets.every((st) => st.has(v))).sort((x, y) => x - y),
      ends,
    };
  }

  /** 1 つの VLAN のトポロジ: その VLAN を通す物理の線と、両端の機器だけを描く */
  function projectVlanTopology(ir, vid) {
    const E = ir.entities,
      nodes = new Map();
    const vg = { view: "l2", direction: "DOWN", edges: [], hidden: {}, vlan: vid };
    const nidOf = (d) => (d.attributes.group ? `grp:${d.attributes.group}` : d.id);
    // 線は「LAG か物理のポート」の組ごとに 1 本。LAG のメンバーは LAG の名前（Po20 など）のポートにまとめる。
    // まとめた群（サーバー群）の側はポートを分けない。
    /** @type {(nid: string, ifId: string | undefined) => { key: string, label: string, lag?: string, many?: boolean }} */
    const portKey = (nid, ifId) => {
      if (nid.startsWith("grp:")) return { key: "to", label: "" };
      const i = ifId && E.get(ifId);
      if (!i) return { key: "?", label: "ポート不明" };
      return i.attributes.lag
        ? { key: `lag:${i.attributes.lag}`, label: i.attributes.lag, lag: i.attributes.lag }
        : { key: `if:${i.label}`, label: i.label };
    };
    const bundles = new Map();
    for (const r of ir.relations.values()) {
      if (r.kind !== "physical-link") continue;
      const lv = linkVlans(ir, r);
      if (!lv.vlans || !lv.vlans.includes(vid)) continue;
      const a = E.get(r.sourceId),
        b = E.get(r.targetId);
      let [na, ka, nb, kb] = [nidOf(a), portKey(nidOf(a), r.sourcePortId), nidOf(b), portKey(nidOf(b), r.targetPortId)];
      // サーバー群へ向かうポートは 1 本にまとめ、範囲の表記（Gi1/0/1-6）にする
      if (nb.startsWith("grp:") && !na.startsWith("grp:")) ka = { key: `rng:${nb}`, label: ka.label, many: true };
      if (na.startsWith("grp:") && !nb.startsWith("grp:")) kb = { key: `rng:${na}`, label: kb.label, many: true };
      for (const [nid, d] of [
        [na, a],
        [nb, b],
      ])
        if (!nodes.has(nid)) nodes.set(nid, devNode(E, nid, d.attributes.tier ?? 5));
      if (cmpOrder(nodes.get(na), nodes.get(nb)) > 0) [na, ka, nb, kb] = [nb, kb, na, ka];
      const key = `${na}:${ka.key}~${nb}:${kb.key}`;
      const bd = bundles.get(key) || bundles.set(key, { na, ka, nb, kb, rels: [], la: [], lb: [] }).get(key);
      bd.rels.push(r);
      bd.la.push(ka.label);
      bd.lb.push(kb.label);
    }
    for (const b of bundles.values()) {
      if (b.ka.many) b.ka = { ...b.ka, label: compressPorts([...new Set(b.la)]) };
      if (b.kb.many) b.kb = { ...b.kb, label: compressPorts([...new Set(b.lb)]) };
    }
    for (const [key, b] of bundles) {
      const x = nodes.get(b.na),
        y = nodes.get(b.nb),
        peer = x.tier === y.tier;
      const [hi, kh, lo, kl] = peer || x.tier < y.tier ? [x, b.ka, y, b.kb] : [y, b.kb, x, b.ka];
      const id = `vt:${vid}:${key}`;
      const sp1 = addPort(hi, kh, peer ? "EAST" : "SOUTH", id),
        tp1 = addPort(lo, kl, peer ? "WEST" : "NORTH", id);
      const lag = !!(b.ka.lag || b.kb.lag),
        n = b.rels.length;
      vg.edges.push({
        id,
        kind: "physical-link",
        source: hi.id,
        target: lo.id,
        sp: sp1,
        tp: tp1,
        peer,
        relIds: b.rels.map((r) => r.id).sort(),
        evidence: "configured",
        style: "solid",
        ...speedStyle(b.rels.map((r) => r.attributes.speedMbps)),
        label: n > 1 && !lag ? `×${n}` : "",
        notes: [...new Set(b.rels.map((r) => r.attributes.note).filter(Boolean))],
        directed: false,
      });
    }
    vg.nodes = [...nodes.values()];
    return finishNodes(vg);
  }

  function projectL2(ir) {
    const E = ir.entities,
      nodes = new Map();
    const vg = { view: "l2", direction: "DOWN", edges: [], hidden: {} };
    const tierOf = (d) => (d.attributes.role === "core" ? 0 : d.attributes.role === "server" ? 3 : 2);
    for (const r of ir.relations.values()) {
      if (r.kind !== "l2-membership") continue;
      const d = E.get(r.sourceId);
      const nid = d.attributes.group ? `grp:${d.attributes.group}` : d.id;
      if (!nodes.has(nid)) nodes.set(nid, devNode(E, nid, tierOf(d)));
      if (!nodes.has(r.targetId)) {
        const v = E.get(r.targetId);
        nodes.set(r.targetId, {
          id: v.id,
          type: "vlan",
          entityId: v.id,
          tier: 1,
          order: [0, String(v.attributes.tag).padStart(5, "0")],
          title: v.label,
          sub: Object.entries(v.attributes.names)
            .map(([k, n]) => `${VENDOR_JA[k]}: ${n}`)
            .join(" · "),
          role: "vlan",
          ports: new Map(),
          minW: 170,
        });
      }
    }
    const seen = new Map();
    for (const r of ir.relations.values()) {
      if (r.kind !== "l2-membership") continue;
      const d = E.get(r.sourceId);
      const nid = d.attributes.group ? `grp:${d.attributes.group}` : d.id;
      const id = `l2e:${nid}:${r.targetId}`;
      if (seen.has(id)) {
        seen.get(id).relIds.push(r.id);
        continue;
      }
      const via = r.attributes.via;
      logicalEdge(vg, nodes, nid, r.targetId, {
        id,
        kind: "l2-membership",
        relIds: [r.id],
        evidence: r.evidence,
        style: "dashed",
        label: via.startsWith("SVI") ? "SVI" : via.replace(/（.*）/, ""),
        directed: false,
      });
      seen.set(id, vg.edges[vg.edges.length - 1]);
    }
    vg.nodes = [...nodes.values()];
    return finishNodes(vg);
  }

  function projectL3(ir, opt) {
    const E = ir.entities,
      nodes = new Map();
    const kinds = (opt && opt.l3Kinds) || new Set(["subnet-attachment", "l3-neighbor"]);
    const vg = { view: "l3", direction: "DOWN", edges: [], hidden: {} };
    const tierOf = (d) => ({ isp: 0, edge: 1, firewall: 2, core: 3, lb: 5, server: 5 })[d.attributes.role];
    const att = new Map();
    for (const r of ir.relations.values())
      if (r.kind === "subnet-attachment") {
        const d = E.get(r.sourceId);
        if (tierOf(d) == null) continue;
        (att.get(r.targetId) || att.set(r.targetId, []).get(r.targetId)).push(r);
      }
    const nodeIdOf = (d) => (d.attributes.group ? `grp:${d.attributes.group}` : d.id);
    for (const [nid, list] of att) {
      const owners = [...new Set(list.map((r) => nodeIdOf(E.get(r.sourceId))))];
      for (const r of list) {
        const d = E.get(r.sourceId);
        const id = nodeIdOf(d);
        if (!nodes.has(id)) nodes.set(id, devNode(E, id, tierOf(d)));
      }
      if (!kinds.has("subnet-attachment")) continue;
      const cidr = E.get(nid).attributes.cidr,
        plen = Number(cidr.split("/")[1]);
      if (owners.length === 2 && plen >= 30) {
        // 2 台だけの小さなサブネットは線にする
        const [r1, r2] = list[0].sourceId <= list[1].sourceId ? [list[0], list[1]] : [list[1], list[0]];
        logicalEdge(vg, nodes, nodeIdOf(E.get(r1.sourceId)), nodeIdOf(E.get(r2.sourceId)), {
          id: `p2p:${nid}`,
          kind: "subnet-attachment",
          relIds: list.map((r) => r.id).sort(),
          evidence: "configured",
          style: "solid",
          width: 1.8,
          label: cidr,
          sLabel: "",
          tLabel: "",
          p2p: true,
          ends: list.map((r) => `${r.sourceId} ${E.get(r.sourcePortId).label} ${r.attributes.ip}`),
        });
      } else if (owners.length >= 2) {
        nodes.set(nid, {
          id: nid,
          type: "subnet",
          entityId: nid,
          tier: 4,
          order: [0, cidr],
          title: cidr,
          sub: vlanOfNet(E, cidr),
          role: "subnet",
          ports: new Map(),
          minW: 170,
        });
        const byOwner = new Map();
        for (const r of list) {
          const o = nodeIdOf(E.get(r.sourceId));
          (byOwner.get(o) || byOwner.set(o, []).get(o)).push(r);
        }
        for (const [o, rs] of byOwner) {
          const ips = rs.map((r) => r.attributes.ip.split("/")[0]);
          logicalEdge(vg, nodes, o, nid, {
            id: `att:${o}:${nid}`,
            kind: "subnet-attachment",
            relIds: rs.map((r) => r.id).sort(),
            evidence: "configured",
            style: "solid",
            width: 1.4,
            label:
              ips.length > 2
                ? `.${ips[0].split(".")[3]}〜.${ips[ips.length - 1].split(".")[3]}（${ips.length}）`
                : ips.map((x) => `.${x.split(".")[3]}`).join(" "),
            directed: false,
          });
        }
      }
    }
    if (kinds.has("l3-neighbor"))
      for (const r of ir.relations.values())
        if (r.kind === "l3-neighbor") {
          logicalEdge(vg, nodes, r.sourceId, r.targetId, {
            id: `bgp:${r.id}`,
            kind: "l3-neighbor",
            relIds: [r.id],
            evidence: r.evidence,
            style: "dashed",
            width: 1.6,
            label: r.attributes.type === "external" ? `eBGP AS${r.attributes.peerAs}` : "iBGP",
            accent: true,
          });
        }
    vg.nodes = [...nodes.values()];
    return finishNodes(vg);
  }
  /**
   * 論理構成図: L2（VLAN の所属）と L3（IP・サブネット）と、ルーティングの隣接（BGP）を 1 枚にする。
   *   セグメント = VLAN（サブネットが分かれば VLAN と CIDR を 1 つのノードに）。VLAN の無いサブネットは CIDR のノード。
   *   機器 → セグメント: IP があれば実線で IP を書く。IP が無く VLAN に入るだけなら細い破線（L2 の所属）。
   *   2 台だけの /30・/31 で VLAN が無いものは、機器どうしの線にして CIDR を書く。
   *   opt.vlan を渡すと、その VLAN を通す物理の線だけのトポロジ（projectVlanTopology）にする。
   */
  const LOGICAL_KINDS = ["l2-membership", "subnet-attachment", "l3-neighbor"];
  function projectLogical(ir, opt) {
    if (opt && opt.vlan) {
      const vg = projectVlanTopology(ir, opt.vlan);
      vg.view = "logical";
      return vg;
    }
    const E = ir.entities,
      nodes = new Map();
    const kinds = (opt && opt.logicalKinds) || new Set(LOGICAL_KINDS);
    const vg = { view: "logical", direction: "DOWN", edges: [], hidden: {} };
    const tierOf = (d) =>
      ({ isp: 0, edge: 1, firewall: 2, core: 3, lb: 5, access: 5, server: 7 })[d.attributes.role] ?? 6;
    const nodeIdOf = (d) => (d.attributes.group ? `grp:${d.attributes.group}` : d.id);
    // ISP（外部）は雲の形で描くので、文字が雲に収まる高さにする
    const ensureDev = (d) => {
      const id = nodeIdOf(d);
      if (!nodes.has(id))
        nodes.set(id, devNode(E, id, tierOf(d), d.attributes.role === "isp" ? { fixedH: 96, minW: 220 } : undefined));
      return id;
    };
    const vlanByNet = new Map(
      [...E.values()].filter((e) => e.kind === "vlan" && e.attributes.net).map((v) => [v.attributes.net, v]),
    );
    const segNode = (key, vlan, cidr) => {
      if (!nodes.has(key))
        nodes.set(key, {
          id: key,
          type: "subnet",
          entityId: vlan ? vlan.id : key,
          tier: 4,
          order: [0, vlan ? String(vlan.attributes.tag).padStart(5, "0") : cidr],
          title: vlan ? `${vlan.label} ${[...new Set(Object.values(vlan.attributes.names))].join(" / ")}` : cidr,
          sub: vlan ? vlan.attributes.net || "" : "",
          role: "subnet",
          ports: new Map(),
          minW: 190,
        });
      return key;
    };
    // セグメントごと・機器ごとに、IP と L2 の所属を集める
    const seg = new Map();
    const slot = (key, owner) => {
      const m = seg.get(key) || seg.set(key, new Map()).get(key);
      return m.get(owner) || m.set(owner, { ips: [], ipRels: [], l2Rels: [], via: [] }).get(owner);
    };
    const segInfo = new Map();
    for (const r of ir.relations.values()) {
      if (r.kind === "subnet-attachment") {
        const d = E.get(r.sourceId),
          cidr = E.get(r.targetId).attributes.cidr,
          v = vlanByNet.get(cidr);
        const key = v ? v.id : r.targetId;
        segInfo.set(key, { vlan: v || null, cidr });
        const s = slot(key, nodeIdOf(d));
        s.ips.push(r.attributes.ip);
        s.ipRels.push(r.id);
        s.dev = d;
      } else if (r.kind === "l2-membership") {
        const d = E.get(r.sourceId),
          v = E.get(r.targetId);
        if (!segInfo.has(v.id)) segInfo.set(v.id, { vlan: v, cidr: v.attributes.net || null });
        const s = slot(v.id, nodeIdOf(d));
        s.l2Rels.push(r.id);
        s.via.push(r.attributes.via);
        s.dev = d;
      }
    }
    for (const [key, owners] of seg) {
      const info = segInfo.get(key),
        plen = info.cidr ? Number(info.cidr.split("/")[1]) : 0;
      if (!info.vlan && plen === 32) continue; // loopback（/32）は機器の詳細に出す。セグメントにしない
      const showIp = kinds.has("subnet-attachment"),
        showL2 = kinds.has("l2-membership");
      if (!info.vlan && owners.size === 2 && plen >= 30) {
        // VLAN の無い 2 台だけのサブネットは線にする
        if (!showIp) continue;
        const [[o1, s1], [o2, s2]] = [...owners].sort((a, b) => (a[0] < b[0] ? -1 : 1));
        ensureDev(s1.dev);
        ensureDev(s2.dev);
        logicalEdge(vg, nodes, o1, o2, {
          id: `p2p:${key}`,
          kind: "subnet-attachment",
          relIds: [...s1.ipRels, ...s2.ipRels].sort(),
          evidence: "configured",
          style: "solid",
          width: 1.8,
          label: info.cidr,
          p2p: true,
          directed: false,
        });
        continue;
      }
      for (const [o, s] of owners) {
        const hasIp = showIp && s.ips.length > 0,
          hasL2 = showL2 && s.l2Rels.length > 0;
        if (!hasIp && !hasL2) continue;
        ensureDev(s.dev);
        segNode(key, info.vlan, info.cidr);
        const ips = s.ips.map((x) => x.split("/")[0]);
        const label = hasIp
          ? ips.length > 2
            ? `.${ips[0].split(".")[3]}〜.${ips[ips.length - 1].split(".")[3]}（${ips.length}）`
            : ips.map((x) => (info.vlan ? `.${x.split(".")[3]}` : x)).join(" ")
          : "";
        logicalEdge(vg, nodes, o, key, {
          id: `seg:${o}:${key}`,
          kind: hasIp ? "subnet-attachment" : "l2-membership",
          relIds: [...(hasIp ? s.ipRels : []), ...(hasL2 ? s.l2Rels : [])].sort(),
          evidence: "configured",
          style: hasIp ? "solid" : "dashed",
          width: hasIp ? 1.6 : 1.2,
          label,
          directed: false,
          via: [...new Set(s.via)],
        });
      }
    }
    if (kinds.has("l3-neighbor"))
      for (const r of ir.relations.values())
        if (r.kind === "l3-neighbor") {
          for (const id of [r.sourceId, r.targetId]) ensureDev(E.get(id));
          logicalEdge(vg, nodes, r.sourceId, r.targetId, {
            id: `bgp:${r.id}`,
            kind: "l3-neighbor",
            relIds: [r.id],
            evidence: r.evidence,
            style: "dashed",
            width: 1.6,
            label: r.attributes.type === "external" ? `eBGP AS${r.attributes.peerAs}` : "iBGP",
            accent: true,
            directed: false,
          });
        }
    vg.nodes = [...nodes.values()];
    return finishNodes(vg);
  }
  function vlanOfNet(E, cidr) {
    for (const e of E.values())
      if (e.kind === "vlan" && e.attributes.net === cidr) return `${e.label} · ${Object.values(e.attributes.names)[0]}`;
    return "";
  }

  function projectSecurity(ir, opt) {
    const E = ir.entities,
      dev = (opt && opt.scope) || "site1-fw-01",
      nodes = new Map();
    const vg = {
      view: "security",
      direction: "RIGHT",
      edges: [],
      hidden: {},
      scope: dev,
      banner: "ポリシーは設定の許可。通信できることの保証ではない（経路・NAT・相手の状態を見ていない）",
    };
    for (const e of E.values()) {
      if (e.parentId !== dev) continue;
      if (e.kind === "zone")
        nodes.set(e.id, {
          id: e.id,
          type: "zone",
          entityId: e.id,
          tier: e.label === "untrust" ? 0 : 2,
          order: [0, e.id],
          title: `zone ${e.label}`,
          sub: e.attributes.interfaces.join(" · "),
          role: "zone",
          ports: new Map(),
          minW: 200,
        });
      if (e.kind === "policy")
        nodes.set(e.id, {
          id: e.id,
          type: "policy",
          entityId: e.id,
          tier: 1,
          order: [0, e.id],
          title: `policy ${e.label}`,
          sub: `許可 · application ${e.attributes.match.application} · 送信元と宛先は入力に無い`,
          role: "policy",
          ports: new Map(),
          minW: 240,
        });
      if (e.kind === "nat-rule")
        nodes.set(e.id, {
          id: e.id,
          type: "nat",
          entityId: e.id,
          tier: 1,
          order: [1, e.id],
          title: e.label,
          sub: `${e.attributes.match} → ${e.attributes.to}`,
          role: "nat",
          ports: new Map(),
          minW: 240,
        });
    }
    for (const r of ir.relations.values())
      if (
        (r.kind === "policy-reference" || r.kind === "nat-reference") &&
        nodes.has(r.sourceId) &&
        nodes.has(r.targetId)
      ) {
        logicalEdge(vg, nodes, r.sourceId, r.targetId, {
          id: `sec:${r.id}`,
          kind: r.kind,
          relIds: [r.id],
          evidence: r.evidence,
          style: "dashed",
          width: 1.8,
          directed: true,
          label: r.kind === "nat-reference" ? "from zone" : r.attributes.role,
        });
      }
    vg.nodes = [...nodes.values()];
    return finishNodes(vg);
  }

  function projectService(ir, opt) {
    const E = ir.entities,
      nodes = new Map(),
      expanded = (opt && opt.expanded) || new Set();
    const vg = {
      view: "service",
      direction: "RIGHT",
      edges: [],
      hidden: {},
      banner:
        "Virtual Server → Pool は default pool。iRule と LTM policy は入力に無いので、条件で別の Pool へ行く道は描いていない",
    };
    const node = (e, tier, title, sub, extra) => {
      if (!nodes.has(e.id))
        nodes.set(
          e.id,
          Object.assign(
            {
              id: e.id,
              type: e.kind,
              entityId: e.id,
              tier,
              order: [0, e.id],
              title,
              sub,
              role: e.kind,
              ports: new Map(),
              minW: 220,
            },
            extra || {},
          ),
        );
    };
    for (const r of ir.relations.values()) {
      if (r.kind === "service-ingress") {
        const s = E.get(r.sourceId),
          v = E.get(r.targetId);
        node(
          s,
          0,
          s.kind === "client" ? s.label : `${s.id.slice(4)} 群（呼び出し元・推定）`,
          s.kind === "client" ? "FW の static NAT で入る" : "呼び出し元は設定から分からない",
          { minW: 190 },
        );
        node(v, 1, v.label, `VIP ${v.attributes.dest} · ${v.attributes.hostedOn}`);
        logicalEdge(vg, nodes, s.id, v.id, {
          id: `svc:${r.id}`,
          kind: r.kind,
          relIds: [r.id],
          evidence: r.evidence,
          style: "solid",
          width: 2,
          directed: true,
          label: r.attributes.nat ? `NAT ${r.attributes.nat}` : "推定 ?",
        });
      }
    }
    for (const r of ir.relations.values())
      if (r.kind === "vip-to-pool") {
        const p = E.get(r.targetId),
          v = E.get(r.sourceId);
        node(
          v,
          1,
          v.label,
          `VIP ${v.attributes.dest} · ${v.attributes.pub ? v.attributes.hostedOn : "呼び出し元は設定に無い"}`,
        );
        node(p, 2, p.label, `${p.attributes.mode} · monitor ${p.attributes.monitor} · ${p.attributes.memberCount} 台`);
        logicalEdge(vg, nodes, r.sourceId, r.targetId, {
          id: `svc:${r.id}`,
          kind: r.kind,
          relIds: [r.id],
          evidence: r.evidence,
          style: "solid",
          width: 2,
          directed: true,
          label: "default pool",
        });
      }
    const byPool = new Map();
    for (const r of ir.relations.values())
      if (r.kind === "pool-to-member") (byPool.get(r.sourceId) || byPool.set(r.sourceId, []).get(r.sourceId)).push(r);
    for (const [pid, rs] of byPool) {
      if (!nodes.has(pid)) continue;
      if (expanded.has(pid)) {
        for (const r of rs) {
          const m = E.get(r.targetId);
          node(m, 3, m.attributes.host || m.label, `${m.label} · 状態は入力に無い`, { minW: 180 });
          logicalEdge(vg, nodes, pid, m.id, {
            id: `svc:${r.id}`,
            kind: r.kind,
            relIds: [r.id],
            evidence: r.evidence,
            style: "solid",
            width: 1.4,
            directed: true,
            label: "",
          });
        }
      } else {
        const ms = rs.map((r) => E.get(r.targetId));
        const gid = `pmg:${pid}`;
        const hn = (m) => m.attributes.host || m.label;
        nodes.set(gid, {
          id: gid,
          type: "member-group",
          entityId: pid,
          tier: 3,
          order: [0, gid],
          title: `${hn(ms[0])}〜${hn(ms[ms.length - 1])
            .split("-")
            .pop()}`,
          sub: `メンバー ${ms.length} 台 · :${ms[0].attributes.port}`,
          role: "pool-member",
          ports: new Map(),
          minW: 220,
          members: ms.map((m) => m.id),
        });
        logicalEdge(vg, nodes, pid, gid, {
          id: `svc:pmg:${pid}`,
          kind: "pool-to-member",
          relIds: rs.map((r) => r.id).sort(),
          evidence: "configured",
          style: "solid",
          width: 2,
          directed: true,
          label: `×${ms.length}`,
        });
      }
    }
    vg.nodes = [...nodes.values()];
    return finishNodes(vg);
  }

  /** HA の図は組ごとに 2 台を左右に並べ、HA の線を専用の段に引く（ELK は使わない） */
  function projectHA(ir) {
    const E = ir.entities;
    const groups = [...E.values()]
      .filter((e) => e.kind === "ha-group")
      .sort((a, b) => TIER[a.id.slice(3)] - TIER[b.id.slice(3)]);
    const vg = { view: "ha", direction: "DOWN", nodes: [], edges: [], hidden: {}, manual: true };
    let y = 0;
    for (const g of groups) {
      const [a, b] = g.attributes.members;
      const links = [...ir.relations.values()].filter(
        (r) =>
          (r.kind === "ha-heartbeat" || r.kind === "ha-keepalive") && pairKey(r.sourceId, r.targetId) === pairKey(a, b),
      );
      const lanes = links.length;
      const nh = Math.max(96, 40 + lanes * 34);
      const gw = 1080,
        gh = nh + 64;
      vg.nodes.push({
        id: g.id,
        type: "ha-group",
        entityId: g.id,
        tier: 0,
        order: [0, g.id],
        title: g.label,
        sub: g.attributes.note,
        role: "ha",
        x: 0,
        y,
        w: gw,
        h: gh,
        ports: [],
        badges: [`方式: ${g.attributes.mode}`, `状態: ${g.attributes.state}`],
      });
      const mk = (id, x) => {
        const d = E.get(id);
        return {
          id: `${g.id}/${id}`,
          entityId: id,
          parent: g.id,
          type: "device",
          tier: 1,
          order: [0, id],
          title: d.label,
          sub: modelOs(d),
          role: d.attributes.role,
          vendor: d.vendor,
          x,
          y: 52,
          w: 230,
          h: nh,
          ports: [],
        };
      };
      const na = mk(a, 24),
        nb = mk(b, gw - 24 - 230);
      links.forEach((r, i) => {
        const py = 30 + i * 34;
        const lbl =
          r.kind === "ha-keepalive"
            ? `keepalive ${r.attributes.via}（物理の線は入力に無い）`
            : `${r.attributes.role} · ${E.get(r.sourcePortId).label} ↔ ${E.get(r.targetPortId).label} · ${r.attributes.how}`;
        const sId = `${na.id}::${r.id}`,
          tId = `${nb.id}::${r.id}`;
        na.ports.push({
          id: sId,
          side: "EAST",
          label: r.kind === "ha-keepalive" ? "mgmt" : E.get(r.sourcePortId).label,
          x: na.w,
          y: py - 4,
          edges: [r.id],
        });
        nb.ports.push({
          id: tId,
          side: "WEST",
          label: r.kind === "ha-keepalive" ? "mgmt" : E.get(r.targetPortId).label,
          x: -8,
          y: py - 4,
          edges: [r.id],
        });
        vg.edges.push({
          id: `ha:${r.id}`,
          kind: r.kind,
          source: na.id,
          target: nb.id,
          sp: sId,
          tp: tId,
          relIds: [r.id],
          evidence: r.evidence,
          style: r.kind === "ha-keepalive" ? "dashed" : "double",
          width: 2,
          label: lbl,
          peer: true,
          ha: true,
        });
      });
      vg.nodes.push(na, nb);
      y += gh + 28;
    }
    return vg;
  }

  /**
   * ビューごとの投影（純関数）。物理と論理のほか、l2・l3・security・service・ha も残してある（画面のタブは物理と論理だけ）。
   * @param {IR} ir
   * @param {string} view
   * @param {ProjectOptions} [opt]
   * @returns {ViewGraph}
   */
  function project(ir, view, opt) {
    // 近所を見るときは帯を作らない（選んだ機器の相手を 1 台ずつ出す）
    const o = opt || {};
    const vg = projectView(ir, view, o.focus ? { ...o, mesh: false } : o);
    return o.focus && !vg.manual ? focusOn(vg, o.focus) : vg;
  }
  function projectView(ir, view, opt) {
    switch (view) {
      case "physical":
        return projectPhysical(ir, opt);
      case "logical":
        return projectLogical(ir, opt);
      case "l2":
        return opt && opt.vlan ? projectVlanTopology(ir, opt.vlan) : projectL2(ir);
      case "l3":
        return projectL3(ir, opt);
      case "security":
        return projectSecurity(ir, opt);
      case "service":
        return projectService(ir, opt);
      case "ha":
        return projectHA(ir);
      default:
        throw new Error(`知らないビュー ${view}`);
    }
  }

  /* ------------------------------------------------------------------ 4. 配置（ELK） */

  const PORT = 8;
  const SPACING = {
    physical: [96, 96],
    logical: [72, 96],
    l2: [64, 84],
    l3: [136, 84],
    security: [64, 200],
    service: [48, 230],
  };
  /**
   * anchor（前の配置）を渡すと、前の座標を初期値にして ELK の INTERACTIVE（交差の削減とノードの置き方）で配置する（8.6 Stable Layout）。
   * 前に無いノードは、つながる相手の位置の平均から始める。計測では、db 群を開いたときの
   * 変わっていないノードの移動が平均 308 px（BRANDES_KOEPF）から 5 px に減った（poc/explorer-rf/check_core.mjs）。
   */
  /**
   * 段（ELK の partition）を、役割の段（tier）のままでなく「上流の相手のすぐ下」に詰める。
   * 上流 = 段が上の相手。rank = 上流の rank の最大 + 1（上流が無ければ 0）。
   * 上流の相手と段が 2 つ以上離れたノード（例: spine の直下にある LB と、spine と pod の間のメッシュの帯）が
   * 同じ段に並び、空いた段を縦に貫く長い線が減る。
   */
  function layerRanks(vg) {
    const up = new Map(vg.nodes.map((n) => [n.id, []]));
    const byId = new Map(vg.nodes.map((n) => [n.id, n]));
    for (const e of vg.edges) {
      if (e.peer) continue;
      const a = byId.get(e.source),
        b = byId.get(e.target);
      if (!a || !b || a.tier === b.tier) continue;
      const [hi, lo] = a.tier < b.tier ? [a, b] : [b, a];
      up.get(lo.id).push(hi.id);
    }
    const rank = new Map(),
      down = new Map(vg.nodes.map((n) => [n.id, []]));
    for (const [lo, his] of up) for (const hi of his) down.get(hi).push(lo);
    const order = [...vg.nodes].sort((a, b) => a.tier - b.tier);
    for (const n of order)
      rank.set(n.id, up.get(n.id).length ? Math.max(...up.get(n.id).map((u) => rank.get(u))) + 1 : 0);
    // 上流の無いノード（例: LB の下にしか相手の無い HA の VLAN）は、一番上ではなく下流の相手のすぐ上に置く
    for (const n of [...order].reverse())
      if (!up.get(n.id).length && down.get(n.id).length)
        rank.set(n.id, Math.max(0, Math.min(...down.get(n.id).map((d) => rank.get(d))) - 1));
    // pod・rack が多いときに段を分けて折り返す案は、測って入れなかった（docs/design.md 8.7）
    return rank;
  }
  function toElk(vg, anchor, extra, o) {
    const [nn, bl] = SPACING[vg.view] || [56, 84];
    const children = vg.nodes;
    const ranks = o && o.compact === false ? null : layerRanks(vg);
    const pos = anchor ? new Map(anchor.nodes.map((n) => [n.id, n])) : null;
    let start = null;
    if (pos) {
      const nb = new Map();
      for (const e of vg.edges) {
        (nb.get(e.source) || nb.set(e.source, []).get(e.source)).push(e.target);
        (nb.get(e.target) || nb.set(e.target, []).get(e.target)).push(e.source);
      }
      start = (n) => {
        const p = pos.get(n.id);
        if (p) return { x: p.x, y: p.y };
        const xs = (nb.get(n.id) || []).map((m) => pos.get(m)).filter(Boolean);
        return xs.length
          ? { x: xs.reduce((s, q) => s + q.x, 0) / xs.length, y: xs.reduce((s, q) => s + q.y, 0) / xs.length }
          : { x: 0, y: 0 };
      };
    }
    const root = {
      id: "root",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": vg.direction,
        "elk.edgeRouting": "ORTHOGONAL",
        "elk.spacing.nodeNode": String(nn),
        "elk.layered.spacing.nodeNodeBetweenLayers": String(bl),
        "elk.spacing.edgeEdge": "14",
        "elk.spacing.edgeNode": "22",
        "elk.layered.spacing.edgeNodeBetweenLayers": "22",
        "elk.layered.spacing.edgeEdgeBetweenLayers": "12",
        "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
        "elk.layered.crossingMinimization.forceNodeModelOrder": String(vg.forceOrder === true && !pos),
        ...(pos
          ? {
              "elk.layered.crossingMinimization.strategy": "INTERACTIVE",
              "elk.layered.nodePlacement.strategy": "INTERACTIVE",
            }
          : {}),
        "elk.partitioning.activate": "true",
        "elk.padding": "[top=24,left=24,bottom=24,right=24]",
        ...(extra || {}),
      },
      children: children.map((n) => ({
        id: n.id,
        width: n.w,
        height: n.h,
        ...(start ? start(n) : {}),
        layoutOptions: {
          "elk.portConstraints": "FIXED_SIDE",
          "elk.partitioning.partition": String(ranks ? ranks.get(n.id) : Math.round(n.tier * 2)),
          "elk.spacing.portPort": String(Math.round(n.pitch || 56)),
        },
        ports: n.ports.map((p) => ({
          id: p.id,
          width: PORT,
          height: PORT,
          layoutOptions: { "elk.port.side": p.side },
        })),
      })),
      edges: vg.edges.filter((e) => !e.peer).map((e) => ({ id: e.id, sources: [e.sp], targets: [e.tp] })),
    };
    return root;
  }

  /**
   * 線を描く順。太い線から描く（後に描く線が上に来る）ので、幹線で重なっても細い線が太い線に隠れない。
   * 同じ太さの中は元の順を保つ（Array.prototype.sort は安定）。配置の結果（lay.edges）の順は変えない
   * @template {{ width?: number }} T
   * @param {T[]} edges
   * @returns {T[]}
   */
  function drawOrder(edges) {
    return [...edges].sort((a, b) => (b.width || 0) - (a.width || 0));
  }

  /**
   * 前の配置（anchor）に合わせて ELK の結果を平行移動する。共通のノードの移動量の中央値だけずらす（8.6）。
   * 位置は toElk の INTERACTIVE で前の座標から始めるので、ここでは ELK の余白などによる全体のずれを打ち消すだけ。
   */
  function alignTo(res, anchor) {
    if (!res || !anchor) return res;
    const prev = new Map(anchor.nodes.filter((n) => !n.pinned).map((n) => [n.id, n]));
    const dx = [],
      dy = [];
    for (const c of res.children) {
      const p = prev.get(c.id);
      if (p) {
        dx.push(p.x - c.x);
        dy.push(p.y - c.y);
      }
    }
    if (!dx.length) return res;
    const med = (a) => {
      const s = [...a].sort((x, y) => x - y);
      return s[Math.floor(s.length / 2)];
    };
    const ox = med(dx),
      oy = med(dy);
    const mv = (pt) => ({ ...pt, x: pt.x + ox, y: pt.y + oy });
    return {
      ...res,
      children: res.children.map((c) => ({ ...c, x: c.x + ox, y: c.y + oy })),
      edges: res.edges.map((e) => ({
        ...e,
        sections: e.sections.map((s) => ({
          ...s,
          startPoint: mv(s.startPoint),
          endPoint: mv(s.endPoint),
          bendPoints: (s.bendPoints || []).map(mv),
        })),
      })),
    };
  }

  /**
   * ELK の結果（または手で置いた HA の図）を、描く形（座標・ポート・線の点）にする
   * @param {ViewGraph} vg
   * @param {any} res ELK の結果（vg.manual なら null）
   * @param {Record<string, { x: number, y: number }>} [pins] 固定した位置
   */
  function finish(vg, res, pins) {
    const { nodes, portAt } = placeNodes(vg, res, pins);
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const abs = (pid) => {
      const p = portAt.get(pid),
        n = nodeById.get(p.node);
      return { x: n.x + p.ax, y: n.y + p.ay };
    };
    const trunk = trunkRouter(vg, nodes, abs);
    const edges = vg.edges.map((e) => {
      const moved = nodeById.get(e.source).pinned || nodeById.get(e.target).pinned;
      const points = edgePoints(vg, res, e, moved, abs, trunk);
      return { ...e, points: points.map((p) => ({ x: round(p.x), y: round(p.y) })), simple: moved };
    });
    placeLabels(nodes, edges);
    return {
      view: vg.view,
      direction: vg.direction,
      banner: vg.banner,
      scope: vg.scope,
      hidden: vg.hidden,
      nodes,
      edges,
    };
  }
  /** ノードの座標（ELK か手で置いた座標に、固定を上書き）と、ポートの外側の辺の中央（線の端） */
  function placeNodes(vg, res, pins) {
    const pos = new Map(),
      portAt = new Map();
    if (vg.manual) {
      for (const n of vg.nodes) {
        const parent = n.parent ? vg.nodes.find((g) => g.id === n.parent) : null;
        const ax = n.x + (parent ? parent.x : 0),
          ay = n.y + (parent ? parent.y : 0);
        pos.set(n.id, { x: ax, y: ay, w: n.w, h: n.h, rx: n.x, ry: n.y });
      }
    } else {
      for (const c of res.children) pos.set(c.id, { x: c.x, y: c.y, w: c.width, h: c.height });
    }
    const pinned = new Set();
    for (const [id, p] of Object.entries(pins || {}))
      if (pos.has(id)) {
        const q = pos.get(id);
        q.x = p.x;
        q.y = p.y;
        pinned.add(id);
      }
    const nodes = vg.nodes.map((n) => {
      const q = pos.get(n.id);
      const elkNode = vg.manual ? null : res.children.find((c) => c.id === n.id);
      const ports = n.ports.map((p) => {
        const ep = elkNode ? elkNode.ports.find((x) => x.id === p.id) : p;
        // 線の端はポートの外側の辺の中央（ELK と同じ決まり）
        const cx = ep.x + PORT / 2,
          cy = ep.y + PORT / 2;
        const out = { N: [cx, ep.y], S: [cx, ep.y + PORT], E: [ep.x + PORT, cy], W: [ep.x, cy] }[p.side[0]];
        const r = { ...p, x: ep.x, y: ep.y, ax: out[0], ay: out[1] };
        portAt.set(p.id, { node: n.id, ...r });
        return r;
      });
      return { ...n, x: q.x, y: q.y, w: q.w, h: q.h, rx: q.rx, ry: q.ry, ports, pinned: pinned.has(n.id) };
    });
    return { nodes, portAt };
  }
  /**
   * 幹線の経路を返す関数を作る。隣り合う段の間の線だけが対象で、それ以外は null を返す。
   * 段（縦に重なるノードの並び）を作る。隣り合う段をつなぐ線は、段と段の間のまん中の高さで横に走らせ、同じ段の間の線を重ねる（幹線）。
   * 台数が増えても線が段の間に収まる。どこへつながるかはノードを選んで確かめる。2 段以上またぐ線はノードを避ける ELK の経路のまま。
   */
  function trunkRouter(vg, nodes, abs) {
    const rowOf = new Map(),
      rows = [];
    if (!vg.manual && vg.direction === "DOWN") {
      for (const n of [...nodes].filter((x) => !x.parent && x.type !== "ha-group").sort((p, q) => p.y - q.y)) {
        const r = rows[rows.length - 1];
        if (r && n.y < r.bottom) {
          r.bottom = Math.max(r.bottom, n.y + n.h);
          r.top = Math.min(r.top, n.y);
        } else rows.push({ top: n.y, bottom: n.y + n.h });
        rowOf.set(n.id, rows.length - 1);
      }
    }
    return (e) => {
      const rs = rowOf.get(e.source),
        rt = rowOf.get(e.target);
      if (rs == null || rt == null || Math.abs(rs - rt) !== 1) return null;
      const [up, dn] = rs < rt ? [abs(e.sp), abs(e.tp)] : [abs(e.tp), abs(e.sp)];
      if (up.y >= dn.y) return null;
      const y = (rows[Math.min(rs, rt)].bottom + rows[Math.max(rs, rt)].top) / 2;
      const pts = Math.abs(up.x - dn.x) < 0.5 ? [up, dn] : [up, { x: up.x, y }, { x: dn.x, y }, dn];
      return rs < rt ? pts : pts.reverse();
    };
  }
  /** 1 本の線の点の列: 幹線 → ELK の経路 → （固定で動いた・同じ段・手で置いた図なら）直交の折れ線 */
  function edgePoints(vg, res, e, moved, abs, trunk) {
    const t = !e.peer && !moved ? trunk(e) : null;
    if (t) return t;
    if (!e.peer && !vg.manual && !moved) {
      const s = res.edges.find((x) => x.id === e.id).sections[0];
      return [s.startPoint, ...(s.bendPoints || []), s.endPoint].map((p) => ({ x: p.x, y: p.y }));
    }
    const a = abs(e.sp),
      b = abs(e.tp);
    if (Math.abs(a.y - b.y) < 0.5 || Math.abs(a.x - b.x) < 0.5) return [a, b];
    const mx = (a.x + b.x) / 2,
      my = (a.y + b.y) / 2;
    return (vg.direction === "RIGHT" && !e.peer) || e.peer
      ? [a, { x: mx, y: a.y }, { x: mx, y: b.y }, b]
      : [a, { x: a.x, y: my }, { x: b.x, y: my }, b];
  }
  const round = (v) => Math.round(v * 10) / 10;

  /** ラベルは最も長い線分の上で、ノードとほかのラベルに重ならない位置を選ぶ（候補を順に試す） */
  function placeLabels(nodes, edges) {
    const boxes = nodes.map((n) => ({ x: n.x - 2, y: n.y - 12, w: n.w + 4, h: n.h + 24 }));
    const placed = [];
    const sorted = [...edges].sort((a, b) => (a.id < b.id ? -1 : 1));
    for (const e of sorted) {
      if (!e.label) {
        e.labelAt = null;
        continue;
      }
      const w = Math.min(300, textWidth(e.label) + 14),
        h = 18;
      const segs = [];
      for (let i = 0; i + 1 < e.points.length; i++) {
        const a = e.points[i],
          b = e.points[i + 1];
        segs.push({ a, b, len: Math.hypot(b.x - a.x, b.y - a.y) });
      }
      segs.sort((s, t) => t.len - s.len);
      let best = null;
      outer: for (const s of segs)
        for (const f of [0.5, 0.32, 0.68, 0.2, 0.8]) {
          const cx = s.a.x + (s.b.x - s.a.x) * f,
            cy = s.a.y + (s.b.y - s.a.y) * f;
          const r = { x: cx - w / 2, y: cy - h / 2, w, h };
          if (![...boxes, ...placed].some((b) => hit(r, b))) {
            best = { x: cx, y: cy, w, h };
            break outer;
          }
          if (!best) best = { x: cx, y: cy, w, h, clash: true };
        }
      e.labelAt = best;
      if (best) placed.push({ x: best.x - w / 2, y: best.y - h / 2, w, h });
    }
  }
  function textWidth(s) {
    let w = 0;
    for (const ch of s) w += /[　-鿿＀-￯]/.test(ch) ? 11.5 : 6.4;
    return w;
  }
  const hit = (r, b) => r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y;

  /* ------------------------------------------------------------------ 5. 品質と不変条件（8.7） */

  function segIntersect(p1, p2, p3, p4) {
    const d = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const d1 = d(p3, p4, p1),
      d2 = d(p3, p4, p2),
      d3 = d(p1, p2, p3),
      d4 = d(p1, p2, p4);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  }
  function segHitsRect(a, b, r) {
    // 直交の線分だけを扱う（ELK の直交配線と後処理の出力）
    const x0 = Math.min(a.x, b.x),
      x1 = Math.max(a.x, b.x),
      y0 = Math.min(a.y, b.y),
      y1 = Math.max(a.y, b.y);
    return x0 < r.x + r.w && x1 > r.x && y0 < r.y + r.h && y1 > r.y;
  }

  function crossingsOf(lay) {
    const segs = lay.edges.flatMap((e) => e.points.slice(1).map((p, i) => ({ e: e.id, a: e.points[i], b: p })));
    let crossings = 0;
    for (let i = 0; i < segs.length; i++)
      for (let j = i + 1; j < segs.length; j++)
        if (segs[i].e !== segs[j].e && segIntersect(segs[i].a, segs[i].b, segs[j].a, segs[j].b)) crossings++;
    return { crossings, segs };
  }
  /**
   * 安定配置（前の座標から INTERACTIVE）と作り直し（前の座標なし）のどちらを使うか。
   * 前の図に合わせると、構造が大きく変わったときに交差が桁で増える（pod を全部開いて 3 → 1085 を測った）。
   * 交差が作り直しより STABLE_SLACK 本と STABLE_RATIO 倍の両方を超えて多ければ作り直しを使う（Q8 の答え。測って決めた）。
   */
  const STABLE_SLACK = 6,
    STABLE_RATIO = 1.25;
  function chooseLayout(vg, stableRes, freshRes, pins) {
    if (!stableRes) return { res: freshRes, mode: "fresh", note: null };
    const a = crossingsOf(finish(vg, stableRes, pins)).crossings,
      b = crossingsOf(finish(vg, freshRes, pins)).crossings;
    const worse = a > b + STABLE_SLACK && a > b * STABLE_RATIO;
    return worse
      ? { res: freshRes, mode: "fresh", note: `前の図に合わせると交差が ${a}、作り直すと ${b} なので作り直した` }
      : { res: stableRes, mode: "stable", note: null, crossings: [a, b] };
  }
  /** 配置の品質: 指標（交差・線×ノード・ラベルの重なり・ノードの重なり・折れ・長さ）とハード制約（C0〜C6） */
  function quality(lay, vg, ir, pins) {
    return { ...layoutMetrics(lay), checks: hardChecks(lay, vg, ir, pins) };
  }
  function layoutMetrics(lay) {
    const { crossings, segs } = crossingsOf(lay);
    const edgeById = new Map(lay.edges.map((e) => [e.id, e]));
    let nodeEdge = 0;
    const nodeEdgeList = [];
    for (const s of segs) {
      const e = edgeById.get(s.e);
      for (const n of lay.nodes) {
        if (n.type === "ha-group") continue;
        if (n.id === e.source || n.id === e.target) continue;
        if (segHitsRect(s.a, s.b, { x: n.x + 1, y: n.y + 1, w: n.w - 2, h: n.h - 2 })) {
          nodeEdge++;
          nodeEdgeList.push(`${s.e} × ${n.id}`);
        }
      }
    }
    const labels = lay.edges
      .filter((e) => e.labelAt)
      .map((e) => ({
        id: e.id,
        x: e.labelAt.x - e.labelAt.w / 2,
        y: e.labelAt.y - e.labelAt.h / 2,
        w: e.labelAt.w,
        h: e.labelAt.h,
      }));
    let labelOverlap = 0;
    const labelList = [];
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++)
        if (hit(labels[i], labels[j])) {
          labelOverlap++;
          labelList.push(`${labels[i].id} × ${labels[j].id}`);
        }
      for (const n of lay.nodes)
        if (n.type !== "ha-group" && hit(labels[i], n)) {
          labelOverlap++;
          labelList.push(`${labels[i].id} × ${n.id}`);
        }
    }
    let nodeOverlap = 0;
    const flat = lay.nodes.filter((n) => n.type !== "ha-group");
    for (let i = 0; i < flat.length; i++)
      for (let j = i + 1; j < flat.length; j++) if (hit(flat[i], flat[j])) nodeOverlap++;
    const bends = lay.edges.reduce((s, e) => s + Math.max(0, e.points.length - 2), 0);
    const length = Math.round(
      lay.edges.reduce(
        (s, e) =>
          s + e.points.slice(1).reduce((t, p, i) => t + Math.hypot(p.x - e.points[i].x, p.y - e.points[i].y), 0),
        0,
      ),
    );
    return { crossings, nodeEdge, nodeEdgeList, labelOverlap, labelList, nodeOverlap, bends, length };
  }
  /** ハード制約。1 つでも落ちたら図を信じない（check_core.mjs は終了コード 1 を返す） */
  function hardChecks(lay, vg, ir, pins) {
    const checks = [];
    const nodeById = new Map(lay.nodes.map((n) => [n.id, n]));
    const portById = new Map(lay.nodes.flatMap((n) => n.ports.map((p) => [p.id, { n, p }])));
    // C1 線の端はそのポートの位置と一致する
    const c1 = lay.edges.filter((e) => {
      const s = portById.get(e.sp),
        t = portById.get(e.tp);
      if (!s || !t) return true;
      const a = e.points[0],
        b = e.points[e.points.length - 1];
      return (
        Math.hypot(a.x - (s.n.x + s.p.ax), a.y - (s.n.y + s.p.ay)) > 1 ||
        Math.hypot(b.x - (t.n.x + t.p.ax), b.y - (t.n.y + t.p.ay)) > 1
      );
    });
    checks.push({ id: "C1", name: "線の端がポートの位置と一致する", ok: c1.length === 0, bad: c1.map((e) => e.id) });
    // C2 線が表す関係は IR にあり、ビューの種類に合う
    const allowed = {
      physical: ["physical-link"],
      logical: vg && vg.vlan ? ["physical-link"] : LOGICAL_KINDS,
      l2: vg && vg.vlan ? ["physical-link"] : ["l2-membership"],
      l3: ["subnet-attachment", "l3-neighbor"],
      security: ["policy-reference", "nat-reference"],
      service: ["service-ingress", "vip-to-pool", "pool-to-member"],
      ha: ["ha-heartbeat", "ha-keepalive"],
    }[lay.view];
    // C2 の続き: IR に推定の関係が 1 つも無い（入口で落としている）
    const anyUncertain = [...ir.relations.values()]
      .filter((r) => r.kind !== "contains" && !CERTAIN.has(r.evidence))
      .map((r) => r.id);
    const c2 = lay.edges.filter((e) =>
      e.relIds.some((id) => !ir.relations.has(id) || !allowed.includes(ir.relations.get(id).kind)),
    );
    checks.push({
      id: "C2",
      name: "線は IR にある関係だけを表し、別の種類に変えていない",
      ok: c2.length === 0,
      bad: c2.map((e) => e.id),
    });
    checks.push({ id: "C0", name: "入力の関係に推定・手入力が無い", ok: anyUncertain.length === 0, bad: anyUncertain });
    if (lay.view === "physical") checks.push(checkCount(lay, vg, ir), checkPortEnds(lay, ir, portById));
    // C5 線は設定か show の出力で確かめた関係だけ（推定・手入力の関係を描かない）
    const c5 = lay.edges.filter((e) =>
      e.relIds.some((id) => !ir.relations.has(id) || !CERTAIN.has(ir.relations.get(id).evidence)),
    );
    checks.push({
      id: "C5",
      name: "線は設定・show の出力で確かめた関係だけ",
      ok: c5.length === 0,
      bad: c5.map((e) => e.id),
    });
    // C6 固定したノードは動かない
    const c6 = Object.entries(pins || {})
      .filter(
        ([id, p]) =>
          nodeById.has(id) && (Math.abs(nodeById.get(id).x - p.x) > 0.5 || Math.abs(nodeById.get(id).y - p.y) > 0.5),
      )
      .map(([id]) => id);
    checks.push({ id: "C6", name: "固定したノードは再配置でも動かない", ok: c6.length === 0, bad: c6 });
    return checks;
  }
  /** C3 物理: 表示する物理の関係は、ちょうど 1 本の線（束を含む）に入る */
  function checkCount(lay, vg, ir) {
    const count = new Map();
    for (const e of lay.edges)
      if (e.meshHalf !== "down") for (const id of e.relIds) count.set(id, (count.get(id) || 0) + 1);
    // メッシュの帯を通る関係は、上り（A→帯）と下り（帯→B）の両方にちょうど 1 回ずつ入る
    const down = new Map();
    for (const e of lay.edges)
      if (e.meshHalf === "down") for (const id of e.relIds) down.set(id, (down.get(id) || 0) + 1);
    const upIds = new Set(lay.edges.filter((e) => e.meshHalf === "up").flatMap((e) => e.relIds));
    const meshBad = [...upIds]
      .filter((id) => down.get(id) !== 1)
      .concat([...down.keys()].filter((id) => !upIds.has(id)));
    const internal = vg.nodes.reduce((s, n) => s + (n.internal || 0), 0);
    const isDev = (id) => ir.entities.get(id).attributes.role !== "isp";
    const visible = vg.focus
      ? count.size
      : [...ir.relations.values()].filter((r) => r.kind === "physical-link" && isDev(r.sourceId) && isDev(r.targetId))
          .length -
        (vg.hidden.evidence || 0) -
        internal;
    const dup = [...count].filter(([, c]) => c !== 1).map(([id]) => id);
    return {
      id: "C3",
      name: "物理の線は 1 本ずつ数が合う（束ねても本数を失わない）",
      ok: dup.length === 0 && meshBad.length === 0 && count.size === visible,
      bad: dup.concat(meshBad),
      detail: `線に入った ${count.size} 本 / 表示の対象 ${visible} 本（組の内側 ${internal} 本・根拠で隠した ${vg.hidden.evidence || 0} 本は除く）`,
    };
  }
  /** C4 端のポート: 関係の端のインターフェースが、線の端のポート（LAG・範囲・個別）に含まれる */
  function checkPortEnds(lay, ir, portById) {
    const E = ir.entities;
    const c4 = [];
    for (const e of lay.edges)
      for (const id of e.relIds) {
        const r = ir.relations.get(id);
        for (const [dev, ifId] of [
          [r.sourceId, r.sourcePortId],
          [r.targetId, r.targetPortId],
        ]) {
          const p = [portById.get(e.sp), portById.get(e.tp)].find(
            (x) => x && (x.n.id === dev || (x.n.members || []).includes(dev)),
          );
          if (!p) {
            c4.push(`${id}: ${dev} の端が無い`);
            continue;
          }
          const name = ifId ? E.get(ifId).label : "?";
          const keyOk = (key, label) =>
            key.startsWith("to:") ||
            (key === "?" && !ifId) ||
            key === `if:${name}` ||
            (key.startsWith("lag:") && E.get(ifId) && E.get(ifId).attributes.lag === key.slice(4)) ||
            (key.startsWith("rng:") && label.split(", ").some((rg) => inRange(rg, name)));
          const ok = p.p.covers ? p.p.covers.some((c) => keyOk(c.key, c.label)) : keyOk(p.p.key, p.p.label);
          if (!ok) c4.push(`${id}: ${dev} ${name} が ${p.p.label}`);
        }
      }
    return { id: "C4", name: "物理の線はポート単位で端が一致する", ok: c4.length === 0, bad: c4 };
  }
  function inRange(rg, name) {
    const m = /^(.*?)(\d+)-(\d+)$/.exec(rg);
    if (!m) return rg === name;
    const [p, k] = portNum(name);
    return p === m[1] && k >= Number(m[2]) && k <= Number(m[3]);
  }

  /** 2 つの配置で、変わっていないノードがどれだけ動いたか */
  function movement(before, after, status) {
    const a = new Map(before.nodes.map((n) => [n.id, n]));
    let sum = 0,
      n = 0,
      max = 0;
    for (const m of after.nodes) {
      const p = a.get(m.id);
      if (!p || (status && status.get(m.entityId))) continue;
      const d = Math.hypot(p.x - m.x, p.y - m.y);
      sum += d;
      n++;
      max = Math.max(max, d);
    }
    return { mean: n ? Math.round(sum / n) : 0, max: Math.round(max), count: n };
  }

  /* ------------------------------------------------------------------ 6. 検索と接続の候補 */

  /** 機器が入っている入れ子のまとまり（外から順に）。検索で開くときに使う */
  function chainOf(ir, id) {
    const E = ir.entities,
      out = [];
    const d = E.get(id);
    if (!d) return out;
    for (let c = d.attributes.container; c && E.has(c); c = E.get(c).parentId) out.unshift(c);
    return out;
  }
  /**
   * 線の端のインターフェースについて、設定に書いてあることだけを並べる（IP・VLAN・VRF）。
   * LAG のメンバーで VLAN の設定がポートに無ければ LAG の設定を使う（BIG-IP は trunk に VLAN を載せる）。
   */
  function portFacts(ir, ifId) {
    const E = ir.entities,
      i = ifId && E.get(ifId);
    if (!i) return { ip: null, vlan: null, vrf: null, lag: null };
    const a = i.attributes,
      dev = E.get(i.parentId),
      lag = a.lag ? E.get(`lag:${i.parentId}:${a.lag}`) : null;
    const cfg = a.mode ? a : lag && lag.attributes.mode ? lag.attributes : null;
    const vname = (v) => {
      const ve = E.get(`vlan:${v}`);
      const nm = ve && dev ? ve.attributes.names[dev.vendor] : null;
      return `VLAN${v}${nm ? ` ${nm}` : ""}`;
    };
    let vlan = null;
    if (cfg) {
      if (cfg.mode === "access") vlan = `access ${(cfg.vlans || []).map(vname).join("・")}`;
      else if (cfg.mode === "trunk")
        vlan = cfg.vlans ? `trunk ${cfg.vlans.map(vname).join("・")}` : "trunk（allowed vlan の指定なし）";
      else if (cfg.mode === "tagged" || cfg.mode === "untagged")
        vlan = `${cfg.mode} ${(cfg.vlans || []).map(vname).join("・")}`;
      else if (cfg.mode === "routed") vlan = null;
    }
    return { ip: a.ip || null, vlan, vrf: (cfg && cfg.vrf) || a.vrf || null, lag: a.lag || null };
  }
  function searchIndex(ir) {
    const out = [];
    for (const e of ir.entities.values()) {
      const words = [e.label, e.id];
      if (e.attributes.ip) words.push(e.attributes.ip);
      if (e.attributes.dest) words.push(e.attributes.dest);
      if (e.attributes.names) words.push(...Object.values(e.attributes.names));
      if (e.attributes.cidr) words.push(e.attributes.cidr);
      const view = {
        device: "physical",
        interface: "physical",
        lag: "physical",
        "server-group": "physical",
        vlan: "logical",
        subnet: "logical",
        "ha-group": "ha",
        zone: "security",
        policy: "security",
        "nat-rule": "security",
        "virtual-server": "service",
        pool: "service",
        "pool-member": "service",
        client: "service",
        container: "physical",
      }[e.kind];
      if (view)
        out.push({
          id: e.id,
          kind: e.kind,
          label: e.label,
          owner: e.parentId || null,
          view,
          text: words.join(" ").toLowerCase(),
        });
    }
    return out;
  }

  /** 物理の線だけをたどった最短の接続（候補）。通信できることの保証ではない */
  function candidatePaths(ir, a, b, limit) {
    const adj = new Map();
    for (const r of ir.relations.values())
      if (r.kind === "physical-link") {
        for (const [x, y] of [
          [r.sourceId, r.targetId],
          [r.targetId, r.sourceId],
        ])
          (adj.get(x) || adj.set(x, []).get(x)).push([y, r.id]);
      }
    const dist = new Map([[a, 0]]),
      q = [a];
    while (q.length) {
      const x = q.shift();
      for (const [y] of adj.get(x) || [])
        if (!dist.has(y)) {
          dist.set(y, dist.get(x) + 1);
          q.push(y);
        }
    }
    if (!dist.has(b)) return [];
    const paths = [];
    const walk = (x, acc) => {
      if (paths.length >= (limit || 8)) return;
      if (x === a) {
        paths.push([...acc].reverse());
        return;
      }
      for (const [y, rid] of adj.get(x) || [])
        if (dist.get(y) === dist.get(x) - 1) {
          acc.push({ dev: y, rel: rid });
          walk(y, acc);
          acc.pop();
        }
    };
    walk(b, [{ dev: b, rel: null }]);
    return paths.map((p) => ({ devices: p.map((s) => s.dev), relations: p.map((s) => s.rel).filter(Boolean) }));
  }

  /**
   * 開いたまとまり（群・pod・rack・組・層）を、中のノードを囲む枠にする。
   * 枠は ELK の配置に参加させず、配置の後に中のノードの外接矩形から作る。入れ子の枠は小さい方から順に外の枠へ含める。
   */
  const FRAME_PAD = 14,
    FRAME_HEAD = 26;
  function framesOf(ir, lay, expanded) {
    const E = ir.entities;
    const devsOfAgg = (id) => {
      if (/^(grp|pod|rack):/.test(id)) {
        const e = E.get(id);
        return e ? e.attributes.members : null;
      }
      if (id.startsWith("pair:")) return id.slice(5).split("+");
      if (id.startsWith("layer:")) {
        const role = id.slice(6);
        return [...E.values()].filter((e) => e.kind === "device" && e.attributes.role === role).map((e) => e.id);
      }
      return null;
    };
    const titleOf = (id, ds) => {
      if (id.startsWith("grp:")) return [E.get(id).label, `${ds.length} 台`];
      if (/^(pod|rack):/.test(id)) {
        const leaf = ds.filter((m) => E.get(m).attributes.role !== "server").length;
        return [E.get(id).label, `leaf ${leaf} · サーバー ${ds.length - leaf} 台`];
      }
      if (id.startsWith("pair:")) return [ds.join(" / "), "2 台"];
      return [ROLE_JA[id.slice(6)] || id.slice(6), `${ds.length} 台`];
    };
    const devsOfNode = (n) => n.members || n.entityIds || [n.entityId];
    /** @type {{ id: string, agg: string, title: string, count: string, set: Set<string>, inside: string[], x?: number, y?: number, w?: number, h?: number }[]} */
    const frames = [];
    for (const id of expanded) {
      const ds = devsOfAgg(id);
      if (!ds || !ds.length) continue;
      const set = new Set(ds);
      const inside = lay.nodes.filter(
        (n) => n.type !== "mesh" && n.type !== "ha-group" && devsOfNode(n).every((d) => set.has(d)),
      );
      if (!inside.length) continue;
      const [title, count] = titleOf(id, ds);
      frames.push({ id: `frame:${id}`, agg: id, title, count, set, inside: inside.map((n) => n.id) });
    }
    frames.sort((a, b) => a.set.size - b.set.size || (a.agg < b.agg ? -1 : 1));
    const byId = new Map(lay.nodes.map((n) => [n.id, n]));
    const done = [];
    for (const f of frames) {
      let x0 = Infinity,
        y0 = Infinity,
        x1 = -Infinity,
        y1 = -Infinity;
      const grow = (x, y, w, h) => {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x + w);
        y1 = Math.max(y1, y + h);
      };
      for (const id of f.inside) {
        const n = byId.get(id);
        grow(n.x, n.y, n.w, n.h);
      }
      for (const g of done)
        if (g.set.size < f.set.size && [...g.set].every((d) => f.set.has(d))) grow(g.x, g.y, g.w, g.h);
      Object.assign(f, {
        x: round(x0 - FRAME_PAD),
        y: round(y0 - FRAME_PAD - FRAME_HEAD),
        w: round(x1 - x0 + 2 * FRAME_PAD),
        h: round(y1 - y0 + 2 * FRAME_PAD + FRAME_HEAD),
      });
      done.push(f);
    }
    return frames.map(({ set, ...f }) => ({ ...f, size: set.size }));
  }
  /** 枠に、中に属さないノードや入れ子でない別の枠が重なっていないか（重なりの組を返す） */
  function frameIntrusions(lay, frames) {
    const out = [];
    for (const f of frames) {
      const inside = new Set(f.inside);
      for (const n of lay.nodes)
        if (!inside.has(n.id) && n.type !== "ha-group" && hit(f, n)) out.push(`${f.agg} × ${n.id}`);
    }
    for (let i = 0; i < frames.length; i++)
      for (let j = i + 1; j < frames.length; j++) {
        const a = frames[i],
          b = frames[j],
          ia = new Set(a.inside),
          ib = new Set(b.inside);
        const nested = a.inside.every((x) => ib.has(x)) || b.inside.every((x) => ia.has(x));
        if (!nested && hit(a, b)) out.push(`${a.agg} × ${b.agg}`);
      }
    return out;
  }

  /** 配置から並びの手がかり（DOWN なら x、RIGHT なら y の中心）を取る */
  function orderHint(lay) {
    return new Map(lay.nodes.map((n) => [n.id, lay.direction === "RIGHT" ? n.y + n.h / 2 : n.x + n.w / 2]));
  }

  G.NetCore = {
    drawOrder,
    externalPorts,
    lagInfo,
    hostIp,
    AGG_TYPES,
    linkVlans,
    framesOf,
    frameIntrusions,
    FRAME_HEAD,
    portFacts,
    chooseLayout,
    crossingsOf,
    chainOf,
    rawLarge,
    validateRaw,
    focusOn,
    alignTo,
    orderHint,
    rawCurrent,
    rawPrevious,
    adapt,
    diffIR,
    project,
    toElk,
    finish,
    quality,
    movement,
    searchIndex,
    candidatePaths,
    compressPorts,
    ROLE_JA,
    VENDOR_JA,
    SPEED,
  };
})(globalThis);
