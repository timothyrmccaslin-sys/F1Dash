import init, { Engine } from "./wasm/f1dash_core.js";

const PACKS = [
  { id: "silverstone_2024_race", label: "2024 British Grand Prix", url: "./data/silverstone_2024_race.json" },
];

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16];

const $ = (id) => document.getElementById(id);

const state = {
  engine: null,
  drivers: [],
  driverByN: new Map(),
  track: null,
  session: null,
  view: "track", // track | circle
  theme: "dark",
  teamTheme: null,
  lastScene: null,
  raf: 0,
  lastTs: 0,
  frames: 0,
  fpsT: 0,
  fps: 0,
  showFps: new URLSearchParams(location.search).has("fps"),
};

function contrastText(hex) {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return l > 0.62 ? "#111218" : "#ffffff";
}

function setTheme(color, name) {
  const c = color.startsWith("#") ? color : `#${color}`;
  document.documentElement.style.setProperty("--accent", c);
  document.documentElement.style.setProperty("--on-accent", contrastText(c));
  document.documentElement.style.setProperty("--accent-2", c);
  const themeColor = "#07080c";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themeColor);
  state.teamTheme = { color: c, name };
  try { localStorage.setItem("f1dash-theme", JSON.stringify({ color: c, name })); } catch {}
}

function fmtGap(seconds, down, isLeader) {
  if (down > 0) return `+${down} LAP${down > 1 ? "S" : ""}`;
  if (isLeader) return "—";
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds >= 60) {
    const m = Math.floor(seconds / 60);
    const rem = (seconds - m * 60).toFixed(3).padStart(6, "0");
    return `+${m}:${rem}`;
  }
  return `+${seconds.toFixed(3)}`;
}

function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function worldToScreen(cam, canvas, x, y) {
  const w = canvas.width;
  const h = canvas.height;
  const css = Math.max(1, canvas.getBoundingClientRect().width);
  const dpr = w / css;
  // Inset for the overlay chips at the top and a little padding around the circuit
  const padT = 52 * dpr;
  const pad = 18 * dpr;
  const vw = Math.max(1, w - pad * 2);
  const vh = Math.max(1, h - padT - pad);
  const scale = Math.min(vw, vh) / cam.span;
  const sx = pad + vw / 2 + (x - cam.cx) * scale;
  const sy = padT + vh / 2 - (y - cam.cy) * scale; // y up
  return [sx, sy, scale];
}

function drawRibbon(ctx, left, right, cam, canvas, fill) {
  if (!left?.length || !right?.length) return;
  ctx.beginPath();
  left.forEach((p, i) => {
    const [x, y] = worldToScreen(cam, canvas, p[0], p[1]);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  for (let i = right.length - 1; i >= 0; i--) {
    const [x, y] = worldToScreen(cam, canvas, right[i][0], right[i][1]);
    ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function drawPoly(ctx, pts, cam, canvas, stroke, width, close = true) {
  if (!pts?.length) return;
  ctx.beginPath();
  pts.forEach((p, i) => {
    const [x, y] = worldToScreen(cam, canvas, p[0], p[1]);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  if (close) ctx.closePath();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.lineJoin = "round";
  ctx.stroke();
}

function drawTrack(ctx, canvas, track, scene) {
  const cam = scene.cam;
  // asphalt ribbon
  drawRibbon(ctx, track.left, track.right, cam, canvas, "rgba(42,49,66,0.95)");
  // kerb-ish outline
  drawPoly(ctx, track.left, cam, canvas, "rgba(230,232,240,0.18)", 1.2);
  drawPoly(ctx, track.right, cam, canvas, "rgba(230,232,240,0.18)", 1.2);
  if (track.raceline?.length) {
    drawPoly(ctx, track.raceline, cam, canvas, "rgba(255,255,255,0.16)", 1.0, false);
  }
  drawPoly(ctx, track.outline, cam, canvas, "rgba(197,204,216,0.55)", 1.4);

  // S/F mark at start of outline
  if (track.outline?.length > 2) {
    const a = track.outline[0];
    const b = track.outline[1];
    const [x0, y0, sc] = worldToScreen(cam, canvas, a[0], a[1]);
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy) || 1;
    const nx = -dy / L, ny = dx / L;
    const w = 14 * Math.max(0.6, Math.min(1.6, sc / 2));
    ctx.beginPath();
    ctx.moveTo(x0 - nx * w, y0 + ny * w);
    ctx.lineTo(x0 + nx * w, y0 - ny * w);
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 3;
    ctx.stroke();
  }

  // gap ticks behind the reference car (0.2 / 0.5 / 1.0+ s)
  const TICK_SECS = [0.2, 0.4, 0.5, 0.6, 0.8, 1, 1.5, 2, 3];
  (scene.ticks || []).forEach((t, i) => {
    const [x, y, sc] = worldToScreen(cam, canvas, t.x, t.y);
    const len = t.k === 2 ? 12 : t.k === 1 ? 9 : 6;
    const scn = Math.max(0.8, Math.min(1.8, sc / 2.5));
    const px = t.nx * len * scn;
    const py = -t.ny * len * scn; // screen y flip of normal
    ctx.beginPath();
    ctx.moveTo(x - px, y - py);
    ctx.lineTo(x + px, y + py);
    ctx.strokeStyle = t.k === 2 ? "rgba(255,255,255,0.9)" : t.k === 1 ? "rgba(220,228,240,0.75)" : "rgba(200,208,220,0.45)";
    ctx.lineWidth = t.k === 2 ? 2 : 1.2;
    ctx.stroke();
    if (t.k >= 1 && TICK_SECS[i] != null) {
      const label = TICK_SECS[i] + "s";
      ctx.fillStyle = "rgba(230,234,240,0.85)";
      ctx.font = "11px Barlow, sans-serif";
      ctx.fillText(label, x + px + 4, y + py + 3);
    }
  });
}

function drawCars(ctx, canvas, scene, cam) {
  const inWin = new Set(scene.circle?.inWindow || []);
  // draw in reverse position so leader is on top
  const cars = [...scene.cars].sort((a, b) => b.pos - a.pos);
  for (const c of cars) {
    const d = state.driverByN.get(c.n);
    if (!d) continue;
    const [x, y, sc] = worldToScreen(cam, canvas, c.x, c.y);
    const color = `#${d.color}`;
    const selected = state.engine.selected() === c.n;
    const r = (selected ? 11 : 9) * Math.max(0.75, Math.min(1.5, 700 / cam.span));
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-c.hdg); // heading is world atan2, screen y is flipped so rotate opposite
    // pill
    ctx.beginPath();
    ctx.roundRect(-r * 1.15, -r * 0.72, r * 2.3, r * 1.44, r);
    ctx.fillStyle = color;
    ctx.fill();
    if (selected) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#fff";
      ctx.stroke();
    } else if (inWin.has(c.n)) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#5ee2a8";
      ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = contrastText(color);
    ctx.font = `700 ${Math.round(r * 1.05)}px "Barlow", "Arial Narrow", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(d.tla, x, y + 0.5);
    if (c.down > 0) {
      ctx.fillStyle = "rgba(200,205,215,0.9)";
      ctx.font = "600 9px sans-serif";
      ctx.fillText(`+${c.down}`, x, y - r - 6);
    }
  }
}

function drawCircle(ctx, canvas, scene) {
  const w = canvas.width, h = canvas.height;
  const cx = w / 2, cy = h / 2 + 8;
  const R = Math.min(w, h) * 0.34;
  const tlap = state.engine.t_lap_ref();
  const pit = JSON.parse(state.engine.pit_loss_json());

  // ring
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(42,49,66,1)";
  ctx.lineWidth = 22;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(197,204,216,0.35)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // S/F at 12 o'clock
  ctx.beginPath();
  ctx.moveTo(cx, cy - R - 18);
  ctx.lineTo(cx, cy - R + 18);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = "rgba(230,234,240,0.85)";
  ctx.font = "700 11px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("S/F", cx, cy - R - 26);

  // sector marks if we want (optional ticks every 10s)
  const nTicks = Math.max(6, Math.round(tlap / 10));
  for (let i = 1; i < nTicks; i++) {
    const a = -Math.PI / 2 + (Math.PI * 2 * i) / nTicks;
    const x0 = cx + Math.cos(a) * (R - 14);
    const y0 = cy + Math.sin(a) * (R - 14);
    const x1 = cx + Math.cos(a) * (R + 14);
    const y1 = cy + Math.sin(a) * (R + 14);
    ctx.beginPath();
    ctx.moveTo(x0, y0); ctx.lineTo(x1, y1);
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  const circ = scene.circle || {};
  const sel = state.engine.selected() || scene.cars.find((c) => c.pos === 1)?.n;
  // pit window arc (from win0 / selected angle back to win1)
  if (sel && Number.isFinite(circ.win0) && Number.isFinite(circ.win1)) {
    drawArc(ctx, cx, cy, R, circ.win0, circ.win1, "#5ee2a8", 8);
    // marks
    markAngle(ctx, cx, cy, R, circ.win1, "#5ee2a8", "PIT");
    markAngle(ctx, cx, cy, R, circ.vsc, "#f0d24a", "VSC");
    markAngle(ctx, cx, cy, R, circ.sc, "#f0d24a", "SC", true);
  }

  const inWin = new Set(circ.inWindow || []);
  const cars = [...scene.cars].sort((a, b) => b.pos - a.pos);
  for (const c of cars) {
    const d = state.driverByN.get(c.n);
    if (!d) continue;
    const a = -Math.PI / 2 + (Math.PI * 2 * (c.tThru / tlap));
    const x = cx + Math.cos(a) * R;
    const y = cy + Math.sin(a) * R;
    const selected = c.n === sel;
    const r = selected ? 13 : 10;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = `#${d.color}`;
    ctx.fill();
    if (selected) {
      ctx.lineWidth = 2.5; ctx.strokeStyle = "#fff"; ctx.stroke();
    } else if (inWin.has(c.n)) {
      ctx.lineWidth = 2.5; ctx.strokeStyle = "#5ee2a8"; ctx.stroke();
    }
    ctx.fillStyle = contrastText(d.color);
    ctx.font = `700 ${selected ? 10 : 9}px "Barlow", "Arial Narrow", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(d.tla, x, y + 0.5);
    if (c.down > 0) {
      ctx.fillStyle = "rgba(200,205,215,0.9)";
      ctx.font = "600 9px sans-serif";
      ctx.fillText(`+${c.down}`, x, y - r - 7);
    }
  }

  // center readout
  const dsel = scene.cars.find((c) => c.n === sel);
  if (dsel) {
    const drv = state.driverByN.get(dsel.n);
    ctx.fillStyle = "#e9ecf3";
    ctx.font = '700 28px "Barlow", "Arial Narrow", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(drv?.tla || "", cx, cy - 16);
    ctx.fillStyle = "#8b93a7";
    ctx.font = "12px sans-serif";
    ctx.fillText(`P${dsel.pos}  ·  lap ${dsel.lap}`, cx, cy + 10);
    const loss = `If they pit now: −${pit.green.toFixed(1)}s`;
    ctx.fillText(loss, cx, cy + 28);
  }
}

function drawArc(ctx, cx, cy, R, a0, a1, color, width) {
  ctx.beginPath();
  // window is behind the driver (clockwise or shorter backward)
  ctx.arc(cx, cy, R, a0, a1, true);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function markAngle(ctx, cx, cy, R, a, color, label, striped = false) {
  const x0 = cx + Math.cos(a) * (R - 16);
  const y0 = cy + Math.sin(a) * (R - 16);
  const x1 = cx + Math.cos(a) * (R + 20);
  const y1 = cy + Math.sin(a) * (R + 20);
  ctx.beginPath();
  ctx.moveTo(x0, y0); ctx.lineTo(x1, y1);
  if (striped) {
    ctx.setLineDash([4, 3]);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  ctx.setLineDash([]);
  const lx = cx + Math.cos(a) * (R + 30);
  const ly = cy + Math.sin(a) * (R + 30);
  ctx.fillStyle = color;
  ctx.font = "700 10px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(label, lx, ly);
}

function render() {
  const canvas = $("map");
  const scene = state.lastScene;
  const track = state.track;
  if (!scene || !track) return;
  const ctx = canvas.getContext("2d");
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.floor(rect.width * dpr));
  const h = Math.max(1, Math.floor(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.clearRect(0, 0, w, h);
  if (state.view === "circle") {
    drawCircle(ctx, canvas, scene);
  } else {
    drawTrack(ctx, canvas, track, scene);
    drawCars(ctx, canvas, scene, scene.cam);
  }
}

function renderTower(scene) {
  const ol = $("standings");
  const structSig = sigTower(scene);
  if (ol.dataset.sig !== structSig) {
    const html = scene.cars.map((c) => {
      const d = state.driverByN.get(c.n);
      if (!d) return "";
      const tyre = state.engine.tyre_at(c.n);
      const tyreCh = tyre ? tyre[0] : "";
      const on = state.engine.selected() === c.n ? "on" : "";
      const leader = c.pos === 1 && c.down === 0;
      const down = c.down > 0 ? `<span class="badge">+${c.down}</span>` : "";
      return `<li class="${on}" data-n="${c.n}" style="--car:#${d.color}">
      <span class="pos">${c.pos || "–"}</span>
      <span class="chip">
        <span class="tla">${d.tla}</span>
        ${tyreCh ? `<span class="tyre ${tyre}">${tyreCh}</span>` : ""}
        ${down}
      </span>
      <span class="intv">${fmtGap(leader ? -1 : c.intS, 0, leader)}</span>
      <span class="gap">${fmtGap(c.gapS, c.down, leader)}</span>
    </li>`;
    }).join("");
    ol.innerHTML = html;
    ol.dataset.sig = structSig;
  } else {
    // Update only the continuous gap / interval text so the list doesn't flicker.
    const byN = new Map(scene.cars.map((c) => [String(c.n), c]));
    for (const li of ol.querySelectorAll("li[data-n]")) {
      const c = byN.get(li.dataset.n);
      if (!c) continue;
      const leader = c.pos === 1 && c.down === 0;
      const intv = li.querySelector(".intv");
      const gap = li.querySelector(".gap");
      if (intv) intv.textContent = fmtGap(leader ? -1 : c.intS, 0, leader);
      if (gap) gap.textContent = fmtGap(c.gapS, c.down, leader);
    }
  }
}

function sigTower(scene) {
  // Structural identity only — numbers update in place every frame.
  return scene.cars.map((c) => `${c.n}:${c.pos}:${c.down}:${c.lap}:${c.pit ? 1 : 0}`).join("|")
    + ":" + state.engine.selected()
    + ":" + scene.cars.map((c) => state.engine.tyre_at(c.n)).join(",");
}

function renderChrome(scene) {
  const st = scene.status || "GREEN";
  const pill = $("status-pill");
  pill.textContent = st;
  pill.className = "status-pill " + st.toLowerCase();
  $("clock").textContent = fmtClock(scene.t);
  $("scrub").value = String(Math.round(scene.t));
  $("lap").value = String(scene.lap || 1);
  $("btn-play").textContent = state.engine.playing() ? "❚❚" : "▶";
  $("pit-legend").classList.toggle("hidden", state.view !== "circle");
}

function loop(ts) {
  const eng = state.engine;
  if (!eng) return;
  const dt = state.lastTs ? Math.min(50, ts - state.lastTs) : 16.6;
  state.lastTs = ts;
  eng.tick(dt);
  let scene;
  try {
    scene = JSON.parse(eng.scene_json());
  } catch (e) {
    console.error(e);
    state.raf = requestAnimationFrame(loop);
    return;
  }
  state.lastScene = scene;
  render();
  renderTower(scene);
  renderChrome(scene);
  if (state.showFps) {
    state.frames++;
    if (!state.fpsT) state.fpsT = ts;
    if (ts - state.fpsT > 500) {
      state.fps = (state.frames * 1000) / (ts - state.fpsT);
      state.frames = 0;
      state.fpsT = ts;
      const el = $("fps");
      el.hidden = false;
      el.textContent = `${state.fps.toFixed(0)} fps`;
    }
  }
  state.raf = requestAnimationFrame(loop);
}

function bind() {
  $("btn-play").addEventListener("click", () => {
    const e = state.engine;
    if (e.playhead() >= e.duration_ms() - 1) e.set_playhead(0);
    e.set_playing(!e.playing());
  });
  $("scrub").addEventListener("input", (ev) => {
    state.engine.set_playing(false);
    state.engine.set_playhead(Number(ev.target.value));
  });
  $("lap").addEventListener("change", (ev) => {
    state.engine.jump_to_lap(Number(ev.target.value) || 1);
  });
  $("tog-gps").addEventListener("change", (ev) => state.engine.set_gps_mode(ev.target.checked));
  $("tog-battle").addEventListener("change", (ev) => state.engine.set_battle_zoom(ev.target.checked));
  $("view-track").addEventListener("click", () => setView("track"));
  $("view-circle").addEventListener("click", () => setView("circle"));
  $("btn-tower").addEventListener("click", () => $("tower").classList.toggle("open"));
  $("standings").addEventListener("click", (ev) => {
    const li = ev.target.closest("li[data-n]");
    if (!li) return;
    const n = Number(li.dataset.n);
    const cur = state.engine.selected();
    state.engine.set_selected(cur === n ? 0 : n);
  });
  $("theme").addEventListener("change", (ev) => {
    const [color, ...rest] = ev.target.value.split("|");
    setTheme(color, rest.join("|"));
  });
  const speeds = $("speeds");
  for (const s of SPEEDS) {
    const b = document.createElement("button");
    b.textContent = s === 1 ? "1×" : `${s}×`;
    b.dataset.s = String(s);
    if (s === 4) b.classList.add("on");
    b.addEventListener("click", () => {
      state.engine.set_speed(s);
      speeds.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    });
    speeds.appendChild(b);
  }
  window.addEventListener("keydown", (ev) => {
    if (ev.target.matches("input, select, textarea")) return;
    if (ev.code === "Space") {
      ev.preventDefault();
      $("btn-play").click();
    }
  });
}

function setView(v) {
  state.view = v;
  $("view-track").classList.toggle("on", v === "track");
  $("view-circle").classList.toggle("on", v === "circle");
  $("view-track").setAttribute("aria-selected", String(v === "track"));
  $("view-circle").setAttribute("aria-selected", String(v === "circle"));
}

async function loadFirstAvailablePack() {
  const title = $("session-title");
  for (const p of PACKS) {
    try {
      const res = await fetch(p.url, { cache: "force-cache" });
      if (!res.ok) continue;
      title.textContent = `Loading ${p.label}…`;
      const text = await res.text();
      return { pack: p, text };
    } catch {
      /* try next */
    }
  }
  throw new Error("No race pack found. Run scripts/pack_session.py first.");
}

async function main() {
  bind();
  $("session-title").textContent = "Starting engine…";
  await init();
  const engine = new Engine();
  state.engine = engine;
  const { pack, text } = await loadFirstAvailablePack();
  $("session-title").textContent = `Parsing ${pack.label}…`;
  engine.load_pack(text);
  engine.set_speed(4);
  engine.set_battle_zoom(true);
  const session = JSON.parse(engine.session_json());
  state.session = session;
  state.drivers = JSON.parse(engine.drivers_json());
  state.driverByN = new Map(state.drivers.map((d) => [d.n, d]));
  state.track = JSON.parse(engine.track_json());
  $("session-title").textContent = `${session.year} ${session.name} · ${session.session}`;
  $("scrub").max = String(Math.floor(engine.duration_ms()));
  $("lap").max = String(engine.max_lap());

  // theme options: unique teams + default dark
  const sel = $("theme");
  const seen = new Set();
  const opts = [];
  opts.push({ color: "E81131", name: "F1Dash red" });
  for (const d of state.drivers) {
    const key = d.team || d.color;
    if (seen.has(key)) continue;
    seen.add(key);
    opts.push({ color: d.color, name: d.team || d.tla });
  }
  sel.innerHTML = opts.map((o) => `<option value="${o.color}|${o.name}">${o.name}</option>`).join("");
  try {
    const saved = JSON.parse(localStorage.getItem("f1dash-theme") || "null");
    if (saved?.color) {
      const match = opts.find((o) => `#${o.color}`.replace("##","#").toUpperCase().endsWith(saved.color.replace("#","").toUpperCase()));
      if (match) {
        sel.value = `${match.color}|${match.name}`;
        setTheme(match.color, match.name);
      } else {
        setTheme(saved.color, saved.name);
      }
    } else {
      setTheme(opts[0].color, opts[0].name);
    }
  } catch {
    setTheme(opts[0].color, opts[0].name);
  }

  engine.set_playing(true);
  requestAnimationFrame(loop);
  if (state.showFps) {
    window.__f1dash = { engine, getState: () => state };
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  $("session-title").textContent = err.message || String(err);
});
