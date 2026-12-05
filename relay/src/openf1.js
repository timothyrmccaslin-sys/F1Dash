// OpenF1 real-time feed (paid tier): car locations and car data over MQTT-over-WebSocket,
// one upstream connection per hub. Login comes from Worker secrets OPENF1_USERNAME /
// OPENF1_PASSWORD; the access token lives only in memory and is never logged or sent on.
export const OF1_API = "https://api.openf1.org";
export const OF1_WS = "https://mqtt.openf1.org:8084/mqtt";
const TOKEN_REFRESH_MS = 50 * 60_000;   // tokens last 1 h; refresh + reconnect at 50 min
const FLUSH_MS = 500;                    // fan-out batching to browsers
const CARDATA_EVERY_MS = 500;            // per-car car_data throttle
const KEEPALIVE_S = 60;
const STALE_MS = 45_000;                 // no message this long while "open" -> reconnect

// ---- token ------------------------------------------------------------------------------
export async function fetchToken(env) {
  if (!env.OPENF1_USERNAME || !env.OPENF1_PASSWORD) throw Object.assign(new Error("OpenF1 login not configured"), { code: "no-secrets" });
  const body = new URLSearchParams({ username: env.OPENF1_USERNAME, password: env.OPENF1_PASSWORD });
  const r = await fetch(`${OF1_API}/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  if (!r.ok) throw Object.assign(new Error(`token ${r.status}`), { code: r.status === 401 ? "bad-login" : "token-error" });
  const j = await r.json();
  if (!j.access_token) throw Object.assign(new Error("token missing in response"), { code: "token-error" });
  const life = (Number(j.expires_in) || 3600) * 1000;
  return { token: j.access_token, at: Date.now(), expiresAt: Date.now() + life, lifeS: life / 1000 };
}

// ---- minimal MQTT 3.1.1 (QoS 0 subscribe, PUBLISH parse) --------------------------------
const te = new TextEncoder(), td = new TextDecoder();
function str(s) { const b = te.encode(s); return [b.length >> 8, b.length & 255, ...b]; }
function varLen(n) { const o = []; do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; o.push(d); } while (n > 0); return o; }
function packet(type, body) { return new Uint8Array([type, ...varLen(body.length), ...body]); }
export function mqttConnect(clientId, user, pass) {
  const vh = [...str("MQTT"), 4, 0xc2, KEEPALIVE_S >> 8, KEEPALIVE_S & 255];
  return packet(0x10, [...vh, ...str(clientId), ...str(user), ...str(pass)]);
}
export function mqttSubscribe(id, topics) {
  const b = [id >> 8, id & 255];
  for (const t of topics) b.push(...str(t), 0);
  return packet(0x82, b);
}
export const PINGREQ = new Uint8Array([0xc0, 0]);
export const DISCONNECT = new Uint8Array([0xe0, 0]);
/** Reassembles MQTT packets from WebSocket frames (a frame may hold several or part of one). */
export class MqttReader {
  constructor() { this.buf = new Uint8Array(0); }
  push(chunk) {
    const c = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    const b = new Uint8Array(this.buf.length + c.length); b.set(this.buf); b.set(c, this.buf.length);
    const out = [];
    let i = 0;
    for (;;) {
      if (b.length - i < 2) break;
      let mul = 1, len = 0, j = i + 1, d;
      do { if (j >= b.length) { j = -1; break; } d = b[j++]; len += (d & 127) * mul; mul *= 128; } while (d & 128);
      if (j < 0 || j + len > b.length) break;
      out.push({ type: b[i] >> 4, flags: b[i] & 15, body: b.subarray(j, j + len) });
      i = j + len;
    }
    this.buf = b.slice(i);
    return out;
  }
}
export function parsePublish(p) {
  const b = p.body, tl = (b[0] << 8) | b[1];
  const topic = td.decode(b.subarray(2, 2 + tl));
  const qos = (p.flags >> 1) & 3;
  const off = 2 + tl + (qos ? 2 : 0);
  return { topic, payload: td.decode(b.subarray(off)) };
}

// ---- feed -----------------------------------------------------------------------------
const r1 = (v) => Math.round(v * 10) / 100; // OpenF1 units are decimetres -> metres, 0.1 m
export class OpenF1Feed {
  /** @param {(msg: object) => void} onBatch fan-out callback */
  constructor(env, onBatch) {
    this.env = env;
    this.onBatch = onBatch;
    this.state = "off";        // off | auth | connecting | open | closed | error
    this.err = null; this.code = null;
    this.tok = null;
    this.ws = null;
    this.reader = null;
    this.want = false;
    this.session = 0;          // highest OpenF1 session_key seen on the stream
    this.pend = {};            // driver -> [[t, x, y, z], ...] since last flush
    this.car = {};             // driver -> [speed, gear, rpm, throttle, brake, drs, t]
    this.carSent = {};
    this.counts = { location: 0, car_data: 0, batches: 0, reconnects: 0 };
    this.lastMsg = 0; this.openedAt = 0; this.lastSample = 0;
    this.timer = null;
  }
  configured() { return !!(this.env.OPENF1_USERNAME && this.env.OPENF1_PASSWORD); }
  stats() {
    return { configured: this.configured(), state: this.state, error: this.err, code: this.code,
      tokenExpiresAt: this.tok ? new Date(this.tok.expiresAt).toISOString() : null, tokenLifeS: this.tok?.lifeS ?? null,
      openedAt: this.openedAt ? new Date(this.openedAt).toISOString() : null, lastMessage: this.lastMsg ? new Date(this.lastMsg).toISOString() : null,
      lastSample: this.lastSample ? new Date(this.lastSample).toISOString() : null, session: this.session || null, counts: this.counts };
  }
  async token() {
    if (!this.tok || Date.now() - this.tok.at > TOKEN_REFRESH_MS) this.tok = await fetchToken(this.env);
    return this.tok.token;
  }
  async start() {
    this.want = true;
    if (!this.configured()) { this.state = "off"; this.code = "no-secrets"; return; }
    if (this.state === "connecting" || this.state === "auth" || this.state === "open") return;
    await this.connect();
  }
  stop() {
    this.want = false;
    this.drop("stopped");
    this.state = "off";
  }
  drop(why) {
    const ws = this.ws; this.ws = null;
    if (ws) { try { ws.send(DISCONNECT); } catch {} try { ws.close(1000, why); } catch {} }
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }
  async connect() {
    this.state = "auth"; this.stateAt = Date.now();
    let token;
    try { token = await this.token(); } catch (e) { this.state = "error"; this.err = String(e.message || e); this.code = e.code || "token-error"; return; }
    this.state = "connecting"; this.stateAt = Date.now();
    try {
      const resp = await fetch(OF1_WS, { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "mqtt" } });
      const ws = resp.webSocket;
      if (!ws) throw new Error(`mqtt websocket upgrade ${resp.status}`);
      ws.accept();
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      this.reader = new MqttReader();
      ws.send(mqttConnect(`f1dash-${crypto.randomUUID().slice(0, 8)}`, this.env.OPENF1_USERNAME, token));
      ws.addEventListener("message", (ev) => this.onData(ws, ev.data));
      const gone = (ev) => {
        if (this.ws !== ws) return;
        this.ws = null;
        if (this.timer) { clearInterval(this.timer); this.timer = null; }
        this.state = "closed";
        this.err ||= `closed ${ev?.code ?? ""} ${ev?.reason ?? ""}`.trim();
      };
      ws.addEventListener("close", gone);
      ws.addEventListener("error", gone);
      this.lastMsg = Date.now();
      this.timer = setInterval(() => this.flush(), FLUSH_MS);
    } catch (e) {
      this.state = "error"; this.err = String(e.message || e); this.code = "mqtt-connect";
    }
  }
  onData(ws, data) {
    if (ws !== this.ws) return;
    this.lastMsg = Date.now();
    const chunk = typeof data === "string" ? new TextEncoder().encode(data) : data;
    for (const p of this.reader.push(chunk)) {
      if (p.type === 2) { // CONNACK
        const rc = p.body[1];
        if (rc !== 0) {
          this.state = "error"; this.code = rc === 4 || rc === 5 ? "bad-login" : "connack";
          this.err = `MQTT CONNACK ${rc}`;
          if (rc === 4 || rc === 5) this.tok = null; // force a fresh token next time
          this.drop("connack"); return;
        }
        this.state = "open"; this.openedAt = Date.now(); this.err = null; this.code = null;
        ws.send(mqttSubscribe(1, ["v1/location", "v1/car_data"]));
      } else if (p.type === 3) {
        let m; const { topic, payload } = parsePublish(p);
        try { m = JSON.parse(payload); } catch { continue; }
        this.onRecord(topic, m);
      }
    }
  }
  onRecord(topic, m) {
    const sk = Number(m.session_key) || 0;
    if (sk && sk < this.session) return;           // stale session on a retained/replayed message
    if (sk > this.session) { this.session = sk; this.pend = {}; this.car = {}; }
    const n = String(m.driver_number ?? "");
    if (!n) return;
    const t = Date.parse(m.date);
    if (!Number.isFinite(t)) return;
    if (topic === "v1/location") {
      if (!Number.isFinite(m.x) || !Number.isFinite(m.y)) return;
      if (m.x === 0 && m.y === 0) return;           // car off the feed (garage)
      this.counts.location++;
      this.lastSample = Math.max(this.lastSample, t);
      (this.pend[n] ||= []).push([t, r1(m.x), r1(m.y), r1(m.z || 0)]);
    } else if (topic === "v1/car_data") {
      this.counts.car_data++;
      this.car[n] = [m.speed ?? 0, m.n_gear ?? 0, m.rpm ?? 0, m.throttle ?? 0, m.brake ?? 0, m.drs ?? 0, t];
    }
  }
  flush() {
    const now = Date.now();
    const pos = this.pend; this.pend = {};
    const car = {};
    for (const [n, v] of Object.entries(this.car)) {
      if (this.carSent[n] === v[6] || now - (this.carSentAt?.[n] || 0) < CARDATA_EVERY_MS) continue;
      car[n] = v; this.carSent[n] = v[6]; (this.carSentAt ||= {})[n] = now;
    }
    if (!Object.keys(pos).length && !Object.keys(car).length) return;
    for (const a of Object.values(pos)) a.sort((p, q) => p[0] - q[0]);
    this.counts.batches++;
    this.onBatch({ type: "pos", src: "openf1", session: this.session, now, cars: pos, car });
  }
  /** called from the hub alarm (~15 s): keep-alive, token refresh, stale/closed reconnect */
  async tick() {
    if (!this.want || !this.configured()) return;
    if ((this.state === "auth" || this.state === "connecting") && Date.now() - (this.stateAt || 0) < 20_000) return; // handshake in flight
    const tokOld = this.tok && Date.now() - this.tok.at > TOKEN_REFRESH_MS;
    if (this.state === "open" && this.ws && !tokOld && Date.now() - this.lastMsg < STALE_MS) {
      try { this.ws.send(PINGREQ); } catch {}
      return;
    }
    if (this.code === "bad-login" && Date.now() - (this.badAt ||= Date.now()) < 10 * 60_000) return; // don't hammer with a bad login
    this.badAt = 0;
    this.counts.reconnects++;
    this.drop(tokOld ? "token refresh" : "reconnect");
    await this.connect();
  }
}

/** One-shot self-test (no live session needed): login, authenticated REST, MQTT CONNACK + SUBACK. Never returns secrets. */
export async function selfTest(env) {
  const out = { configured: !!(env.OPENF1_USERNAME && env.OPENF1_PASSWORD) };
  // without a login, still check the broker is reachable from the edge (expects CONNACK "not authorized")
  if (!out.configured) { out.mqttReachability = await mqttTest("f1dash-probe", "invalid"); return out; }
  let tok;
  try { tok = await fetchToken(env); out.login = "ok"; out.tokenLifeS = tok.lifeS; } catch (e) { out.login = String(e.message || e); return out; }
  const H = { Authorization: `Bearer ${tok.token}` };
  try {
    const r = await fetch(`${OF1_API}/v1/sessions?session_key=latest`, { headers: H });
    const j = await r.json().catch(() => null);
    out.rest = { status: r.status, latest: Array.isArray(j) && j[0] ? { session_key: j[0].session_key, name: j[0].session_name, circuit_key: j[0].circuit_key, start: j[0].date_start } : j };
  } catch (e) { out.rest = String(e); }
  try {
    const r = await fetch(`${OF1_API}/v1/location?session_key=9839&driver_number=16&date>2025-12-07T13:30:00&date<2025-12-07T13:30:05`, { headers: H });
    const j = await r.json().catch(() => null);
    out.historicalLocation = { status: r.status, samples: Array.isArray(j) ? j.length : 0 };
  } catch (e) { out.historicalLocation = String(e); }
  out.mqtt = await mqttTest(env.OPENF1_USERNAME, tok.token);
  return out;
}
function mqttTest(user, pass) {
  return new Promise(async (resolve) => {
    const t0 = Date.now();
    let ws, done = false;
    const fin = (r) => { if (done) return; done = true; try { ws?.send(DISCONNECT); ws?.close(1000, "selftest"); } catch {} resolve({ ms: Date.now() - t0, ...r }); };
    const timer = setTimeout(() => fin({ result: "timeout" }), 10_000);
    try {
      const resp = await fetch(OF1_WS, { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "mqtt" } });
      ws = resp.webSocket;
      if (!ws) { clearTimeout(timer); return fin({ result: `upgrade ${resp.status}` }); }
      ws.accept(); ws.binaryType = "arraybuffer";
      const rd = new MqttReader();
      ws.addEventListener("message", (ev) => {
        for (const p of rd.push(typeof ev.data === "string" ? te.encode(ev.data) : ev.data)) {
          if (p.type === 2) {
            if (p.body[1] !== 0) { clearTimeout(timer); return fin({ result: `connack ${p.body[1]}` }); }
            ws.send(mqttSubscribe(1, ["v1/location", "v1/car_data"]));
          } else if (p.type === 9) { clearTimeout(timer); return fin({ result: "ok", connack: 0, suback: [...p.body.subarray(2)] }); }
        }
      });
      ws.addEventListener("close", (ev) => { clearTimeout(timer); fin({ result: `closed ${ev.code} ${ev.reason || ""}`.trim() }); });
      ws.send(mqttConnect(`f1dash-test-${crypto.randomUUID().slice(0, 6)}`, user, pass));
    } catch (e) { clearTimeout(timer); fin({ result: String(e.message || e) }); }
  });
}
