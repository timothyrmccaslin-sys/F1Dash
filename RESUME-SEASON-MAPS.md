# Season maps: resume note

Goal (from the owner): build a track map plus race replay for every 2026 race, in reverse
order, and list each one in the Race Playlist. Stop near the weekly usage limit, keep the site
deployable after every push, and resume after the usage reset (keep half the next week's usage
free for feature requests).

## Done
- Race Playlist (v79): header "Races" button opens a native `<dialog>`; entries come only from
  `web/data/packs/index.json` (the single source of truth).
- Playlist entries: 2026 R23 Abu Dhabi (session 11436), 2026 R22 Qatar (11428, v80), 2025 Abu Dhabi, 2024 British GP.

- 2026 R21 Las Vegas (11420) (v81)
- 2026 R19 Mexico City (11404) (v82), 2026 R18 United States/Austin (11396) (v83, scenery fix v84)
- 2026 R20 São Paulo (11412) (v85). It was skipped at first because `--gp-ways auto` locked onto the
  kart track and quarter-mile next to Interlagos (scale clamped at 0.90, 11 m RMS). Fixed by passing the
  GP raceway ways by id (list in the commit; pruned to 4.41 m RMS, mirror False) and `--relief 5`:
  Interlagos sits in a bowl and the 8x terrain exaggeration hid Curva do Sol and the main straight.
- 2026 R17 Singapore (11388) (v86). Street circuit with no raceway ways: scenery uses the new
  `--streets "<OSM street names>"` fit (outline onto the named roads, trimmed ICP; 4.43 m RMS, 3.17 m inlier RMS),
  plus `--floor 0 --relief 1.5 --smooth 4` because SRTM picks up the skyscrapers. Street list: see the commit / notes.
- 2026 R16 Bahrain GP in Malaysia / Sepang (11731) (v87). Auto pick failed (Handling Circuit and pit lanes);
  passed the GP raceway ways by id (3.78 m RMS) and `--relief 6 --smooth 4` (SRTM forest canopy made spikes).
  No turn numbers: MultiViewer has no Sepang map (404 for every year), so bake_corners now skips a 404.
  OpenF1 names this meeting "Bahrain Grand Prix", so the session title says Bahrain; the playlist says Malaysia.
- 2026 R15 Azerbaijan / Baku (11377) (v88). `--streets` (Neftçilər, Azadlıq, Üzeyir Hacıbəyli, Niyazi,
  İstiqlaliyyət, Zərifə Əliyeva, ... see /workspace/F1Dash-season-notes/baku_streets.txt) then `--relief 6 --smooth 3`.
  4.83 m RMS (2.93 m inlier). The --streets fit is now staged: named streets at scale 1, then all roads, then scale.
  Pick the names by fitting once and listing the roads within 15 m of the outline.
- 2026 R14 Spanish GP / Madring (11369) (v89). Auto raceway pick worked (3.78 m). `--relief 8 --smooth 3`.
  The track runs past/under the IFEMA halls: pack_scenery now drops buildings within `--clear` (default 8 m)
  of the racing line. No turn numbers: MultiViewer has no Madring map yet (404).
- Race packs for the remaining rounds are pre-built in the background by
  /workspace/F1Dash-season-notes/pack_queue.sh (log /tmp/packq.log); then run build_track.py with `--skip-pack`.
- 2026 R13 Italian GP / Monza (11361). Auto pick failed (banking, Junior and Pirelli loops); GP raceway ways by id (monza_gpways.txt in notes), 3.31 m RMS, `--relief 6`, 11 MultiViewer turns. (v90)
- 2026 R12 Dutch GP / Zandvoort (11353). Auto raceway pick, 4.67 m RMS, default terrain, 14 MultiViewer turns. (v91)
- (was skipped) 2026 R11 Hungarian GP (11342): OpenF1 location for most of the race only updates every ~3.5 s.
  Now built with `pack_session.py --synth-loc`: outline from the densest early lap (#63 lap 2, 4.32 km), cars placed
  on the outline from lap timing (TUM Budapest centreline is the fallback if no lap is dense).
- (was skipped) 2026 R6 Monaco GP (11299): OpenF1 `location` only has data for the first ~5 race laps. Now built with
  `pack_session.py --synth-loc`: outline from the densest early lap (lap 3), cars placed on the outline from lap timing.
- 2026 R10 Belgian GP / Spa (11334). Auto raceway pick, 3.70 m RMS. Terrain needed `--relief 3 --smooth 3` (pack_scenery directly): with more relief the 8x-exaggerated hills hide Bus Stop to La Source. 19 MultiViewer turns. (v92)
- 2026 R9 British GP / Silverstone (11326). Existing Silverstone scenery and circuit (circuit key 2) reused; 18 MultiViewer turns. pack_session.py now skips outline laps with no location data (2026 Monaco). (v93)
- 2026 R8 Austrian GP / Red Bull Ring (11315). Auto pick failed (68 m at scale 0.90, MotoGP/kart ways); explicit GP ways in F1Dash-season-notes/red_bull_ring_gpways.txt give 4.14 m, mirror False. --relief 6. 10 MultiViewer turns. (v94)
- 2026 R7 Barcelona GP / Catalunya (11307). Auto pick pruned to 5.45 m; the single main GP way id:831804327 alone gives 4.20 m, mirror False (--gp-ways id:831804327 --rebuild-scenery). --relief 6. 14 MultiViewer turns. (v95)
- 2026 R5 Canadian GP / Montreal (11291). Auto raceway pick, 4.02 m RMS, mirror False, --relief 4. 14 MultiViewer turns. Overpass main mirrors were down; lz4.overpass-api.de added first in pack_scenery. (v96)
- 2026 R4 Miami GP (11280). Auto raceway pick pruned to 9 ways, 3.76 m RMS, mirror False, --relief 4. 19 MultiViewer turns. (v97)
- 2026 R3 Japanese GP / Suzuka (11253). Auto pick failed (139 m, South course/kart ways); explicit GP ways in F1Dash-season-notes/suzuka_gpways.txt give 2.38 m, mirror False. Terrain `--relief 3 --smooth 3` (pack_scenery directly) so the Dunlop/Degner hills don't hide the track. 18 MultiViewer turns. (v98)
- 2026 R2 Chinese GP / Shanghai (11245). Auto raceway pick, 2.14 m RMS, mirror False, --relief 4. 16 MultiViewer turns. (v99)
- 2026 R1 Australian GP / Melbourne (11234). No usable raceway ways; the auto street fallback fits the Albert Park roads at 4.03 m RMS, mirror False. Terrain `--relief 2 --smooth 3` (pack_scenery directly): SRTM trees made fake hills that hid the track. 14 MultiViewer turns. (v100)
- 2026 R6 Monaco GP (11299). OpenF1 location stops after ~5 laps, so --synth-loc: cars move along the outline from lap timing (smooth, but no pit-lane or exact positions after lap 5). --streets (F1Dash-season-notes/monaco_streets.txt) 2.87 m RMS, mirror False, --relief 6. 19 MultiViewer turns. trackview: marker width ignores cross-slope. (v101)
- 2026 R11 Hungarian GP (11342). --synth-loc pack (OpenF1 positions only every ~3.5 s for most of the race; cars placed from lap timing). Auto raceway pick 4.25 m RMS, mirror False, --relief 6. 16 MultiViewer turns. (v102)
- 2025 R4 Bahrain GP / Sakhir (10014), missing from 2026 (Bahrain 2026 was cancelled). Auto raceway pick pruned to 4 ways, 4.27 m RMS, mirror False, --relief 4. 15 MultiViewer turns. (v105)
- 2025 R5 Saudi Arabian GP / Jeddah (10022), missing from 2026 (Saudi 2026 was cancelled). Explicit GP ways (F1Dash-season-notes/jeddah_gpways.txt) give 4.05 m, mirror False (auto pick was 5.76 m); --relief 4. 27 MultiViewer turns. Headshots now matched by driver name, not number (2025 #1 Verstappen no longer shows 2026 #1 Norris); Sakhir meta regenerated. (v106)
- 2025 R7 Emilia Romagna GP / Imola (9987), missing from 2026. Auto raceway pick pruned to 34 ways, 3.42 m RMS, mirror False, --relief 6. 19 MultiViewer turns. Headshots matched by name. (v107)

## Remaining tracks (reverse order; rounds from Jolpica, sessions from OpenF1)
Bahrain (11261) and Jeddah (11269) are in OpenF1 but not in the Jolpica calendar (not run), so skip them.
Run each line from the repo root, check the screenshot, then ship (bump cache, mirror docs/, test, commit, push).

- R20 São Paulo Grand Prix: `python3 scripts/build_track.py --session-key 11412 --round 20 --gp "São Paulo Grand Prix" --date 2026-11-08 --circuit-key 14 --circuit "Interlagos" --slug sao_paulo --lat -23.7036 --lon -46.6997 --tum-name SaoPaulo`
- R19 Mexico City Grand Prix: `python3 scripts/build_track.py --session-key 11404 --round 19 --gp "Mexico City Grand Prix" --date 2026-11-01 --circuit-key 65 --circuit "Mexico City" --slug mexico_city --lat 19.4042 --lon -99.0907 --tum-name MexicoCity`
- R18 United States Grand Prix: `python3 scripts/build_track.py --session-key 11396 --round 18 --gp "United States Grand Prix" --date 2026-10-25 --circuit-key 9 --circuit "Austin" --slug austin --lat 30.1328 --lon -97.6411 --tum-name Austin`
- R17 Singapore Grand Prix: `python3 scripts/build_track.py --session-key 11388 --round 17 --gp "Singapore Grand Prix" --date 2026-10-11 --circuit-key 61 --circuit "Marina Bay" --slug singapore --lat 1.2914 --lon 103.864 --tum-name none`
- R16 Bahrain Grand Prix in Malaysia: `python3 scripts/build_track.py --session-key 11731 --round 16 --gp "Bahrain Grand Prix in Malaysia" --date 2026-10-04 --circuit-key 12 --circuit "Sepang" --slug sepang --lat 2.76083 --lon 101.738 --tum-name Sepang`
- R15 Azerbaijan Grand Prix: `python3 scripts/build_track.py --session-key 11377 --round 15 --gp "Azerbaijan Grand Prix" --date 2026-09-26 --circuit-key 144 --circuit "Baku" --slug baku --lat 40.3725 --lon 49.8533 --tum-name none`
- R14 Spanish Grand Prix: `python3 scripts/build_track.py --session-key 11369 --round 14 --gp "Spanish Grand Prix" --date 2026-09-13 --circuit-key 153 --circuit "Madring" --slug madring --lat 40.46528 --lon -3.61528 --tum-name none`
- R13 Italian Grand Prix: `python3 scripts/build_track.py --session-key 11361 --round 13 --gp "Italian Grand Prix" --date 2026-09-06 --circuit-key 39 --circuit "Monza" --slug monza --lat 45.6156 --lon 9.28111 --tum-name Monza`
- R12 Dutch Grand Prix: `python3 scripts/build_track.py --session-key 11353 --round 12 --gp "Dutch Grand Prix" --date 2026-08-23 --circuit-key 55 --circuit "Zandvoort" --slug zandvoort --lat 52.3888 --lon 4.54092 --tum-name Zandvoort`
- R11 Hungarian Grand Prix: `python3 scripts/build_track.py --session-key 11342 --round 11 --gp "Hungarian Grand Prix" --date 2026-07-26 --circuit-key 4 --circuit "Hungaroring" --slug hungaroring --lat 47.5789 --lon 19.2486 --tum-name Budapest`
- R10 Belgian Grand Prix: `python3 scripts/build_track.py --session-key 11334 --round 10 --gp "Belgian Grand Prix" --date 2026-07-19 --circuit-key 7 --circuit "Spa-Francorchamps" --slug spa --lat 50.4372 --lon 5.97139 --tum-name Spa`
- R9 British Grand Prix: `python3 scripts/build_track.py --session-key 11326 --round 9 --gp "British Grand Prix" --date 2026-07-05 --circuit-key 2 --circuit "Silverstone" --slug silverstone --lat 52.0786 --lon -1.01694 --tum-name Silverstone`
- R8 Austrian Grand Prix: `python3 scripts/build_track.py --session-key 11315 --round 8 --gp "Austrian Grand Prix" --date 2026-06-28 --circuit-key 19 --circuit "Spielberg" --slug red_bull_ring --lat 47.2197 --lon 14.7647 --tum-name Spielberg`
- R7 Barcelona Grand Prix: `python3 scripts/build_track.py --session-key 11307 --round 7 --gp "Barcelona Grand Prix" --date 2026-06-14 --circuit-key 15 --circuit "Catalunya" --slug catalunya --lat 41.57 --lon 2.26111 --tum-name Catalunya`
- R6 Monaco Grand Prix: `python3 scripts/build_track.py --session-key 11299 --round 6 --gp "Monaco Grand Prix" --date 2026-06-07 --circuit-key 22 --circuit "Monte Carlo" --slug monaco --lat 43.7347 --lon 7.42056 --tum-name none`
- R5 Canadian Grand Prix: `python3 scripts/build_track.py --session-key 11291 --round 5 --gp "Canadian Grand Prix" --date 2026-05-24 --circuit-key 23 --circuit "Montreal" --slug montreal --lat 45.5 --lon -73.5228 --tum-name Montreal`
- R4 Miami Grand Prix: `python3 scripts/build_track.py --session-key 11280 --round 4 --gp "Miami Grand Prix" --date 2026-05-03 --circuit-key 151 --circuit "Miami" --slug miami --lat 25.9581 --lon -80.2389 --tum-name none`
- R3 Japanese Grand Prix: `python3 scripts/build_track.py --session-key 11253 --round 3 --gp "Japanese Grand Prix" --date 2026-03-29 --circuit-key 46 --circuit "Suzuka" --slug suzuka --lat 34.8431 --lon 136.541 --tum-name Suzuka`
- R2 Chinese Grand Prix: `python3 scripts/build_track.py --session-key 11245 --round 2 --gp "Chinese Grand Prix" --date 2026-03-15 --circuit-key 49 --circuit "Shanghai" --slug shanghai --lat 31.3389 --lon 121.22 --tum-name Shanghai`
- R1 Australian Grand Prix: `python3 scripts/build_track.py --session-key 11234 --round 1 --gp "Australian Grand Prix" --date 2026-03-08 --circuit-key 10 --circuit "Melbourne" --slug melbourne --lat -37.8497 --lon 144.968 --tum-name Melbourne`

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
- Street circuits (Singapore, Baku, Monaco, Miami, Las Vegas-style): pass `--streets` with the circuit's road names
  (build_track.py forwards it). Flat city circuits also want `--floor 0 --relief 1.5 --smooth 4` (pack_scenery directly).
- Steep circuits (Interlagos): `--relief 5` or so, or the exaggerated terrain hides parts of the track.
- `scenery-cache/` is not keyed by track. Delete it before each new track.
- `pack_drivers.py` overwrites `web/img/drivers/<n>.webp`. Restore those with git and point the
  meta photos at `img/drivers/live/*` (keep the current-season headshots).
- Scenery alignment must come out at about 3–5 m RMS with mirror False. If it doesn't, the GP
  raceway wasn't picked. Pass `--gp-ways "<name>"` or `--gp-ways "id:<osm way id>"`. Find the closed
  way that is about the lap length in `scenery-cache/raceways.json` (Lusail used `id:152483595`).
- Pack command used for Qatar: `python3 scripts/pack_session.py --session-key 11428 --tum-name Lusail --out web/data/packs/2026_r22_qatar_race.json`
  (Lusail has no TUM file, so it falls back to the OpenF1 outline).
- Circuit entry for live mode/turns: `node scripts/slim_circuit.mjs 150 <pack> "Lusail International Circuit" ./data/lusail_scenery.json --merge web/data/circuits.json`.

OpenF1 public REST returns 401 during any live session, so don't pack during a race weekend session.

## Race Playlist player (v103)
- web/queue.js (pure queue model, tested in web/queue.test.js), wired in app.js (pq*), UI in index.html/styles.css.
- Queue persists in localStorage "f1dash-queue-v1". Loop modes off -> all -> one. Back restarts, or goes to the previous
  race within 5 s of the start. Race end auto-advances. Only drives playback when not Live, not off-air, and the race on
  screen is the queue's current one, so Live, auto-switch-to-live and the off-air loop are unchanged.
- Media Session not added: music.js already owns navigator.mediaSession.
- Test drive: /workspace/F1Dash-season-notes/player-shot.mjs <ipad|phone> <outprefix> (server on :8798 serving web/).

## Historical circuits missing from 2026 (request: add tracks not in the 2026 playlist)
Public OpenF1 only has race sessions from 2023, so the search covers 2023-2025. Circuits in the 2026 playlist: keys
2,4,7,9,10,12,14,15,19,22,23,39,46,49,55,61,65,70,144,150,151,152,153. Missing: Sakhir (63), Jeddah (149), Imola (6).
2026 Bahrain (11261) and Saudi (11269) are is_cancelled. Each is built from its most recent race, `--year 2025`:
- 2025 R4 Bahrain GP (10014) done (v105). Playlist rows are grouped under "<year> season" headings (v104).
- 2025 R5 Saudi Arabian GP: `python3 scripts/build_track.py --year 2025 --session-key 10022 --round 5 --gp "Saudi Arabian Grand Prix" --date 2025-04-20 --circuit-key 149 --circuit "Jeddah" --slug jeddah --lat 21.6319 --lon 39.1044 --tum-name none`
- 2025 R7 Emilia Romagna GP: `python3 scripts/build_track.py --year 2025 --session-key 9987 --round 7 --gp "Emilia Romagna Grand Prix" --date 2025-05-18 --circuit-key 6 --circuit "Imola" --slug imola --lat 44.3439 --lon 11.7167 --tum-name none`
- Older than 2023 (Portimao, Paul Ricard, Istanbul, Sochi, Hockenheim ...) has no OpenF1 location data: not buildable.
- Ship: `YEAR=2025 ship.sh <stem> <slug> <shot> <name> "<note>" "<msg>"`.

## Track-only maps (request 9:09 CT Dec 8: tracks without race data, kept out of the Race Playlist; 9:16: every circuit back to 1950)
- Tracks browser = "Tracks" tab in the Races dialog (web/tracks.js, manifest web/data/tracks/index.json). Race circuits are
  "race" entries built in JS from circuits.json; map-only circuits are "map" entries with web/data/tracks/<slug>_track.json.
- Build: `python3 scripts/build_trackmap.py --circuit <jolpicaId> (--mv-key K --mv-year Y | --osm-km L [--osm-ways id:..]) [--relief 3 --smooth 3]`
  (years/name/place from scripts/f1_circuits.json; re-seed race entries with `python3 scripts/tracks_index.py`).
- Ship: `/workspace/F1Dash-season-notes/ship-track.sh <slug> <shot> "<note>" "<msg>"`; shot via
  `node /workspace/F1Dash-season-notes/tracks-shot.mjs /tmp/tk-<slug> ipad "<query>" "<name>"` -> /tmp/tk-<slug>-map.png.
- Order: most recent last F1 year first, working back; stop at ~48% weekly usage. Outline: MultiViewer key if it has one
  (F1 frame, turn numbers), else OSM raceway loop (no turn numbers). Skipped list kept below.
- Queue (last year): ricard 2022 MV28, istanbul 2021 MV59, sochi 2021 MV79, portimao 2021 MV147, nurburgring 2020 MV72,
  mugello 2020 OSM, hockenheimring 2019 MV34, yeongam/buddh 2013, valencia 2012, fuji/magny_cours 2008, indianapolis 2007, ...
- Shipped:
- Tracks browser shipped: Races/Tracks tabs, 26 race circuits as map-only entries (v108)
- ricard (Circuit Paul Ricard, last F1 2022): MultiViewer 28/2022 outline, 15 turns, scenery 3.66 m (icp fit, 98% matched), relief 4 (v109)
- istanbul (Istanbul Park, last F1 2021): MultiViewer 59/2021, 14 turns, scenery 3.86 m, clear 25 (v110)
- sochi (Sochi Autodrom, last F1 2021): MultiViewer 79/2021, 18 turns, scenery 4.06 m matched rms but only 65% of the outline has OSM road/raceway under it (seed by brute-force search; icproads) (v111)
- portimao (Algarve, last F1 2021): MultiViewer 147/2021, 15 turns, scenery 3.19 m (icp, 98% matched) (v112)
- nurburgring (GP-Strecke, last F1 2020; Nordschleife years 1951-76 not drawn): MultiViewer 72/2020, 15 turns, scenery 3.02 m (v113)
- mugello (last F1 2020): OSM raceway loop 5226 m (no MultiViewer key, no turn numbers), scenery fit 1.17 m (same OSM frame), relief 1.5 (v114)
- hockenheimring (last F1 2019; post-2002 short layout, not the old forest loop): MultiViewer 34/2019, 17 turns, scenery 1.54 m (icp, 97% matched) (v115)
- yeongam (Korean International Circuit, last F1 2013): OSM raceway loop 5589 m (target 5615), no turn numbers, scenery 1.27 m; loop finder now skips karting/rally/pit/narrow ways and dedupes shared stretches (v116)
- buddh (last F1 2013): OSM loop 5121 m (target 5125), no turn numbers, scenery 1.24 m (v117)
- fuji (last F1 2008; 2005 layout, not the 1976-77 one): OSM loop 4542 m, no turn numbers, scenery 1.28 m (v118)
- magny_cours (last F1 2008): OSM closed way 4440 m (target 4411), no turn numbers, scenery 1.34 m; loop finder now takes single closed ways and rejects loops >6% off the GP length (v119)
- indianapolis (last F1 2007; road course, 1950-60 Indy 500 oval years not drawn): OSM loop 4195 m (target 4192), no turn numbers, scenery 1.41 m; UNVERIFIED that the OSM infield is exactly the 2000-07 F1 infield (v120)
- galvez (Buenos Aires, last F1 1998): OSM loop 4258 m matching the 1995-98 No. 6 length (4259); UNVERIFIED that this combination of the many OSM variants is exactly No. 6; no turn numbers, scenery 1.37 m (v121)
- jerez (last F1 1997): OSM loop 4418 m (target 4428), no turn numbers, scenery 1.37 m (v122)
- estoril (last F1 1996): OSM loop 4353 m (target 4360, the 1994-96 layout), no turn numbers, scenery 1.22 m (v123)
- okayama (TI Aida, last F1 1995): OSM loop 3684 m (target 3703), no turn numbers, scenery 1.24 m (v124)
- kyalami (last F1 1993): OSM loop 4515 m = today's post-2015 layout (F1 1992-93 was 4261 m), no turn numbers, scenery 1.27 m; maps now show a layout note (Hockenheim, Nürburgring, Fuji, Indianapolis, Kyalami) (v125)
- donington (last F1 1993): OSM GP loop with Melbourne hairpin 3994 m (target 4023), no turn numbers, scenery 1.24 m (v126)
- brands_hatch (last F1 1986): OSM GP loop 3888 m = today's GP layout (F1 4206 m), --osm-tol 0.1, layout note shown, scenery 1.27 m; SKIP no longer drops 'Paddock Hill' (v127)
- zolder (last F1 1984): OSM loop 3992 m = today's layout (F1 4262 m), tol 0.1, layout note, scenery 1.33 m (v128)
- dijon (last F1 1984): OSM loop 3713 m (target 3887, 4.5% short), no turn numbers, scenery 1.27 m (v129)
- jarama (last F1 1981): OSM loop 3895 m = today's layout (F1 3312 m), tol 0.2, layout note, scenery 1.32 m; fixed loop assembly for split parallel edges (v130)
- watkins_glen (last F1 1980): OSM long course with the Boot 5431 m (target 5435), no turn numbers, scenery 1.25 m (v131)
- anderstorp (Scandinavian Raceway, last F1 1978): OSM loop 4004 m (target 4031), no turn numbers, scenery 1.39 m (v132)
- mosport (Canadian Tire Motorsport Park, last F1 1977): OSM loop 3931 m (target 3957), no turn numbers, scenery 1.25 m (v133)
- tremblant (last F1 1970): OSM loop 4283 m (target 4265), no turn numbers, scenery 1.30 m (v134)
- lemans (Bugatti, F1 1967): OSM loop 4184 m = today's Bugatti circuit (F1 1967 4422 m), layout note, scenery 1.27 m (v135)
- charade (last F1 1972): OSM closed way 3935 m = today's 4 km circuit (F1 used an 8 km road loop), layout note, relief 1.5, scenery 1.35 m; a slope still clips one corner at the bottom of the default view (v136)
- sebring (F1 1959): OSM loop 5857 m = today's course (F1 1959 airfield course 8.4 km), layout note, scenery 1.28 m (v137)
- - Aintree (map only): today's 2.4 km club circuit from the OSM raceway loop (F1 raced the 4.8 km Grand National course, 1955–62), no turn numbers, icp 1.26 m. pack_scenery icp skip list no longer drops names containing 'motor'. (v138)
- - Montjuïc (map only): park roads from the OSM route relation 'Circuit de Montjuïc' (rel 1147249, 3.78 km, one 1 m mapping gap bridged), no turn numbers. build_trackmap gained --osm-rel (route relation) and --osm-roads (regex on road name/ref) for public-road circuits; both fit scenery with icproads:tf=1;0;0;0. (v139)
- - Prince George Circuit (map only): lap from the OSM circuit relation 2579523 (3.89 km, the F1 3.92 km lap including the public-road straight), no turn numbers. build_trackmap --osm-route (road routing through waypoints) added; tried on Reims, which stays skipped. (v140)
- - Valencia Street Circuit (map only): OSM circuit relation 280461 (5.33 km vs 5.419 km; three mapping gaps bridged, 18/61 m straight and 156 m along the road), no turn numbers. pack_scenery icproads now copes with no raceways in the box. (v141)
- - Adelaide (map only): today's 3.26 km Adelaide 500 layout from the OSM circuit relation 3121459 (F1 raced the 3.78 km layout, noted under the map), no turn numbers. (v142)
- - Long Beach (map only): today's 3.25 km Grand Prix of Long Beach course from the OSM route relation 18052024 (F1's 1976-83 layouts differed, noted under the map), no turn numbers. (v143)
- - AVUS (map only): the 1959 8.3 km lap stitched from OSM (scripts/avus_lap.json, via build_trackmap --outline-latlon): north curve = the 'AVUS Nordkurve' service ring on the old banking site, both A115 carriageways, south hairpin just north of the Hüttenweg exit as a straight crossover (8.19 km); no turn numbers. build_trackmap road_route now respects one-way streets and '>' jump waypoints. (v144)
- - Detroit (map only): today's 2.68 km downtown Detroit Grand Prix course from the OSM circuit relation 17665938 (F1 raced 1982-88 on a different ~4 km Renaissance Center layout, noted under the map), no turn numbers. (v145)
- - Pescara (map only, approximate): 26.2 km road route (build_trackmap --osm-route, no preferred roads) from Via del Circuito in Pescara through Villa Raspa, Valle Carbone, Spoltore, Case Fornace, Cappelle sul Tavo, Montesilvano and back down the coast; 25.8 km official. Scenery thinned with scripts/thin_scenery.py --bld 100 --road 150 (3.4 MB -> 1.2 MB). (v146)
<!-- /track-only -->
- Skipped (checked Dec 8: OSM raceways, circuit/route relations, disused/abandoned raceway tags, MultiViewer):
  - phoenix (1989-91): street circuit; no OSM circuit relation or raceway, and no source for the exact street sequence.
  - dallas (Fair Park 1984): temporary street circuit inside Fair Park; nothing mapped.
  - long-gone venues: jacarepagua (demolished 2012 for the Olympic Park), las_vegas (Caesars Palace car park 1981-82), nivelles (1972-74, demolished), riverside (1960, demolished).
  - essarts (Rouen-les-Essarts, 1952-68): only short disused-raceway fragments in OSM; the Nouveau Monde section was cut by the autoroute.
  - reims (Reims-Gueux, 1950-66): the 1954-66 lap used two bypass roads and the Muizon hairpin, which no longer exist; today's D27/N31/Gueux-Muizon roads give 10.7 km against 8.3 km.
  - zeltweg (1964): airfield runway/taxiway circuit; OSM has the runways but nothing that fixes the 3.2 km layout.
  - boavista (Porto 1958/60), monsanto (Lisbon 1959), pedralbes (Barcelona 1951/54), ain-diab (Casablanca 1958), bremgarten (Bern 1950-54): public-road circuits with no OSM circuit relation and no reliable street-by-street description, so a road route would be guesswork.
