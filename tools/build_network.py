"""Construit data/network.json et data/altitudes.bin : le réseau orienté qui sert au guidage.

    python tools/build_network.py

Une carte plate ne suffit pas pour guider un skieur : deux points voisins peuvent être
séparés de 300 m de dénivelé. Chaque sommet porte donc son altitude IGN, et chaque liaison
un sens :
  • une remontée ne se prend que du bas vers le haut ;
  • une piste ne se descend que dans le sens de la pente, sauf replat presque horizontal ;
  • entre une remontée et une piste voisines, on ne relie que ce qui se rejoint sans grimper.

Les itinéraires Freeski et le snowpark en sont absents, exprès : ils ne sont ni damés ni
sécurisés comme des pistes, l'application n'a pas à y envoyer quelqu'un.

À lancer après build_domain.py et build_relief.py (dont il reprend les altitudes).
"""

from __future__ import annotations

import math

import numpy as np
from scipy.ndimage import map_coordinates

from build_relief import EAST, HEIGHT, WEST, WIDTH, X0, X1, Y0, Y1, mercator
from common import CACHE_DIR, DATA_DIR, read_json, write_json

M_LAT = 111320.0
M_LON = M_LAT * math.cos(math.radians(45.257))
SECTORS = {"208", "209", "210"}

NEAR_LIFT_M = 130     # une piste passe à cette distance d'une gare : on la rejoint
NEAR_PISTE_M = 35     # deux pistes dont le raccord manque dans OpenStreetMap
WALK_M = 250          # de gare à gare, à pied
CLIMB_LIFT_M = 4      # montée tolérée pour rejoindre une gare ou une piste
CLIMB_WALK_M = 12
FLAT_SLOPE = 0.03     # replat qu'on peut prendre à contresens, en poussant
FLAT_CLIMB_M = 6
GRID = 5.975, 45.225, 6.075, 45.290  # emprise des altitudes embarquées
GRID_STEP = 0.0004                   # degrés, soit 31 × 44 m
LINK_MAX_M = 300      # tracé sans nom plus long que ça : on ne sait pas ce que c'est

DEM = np.load(CACHE_DIR / "dem.npy")


def altitude(points) -> list[float]:
    cols, rows = [], []
    for lon, lat in points:
        x, y = mercator(lon, lat)
        cols.append((x - X0) / (X1 - X0) * WIDTH - 0.5)
        rows.append((Y1 - y) / (Y1 - Y0) * HEIGHT - 0.5)
    return [float(z) for z in map_coordinates(DEM, [rows, cols], order=1)]


def meters(p):
    return p[0] * M_LON, p[1] * M_LAT


def dist(a, b) -> float:
    return math.hypot((a[0] - b[0]) * M_LON, (a[1] - b[1]) * M_LAT)


def key(p):
    return round(p[0], 6), round(p[1], 6)


class Piece:
    """Une piste ou un raccord : une ligne, à laquelle on ajoute des sommets au besoin."""

    def __init__(self, item_id, name, line):
        self.id, self.name = item_id, name
        self.line = [key(p) for p in line]
        z = altitude(self.line)
        if z[-1] > z[0] + 3:
            print(f"  tracé remontant, retourné : {name} ({z[0]:.0f} → {z[-1]:.0f} m)")
            self.line.reverse()
        self.stops = {self.line[0], self.line[-1]}

    def insert(self, segment_start, point):
        """Ajoute un sommet après `segment_start` ; renvoie le sommet retenu."""
        point = key(point)
        if point not in self.line:
            self.line.insert(self.line.index(segment_start) + 1, point)
        self.stops.add(point)
        return point

    def samples(self, step=8.0):
        for a, b in zip(self.line, self.line[1:]):
            n = max(1, int(dist(a, b) // step))
            for i in range(n):
                yield a, (a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n)
        yield self.line[-2], self.line[-1]

    def nearest(self, point, radius, accept):
        """Point le plus proche dans le rayon dont l'altitude convient."""
        found = [(dist(p, point), a, p) for a, p in self.samples() if dist(p, point) <= radius]
        if not found:
            return None
        heights = altitude([p for _, _, p in found])
        ok = [(d, a, p, z) for (d, a, p), z in zip(found, heights) if accept(z)]
        return min(ok, default=None)


def intersections(one: Piece, two: Piece):
    for a, b in zip(one.line, one.line[1:]):
        for c, d in zip(two.line, two.line[1:]):
            r, s = (b[0] - a[0], b[1] - a[1]), (d[0] - c[0], d[1] - c[1])
            det = r[0] * s[1] - r[1] * s[0]
            if det == 0:
                continue
            t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / det
            u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / det
            if 0 < t < 1 and 0 < u < 1:
                yield a, c, (a[0] + t * r[0], a[1] + t * r[1])


def main() -> int:
    items = {i["id"]: i for i in read_json(DATA_DIR / "status.json")["items"]}
    pieces, lifts, seen = [], [], set()

    for f in read_json(DATA_DIR / "domain.json")["features"]:
        p, line = f["properties"], f["geometry"]["coordinates"]
        seen.add((key(line[0]), key(line[-1])))
        length = sum(dist(a, b) for a, b in zip(line, line[1:]))
        if p["kind"] == "lift":
            lifts.append((p["id"], p["name"], [key(c) for c in line]))
        elif p["id"] is None:
            if length <= LINK_MAX_M:
                pieces.append(Piece(None, p["name"], line))
        elif items[p["id"]]["sector"] in SECTORS and items[p["id"]]["type"] == "DOWNHILL_SKIING":
            pieces.append(Piece(p["id"], p["name"], line))

    # Petits raccords sans nom, écartés de la carte mais utiles pour passer d'une piste à l'autre.
    for e in read_json(CACHE_DIR / "osm.json")["elements"]:
        if e["type"] != "way" or e["tags"].get("piste:type") not in ("downhill", "connection"):
            continue
        line = [(p["lon"], p["lat"]) for p in e["geometry"]]
        if max(p[1] for p in line) > 45.285 or min(p[1] for p in line) < 45.235:
            continue
        if sum(dist(a, b) for a, b in zip(line, line[1:])) <= LINK_MAX_M and (key(line[0]), key(line[-1])) not in seen \
                and not e["tags"].get("name") and not e["tags"].get("piste:name"):
            pieces.append(Piece(None, "", line))

    # --- sommets partagés, croisements, raccords manquants
    owners: dict = {}
    for piece in pieces:
        for p in piece.line:
            owners.setdefault(p, []).append(piece)
    for p, who in owners.items():
        if len(who) > 1:
            for piece in who:
                piece.stops.add(p)
    for i, one in enumerate(pieces):
        for two in pieces[i + 1 :]:
            for a, c, point in list(intersections(one, two)):
                if a in one.line and c in two.line:
                    one.insert(a, point)
                    two.insert(c, point)

    links = []  # (de, vers) : à pied ou en poussant

    def join(piece, point, radius, climb, outward):
        """Relie `point` à la piste. `outward` : on va du point vers la piste."""
        z = altitude([point])[0]
        accept = (lambda h: h - z <= climb) if outward else (lambda h: z - h <= climb)
        hit = piece.nearest(point, radius, accept)
        if hit:
            at = piece.insert(hit[1], hit[2])
            if at != key(point):
                links.append((key(point), at) if outward else (at, key(point)))
        return bool(hit)

    for piece in pieces:
        for other in pieces:
            if other is not piece:
                join(other, piece.line[-1], NEAR_PISTE_M, 2, True)

    stations = []
    for item_id, name, line in lifts:
        z = altitude([line[0], line[-1]])
        if z[0] > z[1]:
            line, z = line[::-1], z[::-1]
        stations.append({"id": item_id, "name": name, "line": line, "z": z})
        tops = sum(join(p, line[-1], NEAR_LIFT_M, CLIMB_LIFT_M, True) for p in pieces)
        bases = sum(join(p, line[0], NEAR_LIFT_M, CLIMB_LIFT_M, False) for p in pieces)
        if not tops or not bases:
            # Attendu pour TK Soleil, qui ne dessert que le snowpark.
            print(f"  ! {name} : {tops} piste(s) au sommet, {bases} au départ")
    for one in stations:
        for two in stations:
            for start, z in ((one["line"][-1], one["z"][1]), (one["line"][0], one["z"][0])):
                goal = two["line"][0]
                if one is not two and start != goal and dist(start, goal) <= WALK_M and two["z"][0] - z <= CLIMB_WALK_M:
                    links.append((start, goal))

    # --- nœuds et liaisons
    nodes: dict = {}
    edges = []

    def node(p):
        return nodes.setdefault(p, len(nodes))

    def add(line, kind, item_id):
        z = altitude(line)
        steps = [b - a for a, b in zip(z, z[1:])]
        edges.append({
            "a": node(line[0]), "b": node(line[-1]), "k": kind, **({"id": item_id} if item_id else {}),
            "len": round(sum(dist(a, b) for a, b in zip(line, line[1:]))),
            "up": round(sum(s for s in steps if s > 0), 1), "down": round(-sum(s for s in steps if s < 0), 1),
            "line": [[p[0], p[1], round(h)] for p, h in zip(line, z)],
        })
        return edges[-1]

    for s in stations:
        add(s["line"], "lift", s["id"])
    for piece in pieces:
        start = 0
        for i in range(1, len(piece.line)):
            if piece.line[i] in piece.stops or i == len(piece.line) - 1:
                part = piece.line[start : i + 1]
                start = i
                if part[0] == part[-1] and len(part) == 2:
                    continue
                edge = add(part, "piste" if piece.id else "link", piece.id)
                if edge["down"] <= FLAT_CLIMB_M and (edge["len"] <= 80 or edge["down"] <= FLAT_SLOPE * edge["len"]):
                    edge["flat"] = 1  # praticable aussi à contresens
    for a, b in sorted(set(links)):
        add([a, b], "walk", None)

    # Altitudes embarquées : pour savoir si la piste d'à côté est au-dessus ou au-dessous.
    cols, rows = round((GRID[2] - GRID[0]) / GRID_STEP) + 1, round((GRID[3] - GRID[1]) / GRID_STEP) + 1
    points = [(GRID[0] + c * GRID_STEP, GRID[1] + r * GRID_STEP) for r in range(rows) for c in range(cols)]
    np.array(altitude(points)).round().astype("<i2").tofile(DATA_DIR / "altitudes.bin")

    write_json(DATA_DIR / "network.json", {
        "grid": {"west": GRID[0], "south": GRID[1], "step": GRID_STEP, "cols": cols, "rows": rows},
        "nodes": [[p[0], p[1]] for p in nodes], "edges": edges,
    }, compact=True)
    print(f"{len(nodes)} nœuds, {len(edges)} liaisons, dont {sum(e['k'] == 'lift' for e in edges)} remontées")

    # --- contrôle : tout ouvert, peut-on aller partout depuis chaque village ?
    names = {i: v["name"] for i, v in items.items()}
    graph: dict = {}
    for e in edges:
        graph.setdefault(e["a"], []).append(e["b"])
        if e.get("flat"):
            graph.setdefault(e["b"], []).append(e["a"])
    base = {s["name"]: node(s["line"][0]) for s in stations}
    for village, lift in (("Prapoutel", "TSD Bouquetins"), ("Pipay", "TSDC Grand Cerf"), ("Le Pleynet", "TSD Aigle")):
        reached, stack = set(), [base[lift]]
        while stack:
            n = stack.pop()
            if n not in reached:
                reached.add(n)
                stack += graph.get(n, [])
        lost = {names.get(e.get("id"), "raccord") for e in edges if e["k"] in ("lift", "piste") and e["a"] not in reached}
        print(f"depuis {village} : {len(reached)}/{len(nodes)} nœuds ; hors d'atteinte : {', '.join(sorted(lost)) or 'rien'}")
    climbing = [(names[e["id"]], e["up"], e["len"]) for e in edges if e["k"] == "piste" and e["up"] > 6]
    print("montées sur piste > 6 m :", climbing or "aucune")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
