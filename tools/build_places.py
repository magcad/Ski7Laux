"""Construit data/places.json : restaurants, toilettes, parkings et secours.

    python tools/build_places.py

Tout vient d'OpenStreetMap (Overpass). On ne garde que ce qui sert à un skieur : ce que le
guidage sait rejoindre, à moins de REACH_M d'une piste ou d'une remontée.
"""

from __future__ import annotations

import math

from common import DATA_DIR, overpass, read_json, write_json

BBOX = "45.235,5.985,45.285,6.065"
QUERY = f"""[out:json][timeout:60];(
nwr["amenity"~"^(restaurant|cafe|bar|fast_food|toilets|parking|pharmacy)$"]({BBOX});
nwr["emergency"~"^(first_aid|ski_patrol|mountain_rescue|defibrillator)$"]({BBOX}););out center tags;"""
M_LAT = 111320.0
M_LON = M_LAT * math.cos(math.radians(45.257))
REACH_M = 280       # un peu moins que REACH_M de src/route.js : le trajet doit aboutir
SAME_M = 45         # deux toilettes à 30 m l'une de l'autre n'en font qu'une sur la carte
# Ni pour se garer, ni pour skier.
NOT_PARKING = ("livraison", "chaînage")

FOOD = {"restaurant": "Restaurant", "cafe": "Café", "bar": "Bar", "fast_food": "Restauration rapide"}
RESCUE = {"defibrillator": "Défibrillateur"}


def kinds(tags):
    """Un même point peut servir deux fois : les toilettes de Pipay ont un défibrillateur."""
    amenity, emergency = tags.get("amenity"), tags.get("emergency")
    if amenity in FOOD:
        yield "food", FOOD[amenity]
    if amenity == "toilets":
        yield "wc", "Toilettes"
    if amenity == "parking" and not any(w in tags.get("name", "").lower() for w in NOT_PARKING):
        yield "parking", "Parking"
    if amenity == "pharmacy":
        yield "rescue", "Pharmacie"
    if emergency:
        yield "rescue", RESCUE.get(emergency, "Poste de secours")


def to_segment(p, a, b) -> float:
    dx, dy = (b[0] - a[0]) * M_LON, (b[1] - a[1]) * M_LAT
    px, py = (p[0] - a[0]) * M_LON, (p[1] - a[1]) * M_LAT
    n = dx * dx + dy * dy
    t = min(1, max(0, (px * dx + py * dy) / n)) if n else 0
    return math.hypot(px - t * dx, py - t * dy)


def main() -> None:
    lines = [e["line"] for e in read_json(DATA_DIR / "network.json")["edges"] if e["k"] != "walk"]
    places, dropped = [], 0
    for element in overpass(QUERY)["elements"]:
        at = element.get("center", element)
        point = (at["lon"], at["lat"])
        tags = element["tags"]
        for kind, label in kinds(tags):
            if tags.get("access") in ("private", "no") or min(
                to_segment(point, a, b) for line in lines for a, b in zip(line, line[1:])
            ) > REACH_M:
                dropped += 1
                continue
            twin = kind != "food" and any(
                p["kind"] == kind and p["type"] == label
                and math.hypot((p["lon"] - point[0]) * M_LON, (p["lat"] - point[1]) * M_LAT) < SAME_M for p in places
            )
            if twin:
                continue
            place = {"id": f"{kind}-{element['type'][0]}{element['id']}", "kind": kind, "type": label,
                     "lon": round(point[0], 5), "lat": round(point[1], 5)}
            if tags.get("name") and kind != "parking":
                place["name"] = tags["name"].replace("Restaurant pizzeria ", "").replace("Restaurant crêperie ", "").replace("Brasserie crêperie ", "")
            places.append(place)
    if len(places) < 10:
        raise SystemExit(f"Seulement {len(places)} lieux : réponse d'OpenStreetMap suspecte, rien n'est écrit.")
    places.sort(key=lambda p: (p["kind"], p["lat"], p["lon"]))
    write_json(DATA_DIR / "places.json", places)
    for p in places:
        print(p["kind"], p["type"], p.get("name", ""), p["lon"], p["lat"])
    print(f"{len(places)} lieux, {dropped} écartés")


if __name__ == "__main__":
    main()
