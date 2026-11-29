/* AWS 構成の見本（架空の webco）: VPC の共有（RAM でサブネットを共有する）。値はすべて架空で、アカウント ID は AWS の文書の例。
 * ネットワークのアカウント（webco-network）が東京に共有の VPC を持ち、パブリック・アプリ・データのサブネットを本番のアカウント
 * （webco-prod）へ、アプリのサブネットをバッチのアカウント（webco-batch）へ共有する。本番は共有されたサブネットに ALB・EC2・RDS を、
 * バッチは EC2 を置く。インターネットへの出口（インターネットゲートウェイ・NAT ゲートウェイ）は VPC の持ち主のもの。 */
(function (root) {
  "use strict";

  const AZ = ["ap-northeast-1a", "ap-northeast-1c"];
  const PROD = "111122223333",
    BATCH = "777788889999";
  const SHARE = { public: [PROD], app: [PROD, BATCH], data: [PROD] };
  const TIER_NO = { public: 0, app: 1, data: 2 };

  const vpc = {
    id: "vpc-0share",
    label: "shared-site1",
    cidr: "10.2.0.0/16",
    azs: AZ,
    tiers: [
      { id: "public", label: "パブリック", public: true },
      { id: "app", label: "アプリ（プライベート）" },
      { id: "data", label: "データ（隔離）" },
    ],
    subnets: ["public", "app", "data"].flatMap((t) =>
      AZ.map((az, i) => ({
        id: `subnet-share-${t}-${az.slice(-1)}`,
        name: `shared-${t}-${az.slice(-1)}`,
        tier: t,
        az,
        cidr: `10.2.${TIER_NO[t] * 16 + i * 8}.0/21`,
        routeTable: t === "public" ? "rtb-share-pub" : "rtb-share-priv",
        sharedWith: SHARE[t],
      })),
    ),
    routeTables: [
      {
        id: "rtb-share-pub",
        routes: [
          ["10.2.0.0/16", "local"],
          ["0.0.0.0/0", "igw-0share"],
        ],
      },
      {
        id: "rtb-share-priv",
        routes: [
          ["10.2.0.0/16", "local"],
          ["0.0.0.0/0", "nat-share-a"],
        ],
      },
    ],
    edge: [{ id: "igw-0share", service: "igw", label: "igw-0share", sub: "インターネットゲートウェイ" }],
    resources: [
      {
        id: "nat-share-a",
        service: "nat",
        label: "nat-share-a",
        sub: "NAT ゲートウェイ",
        subnet: "subnet-share-public-a",
      },
      {
        id: "alb-prod",
        service: "alb",
        label: "web-alb",
        sub: "インターネット向け",
        account: PROD,
        span: { tier: "public", azs: AZ },
      },
      {
        id: "ec2-prod-a",
        service: "ec2",
        label: "web-1a",
        sub: "m7g.large",
        account: PROD,
        subnet: "subnet-share-app-a",
      },
      {
        id: "ec2-prod-c",
        service: "ec2",
        label: "web-1c",
        sub: "m7g.large",
        account: PROD,
        subnet: "subnet-share-app-c",
      },
      {
        id: "rds-prod",
        service: "rds",
        label: "orders-db",
        sub: "RDS for PostgreSQL",
        account: PROD,
        subnet: "subnet-share-data-a",
      },
      {
        id: "ec2-batch",
        service: "ec2",
        label: "batch-1a",
        sub: "c7g.xlarge",
        account: BATCH,
        subnet: "subnet-share-app-a",
      },
    ],
  };

  const AWS_SAMPLE_VPCSHARE = {
    label: "見本: webco の VPC の共有（架空）",
    collectedAt: "2026-11-15",
    outside: [{ id: "users", service: "users", label: "利用者", sub: "インターネット" }],
    accounts: [
      {
        id: "444455556666",
        label: "webco-network",
        regions: [{ id: "ap-northeast-1", label: "アジアパシフィック（東京）", vpcs: [vpc] }],
      },
      {
        id: PROD,
        label: "webco-prod",
        global: [{ id: "Z0EXAMPLE", service: "route53", label: "example.com", sub: "ホストゾーン（公開）" }],
        regions: [
          {
            id: "ap-northeast-1",
            label: "アジアパシフィック（東京）",
            regional: [{ id: "s3-prod", service: "s3", label: "webco-uploads", sub: "アップロード" }],
          },
        ],
      },
      {
        id: BATCH,
        label: "webco-batch",
        regions: [
          {
            id: "ap-northeast-1",
            label: "アジアパシフィック（東京）",
            regional: [{ id: "sqs-batch", service: "sqs", label: "jobs", sub: "標準キュー" }],
          },
        ],
      },
    ],

    /** 関係。経路（route）はルートテーブルから作るので、ここには書かない。basis は「どの設定の値か」 */
    relations: [
      { kind: "request", from: "users", to: "Z0EXAMPLE", label: "名前解決", basis: "利用者の入口" },
      {
        kind: "request",
        from: "Z0EXAMPLE",
        to: "alb-prod",
        label: "www（エイリアス）",
        basis: "Route 53 のエイリアスレコード",
      },
      { kind: "request", from: "alb-prod", to: "ec2-prod-a", label: "HTTP 8080", basis: "ターゲットグループ web-tg" },
      { kind: "request", from: "alb-prod", to: "ec2-prod-c", label: "HTTP 8080", basis: "ターゲットグループ web-tg" },
      { kind: "request", from: "ec2-prod-a", to: "rds-prod", label: "5432", basis: "アプリの接続先" },
      { kind: "request", from: "ec2-prod-c", to: "rds-prod", label: "5432", basis: "アプリの接続先" },
      { kind: "request", from: "ec2-prod-a", to: "s3-prod", label: "アップロード", basis: "IAM ロールのポリシー" },
      { kind: "request", from: "ec2-batch", to: "sqs-batch", label: "ジョブを受け取る", basis: "アプリの設定" },
      {
        kind: "request",
        from: "ec2-batch",
        to: "rds-prod",
        label: "5432（読み取り）",
        basis: "SG で許可（sg-0db ← batch の SG）",
      },
    ],
  };
  root.AWS_SAMPLE_VPCSHARE = AWS_SAMPLE_VPCSHARE;
})(typeof window !== "undefined" ? window : globalThis);
