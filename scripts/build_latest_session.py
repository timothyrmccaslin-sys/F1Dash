#!/usr/bin/env python3
"""Build the off-air replay: the most recent finished session, packed for F1Dash.

When Live is selected and no session is running, the app loops this replay and says
what it is (web/data/latest_session.json) and when the next session starts.

Pipeline (all OpenF1 public REST history, CC BY-NC-SA 4.0, no credentials):
  pack_session.py   -> web/data/latest_<key>_pack.json   (positions, laps, race control, ...)
  pack_weather.py   -> web/data/latest_<key>_weather.json
  driver names + laps -> web/data/latest_<key>_meta.json (photos come from live_photos.json)
  manifest          -> web/data/latest_session.json

Usage (after a session ends and OpenF1 has its data, ~15 min):
  python3 scripts/build_latest_session.py            # newest finished session
  python3 scripts/build_latest_session.py --session-key 11432
Then mirror web/ to docs/ (scripts/build.sh does it, or copy web/data), bump the cache name in
web/sw.js, commit and push.
"""
import argparse, json, subprocess, sys, time, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "web" / "data"
UA = "F1Dash/0.1 (unofficial fan project; +https://github.com/timothyrmccaslin-sys/F1Dash)"
TUM = {70: "YasMarina", 2: "Silverstone"}  # circuit key -> vendor-tum track name


def get(path, **q):
    url = "https://api.openf1.org/v1/" + path + "?" + urllib.parse.urlencode(q, safe=":><=+")
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def newest_finished():
    now = datetime.now(timezone.utc)
    rows = get("sessions", **{"date_start>": (now.replace(microsecond=0) - timedelta(days=10)).strftime("%Y-%m-%dT%H:%M:%S")})
    done = [r for r in rows if not r.get("is_cancelled") and datetime.fromisoformat(r["date_end"]) + timedelta(minutes=20) <= now]
    if not done:
        sys.exit("no finished session in the last 10 days")
    return max(done, key=lambda r: r["date_end"])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--session-key", type=int)
    ap.add_argument("--skip-pack", action="store_true", help="reuse the existing latest_<key>_pack.json (debug)")
    a = ap.parse_args()
    sess = get("sessions", session_key=a.session_key)[0] if a.session_key else newest_finished()
    key, circuit = sess["session_key"], sess["circuit_key"]
    print("== latest session", key, sess["session_name"], sess["date_start"], flush=True)
    # file names carry the session key, so a cached manifest can never point at a different session's pack
    name = f"latest_{key}"
    pack_path = DATA / f"{name}_pack.json"
    run = lambda *c: subprocess.run([sys.executable, *map(str, c)], check=True, cwd=ROOT)
    if not a.skip_pack:
        run("scripts/pack_session.py", "--session-key", key, "--tum-name", TUM.get(circuit, sess["circuit_short_name"].replace(" ", "")), "--out", pack_path)
    run("scripts/pack_weather.py", "--session-key", key, "--pack", pack_path, "--out", DATA / f"{name}_weather.json")

    pack = json.loads(pack_path.read_text())
    circuits = json.loads((DATA / "circuits.json").read_text()).get("circuits", {})
    reg = circuits.get(str(circuit)) or {}
    # pit-lane timings in a short session are noisy: use the circuit registry's pit loss when we have it
    if reg.get("pit"):
        p = reg["pit"]
        pack["pitLoss"].update({"green": p.get("green", pack["pitLoss"]["green"]), "sc": p.get("sc", pack["pitLoss"]["sc"]), "vsc": p.get("vsc", pack["pitLoss"]["vsc"])})
        pack_path.write_text(json.dumps(pack, separators=(",", ":")))

    photos = json.loads((DATA / "live_photos.json").read_text())
    rows = {int(r["driver_number"]): r for r in get("drivers", session_key=key)}
    drivers = {}
    for d in pack["drivers"]:
        r = rows.get(d["n"], {})
        photo = photos.get(d["tla"]) or ""
        drivers[str(d["n"])] = {"first": (r.get("first_name") or "").title(), "last": (r.get("last_name") or "").title(), "cc": r.get("country_code") or "", "photo": photo}
    laps = {}
    for l in pack.get("laps", []):
        if l.get("dur") is None or l.get("t") is None:
            continue
        laps.setdefault(str(l["n"]), []).append([l["lap"], int(l["t"] + l["dur"] * 1000), l["dur"], 1 if l.get("pit") else 0])
    for v in laps.values():
        v.sort()
    (DATA / f"{name}_meta.json").write_text(json.dumps({
        "source": "OpenF1 drivers endpoint (CC BY-NC-SA 4.0). Driver photos © Formula 1, stored locally for this unofficial non-commercial fan project.",
        "session": key, "drivers": drivers, "laps": laps}, separators=(",", ":")))

    meeting = pack["session"]["name"]
    man = {
        "v": 1, "key": key, "meetingKey": sess["meeting_key"], "circuitKey": circuit,
        "year": sess["year"], "meeting": meeting, "session": sess["session_name"], "type": sess["session_type"],
        "start": sess["date_start"], "end": sess["date_end"],
        "pack": f"./data/{name}_pack.json", "meta": f"./data/{name}_meta.json",
        "weather": f"./data/{name}_weather.json", "scenery": reg.get("scenery"),
        "builtAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source": "OpenF1 (CC BY-NC-SA 4.0)",
    }
    (DATA / "latest_session.json").write_text(json.dumps(man, indent=1))
    for old in DATA.glob("latest_*_*.json"):  # drop the previous session's files
        if not old.name.startswith(name + "_"):
            old.unlink()
    print("wrote latest_session.json:", meeting, sess["session_name"], flush=True)


if __name__ == "__main__":
    main()
