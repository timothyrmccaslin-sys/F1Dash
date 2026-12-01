//! F1Dash replay engine compiled to WebAssembly.
//! Load a packed session once, then tick the playhead and read a scene.

mod interp;

use serde::Deserialize;
use crate::interp::{cam_alpha, interp_gap, smooth_unwrapped, unwrap_s, stable_run, will_fall, POS_HOLD_MS, FALL_WINDOW_MS, FALL_PLACES};
use std::collections::HashMap;
use wasm_bindgen::prelude::*;

const TAU: f64 = std::f64::consts::TAU;

#[derive(Debug, Deserialize)]
struct Pack {
    session: SessionMeta,
    #[serde(rename = "durationMs")]
    duration_ms: f64,
    #[serde(rename = "tLapRef")]
    t_lap_ref: f64,
    #[serde(rename = "pitLoss")]
    pit_loss: PitLoss,
    sectors: Option<Vec<f64>>,
    drivers: Vec<DriverIn>,
    outline: Vec<[f64; 2]>,
    left: Vec<[f64; 2]>,
    right: Vec<[f64; 2]>,
    raceline: Option<Vec<[f64; 2]>>,
    #[serde(rename = "refLap")]
    ref_lap: RefLap,
    gaps: GapsIn,
    loc: HashMap<String, LocIn>,
    stints: Vec<StintIn>,
    pits: Vec<PitIn>,
    laps: Vec<LapIn>,
    #[serde(rename = "raceControl")]
    race_control: Vec<RcIn>,
    neutral: Vec<NeutralIn>,
    tum: Option<TumMeta>,
}

#[derive(Debug, Deserialize, Clone)]
struct SessionMeta {
    key: u32,
    year: Option<u32>,
    name: Option<String>,
    session: Option<String>,
    location: Option<String>,
    circuit: Option<String>,
    country: Option<String>,
}

#[derive(Debug, Deserialize, Clone)]
struct TumMeta {
    used: bool,
    name: Option<String>,
    #[serde(rename = "rmsM")]
    rms_m: Option<f64>,
}

#[derive(Debug, Deserialize, Clone)]
struct PitLoss {
    green: f64,
    vsc: f64,
    sc: f64,
}

#[derive(Debug, Deserialize)]
struct DriverIn {
    n: u8,
    tla: String,
    name: String,
    team: String,
    color: String,
}

#[derive(Debug, Deserialize)]
struct RefLap {
    t: Vec<i64>,
    s: Vec<f64>,
    x: Vec<f64>,
    y: Vec<f64>,
}

#[derive(Debug, Deserialize)]
struct GapsIn {
    t: Vec<i64>,
    #[serde(rename = "byDrv")]
    by_drv: HashMap<String, GapSeriesIn>,
}

#[derive(Debug, Deserialize)]
struct GapSeriesIn {
    gap: Vec<Option<i32>>,
    intv: Vec<Option<i32>>,
    pos: Vec<Option<u8>>,
    down: Vec<Option<u8>>,
}

#[derive(Debug, Deserialize)]
struct LocIn {
    t0: i64,
    dt: i64,
    x: Vec<f64>,
    y: Vec<f64>,
}

#[derive(Debug, Deserialize)]
struct StintIn {
    n: u8,
    comp: Option<String>,
    l0: Option<u16>,
    l1: Option<u16>,
}

#[derive(Debug, Deserialize)]
struct PitIn {
    n: u8,
    t: Option<i64>,
    lap: Option<u16>,
    lane: Option<f64>,
}

#[derive(Debug, Deserialize)]
struct LapIn {
    n: u8,
    lap: Option<u16>,
    t: i64,
    dur: Option<f64>,
    pit: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct RcIn {
    t: i64,
    msg: Option<String>,
    flag: Option<String>,
    cat: Option<String>,
}

#[derive(Debug, Deserialize)]
struct NeutralIn {
    t0: i64,
    t1: i64,
    k: String,
}

#[derive(Clone)]
struct Driver {
    n: u8,
    tla: String,
    name: String,
    team: String,
    color: String,
}

#[derive(Clone, Default)]
struct GapAt {
    gap_cs: Option<i32>,
    int_cs: Option<i32>,
    pos: u8,
    down: u8,
}

struct LocSeries {
    t0: i64,
    dt: i64,
    x: Vec<f64>,
    y: Vec<f64>,
    /// Projected along-track distance at each 1 Hz sample, 0..outline_len.
    s: Vec<f64>,
    /// Unwrapped (nearly monotone) s, for wrap-aware interpolation.
    s_u: Vec<f64>,
    /// Distance from the outline at each sample (pit / off-track when large).
    off: Vec<f64>,
}

struct GapKnots {
    t: Vec<f64>,
    gap_s: Vec<f64>,
    pits: Vec<f64>,
}

struct DriverLaps {
    // t_start, lap_number, duration
    rows: Vec<(i64, u16, Option<f64>)>,
}

struct Loaded {
    session: SessionMeta,
    tum: Option<TumMeta>,
    duration_ms: f64,
    t_lap_ref: f64, // seconds
    pit_loss: PitLoss,
    sectors: Vec<f64>,
    drivers: Vec<Driver>,
    outline: Vec<[f64; 2]>,
    left: Vec<[f64; 2]>,
    right: Vec<[f64; 2]>,
    raceline: Vec<[f64; 2]>,
    outline_s: Vec<f64>,
    outline_len: f64,
    // ref lap: time_ms-into-lap, distance
    ref_t: Vec<f64>,
    ref_s: Vec<f64>,
    gap_t: Vec<f64>,
    // parallel, forward-filled pos/down (and last-known raw cs), same length as gap_t
    gap_of: HashMap<u8, Vec<GapAt>>,
    pos_of: HashMap<u8, Vec<u8>>,
    down_of: HashMap<u8, Vec<u8>>,
    // non-null gap-to-leader knots, seconds, for session-time interpolation
    gap_knots: HashMap<u8, GapKnots>,
    loc: HashMap<u8, LocSeries>,
    laps: HashMap<u8, DriverLaps>,
    stints: Vec<StintIn>,
    pits: Vec<PitIn>,
    race_control: Vec<RcIn>,
    neutral: Vec<NeutralIn>,
    bounds: [f64; 4], // minx, miny, maxx, maxy
}

#[derive(Clone, Copy)]
struct CarState {
    n: u8,
    x: f64,
    y: f64,
    heading: f64,
    pos: u8,
    gap_cs: i32, // -1 = unknown
    int_cs: i32,
    gap_s: f64,  // seconds; -1.0 = unknown; 0.0 for the leader
    int_s: f64,
    down: u8,
    lap: u16,
    in_pit: bool,
    t_through: f64, // seconds into current lap, 0..t_lap_ref
    s: f64,
    /// Position/down after ignoring OpenF1 flicker (look-ahead, no lag).
    stable_pos: u8,
    stable_down: u8,
    /// Official position will worsen by 3+ places in the next 15 s (typical pit).
    falling: bool,
}

struct Camera {
    cx: f64,
    cy: f64,
    scale: f64, // world metres that should fit in the shorter canvas axis? actually "span" in metres
    span: f64,
}

#[wasm_bindgen]
pub struct Engine {
    pack: Option<Loaded>,
    playhead: f64,
    playing: bool,
    speed: f64,
    selected: u8, // 0 = none / leader-relative only
    gps_mode: bool,
    battle_zoom: bool,
    cars: Vec<CarState>,
    cam: Camera,
    ticks: Vec<[f64; 2]>,      // world positions of tick marks (mid)
    tick_kind: Vec<u8>,        // 0=0.2, 1=0.5, 2=1.0
    tick_dir: Vec<[f64; 2]>,   // outward normal
    last_msg: String,
    track_status: String, // GREEN / SC / VSC / YELLOW / RED
    /// Display-time dt of the last tick, for camera follow. 0 => snap.
    frame_dt_ms: f64,
    cam_snap: bool,
    /// Sticky battle-zoom pair (trailing, ahead) so switches don't flicker.
    battle_pair: Option<(u8, u8)>,
}

#[wasm_bindgen]
impl Engine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Engine {
        Engine {
            pack: None,
            playhead: 0.0,
            playing: false,
            speed: 4.0,
            selected: 0,
            gps_mode: false,
            battle_zoom: true,
            cars: Vec::new(),
            cam: Camera {
                cx: 0.0,
                cy: 0.0,
                scale: 1.0,
                span: 2000.0,
            },
            ticks: Vec::new(),
            tick_kind: Vec::new(),
            tick_dir: Vec::new(),
            last_msg: String::new(),
            track_status: "GREEN".into(),
            frame_dt_ms: 0.0,
            cam_snap: true,
            battle_pair: None,
        }
    }

    #[wasm_bindgen]
    pub fn load_pack(&mut self, json: &str) -> Result<(), JsValue> {
        let pack: Pack = serde_json::from_str(json)
            .map_err(|e| JsValue::from_str(&format!("pack parse: {e}")))?;
        let loaded = prepare(pack);
        self.cam.cx = (loaded.bounds[0] + loaded.bounds[2]) * 0.5;
        self.cam.cy = (loaded.bounds[1] + loaded.bounds[3]) * 0.5;
        let w = loaded.bounds[2] - loaded.bounds[0];
        let h = loaded.bounds[3] - loaded.bounds[1];
        self.cam.span = w.max(h) * 1.18;
        self.playhead = 0.0;
        self.pack = Some(loaded);
        self.cam_snap = true;
        self.battle_pair = None;
        self.rebuild();
        Ok(())
    }

    #[wasm_bindgen]
    pub fn duration_ms(&self) -> f64 {
        self.pack.as_ref().map(|p| p.duration_ms).unwrap_or(0.0)
    }

    #[wasm_bindgen]
    pub fn playhead(&self) -> f64 {
        self.playhead
    }

    #[wasm_bindgen]
    pub fn set_playhead(&mut self, t_ms: f64) {
        let d = self.duration_ms();
        let t = t_ms.clamp(0.0, d.max(0.0));
        // Scrub / jump must show the exact state at t, no camera catch-up.
        if (t - self.playhead).abs() > 250.0 {
            self.cam_snap = true;
        }
        self.playhead = t;
        self.rebuild();
    }

    #[wasm_bindgen]
    pub fn set_playing(&mut self, p: bool) {
        self.playing = p;
    }

    #[wasm_bindgen]
    pub fn playing(&self) -> bool {
        self.playing
    }

    #[wasm_bindgen]
    pub fn set_speed(&mut self, s: f64) {
        self.speed = s.clamp(0.25, 16.0);
    }

    #[wasm_bindgen]
    pub fn speed(&self) -> f64 {
        self.speed
    }

    #[wasm_bindgen]
    pub fn tick(&mut self, dt_ms: f64) {
        self.frame_dt_ms = dt_ms.max(0.0);
        if self.playing {
            let d = self.duration_ms();
            self.playhead = (self.playhead + dt_ms * self.speed).clamp(0.0, d);
            if self.playhead >= d && d > 0.0 {
                self.playing = false;
                self.cam_snap = true;
            }
        }
        self.rebuild();
        self.cam_snap = false;
    }

    #[wasm_bindgen]
    pub fn set_selected(&mut self, n: u8) {
        self.selected = n;
        self.rebuild();
    }

    #[wasm_bindgen]
    pub fn selected(&self) -> u8 {
        self.selected
    }

    #[wasm_bindgen]
    pub fn set_gps_mode(&mut self, g: bool) {
        self.gps_mode = g;
        self.rebuild();
    }

    #[wasm_bindgen]
    pub fn gps_mode(&self) -> bool {
        self.gps_mode
    }

    #[wasm_bindgen]
    pub fn set_battle_zoom(&mut self, b: bool) {
        self.battle_zoom = b;
        self.rebuild();
    }

    #[wasm_bindgen]
    pub fn battle_zoom(&self) -> bool {
        self.battle_zoom
    }

    #[wasm_bindgen]
    pub fn jump_to_lap(&mut self, lap: u16) {
        let Some(p) = self.pack.as_ref() else { return };
        // use the leader's (or any) start of that lap
        let mut t = None;
        for d in &p.drivers {
            if let Some(ls) = p.laps.get(&d.n) {
                if let Some((ts, _, _)) = ls.rows.iter().find(|r| r.1 == lap) {
                    t = Some(*ts as f64);
                    break;
                }
            }
        }
        if let Some(t) = t {
            self.set_playhead(t);
        }
    }

    #[wasm_bindgen]
    pub fn max_lap(&self) -> u16 {
        self.pack
            .as_ref()
            .and_then(|p| {
                p.laps
                    .values()
                    .flat_map(|l| l.rows.iter().map(|r| r.1))
                    .max()
            })
            .unwrap_or(1)
    }

    #[wasm_bindgen]
    pub fn current_lap(&self) -> u16 {
        self.cars
            .iter()
            .find(|c| c.pos == 1)
            .map(|c| c.lap)
            .or_else(|| self.cars.iter().map(|c| c.lap).max())
            .unwrap_or(1)
    }

    #[wasm_bindgen]
    pub fn session_json(&self) -> String {
        let Some(p) = self.pack.as_ref() else {
            return "{}".into();
        };
        let tum = p.tum.as_ref();
        format!(
            r#"{{"key":{},"year":{},"name":{},"session":{},"location":{},"circuit":{},"country":{},"tLapRef":{},"pitLoss":{{"green":{},"vsc":{},"sc":{}}},"tumUsed":{},"tumRms":{},"nDrivers":{}}}"#,
            p.session.key,
            p.session.year.unwrap_or(0),
            js_str(p.session.name.as_deref().unwrap_or("")),
            js_str(p.session.session.as_deref().unwrap_or("Race")),
            js_str(p.session.location.as_deref().unwrap_or("")),
            js_str(p.session.circuit.as_deref().unwrap_or("")),
            js_str(p.session.country.as_deref().unwrap_or("")),
            p.t_lap_ref,
            p.pit_loss.green,
            p.pit_loss.vsc,
            p.pit_loss.sc,
            tum.map(|t| t.used).unwrap_or(false),
            tum.and_then(|t| t.rms_m).unwrap_or(0.0),
            p.drivers.len()
        )
    }

    #[wasm_bindgen]
    pub fn drivers_json(&self) -> String {
        let Some(p) = self.pack.as_ref() else {
            return "[]".into();
        };
        let parts: Vec<String> = p
            .drivers
            .iter()
            .map(|d| {
                format!(
                    r#"{{"n":{},"tla":{},"name":{},"team":{},"color":{}}}"#,
                    d.n,
                    js_str(&d.tla),
                    js_str(&d.name),
                    js_str(&d.team),
                    js_str(&d.color)
                )
            })
            .collect();
        format!("[{}]", parts.join(","))
    }

    #[wasm_bindgen]
    pub fn track_json(&self) -> String {
        let Some(p) = self.pack.as_ref() else {
            return "{}".into();
        };
        format!(
            r#"{{"outline":{},"left":{},"right":{},"raceline":{},"bounds":[{},{},{},{}],"len":{},"tLapRef":{},"refT":[{}],"refS":[{}]}}"#,
            pts_json(&p.outline),
            pts_json(&p.left),
            pts_json(&p.right),
            pts_json(&p.raceline),
            p.bounds[0],
            p.bounds[1],
            p.bounds[2],
            p.bounds[3],
            p.outline_len,
            p.t_lap_ref,
            p.ref_t.iter().map(|v| format!("{:.0}", v)).collect::<Vec<_>>().join(","),
            p.ref_s.iter().map(|v| format!("{:.1}", v)).collect::<Vec<_>>().join(",")
        )
    }

    #[wasm_bindgen]
    pub fn scene_json(&self) -> String {
        let cars: Vec<String> = self
            .cars
            .iter()
            .map(|c| {
                format!(
                    r#"{{"n":{},"x":{:.2},"y":{:.2},"hdg":{:.4},"pos":{},"gapCs":{},"intCs":{},"gapS":{:.4},"intS":{:.4},"down":{},"lap":{},"pit":{},"tThru":{:.3},"s":{:.2},"spos":{},"sdown":{},"fall":{}}}"#,
                    c.n, c.x, c.y, c.heading, c.pos, c.gap_cs, c.int_cs, c.gap_s, c.int_s, c.down, c.lap, c.in_pit, c.t_through, c.s, c.stable_pos, c.stable_down, if c.falling { 1 } else { 0 }
                )
            })
            .collect();
        let ticks: Vec<String> = self
            .ticks
            .iter()
            .zip(self.tick_kind.iter())
            .zip(self.tick_dir.iter())
            .map(|((p, k), d)| {
                format!(
                    r#"{{"x":{:.2},"y":{:.2},"k":{},"nx":{:.4},"ny":{:.4}}}"#,
                    p[0], p[1], k, d[0], d[1]
                )
            })
            .collect();
        let (win, sc_mark, vsc_mark, in_window) = self.pit_window();
        format!(
            r#"{{"t":{:.1},"lap":{},"status":{},"msg":{},"cam":{{"cx":{:.2},"cy":{:.2},"span":{:.2}}},"cars":[{}],"ticks":[{}],"circle":{{"win0":{:.4},"win1":{:.4},"sc":{:.4},"vsc":{:.4},"inWindow":[{}]}}}}"#,
            self.playhead,
            self.current_lap(),
            js_str(&self.track_status),
            js_str(&self.last_msg),
            self.cam.cx,
            self.cam.cy,
            self.cam.span,
            cars.join(","),
            ticks.join(","),
            win.0,
            win.1,
            sc_mark,
            vsc_mark,
            in_window.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(",")
        )
    }

    #[wasm_bindgen]
    pub fn tyre_at(&self, n: u8) -> String {
        let Some(p) = self.pack.as_ref() else {
            return String::new();
        };
        let lap = self.cars.iter().find(|c| c.n == n).map(|c| c.lap).unwrap_or(1);
        let mut comp = "";
        for s in &p.stints {
            if s.n == n {
                let l0 = s.l0.unwrap_or(1);
                let l1 = s.l1.unwrap_or(u16::MAX);
                if lap >= l0 && lap <= l1 {
                    if let Some(c) = s.comp.as_deref() {
                        comp = c;
                    }
                }
            }
        }
        comp.to_string()
    }

    #[wasm_bindgen]
    pub fn t_lap_ref(&self) -> f64 {
        self.pack.as_ref().map(|p| p.t_lap_ref).unwrap_or(90.0)
    }

    #[wasm_bindgen]
    pub fn pit_loss_json(&self) -> String {
        let Some(p) = self.pack.as_ref() else {
            return "{}".into();
        };
        format!(
            r#"{{"green":{},"vsc":{},"sc":{}}}"#,
            p.pit_loss.green, p.pit_loss.vsc, p.pit_loss.sc
        )
    }

    #[wasm_bindgen]
    pub fn track_status(&self) -> String {
        self.track_status.clone()
    }
}

impl Engine {
    fn rebuild(&mut self) {
        let Some(p) = self.pack.as_ref() else {
            return;
        };
        let t = self.playhead;
        let mut cars = Vec::with_capacity(p.drivers.len());

        // discrete pos/down: hold-last on the gap grid
        let gi = ridx(&p.gap_t, t);

        for d in &p.drivers {
            let g = p
                .gap_of
                .get(&d.n)
                .and_then(|v| v.get(gi))
                .cloned()
                .unwrap_or_default();
            let gap_s = p
                .gap_knots
                .get(&d.n)
                .and_then(|k| interp_gap(&k.t, &k.gap_s, &k.pits, t));
            let tr = loc_track_at(&p.loc, d.n, t, p.outline_len);
            let (gx, gy, in_loc) = if tr.ok {
                (tr.x, tr.y, true)
            } else {
                loc_at(&p.loc, d.n, t)
            };
            let (lap, in_pit_lap) = lap_at(&p.laps, d.n, t);
            let in_pit_stop = in_pit_window(&p.gap_knots, d.n, t);
            let mut in_pit = in_pit_lap || in_pit_stop || (tr.ok && tr.off > 28.0);
            if !in_pit && in_loc && !tr.ok {
                if let Some((_, s)) = project(&p.outline, &p.outline_s, gx, gy) {
                    let pt = point_at_s(&p.outline, &p.outline_s, s);
                    if hyp(gx - pt[0], gy - pt[1]) > 28.0 {
                        in_pit = true;
                    }
                }
            }
            // Along-track s from cached 1 Hz projections, interpolated with wrap.
            let (s_gps, t_thru_gps) = if tr.ok {
                let tt = s_to_time(&p.ref_s, &p.ref_t, tr.s, p.t_lap_ref);
                (tr.s, tt)
            } else if in_loc {
                if let Some((_, s)) = project(&p.outline, &p.outline_s, gx, gy) {
                    let tt = s_to_time(&p.ref_s, &p.ref_t, s, p.t_lap_ref);
                    (s, tt)
                } else {
                    (0.0, 0.0)
                }
            } else {
                (0.0, 0.0)
            };
            let gs = gap_s.unwrap_or(-1.0);
            let (spos, sdown, falling) = match (p.pos_of.get(&d.n), p.down_of.get(&d.n)) {
                (Some(pv), Some(dv)) => (
                    stable_run(&p.gap_t, pv, t, POS_HOLD_MS),
                    stable_run(&p.gap_t, dv, t, POS_HOLD_MS),
                    will_fall(&p.gap_t, pv, t, FALL_WINDOW_MS, FALL_PLACES) || in_pit,
                ),
                _ => (g.pos, g.down, in_pit),
            };
            cars.push(CarState {
                n: d.n,
                x: gx,
                y: gy,
                heading: 0.0,
                pos: g.pos,
                gap_cs: if gs < 0.0 { -1 } else { (gs * 100.0).round() as i32 },
                int_cs: g.int_cs.unwrap_or(-1),
                gap_s: gs,
                int_s: -1.0,
                down: g.down,
                lap,
                in_pit,
                t_through: t_thru_gps,
                s: s_gps,
                stable_pos: if spos == 0 { g.pos } else { spos },
                stable_down: sdown,
                falling,
            });
        }

        // Leader gap is always 0. Recompute interval from interpolated gaps of
        // consecutive positions so the two columns cannot disagree.
        {
            let mut order: Vec<usize> = (0..cars.len()).collect();
            order.sort_by_key(|&i| (cars[i].down, cars[i].pos, cars[i].n));
            let mut prev_gap: Option<f64> = None;
            for &i in &order {
                let is_leader = cars[i].pos == 1 && cars[i].down == 0;
                if is_leader {
                    cars[i].gap_s = 0.0;
                    cars[i].gap_cs = 0;
                    cars[i].int_s = 0.0;
                    cars[i].int_cs = 0;
                    prev_gap = Some(0.0);
                    continue;
                }
                if cars[i].gap_s < 0.0 {
                    cars[i].int_s = -1.0;
                    cars[i].int_cs = -1;
                    continue;
                }
                if let Some(pg) = prev_gap {
                    let iv = (cars[i].gap_s - pg).max(0.0);
                    cars[i].int_s = iv;
                    cars[i].int_cs = (iv * 100.0).round() as i32;
                } else {
                    cars[i].int_s = -1.0;
                    cars[i].int_cs = -1;
                }
                prev_gap = Some(cars[i].gap_s);
            }
        }

        // identify leader
        let leader = cars
            .iter()
            .find(|c| c.pos == 1 && c.down == 0)
            .map(|c| c.n)
            .or_else(|| {
                cars.iter()
                    .filter(|c| c.gap_cs == 0 || (c.pos == 1))
                    .map(|c| c.n)
                    .next()
            })
            .or_else(|| cars.iter().min_by_key(|c| c.pos).map(|c| c.n));

        let lead = leader.and_then(|n| cars.iter().find(|c| c.n == n).copied());

        if !self.gps_mode {
            if let Some(ld) = lead {
                for c in cars.iter_mut() {
                    if c.in_pit {
                        // keep GPS for pit lane
                        continue;
                    }
                    if c.n == ld.n {
                        // leader stays on GPS (true place on the lap)
                        let pt = point_at_s(&p.outline, &p.outline_s, ld.s);
                        let (tx, ty) = tangent_at(&p.outline, &p.outline_s, ld.s);
                        c.x = pt[0];
                        c.y = pt[1];
                        c.heading = ty.atan2(tx);
                        c.t_through = ld.t_through;
                        c.s = ld.s;
                        continue;
                    }
                    if c.down > 0 && c.gap_s < 0.0 {
                        // lapped with no numeric gap: keep along-track GPS
                        let pt = point_at_s(&p.outline, &p.outline_s, c.s);
                        let (tx, ty) = tangent_at(&p.outline, &p.outline_s, c.s);
                        c.x = pt[0];
                        c.y = pt[1];
                        c.heading = ty.atan2(tx);
                        continue;
                    }
                    if c.gap_s < 0.0 {
                        // unknown gap (e.g. DNS): keep GPS, don't invent a slot
                        let pt = point_at_s(&p.outline, &p.outline_s, c.s);
                        let (tx, ty) = tangent_at(&p.outline, &p.outline_s, c.s);
                        c.x = pt[0];
                        c.y = pt[1];
                        c.heading = ty.atan2(tx);
                        continue;
                    }
                    let gap_s = c.gap_s;
                    let t_car = wrap(ld.t_through - gap_s, p.t_lap_ref);
                    let s_car = time_to_s(&p.ref_t, &p.ref_s, t_car * 1000.0, p.outline_len);
                    let pt = point_at_s(&p.outline, &p.outline_s, s_car);
                    let (tx, ty) = tangent_at(&p.outline, &p.outline_s, s_car);
                    c.t_through = t_car;
                    c.s = s_car;
                    c.x = pt[0];
                    c.y = pt[1];
                    c.heading = ty.atan2(tx);
                }
            }
        } else {
            // GPS mode: place on the outline from interpolated s when on-track;
            // keep true GPS XY in the pit lane / off-track.
            for c in cars.iter_mut() {
                if !c.in_pit {
                    let pt = point_at_s(&p.outline, &p.outline_s, c.s);
                    let (tx, ty) = tangent_at(&p.outline, &p.outline_s, c.s);
                    c.x = pt[0];
                    c.y = pt[1];
                    c.heading = ty.atan2(tx);
                    c.t_through = s_to_time(&p.ref_s, &p.ref_t, c.s, p.t_lap_ref);
                } else if let Some((_, s)) = project(&p.outline, &p.outline_s, c.x, c.y) {
                    let (tx, ty) = tangent_at(&p.outline, &p.outline_s, s);
                    c.heading = ty.atan2(tx);
                }
            }
        }

        // gap ticks behind the reference (selected or leader)
        let ref_car = cars
            .iter()
            .find(|c| self.selected != 0 && c.n == self.selected)
            .or_else(|| cars.iter().find(|c| Some(c.n) == leader))
            .copied();
        let mut ticks = Vec::new();
        let mut tick_kind = Vec::new();
        let mut tick_dir = Vec::new();
        if let Some(rcar) = ref_car {
            let marks: [(f64, u8); 9] = [
                (0.2, 0),
                (0.4, 0),
                (0.5, 1),
                (0.6, 0),
                (0.8, 0),
                (1.0, 2),
                (1.5, 1),
                (2.0, 2),
                (3.0, 2),
            ];
            for (secs, kind) in marks {
                let t_m = wrap(rcar.t_through - secs, p.t_lap_ref);
                let s = time_to_s(&p.ref_t, &p.ref_s, t_m * 1000.0, p.outline_len);
                let pt = point_at_s(&p.outline, &p.outline_s, s);
                let (tx, ty) = tangent_at(&p.outline, &p.outline_s, s);
                // outward normal
                let nx = -ty;
                let ny = tx;
                ticks.push(pt);
                tick_kind.push(kind);
                tick_dir.push([nx, ny]);
            }
        }

        // camera
        let full_span = {
            let w = p.bounds[2] - p.bounds[0];
            let h = p.bounds[3] - p.bounds[1];
            w.max(h) * 1.18
        };
        let (mut tcx, mut tcy, mut tspan) = (
            (p.bounds[0] + p.bounds[2]) * 0.5,
            (p.bounds[1] + p.bounds[3]) * 0.5,
            full_span,
        );
        if self.battle_zoom {
            // closest fighting pair (interval < 1.2s, same lap-down)
            let mut best: Option<(f64, u8, u8, [f64; 2], [f64; 2])> = None;
            for c in &cars {
                if c.int_s >= 0.0 && c.int_s <= 1.2 && c.down == 0 && !c.in_pit {
                    if let Some(ahead) = cars.iter().find(|a| a.pos + 1 == c.pos && a.down == 0 && !a.in_pit)
                    {
                        let gap = c.int_s;
                        if best.map(|b| gap < b.0).unwrap_or(true) {
                            best = Some((gap, c.n, ahead.n, [c.x, c.y], [ahead.x, ahead.y]));
                        }
                    }
                }
            }
            // Stick with the current pair unless it falls apart or a new fight is clearly closer.
            if let Some((an, bn)) = self.battle_pair {
                let ca = cars.iter().find(|c| c.n == an);
                let cb = cars.iter().find(|c| c.n == bn);
                let still = match (ca, cb) {
                    (Some(a), Some(b)) if !a.in_pit && !b.in_pit && a.down == 0 && b.down == 0 => {
                        let g = if a.pos > b.pos { a.int_s } else { b.int_s };
                        if g >= 0.0 && g <= 1.45 {
                            Some((g, [a.x, a.y], [b.x, b.y]))
                        } else {
                            None
                        }
                    }
                    _ => None,
                };
                let switch = match (still, best) {
                    (Some((sg, ..)), Some((bg, ..))) if bg + 0.20 < sg => true,
                    (None, Some(_)) => true,
                    (None, None) => {
                        self.battle_pair = None;
                        false
                    }
                    _ => false,
                };
                if switch {
                    if let Some((gap, n1, n2, a, b)) = best {
                        self.battle_pair = Some((n1, n2));
                        tcx = (a[0] + b[0]) * 0.5;
                        tcy = (a[1] + b[1]) * 0.5;
                        let dist = hyp(a[0] - b[0], a[1] - b[1]).max(30.0);
                        let metre_per_s = (p.outline_len / p.t_lap_ref).max(30.0);
                        tspan = (dist * 3.5).max(metre_per_s * (gap + 1.4)).min(full_span * 0.7);
                        tspan = tspan.max(120.0);
                    }
                } else if let Some((gap, a, b)) = still {
                    tcx = (a[0] + b[0]) * 0.5;
                    tcy = (a[1] + b[1]) * 0.5;
                    let dist = hyp(a[0] - b[0], a[1] - b[1]).max(30.0);
                    let metre_per_s = (p.outline_len / p.t_lap_ref).max(30.0);
                    tspan = (dist * 3.5).max(metre_per_s * (gap + 1.4)).min(full_span * 0.7);
                    tspan = tspan.max(120.0);
                }
            } else if let Some((gap, n1, n2, a, b)) = best {
                self.battle_pair = Some((n1, n2));
                tcx = (a[0] + b[0]) * 0.5;
                tcy = (a[1] + b[1]) * 0.5;
                let dist = hyp(a[0] - b[0], a[1] - b[1]).max(30.0);
                let metre_per_s = (p.outline_len / p.t_lap_ref).max(30.0);
                tspan = (dist * 3.5).max(metre_per_s * (gap + 1.4)).min(full_span * 0.7);
                tspan = tspan.max(120.0);
            }
        } else {
            self.battle_pair = None;
        }
        // Camera follow is dt-based and speeds up with playback rate.
        // Positions themselves are exact at the playhead (no display lag).
        // When paused, after a scrub/jump, or on first load, snap.
        let snap = self.cam_snap || !self.playing;
        let a = if snap {
            1.0
        } else {
            cam_alpha(self.frame_dt_ms, self.speed)
        };
        self.cam.cx += (tcx - self.cam.cx) * a;
        self.cam.cy += (tcy - self.cam.cy) * a;
        self.cam.span += (tspan - self.cam.span) * a;

        // track status + last RC message
        let mut status = "GREEN".to_string();
        for n in &p.neutral {
            if t as i64 >= n.t0 && t as i64 <= n.t1 {
                status = if n.k == "sc" { "SC" } else { "VSC" }.into();
            }
        }
        let mut last = String::new();
        for ev in p.race_control.iter().rev() {
            if ev.t as f64 <= t {
                if let Some(m) = ev.msg.as_ref() {
                    last = m.clone();
                }
                if status == "GREEN" {
                    let flag = ev.flag.as_deref().unwrap_or("").to_uppercase();
                    let msg = ev.msg.as_deref().unwrap_or("").to_uppercase();
                    if flag.contains("RED") || msg.contains("RED FLAG") {
                        status = "RED".into();
                    } else if flag.contains("YELLOW") || msg.contains("YELLOW") {
                        status = "YELLOW".into();
                    }
                }
                break;
            }
        }
        self.track_status = status;
        self.last_msg = last;
        self.cars = cars;
        // order by position for the tower
        self.cars.sort_by_key(|c| (c.down, c.pos, c.n));
        self.ticks = ticks;
        self.tick_kind = tick_kind;
        self.tick_dir = tick_dir;
    }

    /// Returns (win_angle_start, win_angle_end, sc_angle, vsc_angle, driver numbers in window)
    /// Angles are radians, 0 at 3 o'clock, S/F is at -PI/2 (12 o'clock).
    fn pit_window(&self) -> ((f64, f64), f64, f64, Vec<u8>) {
        let Some(p) = self.pack.as_ref() else {
            return ((0.0, 0.0), 0.0, 0.0, vec![]);
        };
        let sel = if self.selected != 0 {
            self.cars.iter().find(|c| c.n == self.selected)
        } else {
            self.cars.iter().find(|c| c.pos == 1)
        };
        let Some(d) = sel else {
            return ((0.0, 0.0), 0.0, 0.0, vec![]);
        };
        let tlap = p.t_lap_ref.max(1.0);
        let ang = |t_thru: f64| -std::f64::consts::FRAC_PI_2 + TAU * (wrap(t_thru, tlap) / tlap);
        let a0 = ang(d.t_through);
        let a_green = ang(d.t_through - p.pit_loss.green);
        let a_sc = ang(d.t_through - p.pit_loss.sc);
        let a_vsc = ang(d.t_through - p.pit_loss.vsc);
        // who would rejoin near the selected driver if THEY pitted
        let mut in_win = Vec::new();
        let thresh = 2.0; // seconds
        for c in &self.cars {
            if c.n == d.n {
                continue;
            }
            let rejoin = wrap(c.t_through - p.pit_loss.green, tlap);
            let delta = angle_time_diff(rejoin, d.t_through, tlap).abs();
            if delta <= thresh {
                in_win.push(c.n);
            }
        }
        ((a0, a_green), a_sc, a_vsc, in_win)
    }
}

fn angle_time_diff(a: f64, b: f64, tlap: f64) -> f64 {
    let mut d = a - b;
    let half = tlap * 0.5;
    while d > half {
        d -= tlap;
    }
    while d < -half {
        d += tlap;
    }
    d
}

fn prepare(pack: Pack) -> Loaded {
    let drivers: Vec<Driver> = pack
        .drivers
        .iter()
        .map(|d| Driver {
            n: d.n,
            tla: d.tla.clone(),
            name: d.name.clone(),
            team: d.team.clone(),
            color: d.color.clone(),
        })
        .collect();

    let outline_s = cumlen(&pack.outline);
    let outline_len = *outline_s.last().unwrap_or(&1.0);

    let gap_t: Vec<f64> = pack.gaps.t.iter().map(|t| *t as f64).collect();
    let mut gap_of: HashMap<u8, Vec<GapAt>> = HashMap::new();
    for d in &drivers {
        let key = d.n.to_string();
        let Some(series) = pack.gaps.by_drv.get(&key) else {
            continue;
        };
        let n = gap_t.len();
        let mut out = vec![GapAt::default(); n];
        let mut last = GapAt::default();
        for i in 0..n {
            if let Some(Some(v)) = series.gap.get(i).copied() {
                last.gap_cs = Some(v);
            } else if let Some(None) = series.gap.get(i) {
                // leave last
            }
            if let Some(Some(v)) = series.intv.get(i).copied() {
                last.int_cs = Some(v);
            }
            if let Some(Some(v)) = series.pos.get(i).copied() {
                if v > 0 {
                    last.pos = v;
                }
            }
            if let Some(Some(v)) = series.down.get(i).copied() {
                last.down = v;
            } else if let Some(None) = series.down.get(i) {
                // keep
            }
            out[i] = last.clone();
        }
        gap_of.insert(d.n, out);
    }
    let mut pos_of: HashMap<u8, Vec<u8>> = HashMap::new();
    let mut down_of: HashMap<u8, Vec<u8>> = HashMap::new();
    for (n, series) in &gap_of {
        pos_of.insert(*n, series.iter().map(|a| a.pos).collect());
        down_of.insert(*n, series.iter().map(|a| a.down).collect());
    }

    // Non-null gap knots + pit times, for session-time interpolation.
    let mut pits_of: HashMap<u8, Vec<f64>> = HashMap::new();
    for pit in &pack.pits {
        if let Some(pt) = pit.t {
            pits_of.entry(pit.n).or_default().push(pt as f64);
        }
    }
    for v in pits_of.values_mut() {
        v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    }
    let mut gap_knots: HashMap<u8, GapKnots> = HashMap::new();
    for d in &drivers {
        let key = d.n.to_string();
        let Some(series) = pack.gaps.by_drv.get(&key) else {
            continue;
        };
        let mut kt = Vec::new();
        let mut kg = Vec::new();
        for (i, g) in series.gap.iter().enumerate() {
            if let (Some(cs), Some(&tm)) = (g, gap_t.get(i)) {
                // Skip obviously invalid / sentinel values.
                if *cs >= 0 && *cs < 1000 * 60 * 30 {
                    kt.push(tm);
                    kg.push(*cs as f64 / 100.0);
                }
            }
        }
        gap_knots.insert(
            d.n,
            GapKnots {
                t: kt,
                gap_s: kg,
                pits: pits_of.get(&d.n).cloned().unwrap_or_default(),
            },
        );
    }

    let mut loc = HashMap::new();
    for (k, v) in pack.loc {
        if let Ok(n) = k.parse::<u8>() {
            let dt = v.dt.max(1);
            let mut s = Vec::with_capacity(v.x.len());
            let mut off = Vec::with_capacity(v.x.len());
            for i in 0..v.x.len() {
                if let Some((dist, ss)) = project(&pack.outline, &outline_s, v.x[i], v.y[i]) {
                    s.push(ss);
                    off.push(dist);
                } else {
                    s.push(0.0);
                    off.push(1e6);
                }
            }
            let mut s_u = unwrap_s(&s, outline_len);
            smooth_unwrapped(&mut s_u);
            loc.insert(
                n,
                LocSeries {
                    t0: v.t0,
                    dt,
                    x: v.x,
                    y: v.y,
                    s,
                    s_u,
                    off,
                },
            );
        }
    }

    let mut laps: HashMap<u8, DriverLaps> = HashMap::new();
    for L in pack.laps {
        laps.entry(L.n).or_insert_with(|| DriverLaps { rows: vec![] }).rows.push((
            L.t,
            L.lap.unwrap_or(0),
            L.dur,
        ));
    }
    for v in laps.values_mut() {
        v.rows.sort_by_key(|r| r.0);
    }

    let mut bounds = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
    for set in [&pack.outline, &pack.left, &pack.right] {
        for p in set {
            bounds[0] = bounds[0].min(p[0]);
            bounds[1] = bounds[1].min(p[1]);
            bounds[2] = bounds[2].max(p[0]);
            bounds[3] = bounds[3].max(p[1]);
        }
    }

    // convert ref lap times to f64 ms into the lap
    let ref_t: Vec<f64> = pack.ref_lap.t.iter().map(|t| *t as f64).collect();

    Loaded {
        session: pack.session,
        tum: pack.tum,
        duration_ms: pack.duration_ms,
        t_lap_ref: pack.t_lap_ref,
        pit_loss: pack.pit_loss,
        sectors: pack.sectors.unwrap_or_default(),
        drivers,
        outline: pack.outline,
        left: pack.left,
        right: pack.right,
        raceline: pack.raceline.unwrap_or_default(),
        outline_s,
        outline_len,
        ref_t,
        ref_s: pack.ref_lap.s,
        gap_t,
        gap_of,
        pos_of,
        down_of,
        gap_knots,
        loc,
        laps,
        stints: pack.stints,
        pits: pack.pits,
        race_control: pack.race_control,
        neutral: pack.neutral,
        bounds,
    }
}

struct TrackAt {
    x: f64,
    y: f64,
    s: f64,
    off: f64,
    ok: bool,
}

fn loc_track_at(loc: &HashMap<u8, LocSeries>, n: u8, t: f64, lap_len: f64) -> TrackAt {
    let none = TrackAt {
        x: 0.0,
        y: 0.0,
        s: 0.0,
        off: 1e6,
        ok: false,
    };
    let Some(s) = loc.get(&n) else {
        return none;
    };
    if s.x.is_empty() || s.s_u.is_empty() {
        return none;
    }
    let rel = t - s.t0 as f64;
    if rel < 0.0 {
        return TrackAt {
            x: s.x[0],
            y: s.y[0],
            s: s.s_u[0].rem_euclid(lap_len.max(1e-6)),
            off: s.off.first().copied().unwrap_or(0.0),
            ok: true,
        };
    }
    let idx = rel / s.dt as f64;
    let i = idx.floor() as usize;
    if i >= s.x.len() - 1 {
        let j = s.x.len() - 1;
        return TrackAt {
            x: s.x[j],
            y: s.y[j],
            s: s.s_u[j].rem_euclid(lap_len.max(1e-6)),
            off: s.off.get(j).copied().unwrap_or(0.0),
            ok: true,
        };
    }
    let a = idx - i as f64;
    let su = s.s_u[i] + a * (s.s_u[i + 1] - s.s_u[i]);
    TrackAt {
        x: s.x[i] + a * (s.x[i + 1] - s.x[i]),
        y: s.y[i] + a * (s.y[i + 1] - s.y[i]),
        s: su.rem_euclid(lap_len.max(1e-6)),
        off: s.off[i] + a * (s.off[i + 1] - s.off[i]),
        ok: true,
    }
}

fn in_pit_window(knots: &HashMap<u8, GapKnots>, n: u8, t: f64) -> bool {
    let Some(k) = knots.get(&n) else {
        return false;
    };
    // Typical pit lane + stop is ~20–40 s; use a 35 s window if we only have a timestamp.
    const WIN: f64 = 35_000.0;
    k.pits.iter().any(|p| t >= *p && t <= *p + WIN)
}

fn loc_at(loc: &HashMap<u8, LocSeries>, n: u8, t: f64) -> (f64, f64, bool) {
    let Some(s) = loc.get(&n) else {
        return (0.0, 0.0, false);
    };
    if s.x.is_empty() {
        return (0.0, 0.0, false);
    }
    let rel = t - s.t0 as f64;
    if rel < 0.0 {
        return (s.x[0], s.y[0], true);
    }
    let idx = rel / s.dt as f64;
    let i = idx.floor() as usize;
    if i >= s.x.len() - 1 {
        let j = s.x.len() - 1;
        return (s.x[j], s.y[j], true);
    }
    let a = idx - i as f64;
    (
        s.x[i] + a * (s.x[i + 1] - s.x[i]),
        s.y[i] + a * (s.y[i + 1] - s.y[i]),
        true,
    )
}

fn lap_at(laps: &HashMap<u8, DriverLaps>, n: u8, t: f64) -> (u16, bool) {
    let Some(ls) = laps.get(&n) else {
        return (1, false);
    };
    let mut cur = (1u16, false);
    for (i, (ts, lap, dur)) in ls.rows.iter().enumerate() {
        if *ts as f64 <= t {
            let in_pit = if let Some(next) = ls.rows.get(i + 1) {
                // long lap often a pit
                if let Some(d) = dur {
                    *d > 110.0 && next.0 as f64 > t
                } else {
                    false
                }
            } else {
                false
            };
            cur = (*lap, in_pit);
        } else {
            break;
        }
    }
    cur
}

fn ridx(ts: &[f64], t: f64) -> usize {
    if ts.is_empty() {
        return 0;
    }
    match ts.binary_search_by(|x| x.partial_cmp(&t).unwrap_or(std::cmp::Ordering::Equal)) {
        Ok(i) => i,
        Err(i) => i.saturating_sub(1),
    }
}

fn cumlen(pts: &[[f64; 2]]) -> Vec<f64> {
    let mut acc = Vec::with_capacity(pts.len());
    let mut s = 0.0;
    acc.push(0.0);
    for i in 1..pts.len() {
        s += hyp(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        acc.push(s);
    }
    // close
    if pts.len() >= 2 {
        let close = hyp(pts[0][0] - pts[pts.len() - 1][0], pts[0][1] - pts[pts.len() - 1][1]);
        if close > 1.0 {
            // treat as open; virtual close already not in s
        }
    }
    acc
}

fn point_at_s(pts: &[[f64; 2]], ss: &[f64], s: f64) -> [f64; 2] {
    if pts.is_empty() {
        return [0.0, 0.0];
    }
    if pts.len() == 1 {
        return pts[0];
    }
    let total = *ss.last().unwrap_or(&1.0);
    let mut s = s.rem_euclid(total.max(1e-6));
    // if the outline is not explicitly closed, allow wrap from last to first
    let i = match ss.binary_search_by(|x| x.partial_cmp(&s).unwrap_or(std::cmp::Ordering::Equal)) {
        Ok(i) => i.min(pts.len() - 1),
        Err(i) => i.saturating_sub(1).min(pts.len() - 1),
    };
    let j = if i + 1 < pts.len() { i + 1 } else { 0 };
    let s0 = ss[i];
    let s1 = if j == 0 { total } else { ss[j] };
    let a = if (s1 - s0).abs() < 1e-9 {
        0.0
    } else {
        (s - s0) / (s1 - s0)
    };
    [
        pts[i][0] + a * (pts[j][0] - pts[i][0]),
        pts[i][1] + a * (pts[j][1] - pts[i][1]),
    ]
}

fn tangent_at(pts: &[[f64; 2]], ss: &[f64], s: f64) -> (f64, f64) {
    let total = *ss.last().unwrap_or(&1.0);
    let d = (total * 0.004).max(1.0);
    let a = point_at_s(pts, ss, s - d);
    let b = point_at_s(pts, ss, s + d);
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let L = hyp(dx, dy).max(1e-9);
    (dx / L, dy / L)
}

fn project(pts: &[[f64; 2]], ss: &[f64], x: f64, y: f64) -> Option<(f64, f64)> {
    if pts.len() < 2 {
        return None;
    }
    let n = pts.len();
    let mut best_d = f64::MAX;
    let mut best_s = 0.0;
    for i in 0..n {
        let j = (i + 1) % n;
        if j == 0 && ss.len() == n {
            // last to first uses remaining length; skip if open and far
        }
        let ax = pts[i][0];
        let ay = pts[i][1];
        let bx = pts[j][0] - ax;
        let by = pts[j][1] - ay;
        let denom = bx * bx + by * by;
        let t = if denom < 1e-12 {
            0.0
        } else {
            ((x - ax) * bx + (y - ay) * by) / denom
        }
        .clamp(0.0, 1.0);
        let px = ax + t * bx;
        let py = ay + t * by;
        let d = hyp(x - px, y - py);
        if d < best_d {
            best_d = d;
            let s0 = ss[i];
            let s1 = if j == 0 {
                *ss.last().unwrap_or(&s0) + hyp(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1])
            } else {
                ss[j]
            };
            best_s = s0 + t * (s1 - s0);
        }
    }
    Some((best_d, best_s))
}

fn s_to_time(ref_s: &[f64], ref_t: &[f64], s: f64, t_lap: f64) -> f64 {
    if ref_s.is_empty() {
        return 0.0;
    }
    let total = *ref_s.last().unwrap_or(&1.0);
    let s = s.clamp(0.0, total);
    let i = match ref_s.binary_search_by(|x| x.partial_cmp(&s).unwrap_or(std::cmp::Ordering::Equal)) {
        Ok(i) => i,
        Err(i) => i.saturating_sub(1),
    };
    let j = (i + 1).min(ref_s.len() - 1);
    let a = if (ref_s[j] - ref_s[i]).abs() < 1e-9 {
        0.0
    } else {
        (s - ref_s[i]) / (ref_s[j] - ref_s[i])
    };
    let ms = ref_t[i] + a * (ref_t[j] - ref_t[i]);
    (ms / 1000.0).clamp(0.0, t_lap)
}

fn time_to_s(ref_t: &[f64], ref_s: &[f64], t_ms: f64, outline_len: f64) -> f64 {
    if ref_t.is_empty() {
        return 0.0;
    }
    let t_ms = t_ms.max(0.0);
    let i = match ref_t.binary_search_by(|x| x.partial_cmp(&t_ms).unwrap_or(std::cmp::Ordering::Equal)) {
        Ok(i) => i,
        Err(i) => i.saturating_sub(1),
    };
    let j = (i + 1).min(ref_t.len() - 1);
    let a = if (ref_t[j] - ref_t[i]).abs() < 1e-9 {
        0.0
    } else {
        ((t_ms - ref_t[i]) / (ref_t[j] - ref_t[i])).clamp(0.0, 1.0)
    };
    let s = ref_s[i] + a * (ref_s[j] - ref_s[i]);
    // ref lap length may differ slightly from outline
    let ref_len = *ref_s.last().unwrap_or(&outline_len);
    if ref_len > 1.0 {
        s * (outline_len / ref_len)
    } else {
        s
    }
}

fn wrap(t: f64, per: f64) -> f64 {
    let per = per.max(1e-6);
    ((t % per) + per) % per
}

fn hyp(x: f64, y: f64) -> f64 {
    (x * x + y * y).sqrt()
}

fn js_str(s: &str) -> String {
    let mut o = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => {}
            _ => o.push(c),
        }
    }
    o.push('"');
    o
}

fn pts_json(pts: &[[f64; 2]]) -> String {
    let mut s = String::from("[");
    for (i, p) in pts.iter().enumerate() {
        if i > 0 {
            s.push(',');
        }
        s.push_str(&format!("[{:.2},{:.2}]", p[0], p[1]));
    }
    s.push(']');
    s
}
