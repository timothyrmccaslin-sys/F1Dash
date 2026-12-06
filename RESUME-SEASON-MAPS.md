# Season maps: resume note

Goal (from the owner): build a track map plus race replay for every 2026 race, in reverse
order, and list each one in the Race Playlist. Stop near the weekly usage limit, keep the site
deployable after every push, and resume after the usage reset (keep half the next week's usage
free for feature requests).

## Done
- Race Playlist (v79): header "Races" button opens a native `<dialog>`; entries come only from
  `web/data/packs/index.json` (the single source of truth).
- Playlist entries: 2026 R23 Abu Dhabi (session 11436), 2025 Abu Dhabi, 2024 British GP.

## Next tracks (2026, reverse order)
1. R22 Qatar (Lusail, circuitKey 150, race session 11428), **next, partly done**. The race pack,
   meta (headshots point at the current-season `img/drivers/live/` photos) and weather are on the
   branch `season-maps-wip` under `web/data/packs/2026_r22_qatar_*`. Still to do: scenery, circuit
   entry, corners, manifest entry. Scenery failed: `pack_scenery.py --bbox 25.475,51.440,25.500,51.465`
   fetched the Lusail raceways fine (10 ways, incl. "Lusail International Circuit" plus MotoGP/pit
   ways), but `align()` got an empty point set (ValueError in matmul at line ~125). Check how
   `rpts` picks the raceway ways at Lusail.
2. R21 Las Vegas (circuitKey 152, session 11420)
3. R20 São Paulo (Interlagos, circuitKey 14, session 11412)
4. R19 Mexico City (circuitKey 65, session 11404)
5. ...then earlier rounds. List them with
   `curl "https://api.openf1.org/v1/sessions?year=2026&session_type=Race"`

## Steps per track (public OpenF1 only, no credentials)
1. Race pack: `python3 scripts/pack_session.py` for the session key. Write it to
   `web/data/packs/2026_rNN_<slug>_race.json`, plus `_meta.json` (pack_drivers.py) and
   `_weather.json` (pack_weather.py).
2. Scenery: `python3 scripts/pack_scenery.py --pack <race pack> --bbox S,W,N,E --out web/data/<slug>_scenery.json`.
3. Turn numbers: `node scripts/bake_corners.mjs --from <circuitKey>=<mv.json>` (MultiViewer
   corners). This adds the circuit to `web/data/circuits.json`. Then check that
   `web/turns.test.js` still passes (it checks corners sit near the centreline).
4. Add one entry to `web/data/packs/index.json` (id, year, round, gp, date, circuit,
   circuitKey, pack, meta, weather, scenery).
5. Run `node --test web/*.test.js`. Screenshot the default zoomed-out 3D view (pick the race in Races).
6. Bump `CACHE` in `web/sw.js`, then run `cp -a web/. docs/ && find docs -name '*.test.js' -delete`.
   Commit, then `git push origin HEAD:main`. Push only a complete track.

Notes:
- `scenery-cache/` is not keyed by track. Delete it before each new track.
- `pack_drivers.py` overwrites `web/img/drivers/<n>.webp`. Restore those with git and point the
  meta photos at `img/drivers/live/*` (keep the current-season headshots).
- Circuit entry for live mode/turns: `node scripts/slim_circuit.mjs 150 <pack> "Lusail International Circuit" ./data/lusail_scenery.json --merge web/data/circuits.json`.

OpenF1 public REST returns 401 during any live session, so don't pack during a race weekend session.
