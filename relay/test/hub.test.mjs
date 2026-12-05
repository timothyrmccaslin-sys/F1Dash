import test from "node:test";
import assert from "node:assert/strict";
import worker, { LiveHub } from "../src/index.js";

const hubs = [];
const stopAll = () => { for (const h of hubs.splice(0)) h.of1.stop(); }; // clears the flush interval
// Fake Durable Object context with no browser clients at all.
function makeHub(env = {}) {
  let alarm = null;
  const ctx = { getWebSockets: () => [], getTags: () => [], acceptWebSocket() {},
    storage: { getAlarm: async () => alarm, setAlarm: async (t) => { alarm = t; } } };
  const hub = new LiveHub(ctx, { OPENF1_USERNAME: "u", OPENF1_PASSWORD: "p", ...env });
  hubs.push(hub);
  return { hub, alarm: () => alarm };
}
class FakeWS {
  constructor() { this.sent = []; this.handlers = {}; }
  accept() {} send(m) { this.sent.push(m); } close() {}
  addEventListener(t, f) { (this.handlers[t] ||= []).push(f); }
}
const iso = (ms) => new Date(ms).toISOString().slice(0, 19);
// Mock the outside world. f1 = what livetiming.formula1.com does; sessionStartOffsetMs places the session in time.
function mockNetwork({ startOffsetMs, f1Up, f1Fails = 0 }) {
  const calls = { f1: 0, f1Upgrades: 0, token: 0, mqtt: 0 };
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/static/StreamingStatus.json")) return Response.json({ Status: "Available" });
    if (u.includes("/static/SessionInfo.json")) {
      const start = Date.now() + startOffsetMs;
      return Response.json({ Key: 11432, Type: "Qualifying", Name: "Qualifying", StartDate: iso(start), EndDate: iso(start + 3600e3), GmtOffset: "00:00:00", SessionStatus: "Inactive", Meeting: { Name: "Test GP", Key: 1, Circuit: { Key: 70, ShortName: "Yas" } } });
    }
    if (u.includes("api.jolpi.ca") || u.includes("sportstimes")) return Response.json({ MRData: { RaceTable: { Races: [] } }, races: [] });
    if (u.includes("livetiming.formula1.com/signalrcore")) {
      calls.f1++;
      if (!f1Up) return new Response("nope", { status: 503 });
      if (init.method === "OPTIONS") return new Response(null);
      if (init.method === "POST") return Response.json({ connectionToken: "tok" });
      if (calls.f1Upgrades++ < f1Fails) return new Response("gone", { status: 404 }); // upgrade hit the wrong F1 node
      return Object.assign(new Response(null), { webSocket: new FakeWS() });
    }
    if (u.endsWith("/token")) { calls.token++; return Response.json({ access_token: "t", expires_in: 3600 }); }
    if (u.includes("mqtt.openf1.org")) { calls.mqtt++; return Object.assign(new Response(null), { webSocket: new FakeWS() }); }
    throw new Error("unexpected fetch " + u);
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

test("wake opens OpenF1 + F1 inside the session window with no browser connected", async () => {
  const net = mockNetwork({ startOffsetMs: -15 * 60_000, f1Up: true });
  try {
    const { hub, alarm } = makeHub();
    const r = await hub.wake();
    assert.equal(r.connect, true);
    assert.equal(hub.upState, "open");
    assert.equal(hub.of1.state, "connecting");  // MQTT socket created, waiting for CONNACK
    assert.equal(net.calls.mqtt, 1);
    assert.ok(alarm() - Date.now() <= 15_500, "keep-alive alarm armed");
    await hub.wake();                            // idempotent: no duplicate connections
    assert.equal(net.calls.mqtt, 1);
    assert.equal(net.calls.f1 > 0, true);
  } finally { net.restore(); stopAll(); }
});

test("a failing F1 SignalR upstream does not keep the OpenF1 feed closed (and the error is reported)", async () => {
  const net = mockNetwork({ startOffsetMs: -15 * 60_000, f1Up: false });
  try {
    const { hub } = makeHub();
    await hub.wake();
    assert.equal(hub.upState, "closed");
    assert.match(hub.upError, /negotiate 503/);
    assert.equal(hub.of1.want, true);
    assert.equal(net.calls.mqtt, 1);
    // the alarm retries the upstream without any client
    const f1Before = net.calls.f1;
    await hub.alarm();
    assert.ok(net.calls.f1 > f1Before, "alarm retried F1");
  } finally { net.restore(); stopAll(); }
});

test("the 15 minute warm-up opens the feeds before the session starts", async () => {
  const net = mockNetwork({ startOffsetMs: 10 * 60_000, f1Up: true });
  try {
    const { hub } = makeHub();
    const r = await hub.wake();
    assert.equal(r.connect, true);
    assert.equal(hub.upState, "open");
    assert.equal(net.calls.mqtt, 1);
  } finally { net.restore(); stopAll(); }
});

test("nothing opens outside the window, and the alarm chain stays armed for the next session", async () => {
  const net = mockNetwork({ startOffsetMs: 6 * 3600e3, f1Up: true });
  try {
    const { hub, alarm } = makeHub();
    const r = await hub.wake();
    assert.equal(r.connect, false);
    assert.equal(net.calls.mqtt, 0);
    assert.equal(hub.upState, "idle");
    assert.ok(alarm() > Date.now());
    await hub.alarm();
    assert.ok(alarm() > Date.now(), "alarm re-armed with no clients");
  } finally { net.restore(); stopAll(); }
});

test("a hung upstream connect attempt is retried", async () => {
  const net = mockNetwork({ startOffsetMs: -15 * 60_000, f1Up: true });
  try {
    const { hub } = makeHub();
    hub.upState = "connecting"; hub.upTryAt = Date.now() - 60_000;
    await hub.wake();
    assert.equal(hub.upState, "open");
  } finally { net.restore(); stopAll(); }
});

test("the worker exposes a cron handler that wakes the hub", async () => {
  const seen = [];
  const env = { HUB: { idFromName: (n) => n, get: () => ({ fetch: async (u) => { seen.push(u); return new Response("{}"); } }) } };
  const waits = [];
  await worker.scheduled({}, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.deepEqual(seen, ["https://hub/wake"]);
});

test("an F1 websocket-upgrade 404 (wrong load-balancer node) is retried back to back", async () => {
  const net = mockNetwork({ startOffsetMs: -15 * 60_000, f1Up: true, f1Fails: 2 });
  try {
    const { hub } = makeHub();
    await hub.wake();
    assert.equal(hub.upState, "open");
    assert.equal(net.calls.f1Upgrades, 3);
    assert.equal(hub.upError, null);
  } finally { net.restore(); stopAll(); }
});
