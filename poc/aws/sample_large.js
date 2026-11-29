/* AWS 構成の大規模な見本（架空の webco）。集約表示と配線を確かめるための形で、値はすべて架空。
 * アカウント ID は AWS の文書の例 444455556666、公開の IP は文書用の範囲（RFC 5737）。
 * 描くもの: 本番の VPC に 3 AZ × 3 層で web 24 台・api 18 タスク・worker 12 台・Aurora（書き込み 1・読み取り 2）・
 * ElastiCache（シャード 3 つ × プライマリとレプリカ）、ステージング・開発・共有サービス・ログ・検査の VPC を Transit Gateway でつなぐ。
 * インターネットへの出口は 2 通り: 本番・ステージング・開発は自分の NAT ゲートウェイ、共有サービス・ログ・検査は Transit Gateway から
 * 出口の VPC（egress）の NAT ゲートウェイへ。VPC ピアリングは 3 本（本番 ↔ 分析、ログ ↔ 分析、開発 ↔ 共有サービス）。
 * 資源は手で並べず、下の表から決まった順で作る（同じ入力から同じ図が出る）。 */
(function (root) {
  "use strict";

  const AZ = ["ap-northeast-1a", "ap-northeast-1c", "ap-northeast-1d"];
  const Z = ["a", "c", "d"];
  const range = (n) => Array.from({ length: n }, (_, i) => i);
  const pad2 = (i) => String(i).padStart(2, "0");

  /** 3 層の VPC の骨組み（サブネットとルートテーブル）。o は 10.o.0.0/16 の o */
  function threeTier(id, label, o, azs, extraRoutes) {
    const zs = Z.slice(0, azs.length);
    return {
      id,
      label,
      cidr: `10.${o}.0.0/16`,
      azs,
      tiers: [
        { id: "public", label: "パブリック", public: true },
        { id: "app", label: "アプリ（プライベート）" },
        { id: "data", label: "データ（隔離）" },
      ],
      subnets: zs.flatMap((z, i) => [
        {
          id: `subnet-${id}-p${z}`,
          name: `${label}-public-${z}`,
          tier: "public",
          az: azs[i],
          cidr: `10.${o}.${i}.0/24`,
          routeTable: `rtb-${id}-pub`,
        },
        {
          id: `subnet-${id}-a${z}`,
          name: `${label}-app-${z}`,
          tier: "app",
          az: azs[i],
          cidr: `10.${o}.${10 + i}.0/24`,
          routeTable: `rtb-${id}-app-${z}`,
        },
        {
          id: `subnet-${id}-d${z}`,
          name: `${label}-data-${z}`,
          tier: "data",
          az: azs[i],
          cidr: `10.${o}.${20 + i}.0/24`,
          routeTable: `rtb-${id}-data`,
        },
      ]),
      routeTables: [
        {
          id: `rtb-${id}-pub`,
          routes: [
            [`10.${o}.0.0/16`, "local"],
            ["0.0.0.0/0", `igw-${id}`],
          ],
        },
        ...zs.map((z) => ({
          id: `rtb-${id}-app-${z}`,
          routes: [[`10.${o}.0.0/16`, "local"], ["0.0.0.0/0", `nat-${id}-${z}`], ...extraRoutes],
        })),
        { id: `rtb-${id}-data`, routes: [[`10.${o}.0.0/16`, "local"]] },
      ],
      edge: [{ id: `igw-${id}`, service: "igw", label: `igw-${label}`, sub: "インターネットゲートウェイ" }],
      resources: zs.map((z, i) => ({
        id: `nat-${id}-${z}`,
        service: "nat",
        label: `nat-${label}-${z}`,
        sub: `NAT ゲートウェイ · 203.0.113.${o + i}`,
        subnet: `subnet-${id}-p${z}`,
        attrs: { publicIp: `203.0.113.${o + i}` },
      })),
    };
  }

  /** 1 層の VPC（プライベートだけ）。既定の経路は Transit Gateway へ */
  function oneTier(id, label, o, azs, tierLabel) {
    const zs = Z.slice(0, azs.length);
    return {
      id,
      label,
      cidr: `10.${o}.0.0/16`,
      azs,
      tiers: [{ id: "svc", label: tierLabel }],
      subnets: zs.map((z, i) => ({
        id: `subnet-${id}-${z}`,
        name: `${label}-${z}`,
        tier: "svc",
        az: azs[i],
        cidr: `10.${o}.${10 + i}.0/24`,
        routeTable: `rtb-${id}`,
      })),
      routeTables: [
        {
          id: `rtb-${id}`,
          routes: [
            [`10.${o}.0.0/16`, "local"],
            ["0.0.0.0/0", "tgw-0hub"],
          ],
        },
      ],
      edge: [],
      resources: [],
    };
  }

  const TGW_ROUTES = [
    ["10.0.0.0/8", "tgw-0hub"],
    ["172.16.0.0/12", "tgw-0hub"],
  ];

  /* ---------- 本番 ---------- */
  const prod = threeTier("prod", "prod", 10, AZ, [
    ...TGW_ROUTES,
    ["pl-s3（S3 のプレフィックスリスト）", "vpce-prod-s3"],
  ]);
  prod.edge.push({
    id: "vpce-prod-s3",
    service: "vpce",
    label: "S3 ゲートウェイ",
    sub: "VPC エンドポイント（ゲートウェイ）",
  });
  const web = Z.flatMap((z, i) =>
    range(8).map((k) => ({
      id: `i-web-${z}${pad2(k + 1)}`,
      service: "ec2",
      label: `web-${z}${pad2(k + 1)}`,
      sub: `EC2 m7g.large · 10.10.${10 + i}.${21 + k}`,
      subnet: `subnet-prod-a${z}`,
      attrs: { privateIp: `10.10.${10 + i}.${21 + k}`, asg: "web-asg（最小 24・最大 48）", sg: "sg-web" },
    })),
  );
  const api = Z.flatMap((z, i) =>
    range(6).map((k) => ({
      id: `task-api-${z}${pad2(k + 1)}`,
      service: "fargate",
      label: `api-${z}${pad2(k + 1)}`,
      sub: `ECS Fargate · 10.10.${10 + i}.${60 + k}`,
      subnet: `subnet-prod-a${z}`,
      attrs: { privateIp: `10.10.${10 + i}.${60 + k}`, cluster: "prod", service: "api（希望数 18）", sg: "sg-api" },
    })),
  );
  const worker = Z.flatMap((z, i) =>
    range(4).map((k) => ({
      id: `i-wk-${z}${pad2(k + 1)}`,
      service: "ec2",
      label: `worker-${z}${pad2(k + 1)}`,
      sub: `EC2 c7g.xlarge · 10.10.${10 + i}.${100 + k}`,
      subnet: `subnet-prod-a${z}`,
      attrs: { privateIp: `10.10.${10 + i}.${100 + k}`, asg: "worker-asg（最小 12）", sg: "sg-worker" },
    })),
  );
  const aurora = [
    {
      id: "db-main-w",
      service: "rds",
      label: "main（書き込み）",
      sub: "Aurora PostgreSQL 17 · db.r7g.2xlarge",
      subnet: "subnet-prod-da",
      attrs: { endpoint: "main.cluster-cexample.ap-northeast-1.rds.amazonaws.com:5432", sg: "sg-db" },
    },
    {
      id: "db-main-r1",
      service: "rds",
      label: "main（読み取り 1）",
      sub: "Aurora のリーダー · db.r7g.2xlarge",
      subnet: "subnet-prod-dc",
      attrs: { sg: "sg-db" },
    },
    {
      id: "db-main-r2",
      service: "rds",
      label: "main（読み取り 2）",
      sub: "Aurora のリーダー · db.r7g.2xlarge",
      subnet: "subnet-prod-dd",
      attrs: { sg: "sg-db" },
    },
  ];
  // シャード s のプライマリは AZ s、レプリカは AZ s+1（AZ の障害で同じシャードを両方失わない置き方）
  const cache = range(3).flatMap((s) => [
    {
      id: `cache-s${s + 1}-p`,
      service: "elasticache",
      label: `session-${s + 1}（プライマリ）`,
      sub: "ElastiCache Valkey 8 · cache.r7g.large",
      subnet: `subnet-prod-d${Z[s]}`,
      attrs: { port: "6379", sg: "sg-cache" },
    },
    {
      id: `cache-s${s + 1}-r`,
      service: "elasticache",
      label: `session-${s + 1}（レプリカ）`,
      sub: "ElastiCache のレプリカ",
      subnet: `subnet-prod-d${Z[(s + 1) % 3]}`,
      attrs: { sg: "sg-cache" },
    },
  ]);
  prod.resources.push(
    {
      id: "alb-prod",
      service: "alb",
      label: "prod-alb",
      sub: "ALB（インターネット向け）",
      span: { tier: "public", azs: AZ },
      attrs: { listeners: "443/HTTPS", sg: "sg-alb" },
    },
    {
      id: "vpce-prod-if",
      service: "vpce-if",
      label: "ecr・logs・ssm・sts",
      sub: "VPC エンドポイント（インターフェース）",
      span: { tier: "app", azs: AZ },
      attrs: { privateDns: "有効", sg: "sg-vpce" },
    },
    {
      id: "fn-ingest",
      service: "lambda",
      label: "ingest",
      sub: "Lambda（VPC 内）",
      span: { tier: "app", azs: AZ },
      attrs: { runtime: "python3.13", sg: "sg-fn" },
    },
    ...web,
    ...api,
    ...worker,
    ...aurora,
    ...cache,
  );

  /* ---------- ステージングと開発（本番と同じ形を小さく） ---------- */
  function smallEnv(id, label, o) {
    const v = threeTier(id, label, o, AZ.slice(0, 2), TGW_ROUTES);
    v.resources.push(
      {
        id: `alb-${id}`,
        service: "alb",
        label: `${label}-alb`,
        sub: "ALB（社内向け）",
        span: { tier: "public", azs: AZ.slice(0, 2) },
        attrs: { sg: `sg-${id}-alb` },
      },
      ...["a", "c"].map((z, i) => ({
        id: `i-${id}-web-${z}`,
        service: "ec2",
        label: `${label}-web-${z}`,
        sub: `EC2 t4g.large · 10.${o}.${10 + i}.21`,
        subnet: `subnet-${id}-a${z}`,
        attrs: { sg: `sg-${id}-web` },
      })),
      {
        id: `db-${id}`,
        service: "rds",
        label: `${label}-db`,
        sub: "RDS PostgreSQL 17 · db.t4g.large",
        subnet: `subnet-${id}-da`,
        attrs: { sg: `sg-${id}-db` },
      },
    );
    return v;
  }
  const stg = smallEnv("stg", "stg", 11);
  const dev = smallEnv("dev", "dev", 12);

  /* ---------- 共有サービス・ログ・検査・分析 ---------- */
  const shared = oneTier("shared", "shared", 20, AZ.slice(0, 2), "共有サービス（プライベート）");
  shared.resources.push(
    {
      id: "rslvr-in",
      service: "resolver",
      label: "inbound-resolver",
      sub: "Route 53 Resolver（受信）",
      span: { tier: "svc", azs: AZ.slice(0, 2) },
      attrs: { ips: "10.20.10.53・10.20.11.53" },
    },
    ...["a", "c"].map((z, i) => ({
      id: `i-ops-${z}`,
      service: "ec2",
      label: `ops-${z}`,
      sub: `EC2 t4g.medium · 10.20.${10 + i}.30`,
      subnet: `subnet-shared-${z}`,
      attrs: { role: "監視と運用", sg: "sg-ops" },
    })),
  );
  const logging = oneTier("log", "logging", 21, AZ.slice(0, 2), "ログ（プライベート）");
  logging.resources.push(
    ...["a", "c"].flatMap((z, i) =>
      range(4).map((k) => ({
        id: `i-log-${z}${pad2(k + 1)}`,
        service: "ec2",
        label: `log-${z}${pad2(k + 1)}`,
        sub: `EC2 m7g.large · 10.21.${10 + i}.${21 + k}`,
        subnet: `subnet-log-${z}`,
        attrs: { role: "ログの収集（Fluent Bit）", sg: "sg-log" },
      })),
    ),
  );
  const inspect = oneTier("insp", "inspection", 22, AZ.slice(0, 2), "検査（プライベート）");
  inspect.resources.push(
    ...["a", "c"].map((z, i) => ({
      id: `i-fw-${z}`,
      service: "ec2",
      label: `fw-${z}`,
      sub: `EC2 c7gn.large · 10.22.${10 + i}.10`,
      subnet: `subnet-insp-${z}`,
      attrs: { role: "通信の検査", sg: "sg-fw" },
    })),
  );
  const analytics = oneTier("ana", "analytics", 30, AZ.slice(0, 1), "分析（隔離）");
  analytics.routeTables[0].routes = [
    ["10.30.0.0/16", "local"],
    ["10.10.0.0/16", "pcx-0ana"],
    ["10.21.0.0/16", "pcx-0loga"],
  ];
  logging.routeTables[0].routes.push(["10.30.0.0/16", "pcx-0loga"]);
  shared.routeTables[0].routes.push(["10.12.0.0/16", "pcx-0devsh"]);
  for (const t of dev.routeTables.filter((r) => r.id.includes("-app-"))) t.routes.push(["10.20.0.0/16", "pcx-0devsh"]);

  /* ---------- 出口の VPC: Transit Gateway の接続用サブネットから NAT ゲートウェイ、インターネットゲートウェイへ ---------- */
  const egress = {
    id: "egress",
    label: "egress",
    cidr: "10.40.0.0/16",
    azs: AZ.slice(0, 2),
    tiers: [
      { id: "public", label: "パブリック", public: true },
      { id: "attach", label: "TGW の接続用（プライベート）" },
    ],
    subnets: ["a", "c"].flatMap((z, i) => [
      {
        id: `subnet-egress-p${z}`,
        name: `egress-public-${z}`,
        tier: "public",
        az: AZ[i],
        cidr: `10.40.${i}.0/24`,
        routeTable: "rtb-egress-pub",
      },
      {
        id: `subnet-egress-t${z}`,
        name: `egress-tgw-${z}`,
        tier: "attach",
        az: AZ[i],
        cidr: `10.40.${10 + i}.0/28`,
        routeTable: `rtb-egress-tgw-${z}`,
      },
    ]),
    routeTables: [
      {
        id: "rtb-egress-pub",
        routes: [
          ["10.40.0.0/16", "local"],
          ["0.0.0.0/0", "igw-egress"],
          ["10.0.0.0/8", "tgw-0hub"],
        ],
      },
      ...["a", "c"].map((z) => ({
        id: `rtb-egress-tgw-${z}`,
        routes: [
          ["10.40.0.0/16", "local"],
          ["0.0.0.0/0", `nat-egress-${z}`],
        ],
      })),
    ],
    edge: [{ id: "igw-egress", service: "igw", label: "igw-egress", sub: "インターネットゲートウェイ" }],
    resources: ["a", "c"].map((z, i) => ({
      id: `nat-egress-${z}`,
      service: "nat",
      label: `nat-egress-${z}`,
      sub: `NAT ゲートウェイ · 203.0.113.${50 + i}`,
      subnet: `subnet-egress-p${z}`,
      attrs: { publicIp: `203.0.113.${50 + i}` },
    })),
  };
  analytics.resources.push(
    {
      id: "rs-dwh",
      service: "redshift",
      label: "dwh",
      sub: "Redshift ra3.4xlarge × 4",
      subnet: "subnet-ana-a",
      attrs: { port: "5439", sg: "sg-dwh" },
    },
    ...range(5).map((k) => ({
      id: `i-etl-${pad2(k + 1)}`,
      service: "ec2",
      label: `etl-${pad2(k + 1)}`,
      sub: `EC2 r7g.xlarge · 10.30.10.${40 + k}`,
      subnet: "subnet-ana-a",
      attrs: { role: "ETL", sg: "sg-etl" },
    })),
  );

  /* ---------- 関係 ---------- */
  const rel = (kind, from, to, label, basis) => ({ kind, from, to, label, basis });
  const relations = [
    rel("request", "users", "Z1EXAMPLE", "名前解決 www.example.com", "ホストゾーン Z1EXAMPLE の公開レコード"),
    rel("request", "Z1EXAMPLE", "E3EXAMPLE", "エイリアス A", "レコード www の AliasTarget"),
    rel("request", "users", "E3EXAMPLE", "HTTPS 443", "CloudFront の代替ドメイン名"),
    rel("attach", "waf-cf", "E3EXAMPLE", "web ACL の関連付け", "ディストリビューションの WebACLId"),
    rel("request", "E3EXAMPLE", "alb-prod", "オリジン /*（HTTPS）", "オリジンのドメイン名 = ALB の DNS 名"),
    rel("request", "E3EXAMPLE", "s3-assets", "オリジン /static/*（OAC）", "オリジンアクセスコントロール oac-static"),
    ...web.map((w) => rel("request", "alb-prod", w.id, "TG web:80", "リスナー 443 の既定の転送先 tg-web")),
    ...api.map((a) =>
      rel("request", "alb-prod", a.id, "TG api:8080（/api/*）", "リスナー 443 のルール /api/* → tg-api"),
    ),
    ...web.map((w) => rel("allow", w.id, "db-main-w", "tcp/5432", "sg-db の受信: tcp/5432 from sg-web")),
    ...api.map((a) => rel("allow", a.id, "db-main-w", "tcp/5432", "sg-db の受信: tcp/5432 from sg-api")),
    ...api.flatMap((a) =>
      range(3).map((s) => rel("allow", a.id, `cache-s${s + 1}-p`, "tcp/6379", "sg-cache の受信: tcp/6379 from sg-api")),
    ),
    ...worker.map((w) => rel("allow", w.id, "db-main-w", "tcp/5432", "sg-db の受信: tcp/5432 from sg-worker")),
    ...worker.map((w) =>
      rel("attach", w.id, "vpce-prod-if", "SQS と SSM の呼び出し", "プライベート DNS が有効なエンドポイント"),
    ),
    rel("event", "sqs-ingest", "fn-ingest", "イベントソース（バッチ 10）", "イベントソースマッピング"),
    rel("allow", "fn-ingest", "db-main-w", "tcp/5432", "sg-db の受信: tcp/5432 from sg-fn"),
    rel("attach", "vpce-prod-if", "ecr-api", "ECR へ", "エンドポイントのサービス名 ecr.dkr"),
    rel("attach", "vpce-prod-s3", "s3-logs", "S3 へ（ゲートウェイ）", "エンドポイントのポリシー"),
    ...["db-main-r1", "db-main-r2"].map((r) =>
      rel("replicate", "db-main-w", r, "Aurora の複製", "クラスター main のリーダー"),
    ),
    ...range(3).map((s) =>
      rel(
        "replicate",
        `cache-s${s + 1}-p`,
        `cache-s${s + 1}-r`,
        "非同期レプリケーション",
        `シャード ${s + 1} のノード 2 つ`,
      ),
    ),
    ...["stg", "dev"].flatMap((id) => [
      ...["a", "c"].map((z) =>
        rel("request", `alb-${id}`, `i-${id}-web-${z}`, "TG web:80", `${id} のリスナーの転送先`),
      ),
      ...["a", "c"].map((z) => rel("allow", `i-${id}-web-${z}`, `db-${id}`, "tcp/5432", `sg-${id}-db の受信`)),
    ]),
    ...["a", "c"].flatMap((z) =>
      range(4).map((k) =>
        rel("attach", `i-log-${z}${pad2(k + 1)}`, "s3-logs", "ログの書き込み", "インスタンスロールの PutObject"),
      ),
    ),
    ...range(5).map((k) =>
      rel(
        "attach",
        `i-etl-${pad2(k + 1)}`,
        "s3-lake",
        "データレイクの読み書き",
        "インスタンスロールの GetObject・PutObject",
      ),
    ),
    ...range(5).map((k) =>
      rel("allow", `i-etl-${pad2(k + 1)}`, "rs-dwh", "tcp/5439", "sg-dwh の受信: tcp/5439 from sg-etl"),
    ),
    ...["prod", "stg", "dev", "shared", "log", "insp", "egress"].map((id) =>
      rel("attach", `vpc-${id}`, "tgw-0hub", "VPC アタッチメント", `tgw-attach-${id}`),
    ),
    ...[
      ["pcx-0ana", "prod", "ana"],
      ["pcx-0loga", "log", "ana"],
      ["pcx-0devsh", "dev", "shared"],
    ].flatMap(([pcx, a, b]) => [
      rel("attach", `vpc-${a}`, pcx, "ピアリング（要求側）", `${pcx} の RequesterVpcInfo`),
      rel("attach", pcx, `vpc-${b}`, "ピアリング（承諾側）", `${pcx} の AccepterVpcInfo`),
    ]),
    rel("attach", "tgw-0hub", "vpn-0dc", "VPN アタッチメント", "vpn-0dc の TransitGatewayId"),
    rel("attach", "vpn-0dc", "cgw-site1", "IPsec トンネル 2 本", "vpn-0dc の CustomerGatewayId"),
    rel("attach", "tgw-0hub", "dxgw-0dc", "DX ゲートウェイの関連付け", "許可するプレフィックス 10.0.0.0/8"),
    rel("attach", "dxgw-0dc", "dx-router", "トランジット VIF · 10 Gbps", "dxvif-0site1（VLAN 3001）"),
  ];

  // VPC の id は vpc- を付ける（関係とそろえる）
  for (const v of [prod, stg, dev, shared, logging, inspect, analytics, egress]) v.id = `vpc-${v.id}`;

  const AWS_SAMPLE_LARGE = {
    label: "見本: webco の AWS（大規模・架空）",
    collectedAt: "2026-11-15",
    account: { id: "444455556666", label: "webco-platform" },
    region: { id: "ap-northeast-1", label: "アジアパシフィック（東京）" },
    outside: [{ id: "users", service: "users", label: "利用者", sub: "インターネット" }],
    global: [
      { id: "Z1EXAMPLE", service: "route53", label: "example.com", sub: "ホストゾーン（公開）" },
      { id: "waf-cf", service: "waf", label: "web-acl", sub: "WAF（CloudFront 用）" },
      { id: "E3EXAMPLE", service: "cloudfront", label: "www.example.com", sub: "d222222abcdef8.cloudfront.net" },
    ],
    regional: [
      { id: "s3-assets", service: "s3", label: "webco-static-assets", sub: "S3 バケット" },
      { id: "s3-logs", service: "s3", label: "webco-logs", sub: "S3 バケット" },
      { id: "s3-lake", service: "s3", label: "webco-lake", sub: "S3 バケット" },
      { id: "sqs-ingest", service: "sqs", label: "ingest-events", sub: "SQS 標準キュー" },
      { id: "ecr-api", service: "ecr", label: "webco/api", sub: "ECR リポジトリ" },
    ],
    vpcs: [prod, stg, dev, shared, logging, inspect, analytics, egress],
    hub: [
      {
        id: "tgw-0hub",
        service: "tgw",
        label: "tgw-0hub",
        sub: "Transit Gateway · ASN 64512",
        routeTables: [
          {
            id: "tgw-rtb-0prod",
            associations: ["vpc-prod", "vpc-stg", "vpc-dev", "vpc-shared", "vpc-log"],
            routes: [
              ["10.10.0.0/16", "vpc-prod"],
              ["10.11.0.0/16", "vpc-stg"],
              ["10.12.0.0/16", "vpc-dev"],
              ["10.20.0.0/16", "vpc-shared"],
              ["10.21.0.0/16", "vpc-log"],
              ["172.16.0.0/12", "dxgw-0dc"],
              ["0.0.0.0/0", "vpc-egress"],
            ],
          },
          {
            id: "tgw-rtb-0edge",
            associations: ["vpc-egress", "vpc-insp", "vpn-0dc", "dxgw-0dc"],
            routes: [
              ["10.0.0.0/8", "vpc-insp"],
              ["172.16.0.0/12", "vpn-0dc"],
            ],
          },
        ],
      },
      { id: "pcx-0ana", service: "peering", label: "pcx-0ana", sub: "VPC ピアリング（prod ↔ analytics）" },
      { id: "pcx-0loga", service: "peering", label: "pcx-0loga", sub: "VPC ピアリング（logging ↔ analytics）" },
      { id: "pcx-0devsh", service: "peering", label: "pcx-0devsh", sub: "VPC ピアリング（dev ↔ shared）" },
      { id: "vpn-0dc", service: "vpn", label: "vpn-0dc", sub: "Site-to-Site VPN · トンネル 2 本" },
      { id: "dxgw-0dc", service: "dx", label: "dxgw-0dc", sub: "Direct Connect ゲートウェイ" },
    ],
    onprem: {
      id: "site1",
      label: "webco 東京 DC",
      resources: [
        { id: "cgw-site1", service: "cgw", label: "site1-edge-01", sub: "カスタマーゲートウェイ · 198.51.100.2" },
        { id: "dx-router", service: "router", label: "site1-edge-02", sub: "DX のルーター · VLAN 3001" },
      ],
    },
    relations,
  };

  root.AWS_SAMPLE_LARGE = AWS_SAMPLE_LARGE;
})(typeof window !== "undefined" ? window : globalThis);
