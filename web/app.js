import init, { Engine } from "./wasm/f1dash_core.js";
import { TrackView } from "./trackview.js";

const PACKS = [
  { id: "silverstone_2024_race", label: "2024 British Grand Prix", url: "./data/silverstone_2024_race.json", scenery: "./data/silverstone_scenery.json" },
];

const SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16];

const $ = (id) => document.getElementById(id);

const state = {
  engine: null,
  drivers: [],
  driverByN: new Map(),
  track: null,
  scenery: null,
  trackView: null,
  tilt3d: true,
  laps: new Map(),
  inset: [0, 0],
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
  const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1) * quality.scale);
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
    if (!state.trackView) {
      state.trackView = new TrackView(track, state.scenery);
      state.trackView.setTilted(state.tilt3d);
    }
    state.trackView.draw(ctx, canvas, scene, {
      driverByN: state.driverByN,
      selected: state.engine.selected(),
      contrastText,
    });
  }
}

const CARD_STRIDE = 36.4; // fallback px; measured after first layout (~2.27rem)

const tower = {
  ready: false,
  cards: new Map(),
  order: [],
  stride: CARD_STRIDE,
  lastT: 0,
  reduced: false,
};

function prefersReducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

function ypos(slot) {
  return slot * tower.stride;
}

function currentY(el, fallback) {
  const tr = getComputedStyle(el).transform;
  if (!tr || tr === "none") return fallback;
  try {
    return new DOMMatrixReadOnly(tr).f;
  } catch {
    return fallback;
  }
}

function cancelAnims(el) {
  for (const a of el.getAnimations()) a.cancel();
}

function measureStride() {
  const li = $("standings")?.querySelector(".card");
  if (!li) return;
  const styles = getComputedStyle(document.documentElement);
  const gap = parseFloat(styles.fontSize) * 0.22 || 4;
  const h = li.getBoundingClientRect().height;
  if (h > 8) tower.stride = h + gap;
  $("standings").style.height = `${tower.cards.size * tower.stride + 6}px`;
}

const COUNTRY2 = { NED: "NL", USA: "US", AUS: "AU", GBR: "GB", FRA: "FR", MEX: "MX", ESP: "ES", MON: "MC", CAN: "CA", DEN: "DK", JPN: "JP", THA: "TH", CHN: "CN", GER: "DE", FIN: "FI", ITA: "IT", BRA: "BR", AUT: "AT", SUI: "CH", POL: "PL", NZL: "NZ", ARG: "AR", BEL: "BE", RUS: "RU", SWE: "SE", IND: "IN", IDN: "ID", UAE: "AE" };
const TEAM_SHORT = { "Red Bull Racing": "RBR", Mercedes: "MER", Ferrari: "FER", McLaren: "MCL", "Aston Martin": "AMR", Alpine: "ALP", Williams: "WIL", RB: "RB", "Kick Sauber": "SAU", "Haas F1 Team": "HAAS" };
let regionNames = null;
function countryOf(cc) {
  const a2 = COUNTRY2[cc];
  if (!a2) return { flag: "", name: cc || "" };
  const flag = String.fromCodePoint(...[...a2].map((ch) => 0x1f1a5 + ch.charCodeAt(0)));
  try {
    regionNames ||= new Intl.DisplayNames(["en"], { type: "region" });
    return { flag, name: regionNames.of(a2) || cc };
  } catch {
    return { flag, name: cc };
  }
}
/** F1 media CDN headshot at a given width ("2col" ~206px, "4col" ~432px) */
function photoUrl(d, cols) {
  if (!d?.photo) return "";
  return d.photo.replace(/\.transform\/[^/]+\/image\.png$/, "") + `.transform/${cols}/image.png`;
}
function initials(d) {
  return ((d.first?.[0] || "") + (d.last?.[0] || "")).toUpperCase() || d.tla.slice(0, 2);
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function ensureCards() {
  if (tower.ready || !state.drivers.length) return;
  const ol = $("standings");
  ol.textContent = "";
  const drivers = [...state.drivers].sort((a, b) => a.n - b.n);
  for (const d of drivers) {
    const li = document.createElement("li");
    li.className = "card";
    li.dataset.n = String(d.n);
    li.style.setProperty("--car", `#${d.color}`);
    const src = photoUrl(d, "2col");
    li.innerHTML = `<div class="c-strip">
        <span class="tla">${esc(d.tla)}</span>
        <span class="c-lap">LAP <span class="lapn">–</span></span>
        <span class="tyre" hidden></span>
        <span class="badge" hidden></span>
        <span class="c-tab"><span class="pos">–</span></span>
      </div>
      <div class="c-body">
        <div class="c-time">
          <span class="c-lbl">Interval</span>
          <span class="intv">—</span>
          <span class="c-sub">To leader <span class="gap">—</span></span>
        </div>
        <div class="c-photo"><span class="c-ini">${esc(initials(d))}</span>${src ? `<img alt="" decoding="async" loading="lazy" crossorigin="anonymous" src="${esc(src)}">` : ""}</div>
        <div class="c-id"><span class="num">${d.n}</span><span class="team">${esc(d.team || "")}</span></div>
      </div>`;
    const img = li.querySelector("img");
    if (img) img.addEventListener("error", () => img.remove());
    ol.appendChild(li);
    tower.cards.set(d.n, { el: li, slot: -1, shownPos: 0 });
  }
  tower.ready = true;
  tower.reduced = prefersReducedMotion();
  try {
    window.matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", (e) => {
      tower.reduced = e.matches;
    });
  } catch { /* older Safari */ }
  measureStride();
}

function stableCars(scene) {
  return [...scene.cars].sort((a, b) => {
    const da = a.sdown ?? a.down;
    const db = b.sdown ?? b.down;
    if (da !== db) return da - db;
    const pa = a.spos || a.pos;
    const pb = b.spos || b.pos;
    if (pa !== pb) return pa - pb;
    return a.n - b.n;
  });
}

function setText(el, s) {
  if (el && el.textContent !== s) el.textContent = s;
}

function updateCardContent(c) {
  const rec = tower.cards.get(c.n);
  if (!rec) return;
  const el = rec.el;
  const d = state.driverByN.get(c.n);
  const leader = (c.spos || c.pos) === 1 && (c.sdown || c.down) === 0;
  const selected = state.engine.selected() === c.n;
  el.classList.toggle("leader", leader);
  el.classList.toggle("on", selected);
  const tyre = state.engine.tyre_at(c.n);
  const tyreEl = el.querySelector(".tyre");
  if (tyreEl) {
    if (tyre) {
      tyreEl.hidden = false;
      tyreEl.textContent = tyre[0];
      tyreEl.className = `tyre ${tyre}`;
    } else {
      tyreEl.hidden = true;
    }
  }
  const badge = el.querySelector(".badge");
  const down = c.sdown ?? c.down;
  if (badge) {
    if (down > 0) {
      badge.hidden = false;
      badge.textContent = `+${down}`;
    } else {
      badge.hidden = true;
      badge.textContent = "";
    }
  }
  const intv = el.querySelector(".intv");
  const gap = el.querySelector(".gap");
  const lblI = el.querySelector(".c-lbl");
  const sub = el.querySelector(".c-sub");
  const lapEl = el.querySelector(".lapn");
  const lapNow = String(state.lastScene?.lap || "–");
  if (lapEl && lapEl.textContent !== lapNow) lapEl.textContent = lapNow;
  setText(intv, leader ? "LEADER" : fmtGap(c.intS, 0, false));
  setText(gap, leader ? "" : fmtGap(c.gapS, down, false));
  if (lblI) setText(lblI, leader ? "Race lead" : "Interval");
  if (sub) sub.style.visibility = leader ? "hidden" : "";
  if (!el.getAnimations().length) {
    rec.shownPos = c.spos || c.pos;
    const posEl = el.querySelector(".pos");
    if (posEl) posEl.textContent = rec.shownPos || "–";
  }
}

function animDuration(speed) {
  if (tower.reduced) return 0;
  const base = 600;
  return Math.max(150, Math.round(base / Math.sqrt(Math.max(1, speed))));
}

function snapOrder(cars) {
  tower.order = cars.map((c) => c.n);
  $("standings").style.height = `${cars.length * tower.stride + 6}px`;
  cars.forEach((c, i) => {
    const rec = tower.cards.get(c.n);
    if (!rec) return;
    cancelAnims(rec.el);
    rec.slot = i;
    rec.shownPos = c.spos || c.pos;
    rec.el.style.transform = `translate3d(0, ${ypos(i)}px, 0)`;
    rec.el.style.zIndex = 2;
    rec.el.classList.remove("pop", "bump", "drop", "fill", "flash");
    const posEl = rec.el.querySelector(".pos");
    if (posEl) posEl.textContent = rec.shownPos || "–";
  });
}

function classifyMoves(oldOrder, newOrder, byN) {
  const oldSlot = new Map(oldOrder.map((n, i) => [n, i]));
  const newSlot = new Map(newOrder.map((n, i) => [n, i]));
  const roles = new Map();
  const losers = [];
  const gainers = [];
  for (const n of newOrder) {
    const o = oldSlot.get(n);
    const v = newSlot.get(n);
    if (o == null || v == null || o === v) {
      roles.set(n, { role: "stay", old: v ?? 0, new: v ?? 0 });
      continue;
    }
    if (v < o) gainers.push({ n, o, v, gain: o - v });
    else losers.push({ n, o, v, drop: v - o });
  }
  const bigLosers = new Set();
  for (const L of losers) {
    const c = byN.get(L.n);
    if (L.drop >= 2 || c?.fall || c?.pit) {
      bigLosers.add(L.n);
      roles.set(L.n, { role: "drop", old: L.o, new: L.v });
    } else {
      roles.set(L.n, { role: "bump", old: L.o, new: L.v });
    }
  }
  for (const G of gainers) {
    const passed = oldOrder.slice(G.v, G.o);
    const fill = passed.length > 0 && passed.every((n) => {
      const c = byN.get(n);
      return bigLosers.has(n) || c?.fall || c?.pit;
    });
    roles.set(G.n, { role: fill ? "fill" : "overtake", old: G.o, new: G.v, passed });
  }
  return roles;
}

function tickPos(rec, oldPos, newPos, anim, dur) {
  if (oldPos === newPos) return;
  const t0 = performance.now();
  const step = () => {
    if (anim.playState !== "running" && anim.playState !== "pending") return;
    const p = Math.min(1, (performance.now() - t0) / dur);
    const eased = p < 0.18 ? 0 : Math.min(1, (p - 0.18) / 0.7);
    const shown = Math.round(oldPos + (newPos - oldPos) * eased);
    rec.shownPos = shown;
    const posEl = rec.el.querySelector(".pos");
    if (posEl) posEl.textContent = shown || "–";
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function animateOvertake(rec, fromY, toY, oldPos, newPos, dur) {
  const el = rec.el;
  el.classList.add("pop");
  el.style.zIndex = 40;
  const peak = toY - 5;
  const anim = el.animate(
    [
      { offset: 0, transform: `translate3d(0, ${fromY}px, 0) scale(1) rotate(0deg)` },
      { offset: 0.15, transform: `translate3d(6px, ${fromY}px, 0) scale(1.08) rotate(-1.7deg)` },
      { offset: 0.7, transform: `translate3d(5px, ${peak}px, 0) scale(1.07) rotate(-0.5deg)` },
      { offset: 0.86, transform: `translate3d(0, ${toY + 4}px, 0) scale(1.02) rotate(0.5deg)` },
      { offset: 1, transform: `translate3d(0, ${toY}px, 0) scale(1) rotate(0deg)` },
    ],
    { duration: dur, easing: "linear", fill: "forwards" }
  );
  tickPos(rec, oldPos, newPos, anim, dur);
  anim.finished.then(() => {
    el.style.transform = `translate3d(0, ${toY}px, 0)`;
    el.style.zIndex = 2;
    el.classList.remove("pop");
    el.classList.add("flash");
    rec.shownPos = newPos;
    const posEl = el.querySelector(".pos");
    if (posEl) posEl.textContent = newPos || "–";
    setTimeout(() => el.classList.remove("flash"), 320);
  }).catch(() => {});
}

function animateShift(rec, fromY, toY, oldPos, newPos, dur, kind, knock) {
  const el = rec.el;
  el.classList.add(kind);
  const frames = knock
    ? [
        { offset: 0, transform: `translate3d(0, ${fromY}px, 0) scale(1)` },
        { offset: 0.14, transform: `translate3d(4px, ${fromY + (toY - fromY) * 0.1}px, 0) scale(0.985)` },
        { offset: 1, transform: `translate3d(0, ${toY}px, 0) scale(1)` },
      ]
    : [
        { offset: 0, transform: `translate3d(0, ${fromY}px, 0) scale(${kind === "fill" ? 1.03 : 1})` },
        { offset: 1, transform: `translate3d(0, ${toY}px, 0) scale(1)` },
      ];
  const anim = el.animate(frames, {
    duration: dur,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    fill: "forwards",
  });
  tickPos(rec, oldPos, newPos, anim, dur);
  anim.finished.then(() => {
    el.style.transform = `translate3d(0, ${toY}px, 0)`;
    el.style.zIndex = 2;
    el.classList.remove("bump", "drop", "fill");
    rec.shownPos = newPos;
    const posEl = el.querySelector(".pos");
    if (posEl) posEl.textContent = newPos || "–";
  }).catch(() => {});
}

function playOrder(cars, roles, duration) {
  tower.order = cars.map((c) => c.n);
  $("standings").style.height = `${cars.length * tower.stride + 6}px`;
  let knockN = null;
  let bestGain = 0;
  for (const [n, r] of roles) {
    if (r.role === "overtake" && r.gain == null) r.gain = r.old - r.new;
    if (r.role === "overtake" && (r.old - r.new) >= bestGain) {
      bestGain = r.old - r.new;
      // the card now immediately behind the mover is the one just overtaken
      const behind = cars[r.new + 1];
      knockN = behind ? behind.n : (r.passed && r.passed[0]) || null;
    }
  }
  cars.forEach((c, i) => {
    const rec = tower.cards.get(c.n);
    if (!rec) return;
    const r = roles.get(c.n) || { role: "stay", old: rec.slot < 0 ? i : rec.slot, new: i };
    const fromY = currentY(rec.el, ypos(rec.slot < 0 ? i : rec.slot));
    const toY = ypos(i);
    const oldPos = rec.shownPos || c.spos || c.pos;
    const newPos = c.spos || c.pos;
    rec.slot = i;
    cancelAnims(rec.el);
    rec.el.classList.remove("pop", "bump", "drop", "fill", "flash");
    if (duration <= 0 || Math.abs(fromY - toY) < 0.75) {
      rec.el.style.transform = `translate3d(0, ${toY}px, 0)`;
      rec.el.style.zIndex = 2;
      rec.shownPos = newPos;
      const posEl = rec.el.querySelector(".pos");
      if (posEl) posEl.textContent = newPos || "–";
      return;
    }
    if (r.role === "overtake") {
      animateOvertake(rec, fromY, toY, oldPos, newPos, duration);
    } else if (r.role === "fill") {
      rec.el.style.zIndex = 8;
      animateShift(rec, fromY, toY, oldPos, newPos, duration * 0.85, "fill", false);
    } else if (r.role === "bump") {
      rec.el.style.zIndex = 3;
      animateShift(rec, fromY, toY, oldPos, newPos, duration * 0.9, "bump", c.n === knockN);
    } else if (r.role === "drop") {
      rec.el.style.zIndex = 4;
      animateShift(rec, fromY, toY, oldPos, newPos, Math.round(duration * 1.05), "drop", false);
    } else {
      rec.el.style.zIndex = 2;
      rec.el.style.transform = `translate3d(0, ${toY}px, 0)`;
    }
  });
}

function renderTower(scene) {
  ensureCards();
  if (!tower.ready) return;
  const cars = stableCars(scene);
  for (const c of scene.cars) updateCardContent(c);

  const sig = cars.map((c) => c.n).join(",");
  const t = scene.t;
  const playing = state.engine.playing();
  const speed = state.engine.speed();
  const jumped = !playing || t < tower.lastT - 80 || t - tower.lastT > 900 * Math.max(1, speed);
  const changed = sig !== tower.order.join(",");
  if (!tower.order.length || jumped || tower.reduced) {
    snapOrder(cars);
  } else if (changed) {
    const byN = new Map(cars.map((c) => [c.n, c]));
    const roles = classifyMoves(tower.order, cars.map((c) => c.n), byN);
    playOrder(cars, roles, animDuration(speed));
  }
  tower.lastT = t;
}

// ---- selected-driver card ------------------------------------------------
const spot = { n: 0, shown: "", el: null, q: {} };
function fmtLapTime(sec) {
  const m = Math.floor(sec / 60);
  const s = (sec - m * 60).toFixed(3).padStart(6, "0");
  return `${m}:${s}`;
}
function lastLapOf(n, tMs) {
  const arr = state.laps.get(n);
  if (!arr) return null;
  let best = null;
  for (const l of arr) {
    if (l[1] <= tMs) best = l; else break;
  }
  return best;
}
function splitGap(s) {
  const i = s.lastIndexOf(".");
  return i > 0 ? [s.slice(0, i), s.slice(i)] : [s, ""];
}
function ensureSpot() {
  if (spot.el) return spot.el;
  const el = $("spot");
  el.innerHTML = `<button class="spot-x" type="button" aria-label="Close driver card">×</button>
    <div class="spot-hero">
      <span class="spot-ini"></span>
      <img class="spot-img" alt="" decoding="async" crossorigin="anonymous" hidden>
      <span class="spot-pos"></span>
      <span class="spot-num"></span>
    </div>
    <div class="spot-times">
      <span class="s-lbl s-biglbl">Gap to leader</span>
      <div class="s-big"><span class="s-int">—</span><span class="s-ms"></span></div>
      <div class="s-row"><span class="s-lbl">Interval</span><span class="s-v s-intv">—</span></div>
      <div class="s-row"><span class="s-lbl">Last lap</span><span class="s-v s-last">—</span></div>
    </div>
    <div class="spot-id">
      <div class="s-name"><span class="s-first"></span><span class="s-last-name"></span></div>
      <div class="s-team"><span class="s-emblem"></span><span class="s-teamname"></span></div>
      <div class="s-ctry"><span class="s-flag"></span><span class="s-cname"></span></div>
    </div>`;
  const img = el.querySelector(".spot-img");
  img.addEventListener("error", () => { img.hidden = true; });
  img.addEventListener("load", () => { img.hidden = false; });
  el.querySelector(".spot-x").addEventListener("click", () => state.engine.set_selected(0));
  spot.el = el;
  return el;
}
function renderSpot(scene) {
  const el = ensureSpot();
  const n = state.engine.selected();
  const c = n ? scene.cars.find((x) => x.n === n) : null;
  const d = c ? state.driverByN.get(n) : null;
  if (!c || !d) {
    if (spot.n) {
      spot.n = 0;
      el.classList.remove("open");
      el.setAttribute("aria-hidden", "true");
    }
    return;
  }
  if (spot.n !== n) {
    spot.n = n;
    spot.q = {};
    el.style.setProperty("--car", `#${d.color}`);
    const r = parseInt(d.color.slice(0, 2), 16), g = parseInt(d.color.slice(2, 4), 16), b = parseInt(d.color.slice(4, 6), 16);
    el.style.setProperty("--on-car", (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.62 ? "#0b0c0e" : "#ffffff");
    el.querySelector(".spot-ini").textContent = initials(d);
    const img = el.querySelector(".spot-img");
    const src = photoUrl(d, "4col");
    img.hidden = true;
    if (src) img.src = src; else img.removeAttribute("src");
    el.querySelector(".spot-num").textContent = d.n;
    el.querySelector(".s-first").textContent = (d.first || d.name.split(" ")[0] || "").toUpperCase();
    el.querySelector(".s-last-name").textContent = (d.last || d.name.split(" ").slice(1).join(" ")).toUpperCase();
    el.querySelector(".s-emblem").textContent = TEAM_SHORT[d.team] || (d.team || "").slice(0, 3).toUpperCase();
    el.querySelector(".s-teamname").textContent = d.team || "";
    const ct = countryOf(d.cc);
    el.querySelector(".s-flag").textContent = ct.flag;
    el.querySelector(".s-cname").textContent = ct.name;
    el.classList.add("open");
    el.setAttribute("aria-hidden", "false");
  }
  const down = c.sdown ?? c.down;
  const leader = (c.spos || c.pos) === 1 && down === 0;
  const q = spot.q;
  const set = (k, sel, s) => {
    if (q[k] === s) return;
    q[k] = s;
    el.querySelector(sel).textContent = s;
  };
  set("pos", ".spot-pos", `P${c.spos || c.pos}`);
  if (leader) {
    set("int", ".s-int", "LEADER");
    set("ms", ".s-ms", "");
    set("intv", ".s-intv", "—");
  } else {
    const [a, ms] = splitGap(fmtGap(c.gapS, down, false));
    set("int", ".s-int", a);
    set("ms", ".s-ms", ms);
    set("intv", ".s-intv", fmtGap(c.intS, 0, false));
  }
  const ll = lastLapOf(n, scene.t);
  set("last", ".s-last", ll ? fmtLapTime(ll[2]) + (ll[3] ? " · PIT" : "") : "—");
}

/** keep the track clear of the card: ease a right/bottom inset into the map */
function updateInset() {
  const stage = document.querySelector(".stage");
  let tr = 0, tb = 0;
  if (spot.n && state.view === "track") {
    const s = $("spot").getBoundingClientRect(), st = stage.getBoundingClientRect();
    if (s.width > st.width * 0.7) tb = Math.max(0, st.bottom - s.top);
    else tr = Math.max(0, st.right - s.left);
  }
  const k = 0.2, i = state.inset;
  i[0] += (tr - i[0]) * k;
  i[1] += (tb - i[1]) * k;
  if (Math.abs(i[0] - tr) < 0.5) i[0] = tr;
  if (Math.abs(i[1] - tb) < 0.5) i[1] = tb;
  if (state.trackView) state.trackView.inset = [i[0], i[1]];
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
  adaptQuality(ts);
  renderSpot(scene);
  updateInset();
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

// If the map can't keep up (weak GPU, software raster), render the canvas at a
// lower pixel ratio rather than drop frames; step back up when there's headroom.
const quality = { scale: 1, t0: 0, n: 0, good: 0 };
function adaptQuality(ts) {
  if (!quality.t0) { quality.t0 = ts; return; }
  quality.n++;
  const span = ts - quality.t0;
  if (span < 2000) return;
  const fps = (quality.n * 1000) / span;
  quality.t0 = ts;
  quality.n = 0;
  const native = Math.min(2, window.devicePixelRatio || 1);
  if (fps < 50 && native * quality.scale > 1.01) {
    quality.scale = Math.max(1 / native, quality.scale - 0.25);
    quality.good = 0;
  } else if (fps > 58 && quality.scale < 1) {
    if (++quality.good >= 4) { quality.scale = Math.min(1, quality.scale + 0.25); quality.good = 0; }
  } else quality.good = 0;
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
  try {
    const v = localStorage.getItem("f1dash-3d-v11");
    state.tilt3d = v == null ? true : v !== "0";
  } catch {}
  $("tog-3d").checked = state.tilt3d;
  $("tog-3d").addEventListener("change", (ev) => {
    state.tilt3d = ev.target.checked;
    state.trackView?.setTilted(state.tilt3d);
    try { localStorage.setItem("f1dash-3d-v11", state.tilt3d ? "1" : "0"); } catch {}
  });
  // tap a car dot on the map to select that driver
  $("map").addEventListener("click", (ev) => {
    if (state.view !== "track" || !state.trackView) return;
    const r = $("map").getBoundingClientRect();
    const n = state.trackView.carAt(ev.clientX - r.left, ev.clientY - r.top);
    if (n == null) return;
    const cur = state.engine.selected();
    state.engine.set_selected(cur === n ? 0 : n);
  });
  $("view-track").addEventListener("click", () => setView("track"));
  $("view-circle").addEventListener("click", () => setView("circle"));
  $("btn-tower").addEventListener("click", () => $("tower").classList.toggle("open"));
  $("standings").addEventListener("click", (ev) => {
    const li = ev.target.closest("li[data-n]");
    if (!li) return;
    const n = Number(li.dataset.n);
    const cur = state.engine.selected();
    state.engine.set_selected(cur === n ? 0 : n);
    if (cur !== n && window.matchMedia("(max-width: 860px)").matches) $("tower").classList.remove("open");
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
  window.addEventListener("resize", () => { if (tower.ready) measureStride(); });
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
  // scenery (terrain, buildings, roads) is optional: start it now, don't block on it
  const sceneryP = pack.scenery
    ? fetch(pack.scenery, { cache: "force-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    : Promise.resolve(null);
  $("session-title").textContent = `Parsing ${pack.label}…`;
  const metaP = fetch("./data/drivers_meta.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
  engine.load_pack(text);
  engine.set_speed(4);
  engine.set_battle_zoom(false);
  engine.set_gps_mode(false);
  const session = JSON.parse(engine.session_json());
  state.session = session;
  state.drivers = JSON.parse(engine.drivers_json());
  const meta = await metaP;
  for (const d of state.drivers) {
    const m = meta?.drivers?.[d.n];
    if (m) Object.assign(d, { first: m.first, last: m.last, cc: m.cc, photo: m.photo });
  }
  for (const [n, arr] of Object.entries(meta?.laps || {})) state.laps.set(Number(n), arr);
  state.driverByN = new Map(state.drivers.map((d) => [d.n, d]));
  state.track = JSON.parse(engine.track_json());
  sceneryP.then((sc) => {
    state.scenery = sc;
    state.trackView = null; // rebuilt with scenery on next frame
  });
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
    window.__f1dash = { engine, getState: () => state, tower };
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  $("session-title").textContent = err.message || String(err);
});
