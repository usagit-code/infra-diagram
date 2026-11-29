"""生成した .drawio の箱どうしの重なりを数える（機器・ポート・LAG の名札・線のラベル以外の文字）。

帯・凡例・LAG の枠（ポートを囲むのが目的）・親子（機器とそのポート）は対象外。
"""

import sys
import xml.etree.ElementTree as ET


def rects(diagram):
    cells = {c.get("id"): c for c in diagram.iter("mxCell")}
    out = {}
    for cid, c in cells.items():
        if c.get("vertex") != "1":
            continue
        g = c.find("mxGeometry")
        if g is None or g.get("relative") == "1":
            continue
        x, y = float(g.get("x", 0)), float(g.get("y", 0))
        par = c.get("parent")
        while par in cells and cells[par].get("vertex") == "1":
            pg = cells[par].find("mxGeometry")
            x += float(pg.get("x", 0))
            y += float(pg.get("y", 0))
            par = cells[par].get("parent")
        out[cid] = (x, y, x + float(g.get("width", 0)), y + float(g.get("height", 0)), c.get("parent"), par)
    return out


def skip(cid, r):
    return (
        cid.startswith(("band:", "legend", "note:", "icon:"))
        or (cid.startswith("lag:") and not cid.endswith(":label"))
        or r[5] == "L-legend"
        or r[5] == "L-bands"
    )


bad = 0
for path in sys.argv[1:]:
    for d in ET.parse(path).getroot().findall("diagram"):
        rs = {k: v for k, v in rects(d).items() if not skip(k, v)}
        ids = sorted(rs)
        for i, a in enumerate(ids):
            for b in ids[i + 1 :]:
                A, B = rs[a], rs[b]
                if A[4] == b or B[4] == a:
                    continue  # 機器とそのポート
                if A[0] < B[2] - 0.5 and B[0] < A[2] - 0.5 and A[1] < B[3] - 0.5 and B[1] < A[3] - 0.5:
                    bad += 1
                    print(f"{path} [{d.get('name')}] {a} × {b}")
print("overlaps:", bad)
