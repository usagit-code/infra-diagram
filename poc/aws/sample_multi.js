/* AWS 構成の見本（架空の webco）: 2 アカウント・2 リージョン。値はすべて架空で、アカウント ID は AWS の文書の例。
 * 描くもの: 本番のアカウント（webco-prod）は東京に本番の VPC、オレゴンに DR の VPC を持ち、Route 53 のフェイルオーバーで切り替える。
 * Aurora Global Database・DynamoDB のグローバルテーブル・S3 のクロスリージョンレプリケーションで東京からオレゴンへ複製する。
 * ネットワークのアカウント（webco-network）は東京とオレゴンの Transit Gateway を RAM で本番のアカウントへ共有し、TGW ピアリングで結ぶ。
 * 東京は検査の VPC（Network Firewall・NAT ゲートウェイ）を通してインターネットへ出し、Direct Connect で社内の DC へつなぐ。 */
(function (root) {
  "use strict";

  /** 2 AZ・3 層の VPC の骨組み（サブネットとルートテーブル）。資源と縁は呼び出し側で足す */
  const vpc = (id, label, cidr, b, azs, routes) => ({
    id,
    label,
    cidr,
    azs,
    tiers: [
      { id: "public", label: "パブリック", public: true },
      { id: "app", label: "アプリ（プライベート）" },
      { id: "data", label: "データ（隔離）" },
    ],
    subnets: ["public", "app", "data"].flatMap((t, ti) =>
      azs.map((az, ai) => ({
        id: `subnet-${id.slice(4)}-${t}-${az.slice(-1)}`,
        name: `${label}-${t}-${az.slice(-1)}`,
        tier: t,
        az,
        cidr: `10.${b}.${ti * 16 + ai * 8}.0/21`,
        routeTable: t === "public" ? `rtb-${id.slice(4)}-pub` : `rtb-${id.slice(4)}-priv`,
      })),
    ),
    routeTables: [
      {
        id: `rtb-${id.slice(4)}-pub`,
        routes: [
          [cidr, "local"],
          ["0.0.0.0/0", `igw-${id.slice(4)}`],
        ],
      },
      { id: `rtb-${id.slice(4)}-priv`, routes: [[cidr, "local"], ...routes] },
    ],
  });
  const sub = (v, t, az) => `subnet-${v}-${t}-${az.slice(-1)}`;

  const TYO = ["ap-northeast-1a", "ap-northeast-1c"];
  const PDX = ["us-west-2a", "us-west-2b"];

  const prod = vpc("vpc-0prod", "prod", "10.0.0.0/16", 0, TYO, [
    ["10.1.0.0/16", "tgw-0site1"],
    ["172.16.0.0/12", "tgw-0site1"],
  ]);
  prod.edge = [{ id: "igw-0prod", service: "igw", label: "igw-0prod", sub: "インターネットゲートウェイ" }];
  prod.resources = [
    {
      id: "alb-site1",
      service: "alb",
      label: "web-alb",
      sub: "インターネット向け",
      span: { tier: "public", azs: TYO },
    },
    { id: "ec2-site1-a", service: "ec2", label: "web-1a", sub: "m7g.large", subnet: sub("0prod", "app", TYO[0]) },
    { id: "ec2-site1-c", service: "ec2", label: "web-1c", sub: "m7g.large", subnet: sub("0prod", "app", TYO[1]) },
    {
      id: "aurora-site1",
      service: "rds",
      label: "orders-primary",
      sub: "Aurora PostgreSQL · ライター",
      subnet: sub("0prod", "data", TYO[0]),
    },
    {
      id: "aurora-site1-r",
      service: "rds",
      label: "orders-reader",
      sub: "Aurora PostgreSQL · リーダー",
      subnet: sub("0prod", "data", TYO[1]),
    },
  ];

  const dr = vpc("vpc-0dr", "dr", "10.1.0.0/16", 1, PDX, [
    ["10.0.0.0/16", "tgw-0pdx"],
    ["172.16.0.0/12", "tgw-0pdx"],
  ]);
  dr.edge = [{ id: "igw-0dr", service: "igw", label: "igw-0dr", sub: "インターネットゲートウェイ" }];
  dr.resources = [
    {
      id: "alb-pdx",
      service: "alb",
      label: "web-alb-dr",
      sub: "インターネット向け",
      span: { tier: "public", azs: PDX },
    },
    { id: "ec2-pdx-a", service: "ec2", label: "web-2a", sub: "m7g.large", subnet: sub("0dr", "app", PDX[0]) },
    {
      id: "aurora-pdx",
      service: "rds",
      label: "orders-secondary",
      sub: "Aurora PostgreSQL · セカンダリ",
      subnet: sub("0dr", "data", PDX[0]),
    },
  ];

  /** 検査の VPC: 1 AZ・2 層。インターネットへの出口（NAT ゲートウェイ）の前に Network Firewall を置く */
  const insp = {
    id: "vpc-0insp",
    label: "inspection",
    cidr: "10.100.0.0/16",
    azs: ["ap-northeast-1a"],
    tiers: [
      { id: "public", label: "パブリック", public: true },
      { id: "fw", label: "ファイアウォール" },
    ],
    subnets: [
      {
        id: "subnet-insp-pub",
        name: "insp-public-a",
        tier: "public",
        az: "ap-northeast-1a",
        cidr: "10.100.0.0/24",
        routeTable: "rtb-insp-pub",
      },
      {
        id: "subnet-insp-fw",
        name: "insp-fw-a",
        tier: "fw",
        az: "ap-northeast-1a",
        cidr: "10.100.1.0/24",
        routeTable: "rtb-insp-fw",
      },
    ],
    routeTables: [
      {
        id: "rtb-insp-pub",
        routes: [
          ["10.100.0.0/16", "local"],
          ["0.0.0.0/0", "igw-0insp"],
        ],
      },
      {
        id: "rtb-insp-fw",
        routes: [
          ["10.100.0.0/16", "local"],
          ["0.0.0.0/0", "nat-insp"],
        ],
      },
    ],
    edge: [{ id: "igw-0insp", service: "igw", label: "igw-0insp", sub: "インターネットゲートウェイ" }],
    resources: [
      { id: "nat-insp", service: "nat", label: "nat-insp-a", sub: "NAT ゲートウェイ", subnet: "subnet-insp-pub" },
      { id: "nfw-insp", service: "netfw", label: "egress-fw", sub: "Network Firewall", subnet: "subnet-insp-fw" },
    ],
  };

  const AWS_SAMPLE_MULTI = {
    label: "見本: webco の 2 アカウント・2 リージョン（架空）",
    collectedAt: "2026-11-15",
    outside: [{ id: "users", service: "users", label: "利用者", sub: "インターネット" }],
    accounts: [
      {
        id: "111122223333",
        label: "webco-prod",
        global: [
          {
            id: "Z0EXAMPLE",
            service: "route53",
            label: "example.com",
            sub: "ホストゾーン（公開）",
            attrs: { records: "www A（フェイルオーバー）→ web-alb（プライマリ）・web-alb-dr（セカンダリ）" },
          },
          { id: "E0EXAMPLE", service: "cloudfront", label: "static.example.com", sub: "ディストリビューション" },
        ],
        regions: [
          {
            id: "ap-northeast-1",
            label: "アジアパシフィック（東京）",
            regional: [
              { id: "s3-site1", service: "s3", label: "webco-assets-site1", sub: "静的ファイル" },
              { id: "ddb-site1", service: "dynamodb", label: "sessions", sub: "グローバルテーブル（東京）" },
            ],
            vpcs: [prod],
          },
          {
            id: "us-west-2",
            label: "米国西部（オレゴン）",
            regional: [
              { id: "s3-pdx", service: "s3", label: "webco-assets-pdx", sub: "レプリカ" },
              { id: "ddb-pdx", service: "dynamodb", label: "sessions", sub: "グローバルテーブル（オレゴン）" },
            ],
            vpcs: [dr],
          },
        ],
      },
      {
        id: "444455556666",
        label: "webco-network",
        regions: [
          {
            id: "ap-northeast-1",
            label: "アジアパシフィック（東京）",
            hub: [
              {
                id: "tgw-0site1",
                service: "tgw",
                label: "tgw-0site1",
                sub: "Transit Gateway · ASN 64512",
                sharedWith: ["111122223333"],
                attrs: { ram: "webco-tgw-share（111122223333 へ共有）" },
                routeTables: [
                  {
                    id: "tgw-rtb-site1",
                    routes: [
                      ["10.0.0.0/16", "vpc-0prod"],
                      ["10.1.0.0/16", "tgw-0pdx"],
                      ["172.16.0.0/12", "dxgw-0site1"],
                      ["0.0.0.0/0", "vpc-0insp"],
                    ],
                    associations: ["vpc-0prod", "vpc-0insp", "dxgw-0site1", "tgw-0pdx"],
                  },
                ],
              },
              {
                id: "dxgw-0site1",
                service: "dx",
                label: "dxgw-0site1",
                sub: "Direct Connect ゲートウェイ",
                attrs: { bgpAsn: "64513", vif: "トランジット VIF（VLAN 3001）" },
              },
            ],
            vpcs: [insp],
          },
          {
            id: "us-west-2",
            label: "米国西部（オレゴン）",
            hub: [
              {
                id: "tgw-0pdx",
                service: "tgw",
                label: "tgw-0pdx",
                sub: "Transit Gateway · ASN 64514",
                sharedWith: ["111122223333"],
                attrs: { ram: "webco-tgw-share（111122223333 へ共有）" },
              },
            ],
          },
        ],
      },
    ],
    onprem: {
      id: "site1",
      label: "webco 東京 DC",
      resources: [
        {
          id: "dx-router",
          service: "router",
          label: "site1-edge-02",
          sub: "DX のルーター · VLAN 3001",
          attrs: { bgpAsn: "65010" },
        },
      ],
    },

    /** 関係。経路（route）はルートテーブルから作るので、ここには書かない。basis は「どの設定の値か」 */
    relations: [
      { kind: "request", from: "users", to: "Z0EXAMPLE", label: "名前解決", basis: "利用者の入口" },
      {
        kind: "request",
        from: "Z0EXAMPLE",
        to: "alb-site1",
        label: "www（プライマリ）",
        basis: "Route 53 のフェイルオーバーレコード（PRIMARY）",
      },
      {
        kind: "request",
        from: "Z0EXAMPLE",
        to: "alb-pdx",
        label: "www（セカンダリ）",
        basis: "Route 53 のフェイルオーバーレコード（SECONDARY）",
      },
      {
        kind: "request",
        from: "Z0EXAMPLE",
        to: "E0EXAMPLE",
        label: "static（エイリアス）",
        basis: "Route 53 のエイリアスレコード",
      },
      { kind: "request", from: "E0EXAMPLE", to: "s3-site1", label: "オリジン", basis: "CloudFront のオリジン（OAC）" },
      { kind: "request", from: "alb-site1", to: "ec2-site1-a", label: "HTTP 8080", basis: "ターゲットグループ web-tg" },
      { kind: "request", from: "alb-site1", to: "ec2-site1-c", label: "HTTP 8080", basis: "ターゲットグループ web-tg" },
      {
        kind: "request",
        from: "ec2-site1-a",
        to: "aurora-site1",
        label: "5432",
        basis: "アプリの接続先（クラスターのエンドポイント）",
      },
      {
        kind: "request",
        from: "ec2-site1-c",
        to: "aurora-site1",
        label: "5432",
        basis: "アプリの接続先（クラスターのエンドポイント）",
      },
      { kind: "request", from: "ec2-site1-a", to: "ddb-site1", label: "セッション", basis: "アプリの接続先" },
      { kind: "request", from: "alb-pdx", to: "ec2-pdx-a", label: "HTTP 8080", basis: "ターゲットグループ web-tg-dr" },
      { kind: "request", from: "ec2-pdx-a", to: "aurora-pdx", label: "5432", basis: "アプリの接続先（読み取り）" },
      { kind: "request", from: "ec2-pdx-a", to: "ddb-pdx", label: "セッション", basis: "アプリの接続先" },
      {
        kind: "replicate",
        from: "aurora-site1",
        to: "aurora-site1-r",
        label: "クラスター内",
        basis: "Aurora のクラスターのメンバー",
      },
      {
        kind: "replicate",
        from: "aurora-site1",
        to: "aurora-pdx",
        label: "Global Database",
        basis: "Aurora Global Database orders-global",
      },
      {
        kind: "replicate",
        from: "ddb-site1",
        to: "ddb-pdx",
        label: "グローバルテーブル",
        basis: "DynamoDB のレプリカ（us-west-2）",
      },
      { kind: "replicate", from: "s3-site1", to: "s3-pdx", label: "CRR", basis: "S3 のレプリケーションルール" },
      {
        kind: "attach",
        from: "tgw-0site1",
        to: "vpc-0prod",
        label: "アタッチメント",
        basis: "tgw-attach-prod（RAM 共有を受けて 111122223333 が作成）",
      },
      {
        kind: "attach",
        from: "tgw-0site1",
        to: "vpc-0insp",
        label: "アタッチメント",
        basis: "tgw-attach-insp（アプライアンスモード）",
      },
      {
        kind: "attach",
        from: "tgw-0pdx",
        to: "vpc-0dr",
        label: "アタッチメント",
        basis: "tgw-attach-dr（RAM 共有を受けて 111122223333 が作成）",
      },
      { kind: "attach", from: "tgw-0site1", to: "tgw-0pdx", label: "TGW ピアリング", basis: "tgw-attach-peer-pdx" },
      {
        kind: "attach",
        from: "tgw-0site1",
        to: "dxgw-0site1",
        label: "DX ゲートウェイの関連付け",
        basis: "許可するプレフィックス 10.0.0.0/8",
      },
      {
        kind: "attach",
        from: "dxgw-0site1",
        to: "dx-router",
        label: "トランジット VIF",
        basis: "dxvif-0site1（VLAN 3001・BGP 65010）",
      },
    ],
  };
  root.AWS_SAMPLE_MULTI = AWS_SAMPLE_MULTI;
})(typeof window !== "undefined" ? window : globalThis);
