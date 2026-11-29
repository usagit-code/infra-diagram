"""見本 webco（架空の Web サービス企業の東京 DC）の機器の出力を作る。

アドレスは文書用（RFC 5737: 192.0.2.0/24・198.51.100.0/24・203.0.113.0/24）と私用（RFC 1918）、
AS 番号は文書用（RFC 5398: 64496〜64511）と私用（64512〜）だけを使う。秘密の行は検査用のダミー
（`netdiagram` が生成物に出さないことをテストで確かめる）。

    uv run python samples/generate_webco.py   # samples/webco/ を作り直す
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

OUT = Path(__file__).parent / "webco"
DOMAIN = "example.net"
SECRET = "S3cr3t-DO-NOT-LEAK"


@dataclass(frozen=True, kw_only=True)
class End:
    host: str
    port: str  # 相手の LLDP に出る表記（短い形）


@dataclass(frozen=True, kw_only=True)
class Cable:
    a: End
    b: End


# --- 機器 --------------------------------------------------------------------------------
EDGES = ("site1-edge-01", "site1-edge-02")
FWS = ("site1-fw-01", "site1-fw-02")
CORES = ("site1-core-01", "site1-core-02")
LBS = ("site1-lb-01", "site1-lb-02")
TORS = ("site1-tor-01", "site1-tor-02")
SERVERS = (
    [(f"web-{i:02d}", f"10.2.0.{20 + i}") for i in range(1, 7)]
    + [(f"app-{i:02d}", f"10.2.1.{20 + i}") for i in range(1, 5)]
    + [(f"db-{i:02d}", f"10.3.0.{20 + i}") for i in range(1, 3)]
)

CABLES: list[Cable] = []


def cable(ah: str, ap: str, bh: str, bp: str) -> None:
    CABLES.append(Cable(a=End(host=ah, port=ap), b=End(host=bh, port=bp)))


# エッジ ↔ FW（フルメッシュ /31）
cable("site1-edge-01", "xe-0/0/0", "site1-fw-01", "xe-0/0/0")
cable("site1-edge-01", "xe-0/0/1", "site1-fw-02", "xe-0/0/0")
cable("site1-edge-02", "xe-0/0/0", "site1-fw-01", "xe-0/0/1")
cable("site1-edge-02", "xe-0/0/1", "site1-fw-02", "xe-0/0/1")
cable("site1-edge-01", "xe-0/0/2", "site1-edge-02", "xe-0/0/2")  # iBGP
cable("site1-fw-01", "xe-0/0/2", "site1-fw-02", "xe-0/0/2")  # HA
# FW ↔ コア
cable("site1-fw-01", "xe-0/0/3", "site1-core-01", "Eth1/51")
cable("site1-fw-01", "xe-0/0/4", "site1-core-02", "Eth1/51")
cable("site1-fw-02", "xe-0/0/3", "site1-core-01", "Eth1/52")
cable("site1-fw-02", "xe-0/0/4", "site1-core-02", "Eth1/52")
# コアの vPC peer-link（Po1）
cable("site1-core-01", "Eth1/49", "site1-core-02", "Eth1/49")
cable("site1-core-01", "Eth1/50", "site1-core-02", "Eth1/50")
# コア ↔ ToR（ToR は Po10 / Po20、コアは vPC）
cable("site1-core-01", "Eth1/1", "site1-tor-01", "Te1/1/1")
cable("site1-core-02", "Eth1/1", "site1-tor-01", "Te1/1/2")
cable("site1-core-01", "Eth1/2", "site1-tor-02", "Te1/1/1")
cable("site1-core-02", "Eth1/2", "site1-tor-02", "Te1/1/2")
# コア ↔ LB（LB は trunk to_core。LB からの LLDP は取っていないので片側だけ）
cable("site1-core-01", "Eth1/11", "site1-lb-01", "1.1")
cable("site1-core-02", "Eth1/11", "site1-lb-01", "1.2")
cable("site1-core-01", "Eth1/12", "site1-lb-02", "1.1")
cable("site1-core-02", "Eth1/12", "site1-lb-02", "1.2")
# ToR ↔ サーバー（bond で両方の ToR へ）
for n, (srv, _ip) in enumerate(SERVERS, start=1):
    cable("site1-tor-01", f"Gi1/0/{n}", srv, "eth0")
    cable("site1-tor-02", f"Gi1/0/{n}", srv, "eth1")

SERVER_IP = dict(SERVERS)

# --- 出力の書式 ----------------------------------------------------------------------------

CISCO_LONG = {"Eth": "Ethernet", "Te": "TenGigabitEthernet", "Gi": "GigabitEthernet"}


def long_name(port: str) -> str:
    for short, full in CISCO_LONG.items():
        if port.startswith(short) and not port.startswith(full):
            return full + port[len(short) :]
    return port


def neighbors_of(host: str) -> list[tuple[str, End]]:
    out: list[tuple[str, End]] = []
    for c in CABLES:
        if c.a.host == host:
            out.append((c.a.port, c.b))
        elif c.b.host == host:
            out.append((c.b.port, c.a))
    return sorted(out, key=lambda t: t[0])


def mac(seed: str) -> str:
    n = sum(map(ord, seed)) % 0xFFFF  # 表示用。値に意味は無い
    return f"0050.56{n >> 8:02x}.{n & 0xFF:02x}01"


def nxos_lldp(host: str) -> str:
    blocks = []
    for local, remote in neighbors_of(host):
        desc = "Cisco IOS XE Software" if remote.host.startswith("site1-tor") else "Juniper Networks"
        if remote.host.startswith("site1-lb"):
            desc = "BIG-IP"
        if remote.host.startswith("site1-core"):
            desc = "Cisco Nexus Operating System (NX-OS) Software"
        blocks.append(
            "\n".join(
                [
                    f"Chassis id: {mac(remote.host)}",
                    f"Port id: {remote.port}",
                    f"Local Port id: {local}",
                    f"Port Description: to {host}",
                    f"System Name: {remote.host}.{DOMAIN}",
                    f"System Description: {desc}",
                    "Time remaining: 102 seconds",
                    "System Capabilities: B, R",
                    "Enabled Capabilities: B, R",
                    "Management Address: not advertised",
                    "Management Address IPV6: not advertised",
                    "Vlan ID: not advertised",
                    "",
                ]
            )
        )
    return "\n".join(blocks) + f"\nTotal entries displayed: {len(blocks)}\n"


def ios_lldp(host: str) -> str:
    sep = "------------------------------------------------"
    blocks = []
    for local, remote in neighbors_of(host):
        is_server = remote.host in SERVER_IP
        name = remote.host + (f".{DOMAIN}" if not is_server else "")
        mgmt = SERVER_IP.get(remote.host, "10.90.0.1")
        blocks.append(
            "\n".join(
                [
                    sep,
                    f"Local Intf: {local}",
                    f"Chassis id: {mac(remote.host)}",
                    f"Port id: {remote.port}",
                    f"Port Description: {remote.port}",
                    f"System Name: {name}",
                    "",
                    "System Description: ",
                    "Ubuntu 24.04 LTS Linux 6.8.0" if is_server else "Cisco Nexus Operating System (NX-OS) Software",
                    "",
                    "Time remaining: 101 seconds",
                    "System Capabilities: B,R,S" if not is_server else "System Capabilities: S",
                    "Enabled Capabilities: S" if is_server else "Enabled Capabilities: B,R",
                    "Management Addresses:",
                    f"    IP: {mgmt}",
                    "Auto Negotiation - supported, enabled",
                    "Physical media capabilities:",
                    "    1000baseT(FD)",
                    "Media Attachment Unit type: 30",
                    "Vlan ID: - not advertised",
                    "",
                ]
            )
        )
    return "\n".join(blocks) + f"\nTotal entries displayed: {len(blocks)}\n"


def junos_lldp(host: str) -> str:
    lines = ["Local Interface    Parent Interface    Chassis Id          Port info          System Name"]
    for local, remote in neighbors_of(host):
        port = long_name(remote.port) if remote.host.startswith("site1-core") else remote.port
        lines.append(f"{local:<19}{'-':<20}{'00:50:56:00:00:01':<20}{port:<19}{remote.host}")
    return "\n".join(lines) + "\n"


def nxos_status(host: str) -> str:
    rule = "-" * 80
    lines = [rule, "Port          Name               Status    Vlan      Duplex  Speed   Type", rule]
    for local, remote in neighbors_of(host):
        speed, kind = ("100G", "QSFP-100G-SR4") if local in ("Eth1/49", "Eth1/50") else ("10G", "10Gbase-SR")
        vlan = "routed" if remote.host.startswith("site1-fw") else "trunk"
        lines.append(
            f"{local:<14}{('to-' + remote.host)[:18]:<19}{'connected':<10}{vlan:<10}{'full':<8}{speed:<8}{kind}"
        )
    return "\n".join(lines) + "\n"


# --- 設定 -------------------------------------------------------------------------------


def junos_edge(idx: int) -> str:
    host = EDGES[idx]
    isp_ip, my_ip, asn, isp = (
        ("203.0.113.1", "203.0.113.2/30", 64500, "ISP-A")
        if idx == 0
        else ("198.51.100.1", "198.51.100.2/30", 64501, "ISP-B")
    )
    base = 4 * idx
    return f"""set version 23.4R2-S3
set system host-name {host}
set system root-authentication encrypted-password "$6${SECRET}"
set snmp community {SECRET} authorization read-only
set interfaces xe-0/0/0 description "to site1-fw-01 xe-0/0/{idx}"
set interfaces xe-0/0/0 unit 0 family inet address 10.254.0.{base}/31
set interfaces xe-0/0/1 description "to site1-fw-02 xe-0/0/{idx}"
set interfaces xe-0/0/1 unit 0 family inet address 10.254.0.{base + 2}/31
set interfaces xe-0/0/2 description "to {EDGES[1 - idx]} xe-0/0/2 (iBGP)"
set interfaces xe-0/0/2 unit 0 family inet address 10.254.255.{idx}/31
set interfaces xe-0/1/0 description "{isp} transit"
set interfaces xe-0/1/0 unit 0 family inet address {my_ip}
set interfaces lo0 unit 0 family inet address 10.255.0.{idx + 1}/32
set routing-options autonomous-system 65010
set protocols bgp group {isp} type external
set protocols bgp group {isp} peer-as {asn}
set protocols bgp group {isp} neighbor {isp_ip}
set protocols bgp group {isp} authentication-key "{SECRET}"
set protocols bgp group IBGP type internal
set protocols bgp group IBGP neighbor 10.254.255.{1 - idx}
"""


def junos_fw(idx: int) -> str:
    host = FWS[idx]
    lines = [
        "set version 23.4R2-S3",
        f"set system host-name {host}",
        f'set system root-authentication encrypted-password "$6${SECRET}"',
        f'set interfaces xe-0/0/0 description "to site1-edge-01 xe-0/0/{idx}"',
        f"set interfaces xe-0/0/0 unit 0 family inet address 10.254.0.{2 * idx + 1}/31",
        f'set interfaces xe-0/0/1 description "to site1-edge-02 xe-0/0/{idx}"',
        f"set interfaces xe-0/0/1 unit 0 family inet address 10.254.0.{4 + 2 * idx + 1}/31",
        f'set interfaces xe-0/0/2 description "HA to {FWS[1 - idx]}"',
        f"set interfaces xe-0/0/2 unit 0 family inet address 10.254.254.{idx}/31",
        f'set interfaces xe-0/0/3 description "to site1-core-01 Eth1/{51 + idx}"',
        f"set interfaces xe-0/0/3 unit 0 family inet address 10.254.0.{8 + 4 * idx}/31",
        f'set interfaces xe-0/0/4 description "to site1-core-02 Eth1/{51 + idx}"',
        f"set interfaces xe-0/0/4 unit 0 family inet address 10.254.0.{10 + 4 * idx}/31",
        "set security zones security-zone untrust interfaces xe-0/0/0.0",
        "set security zones security-zone untrust interfaces xe-0/0/1.0",
        "set security zones security-zone trust interfaces xe-0/0/3.0",
        "set security zones security-zone trust interfaces xe-0/0/4.0",
        "set security nat static rule-set FROM-INTERNET from zone untrust",
        "set security nat static rule-set FROM-INTERNET rule www match destination-address 192.0.2.10/32",
        "set security nat static rule-set FROM-INTERNET rule www then static-nat prefix 10.1.10.100/32",
        "set security nat static rule-set FROM-INTERNET rule api match destination-address 192.0.2.11/32",
        "set security nat static rule-set FROM-INTERNET rule api then static-nat prefix 10.1.10.101/32",
        "set security policies from-zone untrust to-zone trust policy allow-web match application junos-https",
    ]
    return "\n".join(lines) + "\n"


NX_VLANS = ((110, "lb-external", "10.1.10"), (200, "web", "10.2.0"), (210, "app", "10.2.1"), (300, "db", "10.3.0"))


def nxos_core(idx: int) -> str:
    host = CORES[idx]
    me = 2 + idx
    out = [
        "!Command: show running-config",
        "version 10.3(4a)",
        f"hostname {host}",
        f"username admin password 5 {SECRET} role network-admin",
        f"snmp-server community {SECRET} group network-operator",
        "feature bgp",
        "feature interface-vlan",
        "feature lacp",
        "feature vpc",
        "feature lldp",
        "",
    ]
    for vid, name, _ in NX_VLANS:
        out += [f"vlan {vid}", f"  name {name}"]
    out += ["", "vpc domain 10", f"  peer-keepalive destination 10.90.0.{12 - idx} source 10.90.0.{11 + idx}", ""]
    for vid, name, net in NX_VLANS:
        out += [f"interface Vlan{vid}", f"  description {name}", "  no shutdown", f"  ip address {net}.{me}/24", ""]
    out += ["interface port-channel1", "  description vPC peer-link", "  switchport mode trunk", "  vpc peer-link", ""]
    for po, peer in ((10, "site1-tor-01"), (20, "site1-tor-02"), (111, "site1-lb-01"), (112, "site1-lb-02")):
        out += [f"interface port-channel{po}", f"  description {peer}", "  switchport mode trunk", f"  vpc {po}", ""]
    eth = {
        "1/1": ("site1-tor-01", 10),
        "1/2": ("site1-tor-02", 20),
        "1/11": ("site1-lb-01", 111),
        "1/12": ("site1-lb-02", 112),
        "1/49": (CORES[1 - idx], 1),
        "1/50": (CORES[1 - idx], 1),
    }
    for port, (peer, po) in eth.items():
        out += [
            f"interface Ethernet{port}",
            f"  description {peer}",
            "  switchport mode trunk",
            f"  channel-group {po} mode active",
            "  no shutdown",
            "",
        ]
    for port, fw_idx in (("1/51", 0), ("1/52", 1)):
        last = 9 + 4 * fw_idx + 2 * idx
        out += [
            f"interface Ethernet{port}",
            f"  description {FWS[fw_idx]}",
            "  no switchport",
            f"  ip address 10.254.0.{last}/31",
            "  no shutdown",
            "",
        ]
    out += ["interface mgmt0", "  vrf member management", f"  ip address 10.90.0.{11 + idx}/24", ""]
    out += [
        "router bgp 65010",
        f"  router-id 10.255.0.{11 + idx}",
        f"  neighbor 10.254.0.{8 + 2 * idx}",
        "    remote-as 65010",
        f"  neighbor 10.254.0.{12 + 2 * idx}",
        "    remote-as 65010",
        f"    password 3 {SECRET}",
    ]
    return "\n".join(out) + "\n"


def ios_tor(idx: int) -> str:
    host = TORS[idx]
    po = 10 * (idx + 1)
    out = [
        "Building configuration...",
        "",
        "version 17.9",
        f"hostname {host}",
        f"enable secret 9 {SECRET}",
        f"snmp-server community {SECRET} RO",
        "!",
    ]
    for vid, name, _ in NX_VLANS[1:]:
        out += [f"vlan {vid}", f" name {name}", "!"]
    out += [f"interface Port-channel{po}", " description uplink to core vPC", " switchport mode trunk", "!"]
    for n, (srv, ip) in enumerate(SERVERS, start=1):
        vlan = 200 if ip.startswith("10.2.0.") else 210 if ip.startswith("10.2.1.") else 300
        out += [
            f"interface GigabitEthernet1/0/{n}",
            f" description {srv} eth{idx}",
            " switchport mode access",
            f" switchport access vlan {vlan}",
            "!",
        ]
    for n in range(len(SERVERS) + 1, 49):
        out += [f"interface GigabitEthernet1/0/{n}", " shutdown", "!"]
    for port, core in (("1/1/1", CORES[0]), ("1/1/2", CORES[1])):
        out += [
            f"interface TenGigabitEthernet{port}",
            f" description {core}",
            " switchport mode trunk",
            f" channel-group {po} mode active",
            "!",
        ]
    out += ["interface Vlan1", " no ip address", " shutdown", "!", "end"]
    return "\n".join(out) + "\n"


def bigip(idx: int) -> str:
    host = LBS[idx]
    me = 11 + idx
    pools = {
        "web_pool": ("round-robin", "http", [(ip, 80) for s, ip in SERVERS if s.startswith("web")]),
        "api_pool": ("least-connections-member", "tcp", [(ip, 8080) for s, ip in SERVERS if s.startswith("app")]),
    }
    out = [
        "#TMSH-VERSION: 17.1.1.3",
        "",
        "auth user admin {",
        f"    encrypted-password {SECRET}",
        "    role admin",
        "}",
        "sys global-settings {",
        f"    hostname {host}.{DOMAIN}",
        "    gui-setup disabled",
        "}",
        "net trunk to_core {",
        "    interfaces {",
        "        1.1",
        "        1.2",
        "    }",
        "    lacp enabled",
        "}",
    ]
    for name, tag in (("external", 110), ("internal", 200), ("app", 210)):
        out += [
            f"net vlan {name} {{",
            "    interfaces {",
            "        to_core {",
            "            tagged",
            "        }",
            "    }",
            f"    tag {tag}",
            "}",
        ]
    out += ["net vlan ha {", "    interfaces {", "        1.3 { }", "    }", "    tag 4093", "}"]
    for name, vlan, net in (
        ("external", "external", "10.1.10"),
        ("internal", "internal", "10.2.0"),
        ("app", "app", "10.2.1"),
    ):
        out += [
            f"net self {name}_self {{",
            f"    address {net}.{me}/24",
            "    allow-service none",
            "    traffic-group traffic-group-local-only",
            f"    vlan {vlan}",
            "}",
            f"net self {name}_float {{",
            f"    address {net}.10/24",
            "    floating enabled",
            "    traffic-group traffic-group-1",
            f"    vlan {vlan}",
            "}",
        ]
    out += [
        "net self ha_self {",
        f"    address 192.168.255.{idx + 1}/30",
        "    traffic-group traffic-group-local-only",
        "    vlan ha",
        "}",
    ]
    for pool, (mode, mon, members) in pools.items():
        out += [f"ltm pool {pool} {{", f"    load-balancing-mode {mode}", "    members {"]
        for ip, port in members:
            out += [f"        {ip}:{port} {{", f"            address {ip}", "        }"]
        out += ["    }", f"    monitor {mon}", "}"]
    for vs, dest, pool in (
        ("vs_www_https", "10.1.10.100:443", "web_pool"),
        ("vs_api_https", "10.1.10.101:443", "api_pool"),
        ("vs_app_internal", "10.2.0.200:8080", "api_pool"),
    ):
        out += [
            f"ltm virtual {vs} {{",
            f"    destination {dest}",
            "    ip-protocol tcp",
            "    mask 255.255.255.255",
            f"    pool {pool}",
            "    profiles {",
            "        http { }",
            "        tcp { }",
            "    }",
            "    source-address-translation {",
            "        type automap",
            "    }",
            "}",
        ]
    return "\n".join(out) + "\n"


INVENTORY = f"""# webco 東京 DC の台帳（netdiagram の上書き）。機種名は資産台帳から
site: site1
domain: {DOMAIN}
devices:
  site1-edge-01: {{model: MX204}}
  site1-edge-02: {{model: MX204}}
  site1-fw-01: {{model: SRX4200}}
  site1-fw-02: {{model: SRX4200}}
  site1-core-01: {{model: N9K-C93180YC-FX}}
  site1-core-02: {{model: N9K-C93180YC-FX}}
  site1-lb-01: {{model: BIG-IP i5800}}
  site1-lb-02: {{model: BIG-IP i5800}}
  site1-tor-01: {{model: C9300-48T}}
  site1-tor-02: {{model: C9300-48T}}
externals:
  64500: ISP-A
  64501: ISP-B
networks:
  10.1.10.0/24: {{zone: service}}
  10.2.0.0/24: {{zone: service}}
  10.2.1.0/24: {{zone: service}}
  10.3.0.0/24: {{zone: data}}
"""


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")


def main() -> None:
    for i, h in enumerate(EDGES):
        write(OUT / h / "show_configuration_display_set.txt", junos_edge(i))
        write(OUT / h / "show_lldp_neighbors.txt", junos_lldp(h))
    for i, h in enumerate(FWS):
        write(OUT / h / "show_configuration_display_set.txt", junos_fw(i))
        write(OUT / h / "show_lldp_neighbors.txt", junos_lldp(h))
    for i, h in enumerate(CORES):
        write(OUT / h / "show_running-config.txt", nxos_core(i))
        write(OUT / h / "show_lldp_neighbors_detail.txt", nxos_lldp(h))
        write(OUT / h / "show_interface_status.txt", nxos_status(h))
    for i, h in enumerate(TORS):
        write(OUT / h / "show_running-config.txt", ios_tor(i))
        write(OUT / h / "show_lldp_neighbors_detail.txt", ios_lldp(h))
    for i, h in enumerate(LBS):
        write(OUT / h / "tmsh_list.txt", bigip(i))
    write(OUT / "inventory.yaml", INVENTORY)


if __name__ == "__main__":
    main()
