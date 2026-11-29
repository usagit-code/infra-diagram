// 検査用に、形の違う AWS の入力を乱数の種から作る（見本 3 つだけで配置の決まりを確かめないため）。
// 同じ種からは同じ入力が出る。値はすべて架空で、関係の中身（label・basis）は意味を持たない。
//   import { randomInput } from "./gen_random.mjs"; randomInput(7)

/** 種から 0 以上 1 未満の数を返す関数（mulberry32） */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const AZS = ["ap-northeast-1a", "ap-northeast-1c", "ap-northeast-1d"];
const TIERS = [
  { id: "pub", label: "パブリック", public: true },
  { id: "app", label: "アプリ（プライベート）" },
  { id: "data", label: "データ（隔離）" },
];
/** 置き場ごとに使うサービス。足した 7 サービス（kinesis・eks・efs・netfw・gwlb・cloudwan・lattice）も入れる */
const IN_SUBNET = ["ec2", "fargate", "rds", "elasticache", "nat", "netfw", "redshift"];
const SPANS = ["alb", "nlb", "gwlb", "lambda", "vpce-if", "rdsproxy", "resolver"];
const REGIONAL = ["s3", "sqs", "lambda", "dynamodb", "kinesis", "eks", "efs", "lattice", "sns", "eventbridge", "apigw"];
const GLOBAL = ["cloudfront", "route53", "waf", "cloudwan"];
const KINDS = ["request", "request", "event", "attach", "allow", "replicate"];
/** 種類の行の長さを変える（2 行に折れる長い名前も混ぜる） */
const SUBS = ["", "· 10.0.0.1", "（インターネット向け）", "Application Load Balancer（Elastic Load Balancing）"];

/** @param {number} seed @param {string} [p] id の頭（複数アカウントの入力で、リージョンごとに id を分ける） */
export function randomInput(seed, p = "") {
  const rnd = prng(seed);
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const ids = [];
  let n = 0;
  const res = (service, extra = {}) => {
    const id = `${p}${service}-${++n}`;
    ids.push(id);
    return { id, service, label: `${service}-${n}`, sub: pick(SUBS), ...extra };
  };

  const vpcs = [];
  for (let v = 0; v < int(1, 4); v++) {
    const azs = AZS.slice(0, int(1, 3));
    const tiers = TIERS.slice(0, int(1, 3));
    const vid = `${p}vpc-${v}`;
    const edge = rnd() < 0.7 ? [res("igw")] : [];
    if (rnd() < 0.4) edge.push(res("vpce"));
    const rt = {
      id: `${p}rtb-${v}`,
      routes: [[`10.${v}.0.0/16`, "local"], ...edge.map((e, i) => [`0.0.${i}.0/24`, e.id])],
    };
    const subnets = tiers.flatMap((t) =>
      azs.map((az, i) => ({
        id: `${p}subnet-${v}-${t.id}-${i}`,
        name: `${t.id}-${i}`,
        tier: t.id,
        az,
        cidr: `10.${v}.${i}.0/24`,
        routeTable: rt.id,
      })),
    );
    const resources = [];
    for (const s of subnets) for (let k = 0; k < int(0, 2); k++) resources.push(res(pick(IN_SUBNET), { subnet: s.id }));
    for (let k = 0; k < int(0, 2); k++) resources.push(res(pick(SPANS), { span: { tier: pick(tiers).id, azs } }));
    vpcs.push({
      id: vid,
      label: `vpc${v}`,
      cidr: `10.${v}.0.0/16`,
      azs,
      tiers,
      subnets,
      routeTables: [rt],
      edge,
      resources,
    });
  }
  const regional = Array.from({ length: int(0, 7) }, () => res(pick(REGIONAL)));
  const global = Array.from({ length: int(0, 3) }, () => res(pick(GLOBAL)));
  const outside = [res("users")];
  const hub = vpcs.length >= 2 && rnd() < 0.6 ? [res("tgw")] : [];

  const relations = [];
  const seen = new Set();
  for (let k = 0; k < Math.round(ids.length * 1.2); k++) {
    const from = pick(ids),
      to = pick(ids),
      kind = pick(KINDS);
    if (from === to || seen.has(`${kind}|${from}|${to}`)) continue;
    seen.add(`${kind}|${from}|${to}`);
    relations.push({ kind, from, to, label: `関係 ${k + 1}`, basis: `生成（種 ${seed}）` });
  }
  for (const h of hub)
    for (const v of vpcs)
      relations.push({ kind: "attach", from: h.id, to: v.id, label: "アタッチメント", basis: "生成" });

  return {
    label: `生成した入力（種 ${seed}）`,
    collectedAt: "2026-11-15",
    account: { id: "111122223333", label: "generated" },
    region: { id: "ap-northeast-1", label: "東京" },
    outside,
    global,
    regional,
    hub,
    vpcs,
    relations,
  };
}

/** 複数アカウント・複数リージョンの入力（2〜3 アカウント、それぞれ 1〜2 リージョン）。リージョンごとに randomInput の中身を使い、
 *  リージョンをまたぐ関係（複製・接続）と、Transit Gateway の RAM 共有（sharedWith）を足す
 *  @param {number} seed */
export function randomMultiInput(seed) {
  const rnd = prng(seed * 7919);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const REGIONS = ["ap-northeast-1", "us-west-2", "eu-west-1"];
  const accounts = [],
    relations = [],
    ids = [],
    tgws = [];
  let outside = null;
  const nAcct = 2 + Math.floor(rnd() * 2);
  for (let a = 0; a < nAcct; a++) {
    const acctId = String(111122223333 + a * 111111111111);
    const regions = [];
    let global = [];
    for (let r = 0; r < 1 + Math.floor(rnd() * 2); r++) {
      const part = randomInput(seed * 10 + a * 3 + r, `a${a}r${r}-`);
      const usersId = part.outside[0].id;
      if (!outside) outside = part.outside;
      if (r === 0) global = part.global;
      const keep = new Set(
        [
          ...part.regional,
          ...part.hub,
          ...(r === 0 ? part.global : []),
          ...part.vpcs.flatMap((v) => [...v.edge, ...v.resources]),
        ].map((e) => e.id),
      );
      for (const rel of part.relations) {
        const from = rel.from === usersId ? outside[0].id : rel.from;
        if ((keep.has(from) || from === outside[0].id) && (keep.has(rel.to) || part.vpcs.some((v) => v.id === rel.to)))
          relations.push({ ...rel, from });
      }
      ids.push(...keep);
      tgws.push(...part.hub.filter((h) => h.service === "tgw").map((h) => ({ h, acctId })));
      regions.push({ id: REGIONS[r], label: REGIONS[r], regional: part.regional, hub: part.hub, vpcs: part.vpcs });
    }
    accounts.push({ id: acctId, label: `acct${a}`, global, regions });
  }
  // アカウントやリージョンをまたぐ関係
  for (let k = 0; k < 4; k++) {
    const from = pick(ids),
      to = pick(ids);
    if (from !== to)
      relations.push({
        kind: pick(["replicate", "attach", "request"]),
        from,
        to,
        label: `またぐ ${k + 1}`,
        basis: "生成",
      });
  }
  // VPC の共有: 最初のアカウントの最初の VPC のサブネットを 2 つ目のアカウントへ共有し、資源の半分ほどをそのアカウントのものにする
  const shareVpc = accounts[0].regions[0].vpcs[0];
  if (shareVpc && rnd() < 0.7) {
    for (const sn of shareVpc.subnets) sn.sharedWith = [accounts[1].id];
    for (const r of shareVpc.resources) if (rnd() < 0.5) r.account = accounts[1].id;
  }
  for (const { h, acctId } of tgws) {
    const others = accounts.map((x) => x.id).filter((x) => x !== acctId);
    if (rnd() < 0.7) h.sharedWith = [pick(others)];
  }
  return {
    label: `生成した複数アカウントの入力（種 ${seed}）`,
    collectedAt: "2026-11-15",
    outside,
    accounts,
    relations,
  };
}
