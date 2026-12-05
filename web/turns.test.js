import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cornersFromMv, attachCorners, hash01, turnText, projectTurn, ringPath, leadPath } from "./turns.js";

const reg = JSON.parse(readFileSync(new URL("./data/circuits.json", import.meta.url), "utf8"));

function nearest(outline, x, y) {
  let d = Infinity;
  for (const p of outline) d = Math.min(d, Math.hypot(p[0] - x, p[1] - y));
  return d;
}

test("shipped circuits include MultiViewer corners on the packed outline", () => {
  const expect = { 2: 18, 70: 16 };
  for (const [key, count] of Object.entries(expect)) {
    const c = reg.circuits[key];
    assert.ok(c, key);
    assert.equal(c.corners.length, count, key);
    const nums = c.corners.map((x) => x.n);
    assert.deepEqual(nums, [...Array(count)].map((_, i) => i + 1), key);
    for (const corner of c.corners) {
      assert.ok(nearest(c.track.outline, corner.x, corner.y) < 15, `${key} T${corner.n}`);
      assert.equal(corner.l, undefined);
      assert.ok(Number.isFinite(corner.a));
    }
  }
});

test("cornersFromMv scales MultiViewer centimetres into packed metres", () => {
  const mv = {
    corners: [
      { number: 2, letter: "A", angle: 90, trackPosition: { x: 100, y: 200 } },
      { number: 1, angle: 0, trackPosition: { x: 10, y: 20 } },
    ],
  };
  const c = cornersFromMv(mv);
  assert.deepEqual(c, [
    { n: 1, x: 1, y: 2, a: 0 },
    { n: 2, x: 10, y: 20, a: 90, l: "A" },
  ]);
  assert.equal(turnText(c[1]), "2A");
});

test("attachCorners is a no-op without data and does not mutate the source", () => {
  const track = { len: 1 };
  assert.equal(attachCorners(track, null), track);
  const next = attachCorners(track, [{ n: 1, x: 0, y: 0, a: 0 }]);
  assert.notEqual(next, track);
  assert.equal(track.corners, undefined);
  assert.equal(next.corners.length, 1);
});

test("label jitter is deterministic and the offset follows the corner angle", () => {
  assert.equal(hash01(7, 1), hash01(7, 1));
  assert.notEqual(hash01(7, 1), hash01(8, 1));
  const tv = {
    TRACK_RAISE: 0,
    T: { dpr: 2 },
    px(x, y) { return [x * 2, y * 2]; },
  };
  const p = projectTurn(tv, { n: 1, x: 0, y: 0, a: 0 }, { meters: 36, minCss: 20 });
  assert.ok(p.x > 15, p.x);
  assert.ok(Math.abs(p.y) < 3, p.y);
  const q = projectTurn(tv, { n: 1, x: 0, y: 0, a: 90 }, { meters: 36, minCss: 20 });
  assert.ok(q.y > 15, q.y);
  assert.equal(p.rot, projectTurn(tv, { n: 1, x: 0, y: 0, a: 0 }, { meters: 36, minCss: 20 }).rot);
  assert.match(ringPath(3), /^M-?\d/);
  assert.match(leadPath(3), /^M11 0Q/);
});

test("a label that would sit on the ribbon is flipped off it", () => {
  const tv = {
    TRACK_RAISE: 0,
    T: { dpr: 2 },
    px(x, y) { return [x * 2, y * 2]; },
    track: { outline: Array.from({ length: 21 }, (_, i) => [i - 10, 0]) },
  };
  // angle 0 runs along the track; the outline normal should win
  const p = projectTurn(tv, { n: 1, x: 0, y: 0, a: 0 }, { meters: 36, minCss: 20 });
  assert.ok(Math.abs(p.y) > 15, p);
  assert.ok(Math.abs(p.x) < 5, p);
});
