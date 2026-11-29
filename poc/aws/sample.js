/* AWS 構成の見本（架空の webco）。利用者が加工済みのデータを渡す想定の形で、値はすべて架空。
 * アカウント ID は AWS の文書の例 111122223333、公開の IP は文書用の範囲（RFC 5737）。
 * 描くもの: 利用者 → Route 53 → CloudFront（WAF）→ ALB → EC2 / Fargate → RDS・ElastiCache の 3 層を 3 AZ に置き、
 * NAT ゲートウェイ・ゲートウェイ型とインターフェース型の VPC エンドポイント・Lambda と SQS、共有サービスの VPC、
 * 分析の VPC（ピアリング）、Transit Gateway・Site-to-Site VPN・Direct Connect で社内の DC（netdiagram の webco 東京 DC）へ。 */
(function (root) {
  "use strict";

  const AZ = ["ap-northeast-1a", "ap-northeast-1c", "ap-northeast-1d"];

  const AWS_SAMPLE = {
    label: "見本: webco の AWS（架空）",
    collectedAt: "2026-11-15",
    account: { id: "111122223333", label: "webco-prod" },
    region: { id: "ap-northeast-1", label: "アジアパシフィック（東京）" },

    /** AWS の外（利用者） */
    outside: [{ id: "users", service: "users", label: "利用者", sub: "インターネット" }],
    /** リージョンに属さないサービス */
    global: [
      {
        id: "Z0EXAMPLE",
        service: "route53",
        label: "example.com",
        sub: "ホストゾーン（公開）",
        attrs: { records: "www A（エイリアス）→ CloudFront" },
      },
      {
        id: "waf-web",
        service: "waf",
        label: "web-acl",
        sub: "WAF（CloudFront 用）",
        attrs: { rules: "AWSManagedRulesCommonRuleSet・レート制限 2,000/5 分" },
      },
      {
        id: "E2EXAMPLE",
        service: "cloudfront",
        label: "www.example.com",
        sub: "d111111abcdef8.cloudfront.net",
        attrs: { behaviors: "/static/* → S3、/* → ALB" },
      },
    ],
    /** リージョンのサービスのうち VPC の外にあるもの */
    regional: [
      {
        id: "s3-assets",
        service: "s3",
        label: "webco-static-assets",
        sub: "S3 バケット",
        attrs: { access: "CloudFront の OAC だけ" },
      },
      {
        id: "s3-logs",
        service: "s3",
        label: "webco-logs",
        sub: "S3 バケット",
        attrs: { lifecycle: "90 日で Glacier" },
      },
      { id: "sqs-orders", service: "sqs", label: "order-events", sub: "SQS 標準キュー" },
      { id: "ecr-api", service: "ecr", label: "webco/api", sub: "ECR リポジトリ" },
    ],

    vpcs: [
      {
        id: "vpc-0prod",
        label: "prod",
        cidr: "10.10.0.0/16",
        azs: AZ,
        tiers: [
          { id: "public", label: "パブリック", public: true },
          { id: "app", label: "アプリ（プライベート）" },
          { id: "data", label: "データ（隔離）" },
        ],
        subnets: [
          {
            id: "subnet-0pa",
            name: "prod-public-a",
            tier: "public",
            az: AZ[0],
            cidr: "10.10.0.0/24",
            routeTable: "rtb-0pub",
          },
          {
            id: "subnet-0pc",
            name: "prod-public-c",
            tier: "public",
            az: AZ[1],
            cidr: "10.10.1.0/24",
            routeTable: "rtb-0pub",
          },
          {
            id: "subnet-0pd",
            name: "prod-public-d",
            tier: "public",
            az: AZ[2],
            cidr: "10.10.2.0/24",
            routeTable: "rtb-0pub",
          },
          {
            id: "subnet-0aa",
            name: "prod-app-a",
            tier: "app",
            az: AZ[0],
            cidr: "10.10.10.0/24",
            routeTable: "rtb-0app-a",
          },
          {
            id: "subnet-0ac",
            name: "prod-app-c",
            tier: "app",
            az: AZ[1],
            cidr: "10.10.11.0/24",
            routeTable: "rtb-0app-c",
          },
          {
            id: "subnet-0ad",
            name: "prod-app-d",
            tier: "app",
            az: AZ[2],
            cidr: "10.10.12.0/24",
            routeTable: "rtb-0app-d",
          },
          {
            id: "subnet-0da",
            name: "prod-data-a",
            tier: "data",
            az: AZ[0],
            cidr: "10.10.20.0/24",
            routeTable: "rtb-0data",
          },
          {
            id: "subnet-0dc",
            name: "prod-data-c",
            tier: "data",
            az: AZ[1],
            cidr: "10.10.21.0/24",
            routeTable: "rtb-0data",
          },
          {
            id: "subnet-0dd",
            name: "prod-data-d",
            tier: "data",
            az: AZ[2],
            cidr: "10.10.22.0/24",
            routeTable: "rtb-0data",
          },
        ],
        routeTables: [
          {
            id: "rtb-0pub",
            routes: [
              ["10.10.0.0/16", "local"],
              ["0.0.0.0/0", "igw-0prod"],
            ],
          },
          ...["a", "c", "d"].map((z) => ({
            id: `rtb-0app-${z}`,
            routes: [
              ["10.10.0.0/16", "local"],
              ["0.0.0.0/0", `nat-0${z}`],
              ["10.20.0.0/16", "tgw-0hub"],
              ["172.16.0.0/12", "tgw-0hub"],
              ["10.30.0.0/16", "pcx-0ana"],
              ["pl-s3（S3 のプレフィックスリスト）", "vpce-0s3"],
            ],
          })),
          { id: "rtb-0data", routes: [["10.10.0.0/16", "local"]] },
        ],
        /** VPC の縁に付くもの（サブネットに入らない） */
        edge: [
          { id: "igw-0prod", service: "igw", label: "igw-0prod", sub: "インターネットゲートウェイ" },
          { id: "vpce-0s3", service: "vpce", label: "S3 ゲートウェイ", sub: "VPC エンドポイント（ゲートウェイ）" },
        ],
        resources: [
          {
            id: "alb-web",
            service: "alb",
            label: "web-alb",
            sub: "ALB（インターネット向け）",
            span: { tier: "public", azs: AZ },
            attrs: {
              dns: "web-alb-1234567890.ap-northeast-1.elb.amazonaws.com",
              listeners: "443/HTTPS（80 は 443 へ転送）",
              sg: "sg-0alb",
            },
          },
          ...["a", "c", "d"].map((z, i) => ({
            id: `nat-0${z}`,
            service: "nat",
            label: `nat-0${z}`,
            sub: `NAT ゲートウェイ · 203.0.113.${21 + i}`,
            subnet: `subnet-0p${z}`,
            attrs: { publicIp: `203.0.113.${21 + i}`, privateIp: `10.10.${i}.10` },
          })),
          {
            id: "vpce-0ecr",
            service: "vpce-if",
            label: "ecr.api・ecr.dkr・logs",
            sub: "VPC エンドポイント（インターフェース）",
            span: { tier: "app", azs: AZ.slice(0, 2) },
            attrs: { privateDns: "有効", sg: "sg-0vpce" },
          },
          {
            id: "fn-order",
            service: "lambda",
            label: "order-worker",
            sub: "Lambda（VPC 内）",
            span: { tier: "app", azs: AZ },
            attrs: { runtime: "python3.13", memory: "512 MB", sg: "sg-0fn" },
          },
          ...["a", "c", "d"].map((z, i) => ({
            id: `i-0web${z}`,
            service: "ec2",
            label: `web-0${i + 1}`,
            sub: `EC2 m7g.large · 10.10.${10 + i}.21`,
            subnet: `subnet-0a${z}`,
            attrs: { privateIp: `10.10.${10 + i}.21`, asg: "web-asg（最小 3・最大 9）", sg: "sg-0web" },
          })),
          ...["a", "c"].map((z, i) => ({
            id: `task-api-${z}`,
            service: "fargate",
            label: `api（タスク ${i + 1}）`,
            sub: `ECS Fargate · 10.10.${10 + i}.40`,
            subnet: `subnet-0a${z}`,
            attrs: {
              privateIp: `10.10.${10 + i}.40`,
              cluster: "prod",
              service: "api（希望数 2）",
              image: "webco/api:2026.11.14",
              sg: "sg-0api",
            },
          })),
          {
            id: "db-orders-1",
            service: "rds",
            label: "orders（プライマリ）",
            sub: "RDS PostgreSQL 17 · db.r7g.large",
            subnet: "subnet-0da",
            attrs: {
              endpoint: "orders.cluster-cexample.ap-northeast-1.rds.amazonaws.com:5432",
              multiAz: "有効（スタンバイは 1c）",
              sg: "sg-0db",
            },
          },
          {
            id: "db-orders-2",
            service: "rds",
            label: "orders（スタンバイ）",
            sub: "RDS Multi-AZ のスタンバイ",
            subnet: "subnet-0dc",
            attrs: { sg: "sg-0db" },
          },
          {
            id: "cache-1",
            service: "elasticache",
            label: "session（プライマリ）",
            sub: "ElastiCache Valkey 8 · cache.r7g.large",
            subnet: "subnet-0da",
            attrs: { port: "6379", sg: "sg-0cache" },
          },
          {
            id: "cache-2",
            service: "elasticache",
            label: "session（レプリカ）",
            sub: "ElastiCache のレプリカ",
            subnet: "subnet-0dc",
            attrs: { sg: "sg-0cache" },
          },
        ],
      },
      {
        id: "vpc-0shared",
        label: "shared-services",
        cidr: "10.20.0.0/16",
        azs: AZ.slice(0, 2),
        tiers: [{ id: "svc", label: "共有サービス（プライベート）" }],
        subnets: [
          {
            id: "subnet-0sa",
            name: "shared-svc-a",
            tier: "svc",
            az: AZ[0],
            cidr: "10.20.10.0/24",
            routeTable: "rtb-0shared",
          },
          {
            id: "subnet-0sc",
            name: "shared-svc-c",
            tier: "svc",
            az: AZ[1],
            cidr: "10.20.11.0/24",
            routeTable: "rtb-0shared",
          },
        ],
        routeTables: [
          {
            id: "rtb-0shared",
            routes: [
              ["10.20.0.0/16", "local"],
              ["0.0.0.0/0", "tgw-0hub"],
            ],
          },
        ],
        edge: [],
        resources: [
          {
            id: "rslvr-in",
            service: "resolver",
            label: "inbound-resolver",
            sub: "Route 53 Resolver（受信）",
            span: { tier: "svc", azs: AZ.slice(0, 2) },
            attrs: { ips: "10.20.10.53・10.20.11.53", purpose: "社内 DC から AWS の名前を引く" },
          },
          {
            id: "i-0ops",
            service: "ec2",
            label: "ops-01",
            sub: "EC2 t4g.medium · 10.20.10.30",
            subnet: "subnet-0sa",
            attrs: { privateIp: "10.20.10.30", role: "監視と運用（SSM で入る）", sg: "sg-0ops" },
          },
        ],
      },
      {
        id: "vpc-0ana",
        label: "analytics",
        cidr: "10.30.0.0/16",
        azs: AZ.slice(0, 1),
        tiers: [{ id: "etl", label: "分析（隔離）" }],
        subnets: [
          {
            id: "subnet-0ea",
            name: "analytics-a",
            tier: "etl",
            az: AZ[0],
            cidr: "10.30.10.0/24",
            routeTable: "rtb-0ana",
          },
        ],
        routeTables: [
          {
            id: "rtb-0ana",
            routes: [
              ["10.30.0.0/16", "local"],
              ["10.10.0.0/16", "pcx-0ana"],
            ],
          },
        ],
        edge: [],
        resources: [
          {
            id: "rs-dwh",
            service: "redshift",
            label: "dwh",
            sub: "Redshift ra3.xlplus × 2",
            subnet: "subnet-0ea",
            attrs: { port: "5439", sg: "sg-0dwh" },
          },
        ],
      },
    ],

    /** VPC の間・社内へつなぐもの（リージョンの下段） */
    hub: [
      {
        id: "tgw-0hub",
        service: "tgw",
        label: "tgw-0hub",
        sub: "Transit Gateway · ASN 64512",
        routeTables: [
          {
            id: "tgw-rtb-0main",
            associations: ["vpc-0prod", "vpc-0shared", "vpn-0dc", "dxgw-0dc"],
            routes: [
              ["10.10.0.0/16", "vpc-0prod"],
              ["10.20.0.0/16", "vpc-0shared"],
              ["172.16.0.0/12", "dxgw-0dc"],
              ["172.16.0.0/12（予備）", "vpn-0dc"],
            ],
          },
        ],
      },
      { id: "pcx-0ana", service: "peering", label: "pcx-0ana", sub: "VPC ピアリング（prod ↔ analytics）" },
      {
        id: "vpn-0dc",
        service: "vpn",
        label: "vpn-0dc",
        sub: "Site-to-Site VPN · トンネル 2 本",
        attrs: { routing: "BGP（相手 AS 65010）", tunnels: "169.254.10.0/30・169.254.10.4/30" },
      },
      {
        id: "dxgw-0dc",
        service: "dx",
        label: "dxgw-0dc",
        sub: "Direct Connect ゲートウェイ",
        attrs: { connection: "dxcon-0site1 10 Gbps（Equinix TY2）", allowedPrefixes: "10.10.0.0/16・10.20.0.0/16" },
      },
    ],

    /** 社内の DC（netdiagram のネットワーク図の webco 東京 DC と同じ機器名） */
    onprem: {
      id: "site1",
      label: "webco 東京 DC",
      resources: [
        {
          id: "cgw-site1",
          service: "cgw",
          label: "site1-edge-01",
          sub: "カスタマーゲートウェイ · 198.51.100.2",
          attrs: { bgpAsn: "65010", publicIp: "198.51.100.2" },
        },
        {
          id: "dx-router",
          service: "router",
          label: "site1-edge-02",
          sub: "DX のルーター · VLAN 3001",
          attrs: { bgpAsn: "65010", vif: "トランジット VIF（VLAN 3001）" },
        },
      ],
    },

    /** 関係。経路（route）はルートテーブルから作るので、ここには書かない。basis は「どの設定の値か」 */
    relations: [
      {
        kind: "request",
        from: "users",
        to: "Z0EXAMPLE",
        label: "名前解決 www.example.com",
        basis: "ホストゾーン Z0EXAMPLE の公開レコード",
      },
      {
        kind: "request",
        from: "Z0EXAMPLE",
        to: "E2EXAMPLE",
        label: "エイリアス A",
        basis: "レコード www の AliasTarget = d111111abcdef8.cloudfront.net",
      },
      {
        kind: "request",
        from: "users",
        to: "E2EXAMPLE",
        label: "HTTPS 443",
        basis: "CloudFront の代替ドメイン名 www.example.com",
      },
      {
        kind: "attach",
        from: "waf-web",
        to: "E2EXAMPLE",
        label: "web ACL の関連付け",
        basis: "ディストリビューション E2EXAMPLE の WebACLId",
      },
      {
        kind: "request",
        from: "E2EXAMPLE",
        to: "alb-web",
        label: "オリジン /*（HTTPS）",
        basis: "オリジン alb-origin のドメイン名 = ALB の DNS 名",
      },
      {
        kind: "request",
        from: "E2EXAMPLE",
        to: "s3-assets",
        label: "オリジン /static/*（OAC）",
        basis: "オリジン s3-origin・オリジンアクセスコントロール oac-0static",
      },
      ...["a", "c", "d"].map((z) => ({
        kind: "request",
        from: "alb-web",
        to: `i-0web${z}`,
        label: "TG web:80",
        basis: "リスナー 443 の既定の転送先 tg-web（インスタンス）",
      })),
      ...["a", "c"].map((z) => ({
        kind: "request",
        from: "alb-web",
        to: `task-api-${z}`,
        label: "TG api:8080（/api/*）",
        basis: "リスナー 443 のルール /api/* → tg-api（IP）",
      })),
      ...["a", "c", "d"].map((z) => ({
        kind: "allow",
        from: `i-0web${z}`,
        to: "db-orders-1",
        label: "tcp/5432",
        basis: "sg-0db の受信: tcp/5432 from sg-0web",
      })),
      ...["a", "c"].map((z) => ({
        kind: "allow",
        from: `task-api-${z}`,
        to: "db-orders-1",
        label: "tcp/5432",
        basis: "sg-0db の受信: tcp/5432 from sg-0api",
      })),
      ...["a", "c"].map((z) => ({
        kind: "allow",
        from: `task-api-${z}`,
        to: "cache-1",
        label: "tcp/6379",
        basis: "sg-0cache の受信: tcp/6379 from sg-0api",
      })),
      {
        kind: "allow",
        from: "fn-order",
        to: "db-orders-1",
        label: "tcp/5432",
        basis: "sg-0db の受信: tcp/5432 from sg-0fn",
      },
      {
        kind: "event",
        from: "sqs-orders",
        to: "fn-order",
        label: "イベントソース（バッチ 10）",
        basis: "イベントソースマッピング（order-events → order-worker）",
      },
      {
        kind: "attach",
        from: "task-api-a",
        to: "vpce-0ecr",
        label: "イメージの取得",
        basis: "プライベート DNS が有効な ecr.dkr のエンドポイント",
      },
      {
        kind: "attach",
        from: "vpce-0ecr",
        to: "ecr-api",
        label: "ECR へ",
        basis: "エンドポイントのサービス名 com.amazonaws.ap-northeast-1.ecr.dkr",
      },
      {
        kind: "attach",
        from: "vpce-0s3",
        to: "s3-logs",
        label: "S3 へ（ゲートウェイ）",
        basis: "エンドポイントのポリシー: webco-logs への PutObject",
      },
      {
        kind: "replicate",
        from: "db-orders-1",
        to: "db-orders-2",
        label: "同期レプリケーション",
        basis: "MultiAZ = true、SecondaryAvailabilityZone = 1c",
      },
      {
        kind: "replicate",
        from: "cache-1",
        to: "cache-2",
        label: "非同期レプリケーション",
        basis: "レプリケーショングループ session のノード 2 つ",
      },
      {
        kind: "attach",
        from: "vpc-0prod",
        to: "tgw-0hub",
        label: "VPC アタッチメント",
        basis: "tgw-attach-0prod（app のサブネット a・c・d）",
      },
      {
        kind: "attach",
        from: "vpc-0shared",
        to: "tgw-0hub",
        label: "VPC アタッチメント",
        basis: "tgw-attach-0shared（svc のサブネット a・c）",
      },
      {
        kind: "attach",
        from: "vpc-0prod",
        to: "pcx-0ana",
        label: "ピアリング（要求側）",
        basis: "pcx-0ana の RequesterVpcInfo",
      },
      {
        kind: "attach",
        from: "pcx-0ana",
        to: "vpc-0ana",
        label: "ピアリング（承諾側）",
        basis: "pcx-0ana の AccepterVpcInfo",
      },
      {
        kind: "attach",
        from: "tgw-0hub",
        to: "vpn-0dc",
        label: "VPN アタッチメント",
        basis: "vpn-0dc の TransitGatewayId",
      },
      {
        kind: "attach",
        from: "vpn-0dc",
        to: "cgw-site1",
        label: "IPsec トンネル 2 本",
        basis: "vpn-0dc の CustomerGatewayId = cgw-site1",
      },
      {
        kind: "attach",
        from: "tgw-0hub",
        to: "dxgw-0dc",
        label: "DX ゲートウェイの関連付け",
        basis: "許可するプレフィックス 10.10.0.0/16・10.20.0.0/16",
      },
      {
        kind: "attach",
        from: "dxgw-0dc",
        to: "dx-router",
        label: "トランジット VIF · 10 Gbps",
        basis: "dxvif-0site1（VLAN 3001、BGP 65010）",
      },
    ],
  };

  root.AWS_SAMPLE = AWS_SAMPLE;
})(typeof window !== "undefined" ? window : globalThis);
