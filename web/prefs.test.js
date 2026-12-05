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

test("selected label is 50% larger and bolder; overlaps nudge then fade", () => {
  const dpr = 2;
  const sel = labelStyle(true, dpr);
  const reg = labelStyle(false, dpr);
  assert.equal(sel.size, Math.round(reg.size * LABEL_SEL_SCALE));
  assert.equal(sel.weight, 800);
  assert.equal(reg.weight, 700);
  const measure = (text, size) => text.length * size;
  const placed = layoutCarLabels([
    { text: "VER", x: 100, y: 100, sel: false },
    { text: "PER", x: 102, y: 100, sel: false },
    { text: "NOR", x: 100, y: 100, sel: true },
  ], { dpr, measure });
  const nor = placed.find((p) => p.text === "NOR");
  const others = placed.filter((p) => p.text !== "NOR");
  assert.equal(nor.y, 100); // selected stays put
  assert.ok(others.every((p) => p.y < 100), others);
  // two regulars that started on the same spot should not both stay fully opaque if they still collide
  assert.ok(others.some((p) => p.y < nor.y - 5) || others.some((p) => p.fade < 1));
});
