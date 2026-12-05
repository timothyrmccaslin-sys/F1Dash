// Tiny shared state between the Music layer and the WebGL track glow.
// `bass` is a glow multiplier offset in [0, 0.10]: 0 when music is off or
// paused, up to +10% on bass peaks. `pulse` is the same envelope in [0, 1],
// used for the width swell and core lift. `ripple` / `rippleAmp` drive a
// one-shot wave that leaves the start/finish line on a strong beat.
// `jump` is a signed spring displacement in peak-units (1 = this beat's
// crest, a small negative is the landing overshoot). `squash` (0–1) is a
// brief glow-width spread at the landing. Written by music.js, read by
// glscene.js and trackview.js.
export const glowFx = { bass: 0, pulse: 0, ripple: 0, rippleAmp: 0, jump: 0, squash: 0 };

/** World-Z lift in metres for the current camera, scaled so a full jump is
 *  about 1.4% of the framebuffer height (clearly visible at full-track zoom
 *  but not jarring). 4–8 m would only move a couple of CSS pixels at that
 *  zoom (14 m of rail was ~5 CSS px), so we scale to the camera instead. */
export function jumpMeters(T) {
  const j = glowFx.jump || 0;
  if (!j || !T) return 0;
  const lift = Math.max(1e-6, T.lift || 1);
  const peak = Math.min(40, Math.max(12, (0.014 * (T.h || 800)) / lift));
  return j * peak;
}
