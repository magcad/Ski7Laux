"""Chemins et entrées-sorties partagés par les outils (bibliothèque standard seulement)."""

from __future__ import annotations

import json
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
CONFIG_DIR = ROOT / "config"
CACHE_DIR = ROOT / ".cache"

USER_AGENT = "Mozilla/5.0 (compatible; ski-status-relay/1.0)"


def read_json(path: Path):
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)


def write_json(path: Path, value, *, compact: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    layout = {"separators": (",", ":")} if compact else {"indent": 1}
    path.write_text(json.dumps(value, ensure_ascii=False, **layout) + "\n", encoding="utf-8", newline="\n")


def download(url: str, data: bytes | None = None, timeout: int = 45, agent: str = USER_AGENT) -> str:
    request = urllib.request.Request(url, data=data, headers={"User-Agent": agent})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read().decode("utf-8")


def overpass(query: str):
    """OpenStreetMap. Le service refuse (406) les agents qui se présentent comme un navigateur."""
    body = urllib.parse.urlencode({"data": query}).encode()
    return json.loads(download("https://overpass-api.de/api/interpreter", body, 100, "ski-map-builder/1.0"))
