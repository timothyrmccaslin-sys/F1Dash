#!/usr/bin/env python3
"""Build web/data/drivers_meta.json: driver names, country codes and headshot
URLs for the racer cards, plus per-driver lap times from the race pack.

Source: OpenF1 /v1/drivers (CC BY-NC-SA 4.0). Headshot URLs point at the F1
media CDN as returned by OpenF1; they are hot-linked at runtime, never copied
into this repo.

Usage:
  python3 scripts/pack_drivers.py --session-key 9558 \\
      --pack web/data/silverstone_2024_race.json --out web/data/drivers_meta.json
"""
import argparse, json, urllib.request

UA = "F1Dash/0.1 (unofficial fan project; +https://github.com/timothyrmccaslin-sys/F1Dash)"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--session-key", type=int, required=True)
    ap.add_argument("--pack", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    req = urllib.request.Request(f"https://api.openf1.org/v1/drivers?session_key={a.session_key}", headers={"User-Agent": UA})
    rows = json.load(urllib.request.urlopen(req, timeout=30))
    pack = json.load(open(a.pack))
    drivers = {}
    for r in rows:
        n = r["driver_number"]
        drivers[str(n)] = {
            "first": (r.get("first_name") or "").title(),
            "last": (r.get("last_name") or "").title(),
            "cc": r.get("country_code") or "",
            "photo": r.get("headshot_url") or "",
        }
    laps = {}
    for l in pack.get("laps", []):
        if l.get("dur") is None or l.get("t") is None:
            continue
        laps.setdefault(str(l["n"]), []).append([l["lap"], int(l["t"] + l["dur"] * 1000), l["dur"], 1 if l.get("pit") else 0])
    for v in laps.values():
        v.sort()
    out = {"source": "OpenF1 drivers endpoint (CC BY-NC-SA 4.0); photos hot-linked from the F1 media CDN", "session": a.session_key, "drivers": drivers, "laps": laps}
    with open(a.out, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print("wrote", a.out, len(drivers), "drivers")


if __name__ == "__main__":
    main()
