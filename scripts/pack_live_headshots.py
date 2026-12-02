#!/usr/bin/env python3
"""Store the current grid's headshots locally for live mode.

Reads a DriverList (from the relay /probe snapshot or a saved SignalR snapshot
JSON) and saves each driver's F1 CDN portrait as web/img/drivers/live/<Reference>.webp,
then writes web/data/live_photos.json {Reference: path}.
Usage: python3 scripts/pack_live_headshots.py snapshot.json
"""
import io, json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from pack_drivers import fetch_bytes, source_photo_url, optimize  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
snap = json.load(open(sys.argv[1]))
dl = snap.get("DriverList", snap)
out = {}
for n, d in dl.items():
    if not isinstance(d, dict) or not d.get("Reference"):
        continue
    url = source_photo_url(d.get("HeadshotUrl") or "")
    if not url:
        print("no photo", d.get("Tla")); continue
    dest = ROOT / "web/img/drivers/live" / f'{d["Reference"]}.webp'
    try:
        data, _ = fetch_bytes(url)
        size, nbytes = optimize(data, dest)
        out[d["Reference"]] = f'img/drivers/live/{d["Reference"]}.webp'
        print(d["Tla"], size, nbytes)
    except Exception as e:  # keep going; the app falls back to the CDN URL / initials
        print("fail", d.get("Tla"), e)
json.dump(out, open(ROOT / "web/data/live_photos.json", "w"), indent=0, sort_keys=True)
