// F1Dash track view: tilted "3D" circuit with terrain, buildings and a glowing
// racing line. Pure Canvas 2D. The projection is a tilted orthographic view
// (rotate by yaw, squash Y by cos(tilt), lift heights by sin(tilt)), which is
// affine, so the static scenery can be cached and reused while only the
// track glow, ticks and cars are drawn every frame.

const SLOW = [255, 132, 40];   // corners: amber/orange
const FAST = [48, 214, 255];   // straights: cyan
const TILT_DEG = 52;

function lerp(a, b, t) { return a + (b - a) * t; }
function mix(c0, c1, t) {
  return [Math.round(lerp(c0[0], c1[0], t)), Math.round(lerp(c0[1], c1[1], t)), Math.round(lerp(c0[2], c1[2], t))];
}
function rgba(c, a) { return `rgba(${c[0]},${c[1]},${c[2]},${a})`; }

function bboxOf(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p[0] < x0) x0 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[0] > x1) x1 = p[0];
    if (p[1] > y1) y1 = p[1];
  }
  return [x0, y0, x1, y1];
}

function cumlen(pts) {
  const out = [0];
  for (let i = 1; i < pts.length; i++) {
    out.push(out[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  return out;
}

/** Speed along the outline from the reference lap, normalised 0 (slowest) .. 1 (fastest). */
function speedProfile(track) {
  const n = track.outline.length;
  const out = new Float32Array(n).fill(0.6);
  const T = track.refT, S = track.refS;
  if (!T || !S || T.length < 4) return out;
  const refLen = S[S.length - 1] || 1;
  const os = cumlen(track.outline);
  const olen = os[os.length - 1] + Math.hypot(
    track.outline[0][0] - track.outline[n - 1][0], track.outline[0][1] - track.outline[n - 1][1]);
  // speed at each ref sample (central diff over ~3 samples)
  const v = [];
  for (let i = 0; i < S.length; i++) {
    const a = Math.max(0, i - 2), b = Math.min(S.length - 1, i + 2);
    const dt = (T[b] - T[a]) / 1000;
    v.push(dt > 0 ? (S[b] - S[a]) / dt : 0);
  }
  const sorted = [...v].filter((x) => x > 5).sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.06)] || 20;
  const hi = sorted[Math.floor(sorted.length * 0.94)] || 90;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const s = (os[i] / olen) * refLen;
    while (j < S.length - 2 && S[j + 1] < s) j++;
    const f = S[j + 1] > S[j] ? (s - S[j]) / (S[j + 1] - S[j]) : 0;
    const vv = lerp(v[j], v[j + 1], Math.max(0, Math.min(1, f)));
    out[i] = Math.max(0, Math.min(1, (vv - lo) / Math.max(1, hi - lo)));
  }
  // smooth around the loop so colours flow
  const sm = new Float32Array(n);
  const K = 4;
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -K; k <= K; k++) acc += out[(i + k + n) % n];
    sm[i] = acc / (2 * K + 1);
  }
  return sm;
}

export class TrackView {
  constructor(track, scenery) {
    this.track = track;
    this.scenery = scenery;
    this.tilted = true;
    this.speed = speedProfile(track);
    const b = track.bounds;
    this.fullSpan = Math.max(b[2] - b[0], b[3] - b[1]) * 1.18;
    this.worldCenter = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
    this.yaw = 0;
    this.yawKey = "";
    this.cache = null;
    this.cacheKey = "";
    this.shadeImg = null;
    this.prepScenery();
  }

  setTilted(on) {
    this.tilted = !!on;
    this.yawKey = "";
    this.cacheKey = "";
  }

  prepScenery() {
    const s = this.scenery;
    if (!s) return;
    const withBox = (p) => ({ p, bb: bboxOf(p) });
    this.contours = (s.contours || []).map((c) => ({ ...withBox(c.p), m: c.m }));
    this.roads = (s.roads || []).map((r) => ({ ...withBox(r.p), k: r.k }));
    this.circuits = (s.circuits || []).map(withBox);
    this.water = (s.water || []).map(withBox);
    this.woods = (s.woods || []).map(withBox);
    this.grass = (s.grass || []).map(withBox);
    this.buildings = (s.buildings || []).map((b) => {
      const bb = bboxOf(b.p);
      return { p: b.p, h: b.h, bb, cx: (bb[0] + bb[2]) / 2, cy: (bb[1] + bb[3]) / 2 };
    });
    if (s.terrain?.shade) {
      const img = new Image();
      img.onload = () => { this.shadeImg = img; this.cacheKey = ""; };
      img.src = s.terrain.shade;
    }
  }

  // --- projection -------------------------------------------------------
  tiltCos() { return this.tilted ? Math.cos((TILT_DEG * Math.PI) / 180) : 1; }
  tiltSin() { return this.tilted ? Math.sin((TILT_DEG * Math.PI) / 180) : 0; }

  /** rotate world by yaw then squash (view-plane coords, metres) */
  view(x, y) {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const rx = c * x - s * y;
    const ry = s * x + c * y;
    return [rx, ry * this.tiltCos()];
  }

  chooseYaw(vw, vh) {
    const key = `${Math.round(vw / 8)}x${Math.round(vh / 8)}:${this.tilted}`;
    if (key === this.yawKey) return;
    this.yawKey = key;
    const pts = this.track.outline;
    let best = null;
    // try a set of headings and keep the one that fills the stage best;
    // prefer small rotations when it's close so the map doesn't spin needlessly
    for (let deg = -90; deg <= 90; deg += 5) {
      this.yaw = (deg * Math.PI) / 180;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of pts) {
        const [vx, vy] = this.view(p[0], p[1]);
        x0 = Math.min(x0, vx); x1 = Math.max(x1, vx); y0 = Math.min(y0, vy); y1 = Math.max(y1, vy);
      }
      const fit = Math.min(vw / (x1 - x0), vh / (y1 - y0));
      const score = fit * (1 - 0.0008 * Math.abs(deg));
      if (!best || score > best.score) best = { score, deg, fit, box: [x0, y0, x1, y1] };
    }
    this.yaw = (best.deg * Math.PI) / 180;
    this.fitBox = best.box;
    this.cacheKey = "";
  }

  /** Build the screen transform for the current camera. */
  setup(canvas, cam) {
    const w = canvas.width, h = canvas.height;
    const css = Math.max(1, canvas.getBoundingClientRect().width);
    const dpr = w / css;
    const padT = 58 * dpr, pad = 22 * dpr;
    const vw = Math.max(1, w - pad * 2), vh = Math.max(1, h - padT - pad);
    this.chooseYaw(vw, vh);
    const bx = this.fitBox;
    const fitScale = Math.min(vw / (bx[2] - bx[0]), vh / (bx[3] - bx[1])) * 0.94;
    // the engine's camera span means "metres across the short side"; never
    // show less than the fitted full view
    const scale = Math.max(fitScale, Math.min(vw, vh) / Math.max(1, cam.span));
    const zoom = scale / fitScale;
    // At full view centre the fitted box; when zoomed, follow the camera.
    const boxC = [(bx[0] + bx[2]) / 2, (bx[1] + bx[3]) / 2];
    const camV = this.view(cam.cx, cam.cy);
    const fullV = this.view(this.worldCenter[0], this.worldCenter[1]);
    const wgt = Math.max(0, Math.min(1, (1.6 - zoom) / 0.6));
    const cx = camV[0] + (boxC[0] - fullV[0]) * wgt;
    const cy = camV[1] + (boxC[1] - fullV[1]) * wgt;
    this.T = {
      scale, dpr, zoom,
      ox: pad + vw / 2 - cx * scale,
      oy: padT + vh / 2 + cy * scale, // screen y is down; view y is up
      lift: this.tiltSin() * scale,
      w, h,
    };
    this.yawC = Math.cos(this.yaw);
    this.yawS = Math.sin(this.yaw);
    this.tc = this.tiltCos();
  }

  /** world (x,y,z) -> screen px */
  px(x, y, z = 0) {
    const T = this.T;
    const rx = this.yawC * x - this.yawS * y;
    const ry = (this.yawS * x + this.yawC * y) * this.tc;
    return [T.ox + rx * T.scale, T.oy - ry * T.scale - z * T.lift];
  }

  /** world bbox visible? (cheap, slightly conservative) */
  visible(bb, z = 0) {
    const pts = [this.px(bb[0], bb[1]), this.px(bb[2], bb[1]), this.px(bb[0], bb[3]), this.px(bb[2], bb[3])];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    y0 -= z * this.T.lift;
    return x1 >= -20 && y1 >= -20 && x0 <= this.T.w + 20 && y0 <= this.T.h + 20;
  }

  path(ctx, pts, close) {
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const [x, y] = this.px(pts[i][0], pts[i][1]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    if (close) ctx.closePath();
  }

  // --- static scenery (cached) -------------------------------------------
  drawScenery(ctx) {
    const T = this.T;
    const m = T.scale; // px per metre
    const W = T.w, H = T.h;

    // base: deep slate with a soft vignette
    const g = ctx.createRadialGradient(W * 0.5, H * 0.48, Math.min(W, H) * 0.1, W * 0.5, H * 0.5, Math.max(W, H) * 0.75);
    g.addColorStop(0, "#2a2e36");
    g.addColorStop(0.55, "#1b1e24");
    g.addColorStop(1, "#0c0d11");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    const s = this.scenery;
    if (!s) return;

    // hillshade, drawn with the same affine transform as the world
    if (this.shadeImg && s.terrain?.shadeBounds) {
      const [sx0, sy0, sx1, sy1] = s.terrain.shadeBounds;
      const iw = this.shadeImg.width, ih = this.shadeImg.height;
      // image pixel (u,v) -> world (sx0 + u*du, sy1 - v*dv)
      const du = (sx1 - sx0) / (iw - 1), dv = (sy1 - sy0) / (ih - 1);
      const o = this.px(sx0, sy1);
      const ex = this.px(sx0 + du, sy1); // +1 px in u
      const ey = this.px(sx0, sy1 - dv); // +1 px in v
      ctx.save();
      ctx.setTransform(ex[0] - o[0], ex[1] - o[1], ey[0] - o[0], ey[1] - o[1], o[0], o[1]);
      ctx.globalAlpha = 0.55;
      ctx.globalCompositeOperation = "overlay";
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(this.shadeImg, 0, 0);
      ctx.restore();
    }

    // land cover: very subtle tone shifts, it's a monochrome map
    ctx.fillStyle = "rgba(255,255,255,0.025)";
    for (const f of this.grass) if (this.visible(f.bb)) { this.path(ctx, f.p, true); ctx.fill(); }
    ctx.fillStyle = "rgba(0,0,0,0.22)";
    for (const f of this.woods) if (this.visible(f.bb)) { this.path(ctx, f.p, true); ctx.fill(); }
    ctx.fillStyle = "rgba(40,70,100,0.45)";
    for (const f of this.water) if (this.visible(f.bb)) { this.path(ctx, f.p, true); ctx.fill(); }

    // contour lines
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const major of [0, 1]) {
      ctx.strokeStyle = major ? "rgba(225,232,245,0.14)" : "rgba(210,218,232,0.075)";
      ctx.lineWidth = (major ? 1.2 : 0.8) * T.dpr;
      ctx.beginPath();
      for (const c of this.contours) {
        if (c.m !== major || !this.visible(c.bb)) continue;
        for (let i = 0; i < c.p.length; i++) {
          const [x, y] = this.px(c.p[i][0], c.p[i][1]);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // roads: dark casing + lighter surface, widths in metres
    const roadW = [3, 4.5, 6, 8, 11];
    for (const pass of [0, 1]) {
      for (let k = 0; k <= 4; k++) {
        const wpx = Math.max(pass ? 0.6 : 1.4, roadW[k] * m * (pass ? 0.75 : 1)) ;
        ctx.lineWidth = wpx + (pass ? 0 : 1.2 * T.dpr);
        ctx.strokeStyle = pass ? `rgba(120,128,142,${k >= 3 ? 0.5 : k >= 1 ? 0.36 : 0.2})` : "rgba(5,6,9,0.55)";
        ctx.beginPath();
        for (const r of this.roads) {
          if (r.k !== k || !this.visible(r.bb)) continue;
          for (let i = 0; i < r.p.length; i++) {
            const [x, y] = this.px(r.p[i][0], r.p[i][1]);
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      }
    }

    // other circuits / pit lanes / karting: grey asphalt with a darker edge
    for (const pass of [0, 1]) {
      ctx.lineWidth = Math.max(pass ? 1.4 : 2.6, (pass ? 8 : 10.5) * m);
      ctx.strokeStyle = pass ? "rgba(98,104,116,0.75)" : "rgba(6,7,10,0.6)";
      ctx.beginPath();
      for (const c of this.circuits) {
        if (!this.visible(c.bb)) continue;
        for (let i = 0; i < c.p.length; i++) {
          const [x, y] = this.px(c.p[i][0], c.p[i][1]);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // track bed shadow so the circuit sits "on" the ground
    const tr = this.track;
    if (tr.left?.length && tr.right?.length) {
      ctx.save();
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(0,0,0,0.3)";
      ctx.lineWidth = Math.max(5, 22 * m);
      this.path(ctx, tr.outline, true);
      ctx.stroke();
      ctx.restore();
    }

    // buildings: extruded blocks, far-to-near so near roofs overlap
    if (this.buildings.length) {
      const order = this.buildings
        .filter((b) => this.visible(b.bb, b.h))
        .map((b) => ({ b, d: this.px(b.cx, b.cy)[1] }))
        .sort((a, b) => a.d - b.d);
      const lift = T.lift;
      for (const { b } of order) {
        const base = b.p.map((p) => this.px(p[0], p[1]));
        if (lift > 0.01) {
          // walls: union of the base, roof, and each edge's quad
          ctx.beginPath();
          for (let i = 0; i < base.length; i++) {
            const a = base[i], c = base[(i + 1) % base.length];
            ctx.moveTo(a[0], a[1]);
            ctx.lineTo(c[0], c[1]);
            ctx.lineTo(c[0], c[1] - b.h * lift);
            ctx.lineTo(a[0], a[1] - b.h * lift);
            ctx.closePath();
          }
          ctx.fillStyle = "#1d2129";
          ctx.fill("nonzero");
        }
        // roof
        ctx.beginPath();
        for (let i = 0; i < base.length; i++) {
          const x = base[i][0], y = base[i][1] - b.h * lift;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fillStyle = "#4b515d";
        ctx.fill();
        ctx.strokeStyle = "rgba(190,200,215,0.22)";
        ctx.lineWidth = 0.8 * T.dpr;
        ctx.stroke();
      }
    }
  }

  ensureScenery(ctx, canvas, cam) {
    const T = this.T;
    // quantise camera so a settled camera reuses the bitmap
    const key = [T.w, T.h, this.tilted, this.yaw.toFixed(3), T.scale.toFixed(3),
      T.ox.toFixed(0), T.oy.toFixed(0), this.shadeImg ? 1 : 0].join("|");
    if (key !== this.cacheKey || !this.cache) {
      if (!this.cache) this.cache = document.createElement("canvas");
      if (this.cache.width !== T.w || this.cache.height !== T.h) {
        this.cache.width = T.w;
        this.cache.height = T.h;
      }
      const c2 = this.cache.getContext("2d");
      c2.setTransform(1, 0, 0, 1, 0, 0);
      c2.clearRect(0, 0, T.w, T.h);
      this.drawScenery(c2);
      this.cacheKey = key;
    }
    ctx.drawImage(this.cache, 0, 0);
  }

  // --- the circuit itself -----------------------------------------------
  drawCircuit(ctx) {
    const tr = this.track;
    const T = this.T;
    const m = T.scale;
    const n = tr.outline.length;
    if (n < 3) return;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // asphalt ribbon with a bright kerb edge
    if (tr.left?.length && tr.right?.length) {
      ctx.beginPath();
      tr.left.forEach((p, i) => {
        const [x, y] = this.px(p[0], p[1]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.closePath();
      tr.right.forEach((p, i) => {
        const [x, y] = this.px(p[0], p[1]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.fillStyle = "#101318";
      ctx.fill("evenodd");
      ctx.strokeStyle = "rgba(205,214,230,0.28)";
      ctx.lineWidth = Math.max(0.8, 0.9 * T.dpr);
      ctx.stroke();
    }

    // glowing racing line, coloured by reference-lap speed (corners warm, straights cool)
    const pts = tr.outline.map((p) => this.px(p[0], p[1]));
    const sp = this.speed;
    const glowW = Math.max(3.5 * T.dpr, Math.min(16 * T.dpr, 9 * m));
    const passes = [
      { w: glowW * 3.2, a: 0.07 },
      { w: glowW * 1.8, a: 0.14 },
      { w: glowW * 0.85, a: 0.55 },
    ];
    // bucket segments by colour so each pass is a handful of strokes
    const BINS = 14;
    const bins = Array.from({ length: BINS }, () => []);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const k = Math.min(BINS - 1, Math.floor(((sp[i] + sp[j]) / 2) * BINS));
      bins[k].push(i);
    }
    const strokeBins = (alpha, core) => {
      for (let k = 0; k < BINS; k++) {
        if (!bins[k].length) continue;
        let c = mix(SLOW, FAST, (k + 0.5) / BINS);
        if (core) c = mix(c, [255, 255, 255], 0.55);
        ctx.strokeStyle = rgba(c, alpha);
        ctx.beginPath();
        let last = -2;
        for (const i of bins[k]) {
          const j = (i + 1) % n;
          if (i !== last + 1) ctx.moveTo(pts[i][0], pts[i][1]);
          ctx.lineTo(pts[j][0], pts[j][1]);
          last = i;
        }
        ctx.stroke();
      }
    };
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "butt"; // round caps stack up into beads where colour bins change
    for (const ps of passes) {
      ctx.lineWidth = ps.w;
      strokeBins(ps.a, false);
    }
    ctx.restore();
    ctx.lineCap = "butt";
    ctx.lineWidth = Math.max(1.1 * T.dpr, glowW * 0.28);
    strokeBins(1, true);
    ctx.lineCap = "round";

    // start / finish: a chequered bar across the track
    const a = tr.outline[0], b = tr.outline[1];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy) || 1;
    const nx = -dy / L, ny = dx / L;
    const half = 9;
    const p0 = this.px(a[0] - nx * half, a[1] - ny * half);
    const p1 = this.px(a[0] + nx * half, a[1] + ny * half);
    const steps = 6;
    for (let k = 0; k < steps; k++) {
      const t0 = k / steps, t1 = (k + 1) / steps;
      ctx.beginPath();
      ctx.moveTo(lerp(p0[0], p1[0], t0), lerp(p0[1], p1[1], t0));
      ctx.lineTo(lerp(p0[0], p1[0], t1), lerp(p0[1], p1[1], t1));
      ctx.strokeStyle = k % 2 ? "#0b0c10" : "#ffffff";
      ctx.lineWidth = Math.max(3 * T.dpr, 3.2 * m);
      ctx.lineCap = "butt";
      ctx.stroke();
    }
    ctx.lineCap = "round";
  }

  drawTicks(ctx, scene) {
    const T = this.T;
    const TICK_SECS = [0.2, 0.4, 0.5, 0.6, 0.8, 1, 1.5, 2, 3];
    (scene.ticks || []).forEach((t, i) => {
      const len = (t.k === 2 ? 13 : t.k === 1 ? 10 : 7) * T.dpr;
      const [x, y] = this.px(t.x, t.y);
      const q = this.px(t.x + t.nx, t.y + t.ny);
      let ux = q[0] - x, uy = q[1] - y;
      const ul = Math.hypot(ux, uy) || 1;
      ux /= ul; uy /= ul;
      ctx.beginPath();
      ctx.moveTo(x - ux * len, y - uy * len);
      ctx.lineTo(x + ux * len, y + uy * len);
      ctx.strokeStyle = t.k === 2 ? "rgba(255,255,255,0.95)" : t.k === 1 ? "rgba(225,232,245,0.8)" : "rgba(210,218,232,0.5)";
      ctx.lineWidth = (t.k === 2 ? 2 : 1.2) * T.dpr;
      ctx.stroke();
      if (t.k >= 1 && TICK_SECS[i] != null) {
        ctx.fillStyle = "rgba(236,240,248,0.9)";
        ctx.font = `600 ${Math.round(11 * T.dpr)}px Barlow, sans-serif`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(TICK_SECS[i] + "s", x + ux * (len + 4 * T.dpr), y + uy * (len + 4 * T.dpr));
      }
    });
  }

  drawCars(ctx, scene, opts) {
    const T = this.T;
    const { driverByN, selected, contrastText } = opts;
    const inWin = new Set(scene.circle?.inWindow || []);
    const cars = [...scene.cars].sort((a, b) => b.pos - a.pos);
    const base = Math.max(7, Math.min(12, 5.5 + 2.2 * Math.log2(T.zoom + 1))) * T.dpr;
    for (const c of cars) {
      const d = driverByN.get(c.n);
      if (!d) continue;
      const [x, y] = this.px(c.x, c.y);
      const col = `#${d.color}`;
      const sel = selected === c.n;
      const r = sel ? base * 1.22 : base;
      // ground glow
      const gg = ctx.createRadialGradient(x, y, 0, x, y, r * 2.6);
      gg.addColorStop(0, `${col}88`);
      gg.addColorStop(1, `${col}00`);
      ctx.fillStyle = gg;
      ctx.beginPath();
      ctx.ellipse(x, y, r * 2.6, r * 2.6 * Math.max(0.55, this.tc), 0, 0, Math.PI * 2);
      ctx.fill();
      // pin stem + head lifted off the track, like a map marker
      const lift = this.tilted ? r * 1.6 : 0;
      if (lift > 0) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y - lift);
        ctx.strokeStyle = `${col}cc`;
        ctx.lineWidth = 1.4 * T.dpr;
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(x, y, r * 0.42, r * 0.42 * Math.max(0.55, this.tc), 0, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
      }
      const hy = y - lift;
      ctx.beginPath();
      ctx.roundRect(x - r * 1.25, hy - r * 0.78, r * 2.5, r * 1.56, r * 0.78);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.lineWidth = (sel ? 2.2 : 1) * T.dpr;
      ctx.strokeStyle = sel ? "#ffffff" : inWin.has(c.n) ? "#5ee2a8" : "rgba(255,255,255,0.35)";
      ctx.stroke();
      ctx.fillStyle = contrastText(col);
      ctx.font = `700 ${Math.round(r * 1.02)}px "Barlow", "Arial Narrow", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(d.tla, x, hy + 0.5);
      if (c.down > 0) {
        ctx.fillStyle = "rgba(210,215,225,0.95)";
        ctx.font = `600 ${Math.round(9 * T.dpr)}px sans-serif`;
        ctx.fillText(`+${c.down}`, x, hy - r - 6 * T.dpr);
      }
    }
  }

  draw(ctx, canvas, scene, opts) {
    this.setup(canvas, scene.cam);
    this.ensureScenery(ctx, canvas, scene.cam);
    this.drawCircuit(ctx);
    this.drawTicks(ctx, scene);
    this.drawCars(ctx, scene, opts);
  }
}
