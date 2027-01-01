"""Ouvre les compteurs de fréquentation des prochains jours (voir src/visit.js).

    python tools/open_days.py [jours]

Un compteur est un petit fichier joint à la release « frequentation-AAAA » : GitHub en compte
les téléchargements. Sans fichier, les passages du jour seraient perdus ; on en crée donc
d'avance, assez pour couvrir l'été, où le relevé automatique ne tourne pas. Un fichier déjà
là n'est jamais remplacé : son compte repartirait de zéro. Il faut `gh`, connecté.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path

REPO = "magcad/Ski7Laux"
AHEAD = 220
BATCH = 40
NOTES = ("Compteurs anonymes de fréquentation, un fichier par jour : rien à télécharger ici. "
         "Les chiffres : https://magcad.github.io/Ski7Laux/frequentation.html")


def gh(*args: str) -> str:
    return subprocess.run(["gh", *args, "-R", REPO], check=True, capture_output=True, text=True, encoding="utf-8").stdout


def main() -> int:
    ahead = int(sys.argv[1]) if len(sys.argv) > 1 else AHEAD
    wanted: dict[int, list[str]] = {}
    for offset in range(-1, ahead):  # la veille : ailleurs dans le monde, il est encore hier
        day = date.today() + timedelta(days=offset)
        if day.year >= 2027:
            wanted.setdefault(day.year, [f"nouveaux-{day.year}.txt"]).append(f"jour-{day}.txt")
    existing = {r["tagName"] for r in json.loads(gh("release", "list", "--limit", "100", "--json", "tagName"))}
    for year, names in wanted.items():
        tag = f"frequentation-{year}"
        if tag not in existing:
            gh("release", "create", tag, "--prerelease", "--title", f"Fréquentation {year}", "--notes", NOTES)
        have = {a["name"] for a in json.loads(gh("release", "view", tag, "--json", "assets"))["assets"]}
        missing = [name for name in names if name not in have]
        with tempfile.TemporaryDirectory() as folder:
            for name in missing:
                (Path(folder) / name).write_text("+1\n", encoding="ascii")
            for i in range(0, len(missing), BATCH):
                gh("release", "upload", tag, *(str(Path(folder) / name) for name in missing[i:i + BATCH]))
        print(f"{tag} : {len(missing)} compteurs ouverts, {len(have)} déjà là")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
