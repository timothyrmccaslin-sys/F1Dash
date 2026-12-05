// Small persisted UI prefs that aren't Layers (those live in f1dash-layers-v1).
const KEY = "f1dash-wireframe-cars";
const listeners = new Set();
let wireframe = false;

export function loadWireframe() {
  try { wireframe = localStorage.getItem(KEY) === "1"; } catch { wireframe = false; }
  return wireframe;
}

export function wireframeOn() {
  return wireframe;
}

export function setWireframe(on) {
  const next = !!on;
  if (next === wireframe) return wireframe;
  wireframe = next;
  try { localStorage.setItem(KEY, wireframe ? "1" : "0"); } catch {}
  for (const fn of listeners) try { fn(wireframe); } catch {}
  return wireframe;
}

export function onWireframeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
