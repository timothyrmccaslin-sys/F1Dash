# F1Dash

An unofficial, installable race-replay dashboard for Formula 1.

Standings sit on the left. A large track map on the right places cars by **time gap**, not just GPS, so close racing stays readable. A **Circle of Doom** view (inspired by the pit-wall graphic and MultiViewer) shows where a driver would rejoin after a pit stop, including Safety Car and VSC marks.

This is a fan project. It is **not affiliated with, endorsed by, or associated with** the Formula 1 companies. F1, FORMULA ONE, FORMULA 1 and related marks are trade marks of Formula One Licensing B.V.

**Live:** https://timothyrmccaslin-sys.github.io/F1Dash/

## What’s in v1

- Replay of the **2024 British Grand Prix** at Silverstone
- Timing tower with interval and gap to leader, team colours, tyre compound, and `+N` for lapped cars
- Time-mapped 3D track (on by default) with team-colour car markers: a filled disc, a clear gap, and a same-colour ring
- Circle of Doom with pit-now window and SC / VSC pit-loss marks, calibrated from OpenF1 pit data
- Team-colour theme for the chrome; driver cards keep their own constructor colour
- Rust/WebAssembly replay engine + Canvas renderer, as a fullscreen-capable PWA

## Data

- [OpenF1](https://openf1.org/) session data, licensed [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). Packs are derived and cached locally in the app (IndexedDB via the service worker cache). Do not treat this repo as a redistribution of the raw OpenF1 API.
- Track left/right widths from the [TUMFTM racetrack database](https://github.com/TUMFTM/racetrack-database) (LGPL-3.0), applied as a corridor around an OpenF1 reference lap so cars sit in the same frame as the ribbon. A copy of the Silverstone files and the upstream licence is in `vendor-tum/`.
- Scenery (`web/data/silverstone_scenery.json`: buildings, roads, other circuits, water/woods) from [OpenStreetMap](https://www.openstreetmap.org/copyright), © OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/). Terrain contours and hillshade from [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen; SRTM and other sources). Built by `scripts/pack_scenery.py`, which aligns the OSM circuit to the OpenF1 outline (Silverstone: 4.7 m RMS) and embeds the height grid. The 3D view renders terrain, buildings and the track with WebGL2 (`web/glscene.js`, falling back to Canvas 2D): terrain heights get an 8x vertical exaggeration and building heights (OSM `height`/`building:levels`, else type/size defaults) 1.2x, so the real ~35 m of relief reads at circuit scale. Buildings are planted on the lowest ground under their footprint with walls running below the surface:

  ```
  python3 scripts/pack_scenery.py --pack web/data/silverstone_2024_race.json \
    --bbox 52.050,-1.045,52.092,-0.985 --out web/data/silverstone_scenery.json
  ```
- FastF1 and Jolpica are scaffolded for later historical / same-track comparisons.
- Driver cards (`web/data/drivers_meta.json`, built by `scripts/pack_drivers.py`): first/last name and `country_code` from the OpenF1 drivers endpoint plus per-lap times from the race pack. Headshots are downloaded from the F1 media CDN URL OpenF1 returns (the current image for that driver id) and stored locally as WebP in `web/img/drivers/` (built by the same script). Images are © Formula 1, used here only for this unofficial non-commercial fan project. The app serves those local files and falls back to initials only if a file is missing. No official F1 or team logos are used (team-colour emblem with a short code instead). Fonts: self-hosted [Barlow Condensed](https://fonts.google.com/specimen/Barlow+Condensed) (SIL OFL 1.1, `web/fonts/OFL-BarlowCondensed.txt`).

- Layers menu (header, upper right; choices persist in `localStorage`, both default off): **Performance** is a game-style FPS / frame-time counter; **Doppler** is a small rain-radar panel (`web/doppler.js`). Its numbers are real OpenF1 weather (`web/data/weather.json`, built by `scripts/pack_weather.py`: rainfall flag, humidity, wind direction and speed, re-timed to the replay clock); the cloud cells are a stylized visualization, not radar imagery. "Rain incoming" is the time to the next `rainfall=1` sample divided by the field's recent lap pace.
- Selecting a driver: the card's × closes the card but keeps the driver selected; tap the driver's list card or car again to reopen it; tap them once more with the card open, or tap empty track / circle, to deselect.

## Develop

Needs Rust (wasm32-unknown-unknown), [wasm-pack](https://rustwasm.github.io/wasm-pack/), and Python 3.

```bash
# Rebuild a race pack (respects OpenF1’s 3 req/s, 30 req/min budget)
python3 scripts/pack_session.py --session-key 9558 --tum-name Silverstone \
  --out web/data/silverstone_2024_race.json

# Compile the engine and fill docs/ for GitHub Pages
./scripts/build.sh

python3 -m http.server 8765 --directory docs
```

## Licence

Application code is MIT (see `LICENSE`). OpenF1 data, TUM track geometry, OpenStreetMap data, terrain tiles and Formula 1 driver photographs keep their own licences, as noted above.
