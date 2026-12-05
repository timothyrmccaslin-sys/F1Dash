// Turn numbers: a static annotation layer, redrawn only when the camera or
// track changes — never with the cars or effects. Corner coordinates are
// MultiViewer's trackPosition, already in the same metre frame as our outlines
// after dividing by 10 (same as trackFromOutline).

export function cornersFromMv(mv) {
  const list = [];
  for (const c of mv?.corners || []) {
    const tp = c.trackPosition || {};
    const n = Number(c.number);
    const x = Number(tp.x) / 10;
    const y = Number(tp.y) / 10;
    const a = Number(c.angle);
    if (!Number.isFinite(n) || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(a)) continue;
    const item = { n, x, y, a };
    const letter = String(c.letter || "").trim();
    if (letter) item.l = letter;
    list.push(item);
  }
  list.sort((a, b) => a.n - b.n || (a.l || "").localeCompare(b.l || ""));
  return list;
}

export function attachCorners(track, corners) {
  if (!track || !corners?.length) return track;
  if (track.corners === corners) return track;
  return { ...track, corners };
}

/** Deterministic 0..1 hash so each number has a stable tilt / wobble. */
export function hash01(n, salt = 1) {
  const s = Math.sin(n * 12.9898 + salt * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

export function turnText(c) {
  return `${c.n}${c.l || ""}`;
}

function minScreenDist(tv, xCss, yCss, outline) {
  const dpr = tv.T.dpr || 1;
  const z = tv.TRACK_RAISE || 0;
  let best = Infinity;
  for (const p of outline) {
    const s = tv.px(p[0], p[1], z);
    const d = Math.hypot(s[0] / dpr - xCss, s[1] / dpr - yCss);
    if (d < best) best = d;
  }
  return best;
}

function outlineScreenNormal(tv, c) {
  const outline = tv.track?.outline;
  if (!outline?.length) return null;
  const dpr = tv.T.dpr || 1;
  const z = tv.TRACK_RAISE || 0;
  const p0 = tv.px(c.x, c.y, z);
  let bestI = 0, bestD = Infinity;
  for (let i = 0; i < outline.length; i++) {
    const s = tv.px(outline[i][0], outline[i][1], z);
    const d = Math.hypot(s[0] - p0[0], s[1] - p0[1]);
    if (d < bestD) { bestD = d; bestI = i; }
  }
  const a = outline[(bestI - 1 + outline.length) % outline.length];
  const b = outline[(bestI + 1) % outline.length];
  const pa = tv.px(a[0], a[1], z), pb = tv.px(b[0], b[1], z);
  let tx = (pb[0] - pa[0]) / dpr, ty = (pb[1] - pa[1]) / dpr;
  const len = Math.hypot(tx, ty) || 1;
  return { x: -ty / len, y: tx / len };
}

/** Place a label a short, even screen gap off the ribbon.
 *  MultiViewer's angle picks the side; if tilt would sit the mark on the
 *  track, we flip or use the outline's screen normal instead. */
export function projectTurn(tv, c, { meters = 36, minCss = 28 } = {}) {
  const dpr = tv.T.dpr || 1;
  const z = tv.TRACK_RAISE || 0;
  const rad = (c.a * Math.PI) / 180;
  const p0 = tv.px(c.x, c.y, z);
  const p1 = tv.px(c.x + Math.cos(rad) * meters, c.y + Math.sin(rad) * meters, z);
  let dx = (p1[0] - p0[0]) / dpr, dy = (p1[1] - p0[1]) / dpr;
  let len = Math.hypot(dx, dy);
  if (len < 4) {
    const n = outlineScreenNormal(tv, c);
    if (n) { dx = n.x; dy = n.y; len = 1; }
  }
  if (len < 1e-6) { dx = 1; dy = 0; len = 1; }
  dx /= len; dy /= len;

  const jx = (hash01(c.n, 2) - 0.5) * 1.6;
  const jy = (hash01(c.n, 3) - 0.5) * 1.6;
  const x0 = p0[0] / dpr, y0 = p0[1] / dpr;
  const cand = (dirx, diry) => ({
    x: x0 + dirx * minCss + jx,
    y: y0 + diry * minCss + jy,
    trackX: x0,
    trackY: y0,
    rot: (hash01(c.n, 1) - 0.5) * 14,
    text: turnText(c),
  });

  const options = [cand(dx, dy), cand(-dx, -dy)];
  const n = outlineScreenNormal(tv, c);
  if (n) options.push(cand(n.x, n.y), cand(-n.x, -n.y));
  const outline = tv.track?.outline;
  if (outline?.length) {
    let best = options[0], bestD = -1;
    for (const o of options) {
      const d = minScreenDist(tv, o.x, o.y, outline);
      if (d > bestD) { bestD = d; best = o; }
    }
    return best;
  }
  return options[0];
}

export function ringPath(n) {
  const pts = [];
  const steps = 9;
  const span = Math.PI * 1.72;
  const start = -Math.PI * 0.7 + (hash01(n, 4) - 0.5) * 0.5;
  for (let i = 0; i <= steps; i++) {
    const t = start + (i / steps) * span;
    const j = 0.88 + hash01(n + i, 5) * 0.24;
    pts.push([Math.cos(t) * 13.5 * j, Math.sin(t) * 11.4 * j]);
  }
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) d += `L${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)}`;
  return d;
}

export function leadPath(n) {
  const w1 = (hash01(n, 7) - 0.5) * 3.4;
  const w2 = (hash01(n, 8) - 0.5) * 2.6;
  return `M11 0Q16.5 ${w1.toFixed(1)} 21 ${w2.toFixed(1)}`;
}

let lastKey = "";

function watchFont() {
  if (watchFont.done || typeof document === "undefined" || !document.fonts) return;
  watchFont.done = true;
  document.fonts.load("600 22px Caveat").then(() => { lastKey = ""; });
}

export function hideTurnLabels() {
  lastKey = "off";
  const el = typeof document !== "undefined" && document.getElementById("turn-labels");
  if (!el) return;
  el.hidden = true;
  el.setAttribute("aria-hidden", "true");
  el.replaceChildren();
}

/** Rebuild the DOM layer only when the view (not the cars) has changed. */
export function syncTurnLabels(tv, { on, view } = {}) {
  const el = typeof document !== "undefined" && document.getElementById("turn-labels");
  if (!el) return;
  const show = !!on && view !== "circle" && !!tv?.track?.corners?.length && !!tv.T;
  const T = tv?.T;
  const key = !show
    ? "off"
    : [
      T.w, T.h, T.scale.toFixed(4), T.ox.toFixed(2), T.oy.toFixed(2),
      Number(T.lift || 0).toFixed(2), tv.tilted ? 1 : 0, Number(tv.yaw || 0).toFixed(4),
      tv.track.len, tv.track.corners.length, tv.track.corners[0].x,
    ].join("|");
  if (key === lastKey) return;
  lastKey = key;
  if (!show) {
    el.hidden = true;
    el.setAttribute("aria-hidden", "true");
    el.replaceChildren();
    return;
  }
  watchFont();
  el.hidden = false;
  el.setAttribute("aria-hidden", "false");
  const frag = document.createDocumentFragment();
  for (const c of tv.track.corners) {
    const p = projectTurn(tv, c);
    const mark = document.createElement("div");
    mark.className = "turn-mark";
    mark.style.transform = `translate(${p.x.toFixed(1)}px,${p.y.toFixed(1)}px)`;
    mark.dataset.n = p.text;

    const ang = Math.atan2(p.trackY - p.y, p.trackX - p.x) * (180 / Math.PI);
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "turn-anno");
    svg.setAttribute("viewBox", "-22 -22 44 44");
    svg.setAttribute("aria-hidden", "true");
    const ring = document.createElementNS("http://www.w3.org/2000/svg", "path");
    ring.setAttribute("class", "turn-ring");
    ring.setAttribute("d", ringPath(c.n));
    const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
    g.setAttribute("transform", `rotate(${ang.toFixed(1)})`);
    const lead = document.createElementNS("http://www.w3.org/2000/svg", "path");
    lead.setAttribute("class", "turn-lead");
    lead.setAttribute("d", leadPath(c.n));
    g.append(lead);
    svg.append(ring, g);

    const num = document.createElement("span");
    num.className = "turn-num";
    num.style.setProperty("--tilt", `${p.rot.toFixed(1)}deg`);
    num.textContent = p.text;
    mark.append(svg, num);
    frag.append(mark);
  }
  el.replaceChildren(frag);
}
