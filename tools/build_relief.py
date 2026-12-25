"""Dessine le fond de carte d'hiver : data/relief.webp, data/alentours.webp et data/decor.json.

    python tools/build_relief.py [--refresh]

Le Plan IGN est un plan de randonnée : courbes de niveau, sentiers, toponymes, tout ce qui
ne sert pas à skier. Ce fond-ci ne garde que ce qu'on voit d'un télésiège — neige, relief,
forêts, lacs, routes et bâtiments. L'image est livrée avec le site : elle s'affiche même
hors réseau.

Altitudes et forêts : IGN (RGE ALTI, BD TOPO). Lacs, routes, bâtiments : OpenStreetMap. Dépendances : pip install numpy scipy Pillow
"""

from __future__ import annotations

import json
import math
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter, map_coordinates

from common import CACHE_DIR, DATA_DIR, USER_AGENT, download, overpass, read_json, write_json

TILE = 1000
R = 6378137.0
DENSITY = {"Forêt ouverte": 120, "Lande ligneuse": 70, "Haie": 0, "Verger": 0}


def mercator(lon: float, lat: float) -> tuple[float, float]:
    return math.radians(lon) * R, math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) * R


class Frame:
    """Une image de la carte : son emprise et la taille de ses pixels, en mètres Mercator."""

    def __init__(self, west, south, east, north, pixel, step):
        self.west, self.south, self.east, self.north = west, south, east, north
        self.x0, self.y0 = mercator(west, south)
        self.x1, self.y1 = mercator(east, north)
        self.width, self.height = round((self.x1 - self.x0) / pixel), round((self.y1 - self.y0) / pixel)
        self.ground = pixel * math.cos(math.radians((south + north) / 2))  # mètres au sol
        self.step = step  # pas des altitudes demandées

    def pixel(self, lon, lat) -> tuple[float, float]:
        x, y = mercator(lon, lat)
        return (x - self.x0) / (self.x1 - self.x0) * self.width, (self.y1 - y) / (self.y1 - self.y0) * self.height


CORE = Frame(5.940, 45.200, 6.110, 45.320, 7.0, 5.0)      # le domaine, 4,9 m par pixel
AROUND = Frame(5.840, 45.100, 6.210, 45.420, 28.0, 20.0)  # les alentours, quand on voit de loin

BOX = f"{CORE.south},{CORE.west},{CORE.north},{CORE.east}"
QUERY = f"""[out:json][timeout:50];
(way["natural"="water"]({BOX});way["building"](45.235,5.98,45.285,6.065);
way["highway"~"^(primary|secondary|tertiary|unclassified|residential)$"]({BOX}););
out tags geom;"""


def lambert93(lon, lat):
    """Projection légale française. Écrite ici pour ne pas dépendre de pyproj."""
    e = 0.0818191910428158
    phi = np.radians(lat)
    iso = np.log(np.tan(np.pi / 4 + phi / 2) * ((1 - e * np.sin(phi)) / (1 + e * np.sin(phi))) ** (e / 2))
    radius = 11754255.426096 * np.exp(-0.725607765053267 * iso)
    angle = 0.725607765053267 * np.radians(lon - 3.0)
    return 700000 + radius * np.sin(angle), 12655612.049876 - radius * np.cos(angle)


def fetch_dem(frame: Frame) -> np.ndarray:
    """Altitudes sur la grille de l'image.

    Demandées en Lambert-93, leur projection d'origine : reprojetées par le service, elles
    portent une strie toutes les 32 lignes, que l'ombrage rend très visible."""
    lon = np.linspace(frame.west, frame.east, frame.width)
    merc = np.linspace(frame.y1, frame.y0, frame.height)
    lat = np.degrees(2 * np.arctan(np.exp(merc / R)) - np.pi / 2)
    x, y = lambert93(*np.meshgrid(lon, lat))
    step = frame.step
    left, top = math.floor(x.min() / step) * step - 50, math.ceil(y.max() / step) * step + 50
    cols, rows = math.ceil((x.max() + 50 - left) / step), math.ceil((top - y.min() + 50) / step)
    grid = np.empty((rows, cols), np.float32)

    def one(at):
        col, row = at
        w, h = min(TILE, cols - col), min(TILE, rows - row)
        box = (left + col * step, top - (row + h) * step, left + (col + w) * step, top - row * step)
        url = "https://data.geopf.fr/wms-r/wms?" + urllib.parse.urlencode({
            "SERVICE": "WMS", "VERSION": "1.3.0", "REQUEST": "GetMap", "STYLES": "",
            "LAYERS": "ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES", "CRS": "EPSG:2154",
            "BBOX": ",".join(f"{v:.1f}" for v in box), "WIDTH": w, "HEIGHT": h,
            "FORMAT": "image/x-bil;bits=32",
        })
        request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        for attempt in range(3):  # le service coupe parfois une connexion sur plusieurs
            try:
                with urllib.request.urlopen(request, timeout=30) as response:
                    payload = response.read()
                break
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(1 + attempt)
        if len(payload) != w * h * 4:
            raise RuntimeError(f"dalle {at} : {payload[:200]!r}")
        grid[row : row + h, col : col + w] = np.frombuffer(payload, "<f4").reshape(h, w)

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, [(c, r) for r in range(0, rows, TILE) for c in range(0, cols, TILE)]))
    dem = map_coordinates(grid, [(top - y) / step - 0.5, (x - left) / step - 0.5], order=1).astype(np.float32)
    if dem.min() < 0:
        raise RuntimeError("altitudes manquantes dans l'emprise")
    return dem


def fetch_bdtopo(layer: str, frame: Frame) -> list:
    """Objets d'une couche de la BD TOPO, par pages de 5 000."""
    features = []
    while True:
        page = json.loads(download(
            "https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature"
            f"&TYPENAMES=BDTOPO_V3:{layer}&COUNT=5000&STARTINDEX={len(features)}&SORTBY=cleabs"
            "&OUTPUTFORMAT=application/json&SRSNAME=EPSG:4326"
            f"&BBOX={frame.south},{frame.west},{frame.north},{frame.east},urn:ogc:def:crs:EPSG::4326", timeout=40))["features"]
        features += page
        if len(page) < 5000:
            return features


def cached(name: str, refresh: bool, build):
    path = CACHE_DIR / name
    if refresh or not path.exists():
        value = build()
        np.save(path, value) if path.suffix == ".npy" else write_json(path, value, compact=True)
    return np.load(path) if path.suffix == ".npy" else read_json(path)


def polygons(features):
    for f in features:
        for polygon in f["geometry"]["coordinates"]:
            yield f["properties"], polygon


def shade(dem: np.ndarray, ground: float, azimuth: float, altitude: float) -> np.ndarray:
    dy, dx = np.gradient(dem, ground)
    slope = np.arctan(np.hypot(dx, dy))
    aspect = np.arctan2(-dx, dy)
    az, alt = math.radians(azimuth), math.radians(altitude)
    return np.clip(np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect), 0, 1)


def mix(image, color, weight):
    return image + (np.array(color, np.float32) - image) * weight[..., None]


def draw(name: str, frame: Frame, dem: np.ndarray, vegetation: list, water: list) -> None:
    # --- masques
    size = (frame.width, frame.height)
    forest_mask, water_mask = Image.new("L", size), Image.new("L", size)
    draw_forest, draw_water = ImageDraw.Draw(forest_mask), ImageDraw.Draw(water_mask)
    # Du plus grand au plus petit : une clairière dessinée après ne masque pas un petit bois.
    for props, polygon in polygons(sorted(vegetation, key=lambda f: -len(str(f["geometry"]["coordinates"])))):
        fill = DENSITY.get(props["nature"], 255)
        for n, ring in enumerate(polygon if fill else []):  # un contour plein, puis ses trous
            draw_forest.polygon([frame.pixel(c[0], c[1]) for c in ring], fill=0 if n else fill)
    for ring in water:
        draw_water.polygon([frame.pixel(lon, lat) for lon, lat in ring], fill=255)
    # Les pistes ouvrent la forêt, comme sur le terrain.
    for f in read_json(DATA_DIR / "domain.json")["features"]:
        line = [frame.pixel(c[0], c[1]) for c in f["geometry"]["coordinates"]]
        wide = 25 if f["properties"]["kind"] == "lift" else 45
        draw_forest.line(line, fill=0, width=max(1, round(wide / frame.ground)), joint="curve")

    # --- neige et relief
    soft = gaussian_filter(dem, 1.2 if frame is CORE else 0.6)
    # Soleil au nord-nord-est : la station a un versant ouest et un versant est, il faut que
    # les deux aient du modelé. Un second éclairage, très lissé, détache les grandes masses.
    light = 0.7 * shade(soft, frame.ground, 15, 40) + 0.3 * shade(gaussian_filter(dem, 44 / frame.ground), frame.ground, 330, 45)
    light = np.clip((light - 0.22) / 0.62, 0, 1)
    shadow, sun = np.array([146, 172, 204], np.float32), np.array([255, 255, 255], np.float32)
    image = shadow + (sun - shadow) * light[..., None]

    dy, dx = np.gradient(soft, frame.ground)
    steep = np.degrees(np.arctan(np.hypot(dx, dy)))
    image = mix(image, (138, 146, 158), np.clip((steep - 43) / 18, 0, 1) * 0.55)

    # --- forêt : un semis de sapins plutôt qu'un aplat
    rng = np.random.default_rng(7)
    trees = gaussian_filter(rng.random((frame.height, frame.width)).astype(np.float32), 0.8)
    trees = np.clip((trees - trees.mean()) / trees.std() * 0.5 + 0.5, 0, 1)
    forest = gaussian_filter(np.asarray(forest_mask, np.float32) / 255, 0.9)
    image = mix(image, (92, 128, 122), forest * (0.5 + 0.22 * trees))

    image = mix(image, (150, 196, 224), gaussian_filter(np.asarray(water_mask, np.float32) / 255, 0.7))

    out = DATA_DIR / name
    Image.fromarray(np.clip(image, 0, 255).astype(np.uint8)).save(out, quality=72, method=6)
    print(f"{out.name} : {frame.width}×{frame.height} px, {out.stat().st_size / 1e6:.2f} Mo, altitudes {dem.min():.0f} → {dem.max():.0f} m")
    print("  coins", [[frame.west, frame.north], [frame.east, frame.north], [frame.east, frame.south], [frame.west, frame.south]])


def main() -> int:
    refresh = "--refresh" in sys.argv
    elements = cached("decor.json", refresh, lambda: overpass(QUERY))["elements"]
    draw("relief.webp", CORE,
         cached("dem.npy", refresh, lambda: fetch_dem(CORE)),
         cached("vegetation.json", refresh, lambda: fetch_bdtopo("zone_de_vegetation", CORE)),
         [[(p["lon"], p["lat"]) for p in e["geometry"]] for e in elements
          if e["type"] == "way" and e.get("tags", {}).get("natural") == "water"])
    draw("alentours.webp", AROUND,
         cached("dem-alentours.npy", refresh, lambda: fetch_dem(AROUND)),
         cached("vegetation-alentours.json", refresh, lambda: fetch_bdtopo("zone_de_vegetation", AROUND)),
         [[c[:2] for c in polygon[0]] for _, polygon in polygons(
             cached("eau-alentours.json", refresh, lambda: fetch_bdtopo("plan_d_eau", AROUND)))])

    # --- routes et bâtiments, en vectoriel : ils restent nets quand on zoome
    features = []
    for e in elements:
        tags = e.get("tags", {})
        if e["type"] != "way" or not ("building" in tags or "highway" in tags):
            continue
        line = [[round(p["lon"], 5), round(p["lat"], 5)] for p in e["geometry"]]
        building = "building" in tags
        major = tags.get("highway") in ("primary", "secondary", "tertiary")
        features.append({
            "type": "Feature",
            "properties": {"kind": "building" if building else "road", **({"major": True} if major else {})},
            "geometry": {"type": "Polygon", "coordinates": [line]} if building else {"type": "LineString", "coordinates": line},
        })
    write_json(DATA_DIR / "decor.json", {"type": "FeatureCollection", "features": features}, compact=True)
    print(f"decor.json : {len(features)} éléments")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
