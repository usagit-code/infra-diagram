"""AWS の公式アイコン（AWS Architecture Icons の Asset Package）から、図で使う分だけを poc/aws/icons.js に書き出す。

python3 poc/aws/make_icons.py <展開した Asset Package のフォルダ>

Asset Package は https://aws.amazon.com/architecture/icons/ から取る（「We allow customers and partners to use these toolkits
and assets to create architecture diagrams.」）。四半期ごとに版が上がるので、版を上げたら RELEASE を直して作り直す（DS-PROCESS-023）。
SVG だけを使う（DS-CHART-031）。スクリプト・外部の参照を含む SVG は書き出さずに止める。
"""

from __future__ import annotations

import base64
import json
import re
import sys
from pathlib import Path

RELEASE = "07312026"
OUT = Path(__file__).resolve().parent / "icons.js"
_A = f"Architecture-Service-Icons_{RELEASE}"
_R = f"Resource-Icons_{RELEASE}"
_G = f"Architecture-Group-Icons_{RELEASE}"
_NET = f"{_R}/Res_Networking-Content-Delivery"

#: 画面と draw.io で使う名前 → パッケージの中のパス。サービスは Architecture-Service（48）、VPC の中の資源は Resource（48）
ICONS: dict[str, str] = {
    "users": f"{_R}/Res_General-Icons/Res_48_Light/Res_Users_48_Light.svg",
    "users-dark": f"{_R}/Res_General-Icons/Res_48_Dark/Res_Users_48_Dark.svg",
    "route53": f"{_A}/Arch_Networking-Content-Delivery/48/Arch_Amazon-Route-53_48.svg",
    "cloudfront": f"{_A}/Arch_Networking-Content-Delivery/48/Arch_Amazon-CloudFront_48.svg",
    "waf": f"{_A}/Arch_Security-Identity/48/Arch_AWS-WAF_48.svg",
    "s3": f"{_A}/Arch_Storage/48/Arch_Amazon-Simple-Storage-Service_48.svg",
    "sqs": f"{_A}/Arch_Application-Integration/48/Arch_Amazon-Simple-Queue-Service_48.svg",
    "ecr": f"{_A}/Arch_Containers/48/Arch_Amazon-Elastic-Container-Registry_48.svg",
    "lambda": f"{_A}/Arch_Compute/48/Arch_AWS-Lambda_48.svg",
    "rds": f"{_A}/Arch_Databases/48/Arch_Amazon-RDS_48.svg",
    "elasticache": f"{_A}/Arch_Databases/48/Arch_Amazon-ElastiCache_48.svg",
    "redshift": f"{_A}/Arch_Analytics/48/Arch_Amazon-Redshift_48.svg",
    "tgw": f"{_A}/Arch_Networking-Content-Delivery/48/Arch_AWS-Transit-Gateway_48.svg",
    "vpn": f"{_A}/Arch_Networking-Content-Delivery/48/Arch_AWS-Site-to-Site-VPN_48.svg",
    "ec2": f"{_R}/Res_Compute/Res_Amazon-EC2_Instance_48.svg",
    "fargate": f"{_R}/Res_Containers/Res_Amazon-Elastic-Container-Service_Task_48.svg",
    "igw": f"{_NET}/Res_Amazon-VPC_Internet-Gateway_48.svg",
    "nat": f"{_NET}/Res_Amazon-VPC_NAT-Gateway_48.svg",
    "vpce": f"{_NET}/Res_Amazon-VPC_Endpoints_48.svg",
    "alb": f"{_NET}/Res_Elastic-Load-Balancing_Application-Load-Balancer_48.svg",
    "resolver": f"{_NET}/Res_Amazon-Route-53_Resolver_48.svg",
    "peering": f"{_NET}/Res_Amazon-VPC_Peering-Connection_48.svg",
    "dx": f"{_NET}/Res_AWS-Direct-Connect_Gateway_48.svg",
    "cgw": f"{_NET}/Res_Amazon-VPC_Customer-Gateway_48.svg",
    "router": f"{_NET}/Res_Amazon-VPC_Router_48.svg",
    "apigw": f"{_A}/Arch_Networking-Content-Delivery/48/Arch_Amazon-API-Gateway_48.svg",
    "dynamodb": f"{_A}/Arch_Databases/48/Arch_Amazon-DynamoDB_48.svg",
    "eventbridge": f"{_A}/Arch_Application-Integration/48/Arch_Amazon-EventBridge_48.svg",
    "sns": f"{_A}/Arch_Application-Integration/48/Arch_Amazon-Simple-Notification-Service_48.svg",
    "sfn": f"{_A}/Arch_Application-Integration/48/Arch_AWS-Step-Functions_48.svg",
    "cognito": f"{_A}/Arch_Security-Identity/48/Arch_Amazon-Cognito_48.svg",
    "nlb": f"{_NET}/Res_Elastic-Load-Balancing_Network-Load-Balancer_48.svg",
    "rdsproxy": f"{_R}/Res_Databases/Res_Amazon-RDS-Proxy-Instance_48.svg",
    "kinesis": f"{_A}/Arch_Analytics/48/Arch_Amazon-Kinesis-Data-Streams_48.svg",
    "eks": f"{_A}/Arch_Containers/48/Arch_Amazon-Elastic-Kubernetes-Service_48.svg",
    "efs": f"{_A}/Arch_Storage/48/Arch_Amazon-EFS_48.svg",
    "netfw": f"{_R}/Res_Security-Identity/Res_AWS-Network-Firewall_Endpoints_48.svg",
    "gwlb": f"{_NET}/Res_Elastic-Load-Balancing_Gateway-Load-Balancer_48.svg",
    "cloudwan": f"{_A}/Arch_Networking-Content-Delivery/48/Arch_AWS-Cloud-WAN_48.svg",
    "lattice": f"{_A}/Arch_Networking-Content-Delivery/48/Arch_Amazon-VPC-Lattice_48.svg",
    # グループ（32）。AZ はアイコンを持たない（破線の枠だけ）
    "g-account": f"{_G}/AWS-Account_32.svg",
    "g-region": f"{_G}/Region_32.svg",
    "g-vpc": f"{_G}/Virtual-private-cloud-VPC_32.svg",
    "g-public": f"{_G}/Public-subnet_32.svg",
    "g-private": f"{_G}/Private-subnet_32.svg",
    "g-onprem": f"{_G}/Corporate-data-center_32.svg",
}

_UNSAFE = re.compile(r"<script|\bon[a-z]+\s*=|(?:xlink:)?href\s*=\s*[\"'](?!#)|<foreignObject", re.IGNORECASE)


def load(root: Path, rel: str) -> str:
    """SVG を読み、XML 宣言を落とす。スクリプト・イベント属性・外部の参照があれば止める。"""
    text = (root / rel).read_text(encoding="utf-8")
    if _UNSAFE.search(text):
        raise SystemExit(f"{rel}: スクリプトか外部の参照を含む SVG は使わない")
    return re.sub(r"^<\?xml[^>]*>\s*", "", text)


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("使い方: python3 poc/aws/make_icons.py <展開した Asset Package のフォルダ>")
    root = Path(sys.argv[1])
    uris = {
        key: "data:image/svg+xml;base64," + base64.b64encode(load(root, rel).encode("utf-8")).decode("ascii")
        for key, rel in ICONS.items()
    }
    body = json.dumps(uris, ensure_ascii=False, indent=0, sort_keys=True)
    OUT.write_text(
        "/* AWS Architecture Icons（Asset Package の版 "
        f"{RELEASE}）から make_icons.py で作った。手で直さない。\n"
        " * 利用の条件: https://aws.amazon.com/architecture/icons/（構成図を作るために使ってよい） */\n"
        f'window.AWS_ICONS_RELEASE = "{RELEASE}";\n'
        f"window.AWS_ICONS = {body};\n",
        encoding="utf-8",
        newline="\n",
    )
    print(f"{OUT} {len(uris)} 個")


if __name__ == "__main__":
    main()
