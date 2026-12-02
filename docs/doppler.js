// Doppler layer: a small, cheap canvas "rain radar" for the current circuit.
//
// Real data: rainfall flag, humidity, wind direction/speed from OpenF1's
// weather endpoint (web/data/weather.json, re-timed to the replay clock).
// Stylized: the cloud cells themselves. OpenF1 has no radar imagery, so the
// blobs only encode "how wet is it / how soon is rain / where is the wind going".

const TAU = Math.PI * 2;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const lerp = (a, b, k) => a + (b - a) * k;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** smooth value noise on a grid, 2 octaves, ~0..1 */
function makeNoise(seed, gw, gh) {
  const r = rng(seed);
  const g = Array.from({ length: (gw + 1) * (gh + 1) }, () => r());
  const at = (x, y) => g[y * (gw + 1) + x];
  const sm = (t) => t * t * (3 - 2 * t);
  return (u, v) => {
    const x = u * gw, y = v * gh;
    const xi = Math.min(gw - 1, Math.floor(x)), yi = Math.min(gh - 1, Math.floor(y));
    const fx = sm(x - xi), fy = sm(y - yi);
    return lerp(lerp(at(xi, yi), at(xi + 1, yi), fx), lerp(at(xi, yi + 1), at(xi + 1, yi + 1), fx), fy);
  };
}

// teal -> blue -> violet -> magenta -> hot pink -> white core
const TONES = [
  [34, 196, 196], [52, 150, 226], [110, 100, 232], [214, 74, 206], [255, 110, 170], [255, 236, 246],
];

function makeSprites() {
  return TONES.map(([r, g, b], i) => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const x = c.getContext("2d");
    const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    const core = i >= 5 ? 0.75 : i >= 4 ? 0.85 : 0.8;
    gr.addColorStop(0, `rgba(${r},${g},${b},${core})`);
    gr.addColorStop(0.45, `rgba(${r},${g},${b},${core * 0.45})`);
    gr.addColorStop(1, `rgba(${r},${g},${b},0)`);
    x.fillStyle = gr;
    x.fillRect(0, 0, 64, 64);
    return c;
  });
}

export class Doppler {
  /**
   * @param {{root:HTMLElement, canvas:HTMLCanvasElement, moist:HTMLElement, rain:HTMLElement,
   *          rainLbl:HTMLElement, rainSub:HTMLElement, note:HTMLElement}} els
   */
  constructor(els) {
    this.els = els;
    this.ctx = els.canvas.getContext("2d");
    this.visible = false;
    this.weather = null; // { samples: [[tMs, rain, hum, dir, spd, air, track, p]] }
    this.outline = null;
    this.w = 0; this.h = 0; this.dpr = 1;
    this.sprites = makeSprites();
    this.staticBg = null;
    this.staticTrack = null;
    this.lastDraw = 0;
    this.lastClock = 0;
    this.idx = 0;
    this.wind = { dir: 225, spd: 1.5 };
    this.inten = 0.2;
    this.presence = 0.2;
    this.txt = {};
    this.cells = this.makeCells();
    this.arrows = Array.from({ length: 7 }, (_, i) => ({ u: ((i * 0.37) % 1), v: ((i * 0.61 + 0.1) % 1), ph: i * 0.9 }));
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => { if (this.visible) this.resize(); });
      this.ro.observe(els.root);
    }
  }

  makeCells() {
    const r = rng(7);
    const cells = [];
    for (let i = 0; i < 4; i++) {
      const puffs = [];
      const n = 28;
      for (let k = 0; k < n; k++) {
        const a = r() * TAU, d = r();
        puffs.push({ ox: Math.cos(a) * d, oy: Math.sin(a) * d * 0.82, f: d, rad: 0.28 + r() * 0.75, ph: r() * TAU, sp: 0.4 + r() * 0.8 });
      }
      puffs.sort((p, q) => q.f - p.f); // outer first
      cells.push({ s: (i + r() * 0.5) / 4, perp: (r() - 0.5) * 0.9, size: 0.2 + r() * 0.09, puffs, hot: 0.5 + r() * 0.5 });
    }
    return cells;
  }

  setWeather(doc) { this.weather = doc && doc.samples && doc.samples.length ? doc : null; }

  setTrack(outline) {
    this.outline = outline && outline.length > 8 ? outline : null;
    this.staticTrack = null;
  }

  setVisible(v) {
    v = !!v;
    if (v === this.visible) return;
    this.visible = v;
    this.els.root.hidden = !v;
    if (v) { this.lastDraw = 0; this.resize(); }
  }

  resize() {
    const rect = this.els.root.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width)), h = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    if (w === this.w && h === this.h && dpr === this.dpr && this.staticBg) return;
    this.w = w; this.h = h; this.dpr = dpr;
    const c = this.els.canvas;
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    this.staticBg = null; this.staticTrack = null;
    this.lastDraw = 0;
  }

  // ---- weather lookup ----------------------------------------------------
  sample(tMs) {
    const S = this.weather?.samples;
    if (!S) return null;
    let i = this.idx;
    if (i >= S.length || S[i][0] > tMs) i = 0;
    while (i + 1 < S.length && S[i + 1][0] <= tMs) i++;
    this.idx = i;
    const a = S[i], b = S[Math.min(S.length - 1, i + 1)];
    const k = b[0] > a[0] ? clamp((tMs - a[0]) / (b[0] - a[0])) : 0;
    const hum = lerp(a[2] ?? 60, b[2] ?? a[2] ?? 60, k);
    const spd = lerp(a[4] ?? 1, b[4] ?? a[4] ?? 1, k);
    return { i, rain: a[1] === 1, hum, dir: a[3] ?? 225, spd, air: a[5], track: a[6] };
  }

  /** ms until the next rain=1 (or until clear if raining now); null if none ahead */
  timing(i, tMs, raining) {
    const S = this.weather.samples;
    for (let j = i + 1; j < S.length; j++) {
      if ((S[j][1] === 1) !== raining) return S[j][0] - tMs;
    }
    return null;
  }

  // ---- per-frame entry ---------------------------------------------------
  /** @param {number} now rAF time (ms)  @param {number} tMs replay clock  @param {number} paceSec current lap pace */
  update(now, tMs, paceSec) {
    if (!this.visible || document.hidden) return;
    if (now - this.lastDraw < 33) return; // ~30 fps
    const dt = this.lastDraw ? Math.min(0.1, (now - this.lastDraw) / 1000) : 0.033;
    this.lastDraw = now;
    const s = this.sample(tMs);
    let raining = false, hum = 60, lapsAway = null, clearLaps = null;
    if (s) {
      raining = s.rain; hum = s.hum;
      const dMs = this.timing(s.i, tMs, raining);
      if (dMs != null) {
        const laps = Math.max(1, Math.ceil(dMs / 1000 / Math.max(40, paceSec || 90)));
        if (raining) clearLaps = laps; else lapsAway = laps;
      }
      // ease wind (shortest way round for the direction)
      let dd = ((s.dir - this.wind.dir + 540) % 360) - 180;
      this.wind.dir = (this.wind.dir + dd * Math.min(1, dt * 1.2) + 360) % 360;
      this.wind.spd = lerp(this.wind.spd, s.spd, Math.min(1, dt * 1.2));
    }
    // how much cloud / how hot: humidity sets the base, rain and an approaching spell add to it
    const wet = clamp((hum - 55) / 25);
    let target = 0.1 + wet * 0.3;
    let pres = 0.5 + wet * 0.3;
    if (raining) { target = 0.72 + wet * 0.26; pres = 1; }
    else if (lapsAway != null) {
      const near = clamp(1 - (lapsAway - 1) / 8);
      target += near * 0.4; pres = clamp(pres + near * 0.55);
    }
    const ke = Math.min(1, dt * 1.5);
    this.inten = lerp(this.inten, target, ke);
    this.presence = lerp(this.presence, pres, ke);
    this.updateText(s, raining, lapsAway, clearLaps);
    this.draw(now / 1000, dt);
  }

  setTxt(key, el, v) {
    if (this.txt[key] === v) return;
    this.txt[key] = v;
    el.textContent = v;
  }

  updateText(s, raining, lapsAway, clearLaps) {
    const e = this.els;
    if (!s) {
      this.setTxt("m", e.moist, "--");
      this.setTxt("r", e.rain, "—");
      this.setTxt("rl", e.rainLbl, "Rain incoming:");
      this.setTxt("rs", e.rainSub, "no data");
      return;
    }
    this.setTxt("m", e.moist, `${Math.round(s.hum)}%`);
    if (raining) {
      this.setTxt("rl", e.rainLbl, "Rain on track:");
      this.setTxt("r", e.rain, "NOW");
      this.setTxt("rs", e.rainSub, clearLaps != null ? `clears ~${clearLaps} lap${clearLaps > 1 ? "s" : ""}` : "no end in data");
    } else {
      this.setTxt("rl", e.rainLbl, "Rain incoming:");
      this.setTxt("r", e.rain, lapsAway != null ? String(lapsAway) : "—");
      this.setTxt("rs", e.rainSub, lapsAway != null ? (lapsAway > 1 ? "laps" : "lap") : "dry");
    }
  }

  // ---- drawing -----------------------------------------------------------
  buildBg() {
    const { w, h, dpr } = this;
    const c = document.createElement("canvas");
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    const x = c.getContext("2d");
    x.scale(dpr, dpr);
    // faint grid
    x.strokeStyle = "rgba(140,200,220,0.05)";
    x.lineWidth = 1;
    for (let gx = 0; gx <= w; gx += w / 8) { x.beginPath(); x.moveTo(gx, 0); x.lineTo(gx, h); x.stroke(); }
    for (let gy = 0; gy <= h; gy += h / 5.5) { x.beginPath(); x.moveTo(0, gy); x.lineTo(w, gy); x.stroke(); }
    // contour lines: marching squares on a low-res noise field
    const GW = 44, GH = 30;
    const n1 = makeNoise(11, 5, 4), n2 = makeNoise(23, 11, 8);
    const F = [];
    for (let j = 0; j <= GH; j++) for (let i = 0; i <= GW; i++) F.push(0.7 * n1(i / GW, j / GH) + 0.3 * n2(i / GW, j / GH));
    const f = (i, j) => F[j * (GW + 1) + i];
    const sx = w / GW, sy = h / GH;
    x.strokeStyle = "rgba(150,215,230,0.16)";
    x.lineWidth = 1;
    x.beginPath();
    for (const L of [0.34, 0.42, 0.5, 0.58, 0.66]) {
      for (let j = 0; j < GH; j++) for (let i = 0; i < GW; i++) {
        const a = f(i, j), b = f(i + 1, j), cc = f(i + 1, j + 1), d = f(i, j + 1);
        const idx = (a > L ? 8 : 0) | (b > L ? 4 : 0) | (cc > L ? 2 : 0) | (d > L ? 1 : 0);
        if (idx === 0 || idx === 15) continue;
        const X = (t) => t, ip = (p, q) => (L - p) / (q - p);
        const top = [(i + ip(a, b)) * sx, j * sy], right = [(i + 1) * sx, (j + ip(b, cc)) * sy];
        const bot = [(i + ip(d, cc)) * sx, (j + 1) * sy], left = [i * sx, (j + ip(a, d)) * sy];
        const seg = (p, q) => { x.moveTo(X(p[0]), p[1]); x.lineTo(q[0], q[1]); };
        switch (idx) {
          case 1: case 14: seg(left, bot); break;
          case 2: case 13: seg(bot, right); break;
          case 3: case 12: seg(left, right); break;
          case 4: case 11: seg(top, right); break;
          case 5: seg(top, left); seg(bot, right); break;
          case 6: case 9: seg(top, bot); break;
          case 7: case 8: seg(top, left); break;
          case 10: seg(top, right); seg(left, bot); break;
        }
      }
    }
    x.stroke();
    return c;
  }

  buildTrack() {
    const { w, h, dpr } = this;
    const o = this.outline;
    if (!o) return null;
    const aw = w * 0.86, ah = h * 0.72;
    // rotate (north-up first, then in 5 degree steps) so the circuit fills the wide panel like a map inset
    const rot = (ang) => {
      const cs = Math.cos(ang), sn = Math.sin(ang);
      return o.map(([px, py]) => [px * cs - -py * sn, px * sn + -py * cs]);
    };
    let best = null;
    for (let deg = 0; deg < 180; deg += 5) {
      const pts = rot((deg * Math.PI) / 180);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const [px, py] of pts) { x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py); }
      const k = Math.min(aw / (x1 - x0 || 1), ah / (y1 - y0 || 1));
      if (!best || k > best.k * 1.02) best = { k, pts, x0, x1, y0, y1 };
    }
    const minX = best.x0, maxX = best.x1, minY = best.y0, maxY = best.y1;
    const sc = best.k;
    const ox = (w - (maxX - minX) * sc) / 2 - minX * sc;
    const oy = h * 0.13 + (ah - (maxY - minY) * sc) / 2 - minY * sc;
    const c = document.createElement("canvas");
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr);
    const x = c.getContext("2d");
    x.scale(dpr, dpr);
    const path = new Path2D();
    best.pts.forEach(([px, py], i) => { const X = ox + px * sc, Y = oy + py * sc; i ? path.lineTo(X, Y) : path.moveTo(X, Y); });
    path.closePath();
    const grad = x.createLinearGradient(w * 0.1, 0, w * 0.9, 0);
    grad.addColorStop(0, "rgb(70,235,225)");
    grad.addColorStop(0.5, "rgb(150,170,255)");
    grad.addColorStop(1, "rgb(255,90,175)");
    x.lineJoin = "round";
    x.strokeStyle = grad;
    x.globalAlpha = 0.16; x.lineWidth = Math.max(8, w * 0.03); x.stroke(path);
    x.globalAlpha = 0.4; x.lineWidth = Math.max(4, w * 0.014); x.stroke(path);
    x.globalAlpha = 1; x.lineWidth = Math.max(1.6, w * 0.0055); x.stroke(path);
    x.strokeStyle = "rgba(255,255,255,0.65)";
    x.lineWidth = Math.max(0.7, w * 0.0022); x.stroke(path);
    return c;
  }

  draw(t, dt) {
    if (!this.w) this.resize();
    const { ctx, w, h, dpr } = this;
    if (!this.staticBg) this.staticBg = this.buildBg();
    if (!this.staticTrack) this.staticTrack = this.buildTrack();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w * dpr, h * dpr);
    ctx.drawImage(this.staticBg, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const a = ((this.wind.dir + 180) * Math.PI) / 180; // heading the air is moving toward
    const vx = Math.sin(a), vy = -Math.cos(a);
    const ax = vx, ay = vy, px = -vy, py = vx;
    const L = Math.hypot(w, h) * 0.78;
    const rate = (0.012 + this.wind.spd * 0.016); // cell crossings per second
    const I = this.inten;

    // cells
    for (const c of this.cells) {
      c.s = (c.s + rate * dt) % 1;
      const fade = Math.sin(c.s * Math.PI);
      const cx = w / 2 + ax * (c.s - 0.5) * L + px * c.perp * h * 0.9;
      const cy = h / 2 + ay * (c.s - 0.5) * L + py * c.perp * h * 0.9;
      const R = c.size * w * (0.8 + I * 0.7);
      const alpha = clamp(fade * (0.4 + this.presence * 0.9) * 1.15);
      if (alpha < 0.02) continue;
      for (const p of c.puffs) {
        const wob = 0.04 * R;
        const X = cx + p.ox * R + Math.sin(t * p.sp + p.ph) * wob;
        const Y = cy + p.oy * R + Math.cos(t * p.sp * 0.8 + p.ph) * wob;
        // inner puffs are hotter; hotter overall when it is heavier
        const heat = (1 - p.f) * (0.3 + I * 1.15) * (0.6 + c.hot * 0.5);
        const tone = Math.min(5, Math.floor(heat * 5.0));
        const rad = R * 0.7 * p.rad * (0.85 + 0.15 * Math.sin(t * p.sp + p.ph));
        ctx.globalAlpha = alpha * (tone === 5 ? 0.5 : tone === 4 ? 0.3 : tone === 3 ? 0.5 : 0.42);
        ctx.globalCompositeOperation = tone === 4 ? "lighter" : "source-over";
        ctx.drawImage(this.sprites[tone], X - rad, Y - rad, rad * 2, rad * 2);
      }
    }
    ctx.globalCompositeOperation = "source-over";

    // track outline on top
    ctx.globalAlpha = 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.staticTrack) ctx.drawImage(this.staticTrack, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // wind-flow arrows
    ctx.strokeStyle = "rgba(120,235,225,0.45)";
    ctx.lineWidth = 1.2;
    const span = 0.12 * w;
    for (const ar of this.arrows) {
      const k = (ar.u + t * rate * 2.2 + ar.ph * 0.01) % 1;
      const x0 = w * ((ar.u + vx * (k - 0.5) * 0.35 + 1.2) % 1.0);
      const y0 = h * 0.12 + (h * 0.62) * ((ar.v + vy * (k - 0.5) * 0.35 + 1.2) % 1.0);
      ctx.globalAlpha = 0.55 * Math.sin(k * Math.PI);
      ctx.beginPath();
      ctx.moveTo(x0 - vx * span * 0.25, y0 - vy * span * 0.25);
      ctx.lineTo(x0 + vx * span * 0.25, y0 + vy * span * 0.25);
      ctx.moveTo(x0 + vx * span * 0.25 - (vx * 0.5 - vy * 0.45) * 5, y0 + vy * span * 0.25 - (vy * 0.5 + vx * 0.45) * 5);
      ctx.lineTo(x0 + vx * span * 0.25, y0 + vy * span * 0.25);
      ctx.lineTo(x0 + vx * span * 0.25 - (vx * 0.5 + vy * 0.45) * 5, y0 + vy * span * 0.25 - (vy * 0.5 - vx * 0.45) * 5);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

/** median-ish lap pace (s) of the field's recent clean laps, for "laps until rain" */
export function lapPace(lapsByN, tMs, fallback) {
  const d = [];
  for (const arr of lapsByN.values()) {
    for (let i = arr.length - 1; i >= 0; i--) {
      const l = arr[i];
      if (l[1] > tMs) continue;
      if (tMs - l[1] > 400000) break;
      if (!l[3] && l[2] > 40 && l[2] < 200) d.push(l[2]);
      if (d.length > 120) break;
    }
  }
  if (d.length < 5) return fallback;
  d.sort((a, b) => a - b);
  return d[Math.floor(d.length / 2)];
}
