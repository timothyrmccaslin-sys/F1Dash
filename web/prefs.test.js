import { test } from "node:test";
import assert from "node:assert/strict";
import { loadWireframe, wireframeOn, setWireframe, onWireframeChange } from "./prefs.js";
import { layoutCarLabels, labelStyle, LABEL_SEL_SCALE } from "./carlabels.js";

test("wireframe cars default off and persist in localStorage", () => {
  const mem = {};
  globalThis.localStorage = {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => { mem[k] = String(v); },
  };
  assert.equal(loadWireframe(), false);
  assert.equal(wireframeOn(), false);
  const seen = [];
  const off = onWireframeChange((v) => seen.push(v));
  assert.equal(setWireframe(true), true);
  assert.equal(mem["f1dash-wireframe-cars"], "1");
  assert.deepEqual(seen, [true]);
  assert.equal(setWireframe(true), true); // no-op, no extra event
  assert.deepEqual(seen, [true]);
  setWireframe(false);
  assert.equal(mem["f1dash-wireframe-cars"], "0");
  assert.deepEqual(seen, [true, false]);
  off();
  setWireframe(true);
  assert.deepEqual(seen, [true, false]);
  setWireframe(false);
});

test("selected label is 50% larger and bolder; placement stays fixed and fully opaque", () => {
  const dpr = 2;
  const sel = labelStyle(true, dpr);
  const reg = labelStyle(false, dpr);
  assert.equal(sel.size, Math.round(reg.size * LABEL_SEL_SCALE));
  assert.equal(sel.weight, 800);
  assert.equal(reg.weight, 700);
  const placed = layoutCarLabels([
    { text: "VER", x: 100, y: 100, sel: false },
    { text: "PER", x: 102, y: 100, sel: false },
    { text: "NOR", x: 100, y: 100, sel: true },
  ], { dpr });
  assert.deepEqual(placed.map((p) => p.text), ["VER", "PER", "NOR"]); // selected last
  for (const p of placed) {
    assert.equal(p.fade, 1);
    assert.equal(p.y, 100);
  }
  assert.equal(placed[0].x, 100);
  assert.equal(placed[1].x, 102);
});
