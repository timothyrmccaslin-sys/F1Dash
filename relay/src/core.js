// Shared F1 live-timing helpers for the F1Dash relay (Worker + local harness).
// Protocol notes (ASP.NET Core SignalR, JSON hub protocol) follow FastF1's live
// client and julesr0y/f1-livetiming-api (Apache-2.0): OPTIONS/POST negotiate for
// the AWSALBCORS sticky cookie, WebSocket ?id=<connectionToken>, handshake
// {"protocol":"json","version":1}\x1e, then invoke "Subscribe" with topic names.

export const F1_HTTP = "https://livetiming.formula1.com/signalrcore";
export const F1_STATIC = "https://livetiming.formula1.com/static";
export const RS = "\x1e";
export const TOPICS = [
  "Heartbeat", "CarData.z", "Position.z", "ExtrapolatedClock", "TimingStats",
  "TimingAppData", "WeatherData", "TrackStatus", "SessionStatus", "DriverList",
  "RaceControlMessages", "SessionInfo", "SessionData", "LapCount", "TimingData",
  "TeamRadio", "PitLaneTimeCollection", "ChampionshipPrediction",
];
// Topics the app never draws: kept out of the fan-out to save bandwidth.
export const DROP = new Set(["CarData.z", "CarData", "ChampionshipPrediction", "TimingStats"]);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Merge a SignalR delta into state. Unlike a plain deep merge, an object with
 * numeric keys merged onto an array updates array slots in place (F1 sends
 * {"Sectors":{"1":{...}}} and {"Messages":{"12":{...}}} as deltas of arrays).
 */
export function merge(target, src) {
  if (!isObj(src)) return src;
  if (Array.isArray(target)) {
    for (const [k, v] of Object.entries(src)) {
      const i = Number(k);
      if (!Number.isInteger(i) || i < 0) continue;
      target[i] = isObj(v) && (isObj(target[i]) || Array.isArray(target[i])) ? merge(target[i], v) : clone(v);
    }
    return target;
  }
  if (!isObj(target)) target = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === "_kf") continue;
    if (k === "_deleted" && Array.isArray(v)) { for (const d of v) delete target[d]; continue; }
    if (isObj(v) && (isObj(target[k]) || Array.isArray(target[k]))) target[k] = merge(target[k], v);
    else target[k] = clone(v);
  }
  return target;
}
function clone(v) { return v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : v; }

/** base64 raw-deflate -> parsed JSON (".z" topics). Works in Workers and Node 18+. */
export async function inflateZ(b64) {
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const ds = new DecompressionStream("deflate-raw");
  const text = await new Response(new Blob([bin]).stream().pipeThrough(ds)).text();
  return JSON.parse(text);
}

export function splitFrames(data) {
  const s = typeof data === "string" ? data : new TextDecoder().decode(data);
  const out = [];
  for (const part of s.split(RS)) {
    if (!part) continue;
    try { out.push(JSON.parse(part)); } catch { /* partial */ }
  }
  return out;
}

/** Normalise a topic name/payload: ".z" topics are inflated and renamed. */
export async function decodeTopic(topic, payload) {
  if (topic.endsWith(".z") && typeof payload === "string") {
    return [topic.slice(0, -2), await inflateZ(payload)];
  }
  return [topic, payload];
}

/** Position entries -> latest per car, scaled to metres (F1 units are decimetres). */
export function latestPositions(pos) {
  const arr = pos?.Position;
  if (!Array.isArray(arr) || !arr.length) return null;
  const last = arr[arr.length - 1];
  const cars = {};
  for (const [n, e] of Object.entries(last.Entries || {})) {
    if (e && Number.isFinite(e.X)) cars[n] = [Math.round(e.X) / 10, Math.round(e.Y) / 10, Math.round(e.Z) / 10, e.Status || ""];
  }
  return { Timestamp: last.Timestamp, Cars: cars };
}

/** Next session from a Jolpica (Ergast-compatible) season schedule. */
export function nextSession(races, nowMs) {
  const keys = [
    ["FirstPractice", "Practice 1"], ["SecondPractice", "Practice 2"], ["ThirdPractice", "Practice 3"],
    ["SprintQualifying", "Sprint Qualifying"], ["SprintShootout", "Sprint Shootout"], ["Sprint", "Sprint"],
    ["Qualifying", "Qualifying"],
  ];
  const list = [];
  for (const r of races || []) {
    for (const [k, label] of keys) {
      const s = r[k];
      if (s?.date) list.push({ event: r.raceName, session: label, start: `${s.date}T${s.time || "00:00:00Z"}`, round: Number(r.round), circuit: r.Circuit?.circuitName });
    }
    list.push({ event: r.raceName, session: "Race", start: `${r.date}T${r.time || "00:00:00Z"}`, round: Number(r.round), circuit: r.Circuit?.circuitName });
  }
  list.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  // a session counts as "next" until ~2.5 h after its start
  return list.find((s) => Date.parse(s.start) + 2.5 * 3600e3 > nowMs) || null;
}
