// Tiny shared state between the Music layer and the WebGL track glow.
// `bass` is a glow multiplier offset in [0, 0.10]: 0 when music is off or
// paused, up to +10% on bass peaks. Written by music.js, read by glscene.js.
export const glowFx = { bass: 0 };
