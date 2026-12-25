"""Construit data/domain.json : tracés des pistes et remontées, rattachés au bulletin.

    python tools/build_domain.py [--refresh]

Les tracés viennent d'OpenStreetMap (Overpass), les identifiants de config/pistes.json. À
relancer quand le domaine change ; `--refresh` retélécharge OpenStreetMap.
"""

from __future__ import annotations

import math
import sys
import urllib.parse

import json

from common import CACHE_DIR, CONFIG_DIR, DATA_DIR, download, read_json, write_json

BBOX = "45.235,5.985,45.285,6.065"
QUERY = f'[out:json][timeout:60];(way["piste:type"]({BBOX});way["aerialway"]({BBOX}););out tags geom;'
M_LAT = 111320.0
M_LON = M_LAT * math.cos(math.radians(45.257))
MIN_UNMAPPED_M = 150  # en deçà, un tronçon anonyme n'est qu'un raccord : du bruit


def dist(a, b) -> float:
    return math.hypot((a[0] - b[0]) * M_LON, (a[1] - b[1]) * M_LAT)


def length(line) -> float:
    return sum(dist(a, b) for a, b in zip(line, line[1:]))


def cut(line, point):
    """Coupe la ligne au pied de la perpendiculaire abaissée du point."""
    best = None
    for i, (a, b) in enumerate(zip(line, line[1:])):
        dx, dy = (b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT
        norm = dx * dx + dy * dy
        t = 0 if norm == 0 else ((point[0] - a[0]) * M_LON * dx + (point[1] - a[1]) * M_LAT * dy) / norm
        t = min(1, max(0, t))
        foot = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
        gap = dist(foot, point)
        if best is None or gap < best[0]:
            best = (gap, i, foot)
    gap, i, foot = best
    return line[: i + 1] + [foot], [foot] + line[i + 1 :], gap


def crossing(line, other):
    """Premier point où deux lignes se coupent."""
    for a, b in zip(line, line[1:]):
        for c, d in zip(other, other[1:]):
            r, s = (b[0] - a[0], b[1] - a[1]), (d[0] - c[0], d[1] - c[1])
            det = r[0] * s[1] - r[1] * s[0]
            if det == 0:
                continue
            t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / det
            u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / det
            if 0 <= t <= 1 and 0 <= u <= 1:
                return [a[0] + t * r[0], a[1] + t * r[1]]
    raise ValueError("les deux pistes ne se croisent pas")


def main() -> int:
    cache = CACHE_DIR / "osm.json"
    if "--refresh" in sys.argv or not cache.exists():
        body = urllib.parse.urlencode({"data": QUERY}).encode()
        write_json(cache, json.loads(download("https://overpass-api.de/api/interpreter", body, 120)), compact=True)

    ways = {}
    for el in read_json(cache)["elements"]:
        if el["type"] == "way" and el.get("geometry"):
            ways[el["id"]] = (el.get("tags", {}), [[p["lon"], p["lat"]] for p in el["geometry"]])

    mapping = read_json(CONFIG_DIR / "pistes.json")
    known = {item["id"]: item for item in read_json(DATA_DIR / "status.json")["items"]}
    approx = set(mapping["approx"])
    features, used = [], set()

    def add(line, item_id, name, kind):
        features.append({
            "type": "Feature",
            "properties": {"id": item_id, "name": name, "kind": kind, **({"approx": True} if item_id in approx else {})},
            "geometry": {"type": "LineString", "coordinates": [[round(x, 6), round(y, 6)] for x, y in line]},
        })

    problems = 0

    def official(item_id):
        nonlocal problems
        if item_id not in known:
            problems += 1
            print(f"  ! identifiant {item_id} absent du bulletin")
            return "?", "piste"
        return known[item_id]["name"], "lift" if known[item_id]["kind"] == "lifts" else "piste"

    for item_id, way_ids in mapping["ways"].items():
        name, kind = official(item_id)
        for way_id in way_ids:
            if way_id not in ways:
                problems += 1
                print(f"  ! tronçon {way_id} ({name}) absent d'OpenStreetMap")
                continue
            used.add(way_id)
            add(ways[way_id][1], item_id, name, kind)

    for way_key, rule in mapping["split"].items():
        way_id = int(way_key)
        used.add(way_id)
        rest = ways[way_id][1]
        points = rule["at"]
        if isinstance(points, str):
            points = [crossing(rest, ways[int(points.split(":")[1])][1])]
        for item_id, point in zip(rule["ids"], points + [None]):
            name, kind = official(item_id)
            part = rest
            if point is not None:
                part, rest, gap = cut(rest, point)
                if gap > 80:
                    problems += 1
                    print(f"  ! coupe de {name} à {gap:.0f} m de la piste")
            add(part, item_id, name, kind)
            print(f"  {name} : {length(part):.0f} m")

    for way_id, (tags, line) in ways.items():
        if way_id in used or tags.get("piste:type") != "downhill" or length(line) < MIN_UNMAPPED_M:
            continue
        lats = [p[1] for p in line]
        if max(lats) > 45.285 or min(lats) < 45.235:
            continue
        add(line, None, tags.get("name") or tags.get("piste:name") or "Tracé sans nom", "piste")

    write_json(DATA_DIR / "domain.json", {
        "type": "FeatureCollection",
        "attribution": "© les contributeurs d'OpenStreetMap (ODbL)",
        "features": features,
    }, compact=True)

    drawn = {f["properties"]["id"] for f in features}
    print(f"{len(features)} tronçons, {len(drawn - {None})} éléments du bulletin tracés")
    slopes = [i for i in known.values() if i["kind"] == "lifts" or i["sector"] in ("208", "209", "210", "204")]
    print("sans tracé :", ", ".join(i["name"] for i in slopes if i["id"] not in drawn) or "aucun")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
