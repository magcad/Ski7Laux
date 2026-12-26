"""Relève l'état des remontées, des pistes et des webcams → data/status.json.

    python tools/fetch_status.py [--force]

Pourquoi ce relais : le flux JSON de la station (celui de son propre plan interactif) et les
pages Skaping ne renvoient aucun en-tête CORS, ils sont donc illisibles depuis la page
publiée. Ce script tourne dans GitHub Actions et commite le résultat dans le site.

Le fichier n'est réécrit que si un état a changé, ou s'il a plus de REFRESH_MIN minutes :
l'application juge la fraîcheur sur `collected_at`, il faut donc la renouveler même quand
rien ne bouge, mais pas à chaque passage.

Une source en panne n'efface rien : la dernière valeur connue reste, avec sa date.
"""

from __future__ import annotations

import re
import sys
from datetime import datetime, timedelta, timezone

import json

from common import CONFIG_DIR, DATA_DIR, download, read_json, write_json

SOURCE = "https://infomontagne.les7laux.com/plan-pistes-les7laux.php?format=json"
REFRESH_MIN = 10
ITEM_KEYS = ("id", "name", "kind", "sector", "status", "level", "type", "grooming", "hours", "message")

OG_IMAGE = re.compile(r'property="og:image"\s+content="(https://[^"]+\.jpg)"')
SHOT_TIME = re.compile(r"/(\d{4})/(\d{2})/(\d{2})/(?:[a-z]+/)?(\d{2})-(\d{2})\.jpg$")


def paris_offset(local: datetime) -> timedelta:
    """Décalage de Paris, sans dépendre d'une base de fuseaux (absente de Windows)."""

    def last_sunday(month: int) -> datetime:
        day = datetime(local.year, month, 31)
        return day - timedelta(days=(day.weekday() + 1) % 7)

    summer = last_sunday(3) + timedelta(hours=2) <= local < last_sunday(10) + timedelta(hours=3)
    return timedelta(hours=2 if summer else 1)


def fetch_domain() -> dict:
    payload = json.loads(download(SOURCE))
    items = payload.get("items")
    if not isinstance(items, list) or not items or not payload.get("collected_at"):
        raise ValueError("réponse incomplète de la station")
    return {
        "collected_at": payload["collected_at"],
        "counts": payload.get("counts") or {},
        "sectors": payload.get("sectors") or {},
        "avalanche": payload.get("avalanche") or [],
        "items": [{key: item.get(key) for key in ITEM_KEYS} for item in items],
    }


def fetch_webcam(cam: dict) -> dict:
    match = OG_IMAGE.search(download(cam["page"]))
    if not match:
        raise ValueError("image introuvable dans la page")
    url = match.group(1)
    when = SHOT_TIME.search(url)
    if not when:
        raise ValueError(f"heure illisible dans {url}")
    local = datetime(*map(int, when.groups()))
    offset = paris_offset(local)
    return {"id": cam["id"], "image": url, "taken_at": local.replace(tzinfo=timezone(offset)).isoformat()}


def states(status: dict | None) -> list:
    """Ce qui mérite un commit immédiat : les états, pas les horodatages."""
    if not status:
        return []
    return [status.get("avalanche"), [[i["id"], i["status"], i["message"], i["hours"], i["grooming"]] for i in status.get("items", [])]]


def main() -> int:
    path = DATA_DIR / "status.json"
    previous = read_json(path) if path.exists() else None
    current = dict(previous or {"schema": "ski7laux.status/1"})
    failures = 0

    try:
        current.update(fetch_domain())
    except Exception as error:  # noqa: BLE001 — réseau, format : même conduite, garder l'ancien
        failures += 1
        print(f"::warning::bulletin de la station : {error}")

    # Avant les webcams : appelé chaque minute, le script ne lit d'ordinaire que le bulletin.
    now = datetime.now(timezone.utc)
    if previous and "--force" not in sys.argv and states(previous) == states(current):
        age = now - datetime.fromisoformat(previous["fetched_at"])
        if age < timedelta(minutes=REFRESH_MIN):
            print(f"aucun changement, relevé précédent vieux de {int(age.total_seconds() // 60)} min")
            return 0

    cams = {cam["id"]: cam for cam in current.get("webcams", [])}
    wanted = read_json(CONFIG_DIR / "app.json")["webcams"]
    for cam in wanted:
        try:
            cams[cam["id"]] = fetch_webcam(cam)
        except Exception as error:  # noqa: BLE001
            failures += 1
            print(f"::warning::webcam {cam['id']} : {error}")
    current["webcams"] = [cams[cam["id"]] for cam in wanted if cam["id"] in cams]

    if failures == 1 + len(wanted):
        print("aucune source n'a répondu, fichier inchangé")
        return 1

    current["fetched_at"] = now.isoformat(timespec="seconds")
    write_json(path, current, compact=True)
    print(f"{len(current.get('items', []))} éléments, {len(current['webcams'])} webcams")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
