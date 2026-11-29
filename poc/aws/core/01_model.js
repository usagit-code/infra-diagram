// awsdiagram の核 1/6: 入力の検査（buildIR）と集約（aggregate）。サービス・グループ・関係の表と、図の寸法（DIM）。
// core/ のファイルは名前の順につないで 1 つの関数に包んで読む（build.py と load_core.mjs）。ファイルどうしは同じ名前の空間を共有する

/* awsdiagram（PoC）の核: 入力を検査して実体と関係の表にし（buildIR）、配置し（layout）、線を引き回し（route）、
 * draw.io の XML を書く（toDrawio）。画面（ui.js）と node の検査（check_aws.mjs）の両方から使う。DOM に触れない。
 *
 * 図の決まり（括弧の ID は作者の手元の規則集の番号）:
 * - 流れは左 → 右（DS-LAYOUT-007）。利用者と社内 DC を左に、AWS の外の入口（Route 53・CloudFront・WAF）をその右、リージョンをさらに右に置く
 * - グループで骨組みを決めてからアイコンを置く（DS-PROCESS-024）。AWS Cloud › リージョン › VPC › AZ › サブネットは AWS のプリセットの色と
 *   グループのアイコン（拡大縮小しない。DS-LAYOUT-022）。入れ子の内側には四辺に余白（DS-LAYOUT-023）
 * - VPC の中は AZ を行、サブネットの層（パブリック → アプリ → データ）を列にする。要求の線が水平に左から右へ通る
 * - 同じ構成の単位（AZ）は同じ形・同じ並び（DS-LAYOUT-014）。複数の AZ にまたがる資源（ALB・Lambda など）は AZ をまたぐ縦の帯
 * - 線は水平と垂直と直角の折れだけ（DS-CHART-029）。図形を通らず、交差と重なりが少ない経路を選ぶ（DS-CHART-018・DS-CHART-025）
 * - 線の種類は実線 2 種（流れ・接続）と、選んだときに足す点線 1 種（DS-CHART-016・DS-CHART-017）。グループの破線と同じ線にしない（DS-LAYOUT-016）
 * 線は入力の関係とルートテーブルの経路だけ。推定の線は作らない。 */

/** サービスの表: 正式名（詳細欄に出す。DS-TYPE-015）と公式アイコンの名前（icons.js のキー） */
const SERVICE = {
  users: { ja: "利用者", icon: "users", iconDark: "users-dark" },
  route53: { ja: "Amazon Route 53", icon: "route53" },
  waf: { ja: "AWS WAF", icon: "waf" },
  cloudfront: { ja: "Amazon CloudFront", icon: "cloudfront" },
  s3: { ja: "Amazon S3", icon: "s3" },
  sqs: { ja: "Amazon SQS", icon: "sqs" },
  ecr: { ja: "Amazon ECR", icon: "ecr" },
  igw: { ja: "インターネットゲートウェイ（Amazon VPC）", icon: "igw" },
  vpce: { ja: "VPC エンドポイント（ゲートウェイ型）", icon: "vpce" },
  "vpce-if": { ja: "VPC エンドポイント（インターフェース型）", icon: "vpce" },
  alb: { ja: "Application Load Balancer（Elastic Load Balancing）", icon: "alb" },
  nat: { ja: "NAT ゲートウェイ（Amazon VPC）", icon: "nat" },
  lambda: { ja: "AWS Lambda", icon: "lambda" },
  ec2: { ja: "Amazon EC2 のインスタンス", icon: "ec2" },
  fargate: { ja: "Amazon ECS のタスク（AWS Fargate）", icon: "fargate" },
  rds: { ja: "Amazon RDS", icon: "rds" },
  elasticache: { ja: "Amazon ElastiCache", icon: "elasticache" },
  redshift: { ja: "Amazon Redshift", icon: "redshift" },
  resolver: { ja: "Amazon Route 53 Resolver", icon: "resolver" },
  tgw: { ja: "AWS Transit Gateway", icon: "tgw" },
  peering: { ja: "VPC ピアリング接続", icon: "peering" },
  vpn: { ja: "AWS Site-to-Site VPN", icon: "vpn" },
  dx: { ja: "AWS Direct Connect ゲートウェイ", icon: "dx" },
  cgw: { ja: "カスタマーゲートウェイ", icon: "cgw" },
  router: { ja: "ルーター（社内）", icon: "router" },
  apigw: { ja: "Amazon API Gateway", icon: "apigw" },
  dynamodb: { ja: "Amazon DynamoDB", icon: "dynamodb" },
  eventbridge: { ja: "Amazon EventBridge", icon: "eventbridge" },
  sns: { ja: "Amazon SNS", icon: "sns" },
  sfn: { ja: "AWS Step Functions", icon: "sfn" },
  cognito: { ja: "Amazon Cognito", icon: "cognito" },
  nlb: { ja: "Network Load Balancer（Elastic Load Balancing）", icon: "nlb" },
  rdsproxy: { ja: "Amazon RDS Proxy", icon: "rdsproxy" },
  kinesis: { ja: "Amazon Kinesis Data Streams", icon: "kinesis" },
  eks: { ja: "Amazon EKS", icon: "eks" },
  efs: { ja: "Amazon EFS", icon: "efs" },
  netfw: { ja: "AWS Network Firewall のエンドポイント", icon: "netfw" },
  gwlb: { ja: "Gateway Load Balancer（Elastic Load Balancing）", icon: "gwlb" },
  cloudwan: { ja: "AWS Cloud WAN", icon: "cloudwan" },
  lattice: { ja: "Amazon VPC Lattice", icon: "lattice" },
};
/** グループの書式: AWS のツールキットのプリセットの色（draw.io の AWS のグループと同じ値）とグループのアイコン */
const GROUP = {
  account: {
    ja: "AWS アカウント",
    stroke: "#232F3E",
    fill: "none",
    font: "#232F3E",
    icon: "g-account",
    dashed: false,
  },
  region: { ja: "リージョン", stroke: "#00A4A6", fill: "none", font: "#147EBA", icon: "g-region", dashed: true },
  vpc: { ja: "VPC", stroke: "#8C4FFF", fill: "none", font: "#8C4FFF", icon: "g-vpc", dashed: false },
  az: { ja: "アベイラビリティーゾーン", stroke: "#147EBA", fill: "none", font: "#147EBA", icon: null, dashed: true },
  "subnet-public": {
    ja: "パブリックサブネット",
    stroke: "#7AA116",
    fill: "#F2F6E8",
    font: "#248814",
    icon: "g-public",
    dashed: false,
  },
  "subnet-private": {
    ja: "プライベートサブネット",
    stroke: "#00A4A6",
    fill: "#E6F6F7",
    font: "#147EBA",
    icon: "g-private",
    dashed: false,
  },
  /** 1 アカウントの図で、ほかのアカウントの資源（共有元の資源と、つながる相手の VPC）を入れる枠。アカウントの枠と同じ色で点線（自分のアカウントの枠と見分ける） */
  shared: {
    ja: "ほかのアカウント",
    stroke: "#232F3E",
    fill: "none",
    font: "#232F3E",
    icon: "g-account",
    dashed: true,
  },
  onprem: {
    ja: "社内のデータセンター",
    stroke: "#7D8998",
    fill: "none",
    font: "#5A6C86",
    icon: "g-onprem",
    dashed: false,
  },
};
/** 線の種類と見た目。flow は矢印つきの実線、attach は矢印の無い実線、overlay は点線（選んだときに足す） */
const RELATION = {
  request: { ja: "要求の流れ", look: "flow" },
  event: { ja: "イベントの呼び出し", look: "flow" },
  replicate: { ja: "複製", look: "flow" },
  attach: { ja: "接続・関連付け", look: "attach" },
  allow: { ja: "SG で許可した通信", look: "overlay" },
  route: { ja: "ルートテーブルの経路", look: "overlay" },
};
const LOOK = {
  flow: { ja: "流れ（要求・イベント・複製）", arrow: true, dash: null, width: 1.6 },
  attach: { ja: "接続・関連付け", arrow: false, dash: null, width: 2 },
  overlay: { ja: "許可・経路（点線）", arrow: true, dash: "2 4", width: 1.4 },
};
/** 寸法（px）。アイコンは 48（DS-CHART-027: 既定の大きさのまま）、グループのアイコンは 32 */
const DIM = {
  icon: 48,
  nodeW: 168,
  labelH: 46,
  nodeH: 100,
  gap: 28,
  pad: 20,
  head: 44,
  subHead: 40,
  azHead: 28,
  azPad: 12,
  barW: 150,
  big: 80,
  subnetMinW: 200,
  collapsedW: 280,
  collapsedH: 110,
  groupIcon: 32,
  margin: 24,
};

class InputError extends Error {}

/** 入力を検査し、実体（entities: id → 実体）と関係（relations）にする。形の違う入力は理由を書いて止める */
function buildIR(raw) {
  const fail = (msg) => {
    throw new InputError(msg);
  };
  // 入力の形は 2 つ: 1 アカウント・1 リージョン（account・region・global・regional・hub・vpcs）と、
  // 複数（accounts: [{ id, label, global, regions: [{ id, label, regional, hub, vpcs }] }]）。混ぜた入力は止める
  const multi = raw.accounts !== undefined;
  const isOne = (v) => typeof v === "object" && v !== null && !Array.isArray(v) && typeof v.id === "string" && v.id;
  if (multi) {
    for (const k of ["account", "region", "global", "regional", "hub", "vpcs"])
      if (raw[k] !== undefined)
        fail(`accounts と ${k} を一緒に書かない（アカウントとリージョンの中身は accounts の下に書く）`);
    if (!Array.isArray(raw.accounts) || !raw.accounts.length) fail("accounts は空でない配列にする");
  } else {
    for (const k of ["account", "region", "vpcs"]) if (raw[k] === undefined) fail(`入力に ${k} が無い`);
    for (const k of ["account", "region"])
      if (!isOne(raw[k])) fail(`${k} は id を持つ 1 つの値にする（複数は accounts に書く）`);
    if (!Array.isArray(raw.vpcs)) fail("vpcs は配列にする");
  }
  if (raw.relations === undefined) fail("入力に relations が無い");
  if (!Array.isArray(raw.relations)) fail("relations は配列にする");
  const accounts = multi
    ? raw.accounts
    : [
        {
          id: raw.account.id,
          label: raw.account.label,
          global: raw.global,
          regions: [
            { id: raw.region.id, label: raw.region.label, regional: raw.regional, hub: raw.hub, vpcs: raw.vpcs },
          ],
        },
      ];
  const acctIds = new Set();
  for (const a of accounts) {
    if (!isOne(a)) fail("accounts の要素は id を持つ値にする");
    if (acctIds.has(a.id)) fail(`アカウント ${a.id} が 2 回ある`);
    acctIds.add(a.id);
    if (!Array.isArray(a.regions) || !a.regions.length) fail(`アカウント ${a.id} の regions は空でない配列にする`);
    const rIds = new Set();
    for (const r of a.regions) {
      if (!isOne(r)) fail(`アカウント ${a.id} の regions の要素は id を持つ値にする`);
      if (rIds.has(r.id)) fail(`アカウント ${a.id} にリージョン ${r.id} が 2 回ある`);
      rIds.add(r.id);
      if (r.vpcs !== undefined && !Array.isArray(r.vpcs)) fail(`${a.id} の ${r.id} の vpcs は配列にする`);
    }
  }
  const E = new Map();
  const add = (e) => {
    if (!e.id) fail(`id の無い実体がある: ${JSON.stringify(e).slice(0, 80)}`);
    if (E.has(e.id)) fail(`id が重複した: ${e.id}`);
    if (e.service && !SERVICE[e.service]) fail(`${e.id} のサービス ${e.service} を知らない`);
    E.set(e.id, Object.assign({ attrs: {} }, e));
  };
  const zone = (list, z, parent) =>
    (list || []).forEach((r) => add(Object.assign({}, r, { kind: "resource", zone: z, parent })));
  zone(raw.outside, "outside", null);
  if (raw.onprem) {
    add({ id: raw.onprem.id, kind: "onprem", label: raw.onprem.label });
    zone(raw.onprem.resources, "onprem", raw.onprem.id);
  }
  const routeRel = [];
  const vpcList = [];
  for (const a of accounts) {
    const acct = `acct:${a.id}`;
    add({ id: acct, kind: "account", label: `AWS アカウント ${a.id}`, sub: a.label, accountId: a.id });
    zone(a.global, "global", acct);
    for (const r of a.regions) {
      // 1 アカウントの形は今までの id のまま（region:ap-northeast-1）。複数の形はアカウントの id を挟む
      const region = multi ? `region:${a.id}:${r.id}` : `region:${r.id}`;
      add({ id: region, kind: "region", label: r.id, sub: r.label, parent: acct });
      zone(r.regional, "regional", region);
      zone(r.hub, "hub", region);
      for (const v of r.vpcs || []) vpcList.push([v, region]);
    }
  }
  for (const [v, region] of vpcList) {
    add({
      id: v.id,
      kind: "vpc",
      label: v.label,
      sub: v.cidr,
      cidr: v.cidr,
      parent: region,
      azs: v.azs,
      tiers: v.tiers,
      routeTables: (v.routeTables || []).map((t) => ({
        id: t.id,
        routes: t.routes,
        associations: v.subnets.filter((s) => s.routeTable === t.id).map((s) => s.id),
      })),
    });
    const tierIds = new Set(v.tiers.map((t) => t.id));
    const rts = new Map((v.routeTables || []).map((t) => [t.id, t]));
    for (const s of v.subnets) {
      if (!tierIds.has(s.tier)) fail(`${s.id} の層 ${s.tier} が ${v.id} の tiers に無い`);
      if (!v.azs.includes(s.az)) fail(`${s.id} の AZ ${s.az} が ${v.id} の azs に無い`);
      const rt = rts.get(s.routeTable);
      if (!rt) fail(`${s.id} のルートテーブル ${s.routeTable} が無い`);
      const tier = v.tiers.find((t) => t.id === s.tier);
      add({
        id: s.id,
        kind: "subnet",
        label: s.name,
        sub: s.cidr,
        cidr: s.cidr,
        sharedWith: s.sharedWith,
        parent: v.id,
        vpc: v.id,
        tier: s.tier,
        tierLabel: tier.label,
        public: !!tier.public,
        az: s.az,
        routeTable: rt,
      });
      for (const [dest, target] of rt.routes) {
        if (target === "local") continue;
        routeRel.push({
          kind: "route",
          from: s.id,
          to: target,
          label: dest,
          table: rt.id,
          basis: `${rt.id}: ${dest} → ${target}`,
        });
      }
    }
    for (const r of v.edge || [])
      add(Object.assign({}, r, { kind: "resource", zone: "vpc-edge", parent: v.id, vpc: v.id }));
    for (const r of v.resources) {
      if (r.span) {
        const idx = r.span.azs.map((a) => v.azs.indexOf(a));
        if (idx.some((i) => i < 0)) fail(`${r.id} のまたがる AZ が ${v.id} の azs に無い`);
        if (idx.some((i, k) => k > 0 && i !== idx[k - 1] + 1))
          fail(`${r.id} のまたがる AZ が並びで続いていない（${r.span.azs.join("・")}）`);
        if (!tierIds.has(r.span.tier)) fail(`${r.id} の層 ${r.span.tier} が ${v.id} の tiers に無い`);
        add(Object.assign({}, r, { kind: "resource", zone: "span", parent: v.id, vpc: v.id }));
      } else {
        add(Object.assign({}, r, { kind: "resource", zone: "subnet", parent: r.subnet, vpc: v.id }));
      }
    }
  }
  for (const e of E.values())
    if (e.zone === "subnet" && E.get(e.parent)?.kind !== "subnet") fail(`${e.id} のサブネット ${e.parent} が無い`);
  // 経路を持つ資源（Transit Gateway・社内のルーター）のルートテーブル。右の欄の表で見せ、線にはしない
  // （行き先はアタッチメントの相手で、接続の線と同じ 2 点を結ぶ点線が重なる）
  for (const e of E.values()) {
    if (e.kind !== "resource" || e.routeTables === undefined) continue;
    if (!Array.isArray(e.routeTables)) fail(`${e.id} の routeTables は配列にする`);
    for (const t of e.routeTables) {
      if (!t || !t.id || !Array.isArray(t.routes) || t.routes.some((r) => !Array.isArray(r) || r.length !== 2))
        fail(`${e.id} のルートテーブル ${t?.id ?? "?"} の形が違う（id と [宛先, 行き先] の配列）`);
      for (const a of t.associations || [])
        if (!E.has(a)) fail(`${e.id} のルートテーブル ${t.id} の関連付け ${a} が無い`);
    }
  }
  // どのアカウントとリージョンに属するか（実体の id）。アカウントの外（利用者・社内 DC）は null
  for (const e of E.values()) {
    e.inAccount = null;
    e.inRegion = null;
    for (let x = e; x; x = x.parent ? E.get(x.parent) : undefined) {
      if (x.kind === "region" && !e.inRegion) e.inRegion = x.id;
      if (x.kind === "account") e.inAccount = x.id;
    }
  }
  // RAM で共有した資源とサブネット: sharedWith はほかのアカウントの id の配列（1 アカウントの図に共有元として入る）
  for (const e of E.values()) {
    if (e.sharedWith === undefined) continue;
    if (!Array.isArray(e.sharedWith) || e.sharedWith.some((x) => !acctIds.has(x)))
      fail(`${e.id} の sharedWith は入力にあるアカウントの id の配列にする`);
    if (e.sharedWith.includes(E.get(e.inAccount)?.accountId)) fail(`${e.id} の sharedWith に自分のアカウントがある`);
    // 図のサブネットの見出しには印だけ（共有先の一覧は右の欄。見出しが長いと折れてカードに重なる）
    if (e.kind === "subnet") e.sub = `${e.cidr} · RAM 共有`;
  }
  // VPC の共有: 共有されたサブネットに参加アカウントが置いた資源は account に所有するアカウントを書く。
  // 置き場（inAccount）は VPC の持ち主のまま、所有（ownerAccount）を分け、カードの概要に「所有」を出す
  for (const e of E.values()) {
    e.ownerAccount = e.inAccount;
    e.subRaw = e.sub;
    if (e.account === undefined) continue;
    if (e.kind !== "resource" || (e.zone !== "subnet" && e.zone !== "span"))
      fail(`${e.id} の account は VPC の中の資源（サブネットか AZ をまたぐ帯）にだけ書く`);
    if (!acctIds.has(e.account)) fail(`${e.id} の account ${e.account} が入力に無い`);
    if (`acct:${e.account}` === e.inAccount) continue;
    if (spanSubnets(E, e).some((s) => !(s.sharedWith || []).includes(e.account)))
      fail(`${e.id} はアカウント ${e.account} へ共有していないサブネットにある`);
    e.ownerAccount = `acct:${e.account}`;
    e.owner = e.ownerAccount;
    e.sub = ownedSub(e.account, e.subRaw);
  }
  const relations = [...raw.relations, ...routeRel].map((r, i) => {
    if (!RELATION[r.kind]) fail(`関係の種類 ${r.kind} を知らない`);
    for (const end of [r.from, r.to]) if (!E.has(end)) fail(`関係 ${r.from} → ${r.to} の端 ${end} が無い`);
    return Object.assign({ id: `r${i + 1}:${r.kind}:${r.from}>${r.to}` }, r);
  });
  return { label: raw.label, collectedAt: raw.collectedAt, entities: E, relations };
}

/* ---------- 集約: 同じ置き場・同じサービスで、関係の組（種類・向き・相手・内容）がすっかり同じ資源が AGG_MIN 個以上あれば 1 枚にまとめる ----------
 * 入力の関係だけで決まる（推定しない）。まとめた資源の関係は 1 本の線に入り、札に件数を出す。opt.expanded の集約は開いて個別に描く */

const AGG_MIN = 3;
const AGG_ZONES = new Set(["subnet", "regional"]);

/** 名前の共通の頭（末尾の数字・区切り・括弧の開きを落とす）。短すぎれば null */
function commonHead(labels) {
  let head = labels.reduce((a, b) => {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return a.slice(0, i);
  });
  head = head.replace(/[\s\-_.·・（(0-9]+$/u, "");
  return head.length >= 2 ? head : null;
}
/** 概要の共通部分（「 · 」で区切った頭の語のうち、全員が同じもの） */
function commonSub(subs) {
  const parts = subs.map((s) => (s || "").split(" · "));
  const out = [];
  for (let i = 0; parts.every((p) => i < p.length && p[i] === parts[0][i]); i++) out.push(parts[0][i]);
  return out.join(" · ");
}

/** 資源の置かれたサブネット（帯なら、その層でまたぐ AZ のサブネット全部） */
function spanSubnets(E, e) {
  if (e.zone === "subnet") return [E.get(e.parent)];
  return [...E.values()].filter(
    (s) => s.kind === "subnet" && s.vpc === e.vpc && s.tier === e.span.tier && e.span.azs.includes(s.az),
  );
}
const ownedSub = (accountId, sub) => [`所有 ${accountId}`, sub].filter(Boolean).join(" · ");

/** 集約した見え方の IR を作る。entities から集約した資源を外して集約の実体（aggregate: true、members）を足し、関係の端を付け替える。
 *  関係の id は元のまま（根拠の表は元の関係を引ける）。groups は集約の一覧（開いたものも含む） */
function aggregate(ir, opt) {
  const expanded = (opt && opt.expanded) || new Set();
  const cand = [...ir.entities.values()].filter((e) => e.kind === "resource" && AGG_ZONES.has(e.zone));
  let rep = new Map(cand.map((e) => [e.id, e.id]));
  let groups = [];
  // 相手が集約されると署名が揃うことがあるので、組が変わらなくなるまで繰り返す（数回で止まる）
  for (let round = 0; round < 4; round++) {
    const other = (id) => rep.get(id) ?? id;
    const sig = (e) =>
      ir.relations
        .filter((r) => r.from === e.id || r.to === e.id)
        .map((r) =>
          r.from === e.id ? `>${r.kind}|${other(r.to)}|${r.label}` : `<${r.kind}|${other(r.from)}|${r.label}`,
        )
        .sort()
        .join("\n");
    const by = new Map();
    for (const e of cand) {
      const k = `${e.zone}|${e.parent}|${e.service}|${e.ownerAccount}|${sig(e)}`;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(e);
    }
    const next = [...by.values()].filter((g) => g.length >= AGG_MIN);
    const nrep = new Map(cand.map((e) => [e.id, e.id]));
    for (const g of next) for (const e of g) nrep.set(e.id, `agg:${g[0].id}`);
    const same = [...nrep].every(([k, v]) => rep.get(k) === v);
    rep = nrep;
    groups = next;
    if (same) break;
  }
  const entities = new Map(ir.entities),
    info = [];
  const map = new Map();
  for (const g of groups) {
    const id = `agg:${g[0].id}`,
      f = g[0];
    const head = commonHead(g.map((e) => e.label)) || SERVICE[f.service].ja;
    info.push({ id, members: g.map((e) => e.id), label: `${head} × ${g.length}`, expanded: expanded.has(id) });
    if (expanded.has(id)) continue;
    for (const e of g) {
      entities.delete(e.id);
      map.set(e.id, id);
    }
    entities.set(id, {
      id,
      kind: "resource",
      aggregate: true,
      members: g.map((e) => e.id),
      service: f.service,
      zone: f.zone,
      parent: f.parent,
      vpc: f.vpc,
      inAccount: f.inAccount,
      inRegion: f.inRegion,
      ownerAccount: f.ownerAccount,
      owner: f.owner,
      label: `${head} × ${g.length}`,
      sub: commonSub(g.map((e) => e.sub)) || SERVICE[f.service].ja,
      attrs: {},
    });
  }
  const relations = [];
  for (const r of ir.relations) {
    const from = map.get(r.from) ?? r.from,
      to = map.get(r.to) ?? r.to;
    if (from === to) continue;
    relations.push(
      from === r.from && to === r.to ? r : Object.assign({}, r, { from, to, orig: { from: r.from, to: r.to } }),
    );
  }
  return { label: ir.label, collectedAt: ir.collectedAt, entities, relations, groups: info, base: ir };
}

/* ---------- 1 アカウントの図: 選んだアカウントの中身と、それが使うほかのアカウントの資源（共有元）だけを残す ----------
 * 共有元に入る資源: 選んだアカウントの実体と関係でつながるもの、RAM で選んだアカウントへ共有したもの（sharedWith）、
 * それらから接続の資源（hub: Transit Gateway・Direct Connect・VPN・ピアリング）だけをたどって届くもの。どれも入力の関係と共有の記録だけで決まる。
 * 共有元の資源は所有するアカウントごとの枠（kind: "shared"）に入れ直す。ほかのアカウントの VPC は、選んだアカウントと直に
 * つながるもの（Transit Gateway のアタッチメントの相手など）だけを閉じた VPC として入れ、中身は描かない */
function focusAccount(ir, acct) {
  const E = ir.entities;
  if (E.get(acct)?.kind !== "account") throw new InputError(`アカウント ${acct} が無い`);
  const rawId = E.get(acct).accountId;
  /** 描く実体（id → 実体。VPC の共有で置き場を移すものは写し） */
  const keep = new Map([...E.values()].filter((e) => e.inAccount === acct).map((e) => [e.id, e]));
  const added = []; // 入力に無いリージョン（共有された VPC のためだけに足す）
  // VPC の共有: 選んだアカウントへ共有されたサブネットとその VPC を、選んだアカウントの同じリージョンに置く。
  // 描く資源は選んだアカウントと VPC の持ち主のものだけ（ほかの参加アカウントの資源は、つながれば下の枠に入る）
  const sharedSubs = [...E.values()].filter(
    (s) => s.kind === "subnet" && s.inAccount !== acct && (s.sharedWith || []).includes(rawId),
  );
  for (const vid of new Set(sharedSubs.map((s) => s.vpc))) {
    const v = E.get(vid),
      owner = v.inAccount,
      ownReg = E.get(v.inRegion);
    const subs = sharedSubs.filter((s) => s.vpc === vid),
      subIds = new Set(subs.map((s) => s.id));
    let region = [...keep.values(), ...added].find(
      (r) => r.kind === "region" && r.parent === acct && r.label === ownReg.label,
    );
    if (!region) {
      const id = `region:${rawId}:${ownReg.label}`;
      region = { id, kind: "region", label: ownReg.label, sub: ownReg.sub, parent: acct, attrs: {} };
      region = Object.assign(region, { inAccount: acct, inRegion: id, ownerAccount: acct, subRaw: ownReg.sub });
      added.push(region);
    }
    const at = { inAccount: acct, inRegion: region.id };
    keep.set(
      vid,
      Object.assign({}, v, at, {
        parent: region.id,
        owner,
        sub: `${v.cidr} · ${E.get(owner).accountId} から共有`,
        azs: v.azs.filter((az) => subs.some((s) => s.az === az)),
        routeTables: (v.routeTables || [])
          .map((t) => Object.assign({}, t, { associations: t.associations.filter((x) => subIds.has(x)) }))
          .filter((t) => t.associations.length),
      }),
    );
    for (const s of subs) keep.set(s.id, Object.assign({}, s, at));
    for (const e of E.values()) {
      if (e.vpc !== vid || e.kind !== "resource" || (e.ownerAccount !== acct && e.ownerAccount !== owner)) continue;
      if (e.zone === "vpc-edge" || !spanSubnets(E, e).every((s) => subIds.has(s.id))) continue;
      const mine = e.ownerAccount === acct;
      keep.set(
        e.id,
        Object.assign({}, e, at, {
          owner: mine ? undefined : e.ownerAccount,
          sub: mine ? e.subRaw : ownedSub(E.get(e.ownerAccount).accountId, e.subRaw),
        }),
      );
    }
    // 縁（インターネットゲートウェイなど）は、残したものとつながるものだけ
    for (const e of E.values())
      if (e.vpc === vid && e.zone === "vpc-edge" && neighbors(ir, e.id).some((n) => keep.has(n)))
        keep.set(e.id, Object.assign({}, e, at, { owner, sub: ownedSub(E.get(owner).accountId, e.subRaw) }));
  }
  const foreign = (id) => {
    if (keep.has(id)) return false;
    const e = E.get(id);
    return (e.kind === "resource" || e.kind === "vpc") && e.inAccount !== null;
  };
  const shared = new Set();
  for (const r of ir.relations)
    for (const [a, b] of [
      [r.from, r.to],
      [r.to, r.from],
    ])
      if (keep.has(a) && foreign(b)) shared.add(b);
  for (const e of E.values())
    if (foreign(e.id) && e.kind === "resource" && (e.sharedWith || []).includes(rawId)) shared.add(e.id);
  const queue = [...shared].filter((id) => E.get(id).zone === "hub");
  while (queue.length) {
    const id = queue.shift();
    for (const n of neighbors(ir, id))
      if (!shared.has(n) && foreign(n) && E.get(n).kind === "resource" && E.get(n).zone === "hub") {
        shared.add(n);
        queue.push(n);
      }
  }
  // アカウントの外（利用者・社内 DC の機器）は、残す実体とつながるものだけ
  const inner = new Set([...keep.keys(), ...shared]);
  const outer = new Set(
    [...E.values()]
      .filter((e) => (e.zone === "outside" || e.zone === "onprem") && neighbors(ir, e.id).some((n) => inner.has(n)))
      .flatMap((e) => (e.zone === "onprem" ? [e.parent, e.id] : [e.id])),
  );
  const entities = new Map();
  for (const e of E.values()) {
    if (keep.has(e.id)) entities.set(e.id, keep.get(e.id));
    else if (outer.has(e.id)) entities.set(e.id, e);
    if (e.id === acct) for (const r of added) entities.set(r.id, r);
  }
  // ほかのアカウントのもの: 所有するアカウントごとの枠に入れ直す
  for (const e of E.values()) {
    if (!shared.has(e.id)) continue;
    const owner = E.get(e.ownerAccount),
      box = `shared:${owner.id}`;
    if (!entities.has(box))
      entities.set(box, {
        id: box,
        kind: "shared",
        label: `ほかのアカウント ${owner.accountId}`,
        sub: owner.sub,
        owner: owner.id,
        attrs: {},
        inAccount: null,
        inRegion: null,
      });
    const region = E.get(e.inRegion);
    entities.set(
      e.id,
      Object.assign({}, e, {
        zone: "shared",
        parent: box,
        vpc: undefined,
        sub: [region && region.label, e.subRaw].filter(Boolean).join(" · "),
        owner: owner.id,
        ownerRegion: e.inRegion,
        count:
          e.kind === "vpc" ? [...E.values()].filter((x) => x.vpc === e.id && x.kind === "resource").length : undefined,
        inAccount: null,
        inRegion: null,
      }),
    );
  }
  const relations = ir.relations.filter((r) => entities.has(r.from) && entities.has(r.to));
  return { label: ir.label, collectedAt: ir.collectedAt, entities, relations, focus: acct };
}

/** 実体の祖先（近い順） */
function ancestors(ir, id) {
  const out = [];
  for (let e = ir.entities.get(id); e && e.parent; e = ir.entities.get(e.parent)) out.push(e.parent);
  return out;
}
const neighbors = (ir, id) =>
  ir.relations.filter((r) => r.from === id || r.to === id).map((r) => (r.from === id ? r.to : r.from));
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
