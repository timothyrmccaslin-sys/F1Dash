// Tiny shared state between the Music layer and the WebGL track glow.
// `bass` is a glow multiplier offset in [0, 0.10]: 0 when music is off or
// paused, up to +10% on bass peaks. `pulse` is the same envelope in [0, 1],
// used for the width swell and core lift. `ripple` / `rippleAmp` drive a
// one-shot wave that leaves the start/finish line on a strong beat.
// Written by music.js, read by glscene.js.
export const glowFx = { bass: 0, pulse: 0, ripple: 0, rippleAmp: 0 };
