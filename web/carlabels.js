// Layout for the TLA labels drawn above car markers. Regular labels match
// the old selected-driver style (Barlow Condensed, 10 CSS px, weight 700).
// The selected label is 50% larger, weight 800, and kept on top; others
// nudge up when they would overlap, then fade if they still collide.

export const LABEL_FONT = `"Barlow Condensed", "Arial Narrow", sans-serif`;
export const LABEL_SIZE = 10;       // CSS px, unselected
export const LABEL_SEL_SCALE = 1.5;

const widthOf = (text, size, measure) =>
  measure ? measure(text, size) : text.length * size * 0.58;

export function labelStyle(sel, dpr) {
  const size = Math.round(LABEL_SIZE * dpr * (sel ? LABEL_SEL_SCALE : 1));
  return { size, weight: sel ? 800 : 700, font: `${sel ? 800 : 700} ${size}px ${LABEL_FONT}` };
}

/**
 * @param {Array<{ text: string, x: number, y: number, vis?: number, sel?: boolean }>} items
 *        x/y are the preferred baseline (bottom-center) in device pixels.
 * @param {{ dpr?: number, measure?: (text: string, size: number) => number, maxNudge?: number }} opts
 * @returns {Array<{ text, x, y, vis, sel, size, weight, font, fade }>}
 */
export function layoutCarLabels(items, { dpr = 1, measure, maxNudge } = {}) {
  const cap = maxNudge ?? 36 * dpr;
  const padX = 2 * dpr, padY = 1.5 * dpr;
  const out = items.map((it) => {
    const { size, weight, font } = labelStyle(!!it.sel, dpr);
    const w = widthOf(it.text, size, measure);
    const h = size * (it.sel ? 1.25 : 1.1);
    return {
      text: it.text, vis: it.vis ?? 1, sel: !!it.sel,
      size, weight, font, w, h,
      x: it.x, y: it.y, ox: it.x, oy: it.y, fade: 1,
    };
  });
  // Selected stays put; resolve left-to-right so packs spread upward evenly.
  out.sort((a, b) => (b.sel - a.sel) || (a.x - b.x) || (a.y - b.y));

  const box = (p) => ({ l: p.x - p.w / 2 - padX, r: p.x + p.w / 2 + padX, t: p.y - p.h - padY, b: p.y + padY });
  const hits = (a, b) => {
    const A = box(a), B = box(b);
    return A.l < B.r && A.r > B.l && A.t < B.b && A.b > B.t;
  };

  for (let pass = 0; pass < 8; pass++) {
    let moved = false;
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i], b = out[j];
        if (!hits(a, b)) continue;
        const movable = a.sel ? b : a;
        const other = movable === a ? b : a;
        if (movable.sel) continue;
        const gap = box(other).b - box(movable).t;
        const next = movable.y - Math.max(3 * dpr, gap + 2 * dpr);
        const limited = Math.max(movable.oy - cap, next);
        if (limited < movable.y - 0.5) { movable.y = limited; moved = true; }
      }
    }
    if (!moved) break;
  }

  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      if (!hits(out[i], out[j])) continue;
      if (!out[i].sel) out[i].fade = Math.min(out[i].fade, 0.38);
      if (!out[j].sel) out[j].fade = Math.min(out[j].fade, 0.38);
    }
  }
  return out;
}

export function drawCarLabels(ctx, placed, dpr) {
  if (!placed.length) return;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const p of placed) {
    const a = (p.vis ?? 1) * p.fade;
    if (a < 0.04) continue;
    ctx.font = p.font;
    ctx.lineWidth = Math.max(2, 2.2 * dpr * (p.sel ? 1.15 : 1));
    ctx.strokeStyle = `rgba(11,12,16,${(0.78 * a).toFixed(3)})`;
    ctx.strokeText(p.text, p.x, p.y);
    ctx.fillStyle = `rgba(255,255,255,${(0.95 * a).toFixed(3)})`;
    ctx.fillText(p.text, p.x, p.y);
  }
}
