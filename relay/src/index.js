// F1Dash live relay: one upstream connection to F1's live-timing SignalR Core
// stream, fanned out to browser WebSockets through a Durable Object.
import { handleAuth } from "./auth.js";
import { ChatRoom, handleChat, roomFromStatus } from "./chat.js";
import { OpenF1Feed, selfTest, OF1_API } from "./openf1.js";
import { F1_HTTP, F1_STATIC, RS, TOPICS, DROP, merge, splitFrames, decodeTopic, latestPositions, nextSession, isSessionLive, shouldConnect, refineStatus, WARMUP_MS } from "./core.js";
const SIMS = new Map(); // simulator recordings by name, fetched on first use (keeps the Worker bundle small)
const SIM_NAMES = ["silverstone-2024", "yas-2025"];
async function loadSim(env, name) {
  if (SIMS.has(name)) return SIMS.get(name);
  if (!SIM_NAMES.includes(name)) throw new Error("unknown sim");
  const base = env.SIM_BASE || "https://raw.githubusercontent.com/timothyrmccaslin-sys/F1Dash/main/relay/sim";
  const r = await fetch(`${base}/${name}.json`, { cf: { cacheTtl: 86400, cacheEverything: true } });
  if (!r.ok) throw new Error(`sim recording ${r.status}`);
  const j = await r.json();
  SIMS.set(name, j);
  return j;
}

const UA = "BestHTTP";
const F1_ORIGIN = "https://www.formula1.com";
const STATUS_TTL = 30_000;
const POS_EVERY_MS = 1000;   // Position fan-out throttle (only if the topic is ever delivered)
const UP_TRIES = 5;          // back-to-back upstream connect attempts per wake/alarm
const UP_RETRY_MS = 1000;
const PING_MS = 15_000;      // SignalR keep-alive (server drops silent clients after ~30 s)

function allowedOrigin(origin, env) {
  if (!origin) return false;
  const list = (env.ALLOWED_ORIGINS || "https://timothyrmccaslin-sys.github.io").split(",").map((s) => s.trim());
  if (list.includes(origin)) return true;
  return env.ALLOW_LOCALHOST === "1" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}
function cors(req, env, extra = {}) {
  const o = req.headers.get("Origin");
  const h = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Vary: "Origin", ...extra };
  if (allowedOrigin(o, env)) h["Access-Control-Allow-Origin"] = o;
  return h;
}
const json = (req, env, body, status = 200) => new Response(JSON.stringify(body), { status, headers: cors(req, env) });
// Bump this name when a deploy must take effect immediately: existing WebSockets keep the
// previous Durable Object isolate (and its OpenF1 connection) alive on the old code.
const HUB_NAME = "live-v3";
const BUILD = "2026-12-05c"; // shown in /health so a deploy can be told apart from a lingering old isolate

async function getJSON(url, ttl) {
  const r = await fetch(url, { headers: { "User-Agent": UA }, cf: { cacheTtl: ttl, cacheEverything: true } });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  const t = await r.text();
  return JSON.parse(t.replace(/^\uFEFF/, ""));
}
async function liveStatus() {
  const now = Date.now();
  const [streaming, session, sched] = await Promise.all([
    getJSON(`${F1_STATIC}/StreamingStatus.json`, 30).then((j) => j.Status).catch(() => "Unknown"),
    getJSON(`${F1_STATIC}/SessionInfo.json`, 30).catch(() => null),
    getJSON(`https://api.jolpi.ca/ergast/f1/${new Date(now).getUTCFullYear()}/races/?limit=40`, 6 * 3600)
      .then((j) => j.MRData.RaceTable.Races).catch(() => []),
  ]);
  const year = new Date(now).getUTCFullYear();
  let source = "jolpica";
  let next = nextSession(sched, now);
  if (!next) {
    // fallback: the community sportstimes/f1 calendar (GitHub), mapped to the Ergast shape
    source = "sportstimes";
    for (const y of [year, year + 1]) {
      const races = await getJSON(`https://raw.githubusercontent.com/sportstimes/f1/main/_db/f1/${y}.json`, 6 * 3600)
        .then((j) => (j.races || []).map(fromSportstimes)).catch(() => []);
      next = nextSession(races, now);
      if (next) break;
    }
  }
  const s = session ? {
    key: session.Key, type: session.Type, name: session.Name, meeting: session.Meeting?.Name,
    meetingKey: session.Meeting?.Key,
    circuitKey: session.Meeting?.Circuit?.Key, circuit: session.Meeting?.Circuit?.ShortName,
    start: session.StartDate, end: session.EndDate, gmtOffset: session.GmtOffset, status: session.SessionStatus,
  } : null;
  const live = isSessionLive(s, now, { next, streaming });
  const connect = shouldConnect(s, now, { next, live, streaming });
  const status = { live, connect, streaming, session: s, next, scheduleSource: next ? source : null, checkedAt: new Date(now).toISOString() };
  status.chatRoom = roomFromStatus(status, now);
  return status;
}
function fromSportstimes(r) {
  const S = r.sessions || {};
  const split = (iso) => (iso ? { date: iso.slice(0, 10), time: iso.slice(11) } : undefined);
  const gp = split(S.gp) || {};
  return {
    round: r.round, raceName: `${r.name} Grand Prix`, Circuit: { circuitName: r.location },
    FirstPractice: split(S.fp1), SecondPractice: split(S.fp2), ThirdPractice: split(S.fp3),
    SprintQualifying: split(S.sprintQualifying), Sprint: split(S.sprint), Qualifying: split(S.qualifying),
    date: gp.date, time: gp.time,
  };
}

/** One-shot negotiate + websocket + Subscribe from the edge; returns what each topic delivered. */
async function upstreamOpen(env) {
  const pre = await fetch(`${F1_HTTP}/negotiate`, { method: "OPTIONS", headers: { "User-Agent": UA, Origin: F1_ORIGIN } });
  const neg = await fetch(`${F1_HTTP}/negotiate?negotiateVersion=1`, {
    method: "POST", headers: { "User-Agent": UA, Origin: F1_ORIGIN, "Content-Type": "text/plain", ...authHdr(env) },
  });
  if (!neg.ok) throw new Error(`negotiate ${neg.status}`);
  const cookies = [...(pre.headers.getSetCookie?.() || []), ...(neg.headers.getSetCookie?.() || [])]
    .map((c) => c.split(";")[0]).filter((c) => /^AWSALB/.test(c));
  const { connectionToken } = await neg.json();
  const resp = await fetch(`${F1_HTTP}?id=${encodeURIComponent(connectionToken)}`, {
    headers: { Upgrade: "websocket", "User-Agent": UA, Origin: F1_ORIGIN, Cookie: [...new Set(cookies)].join("; "), ...authHdr(env) },
  });
  const ws = resp.webSocket;
  if (!ws) throw new Error(`websocket upgrade ${resp.status}`);
  ws.accept();
  ws.send(JSON.stringify({ protocol: "json", version: 1 }) + RS);
  return { ws, negotiateStatus: neg.status, upgradeStatus: resp.status };
}
// Optional F1 TV subscription token (Worker secret F1TV_TOKEN, unset by default).
// Since Aug 2025 Position.z / CarData.z are only delivered with one.
const authHdr = (env) => (env.F1TV_TOKEN ? { Authorization: `Bearer ${env.F1TV_TOKEN}` } : {});

async function probe(env) {
  const t0 = Date.now();
  const { ws, negotiateStatus, upgradeStatus } = await upstreamOpen(env);
  return await new Promise((resolve) => {
    let subscribed = false;
    const done = (r) => { try { ws.close(1000, "probe"); } catch {} resolve({ negotiateStatus, upgradeStatus, ms: Date.now() - t0, ...r }); };
    const timer = setTimeout(() => done({ error: "timeout waiting for Subscribe result" }), 12000);
    ws.addEventListener("message", (ev) => {
      for (const f of splitFrames(ev.data)) {
        if (!subscribed) {
          subscribed = true;
          ws.send(JSON.stringify({ type: 1, target: "Subscribe", arguments: [TOPICS], invocationId: "0" }) + RS);
          continue;
        }
        if (f.type === 3) {
          clearTimeout(timer);
          const res = f.result || {};
          const topics = {};
          for (const k of TOPICS) topics[k] = res[k] === undefined ? "missing" : `${JSON.stringify(res[k]).length} bytes`;
          return done({ handshake: "ok", subscribeError: f.error || null, topics, session: res.SessionInfo?.Meeting?.Name + " · " + res.SessionInfo?.Name, sessionStatus: res.SessionStatus });
        }
      }
    });
    ws.addEventListener("close", (ev) => { clearTimeout(timer); done({ error: `closed ${ev.code} ${ev.reason}` }); });
  });
}


/** Slim championship table from Jolpica, cached at the edge. `round=current` is the latest published. */
async function championshipStandings(url) {
  const season = url.searchParams.get("season") || "";
  if (!/^\d{4}$/.test(season)) throw new Error("season must be a 4-digit year");
  let round = url.searchParams.get("round") || "current";
  if (url.searchParams.get("before") === "1" && /^\d+$/.test(round)) {
    round = String(Math.max(0, Number(round) - 1));
    if (round === "0") return { source: "jolpica", season: Number(season), round: 0, drivers: [], constructors: [] };
  }
  if (round !== "current" && !/^\d+$/.test(round)) throw new Error("round must be a number or current");
  const path = round === "current" ? season : `${season}/${round}`;
  const ttl = Number(season) < new Date().getUTCFullYear() ? 86400 : 900;
  const [dDoc, cDoc] = await Promise.all([
    getJSON(`https://api.jolpi.ca/ergast/f1/${path}/driverStandings.json`, ttl),
    getJSON(`https://api.jolpi.ca/ergast/f1/${path}/constructorStandings.json`, ttl),
  ]);
  const table = dDoc.MRData?.StandingsTable || {};
  const drivers = (table.StandingsLists?.[0]?.DriverStandings || []).map((r, i) => {
    const d = r.Driver || {};
    const c = r.Constructors?.[0] || {};
    return {
      pos: Number(r.position) || i + 1, pts: Number(r.points) || 0, wins: Number(r.wins) || 0,
      code: (d.code || "").toUpperCase(), givenName: d.givenName || "", familyName: d.familyName || "",
      number: d.permanentNumber ? Number(d.permanentNumber) : 0,
      constructorId: c.constructorId || "", constructorName: c.name || "",
    };
  });
  const constructors = (cDoc.MRData?.StandingsTable?.StandingsLists?.[0]?.ConstructorStandings || []).map((r, i) => {
    const c = r.Constructor || {};
    return { pos: Number(r.position) || i + 1, pts: Number(r.points) || 0, wins: Number(r.wins) || 0, constructorId: c.constructorId || "", name: c.name || "" };
  });
  return { source: "jolpica", season: Number(table.season || season), round: Number(table.round || (round === "current" ? 0 : round)), drivers, constructors };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/auth/")) return handleAuth(req, env, { allowedOrigin });
    if (url.pathname === "/chat" || url.pathname.startsWith("/chat/")) return handleChat(req, env, { allowedOrigin, statusFn: liveStatus });
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...cors(req, env), "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "86400" } });
    }
    if (url.pathname === "/" ) return json(req, env, { name: "f1dash-live", endpoints: ["/health", "/status", "/ws", "/ws?sim=silverstone-2024|yas-2025&speed=4&lap=10&pos=1", "/probe", "/openf1", "/standings", "/auth/config", "/auth/google", "/auth/claim", "/auth/ws-ticket", "/auth/me", "/auth/logout", "/chat", "/chat/ws"] });
    if (url.pathname === "/status") {
      const hub = env.HUB.get(env.HUB.idFromName(HUB_NAME));
      const fromHub = await hub.fetch("https://hub/status").then((r) => r.json()).catch(() => null);
      return json(req, env, fromHub || await liveStatus());
    }
    if (url.pathname === "/health") {
      const hub = env.HUB.get(env.HUB.idFromName(HUB_NAME));
      const h = await hub.fetch("https://hub/health").then((r) => r.json()).catch((e) => ({ error: String(e) }));
      const st = await liveStatus().catch((e) => ({ error: String(e) }));
      return json(req, env, { ok: true, worker: "f1dash-live", hub: h, status: st });
    }
    if (url.pathname === "/probe") {
      // rate-limited through the hub so the edge doesn't hammer F1
      const hub = env.HUB.get(env.HUB.idFromName(HUB_NAME));
      return new Response(await hub.fetch("https://hub/probe").then((r) => r.text()), { headers: cors(req, env) });
    }
    if (url.pathname === "/openf1") {
      // OpenF1 login/broker self-test, rate-limited through the hub; reports status only, never credentials or tokens
      const hub = env.HUB.get(env.HUB.idFromName(HUB_NAME));
      return new Response(await hub.fetch("https://hub/openf1").then((r) => r.text()), { headers: cors(req, env) });
    }
    if (url.pathname === "/standings") {
      // Cached Jolpica (Ergast) championship tables for the app. Public data, no secrets.
      try {
        const body = await championshipStandings(url);
        const hist = Number(body.season) < new Date().getUTCFullYear();
        const age = hist ? 86400 : 900;
        return new Response(JSON.stringify(body), {
          headers: { ...cors(req, env), "Cache-Control": `public, max-age=${age}` },
        });
      } catch (e) {
        return json(req, env, { error: String(e.message || e) }, 502);
      }
    }
    if (url.pathname === "/ws") {
      if (req.headers.get("Upgrade") !== "websocket") return json(req, env, { error: "expected websocket" }, 426);
      if (!allowedOrigin(req.headers.get("Origin"), env)) return new Response("origin not allowed", { status: 403 });
      const sim = url.searchParams.get("sim");
      const id = sim ? env.HUB.newUniqueId() : env.HUB.idFromName(HUB_NAME);
      return env.HUB.get(id).fetch(req);
    }
    return json(req, env, { error: "not found" }, 404);
  },
  // Cron trigger: wakes the hub even when nobody has the app open, so the feeds open ~15 min before
  // a session and a dead alarm chain heals itself (the Durable Object only wakes on a client or an alarm).
  async scheduled(_event, env, ctx) {
    const hub = env.HUB.get(env.HUB.idFromName(HUB_NAME));
    ctx.waitUntil(hub.fetch("https://hub/wake").then((r) => r.text()).catch(() => {}));
  },
};

export { ChatRoom };

export class LiveHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.state = {};          // merged topic state
    this.up = null;           // upstream WebSocket
    this.upState = "idle";    // idle | connecting | open | closed
    this.upSince = 0;
    this.upTryAt = 0;         // when the last upstream connect attempt began
    this.upError = null;      // last upstream connect failure (message only)
    this.upErrorAt = 0;
    this.lastMsg = 0;
    this.msgCount = 0;
    this.topicsSeen = {};
    this.posPending = null;
    this.posSentAt = 0;
    this.status = null;
    this.statusAt = 0;
    this.lastProbe = 0;
    this.noClientsSince = 0;
    this.sim = null;          // { events, i, t, speed }
    this.lastOf1Test = 0;
    this.of1 = new OpenF1Feed(env, (m) => this.broadcast(m)); // real car positions (paid OpenF1 tier)
  }

  clients() { return this.ctx.getWebSockets(); }
  send(ws, obj) { try { ws.send(typeof obj === "string" ? obj : JSON.stringify(obj)); } catch {} }
  broadcast(obj) { const s = JSON.stringify(obj); for (const ws of this.clients()) this.send(ws, s); }

  async getStatus(force = false) {
    if (force || !this.status || Date.now() - this.statusAt > STATUS_TTL) {
      try { this.status = await liveStatus(); this.statusAt = Date.now(); } catch (e) { this.status ||= { live: false, connect: false, error: String(e) }; }
    }
    return refineStatus(this.status, this.state);
  }

  dropUpstream(why) {
    if (this.up) { try { this.up.close(1000, why || "close"); } catch {} }
    this.up = null; this.upState = "idle"; this.state = {};
    this.of1.stop();
  }

  nextAlarmMs(st) {
    if (st.live || st.connect) return PING_MS;
    const t = Date.parse(st.next?.start);
    if (Number.isFinite(t)) {
      const until = t - WARMUP_MS - Date.now();
      if (until > 0) return Math.max(15_000, Math.min(5 * 60_000, until));
    }
    return 5 * 60_000;
  }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/health" || url.pathname === "/status") {
      const st = await this.getStatus();
      if (!st.connect && (this.up || this.of1.state === "open" || this.of1.state === "connecting" || this.of1.state === "auth")) {
        this.dropUpstream("session ended");
      }
      if (url.pathname === "/status") return Response.json(st);
      return Response.json({
        build: BUILD, clients: this.clients().length, upstream: this.upState, upSince: this.upSince ? new Date(this.upSince).toISOString() : null,
        lastMessage: this.lastMsg ? new Date(this.lastMsg).toISOString() : null, messages: this.msgCount, topics: this.topicsSeen,
        upstreamError: this.upError, upstreamErrorAt: this.upErrorAt ? new Date(this.upErrorAt).toISOString() : null,
        openf1: this.of1.stats(), live: st.live, connect: st.connect,
      });
    }
    if (url.pathname === "/wake") return Response.json(await this.wake());
    if (url.pathname === "/probe") {
      if (Date.now() - this.lastProbe < 60_000) return Response.json({ error: "probe rate-limited to once a minute" }, { status: 429 });
      this.lastProbe = Date.now();
      try { return Response.json(await probe(this.env)); } catch (e) { return Response.json({ error: String(e) }, { status: 502 }); }
    }
    if (url.pathname === "/openf1") {
      if (Date.now() - this.lastOf1Test < 60_000) return Response.json({ error: "self-test rate-limited to once a minute", feed: this.of1.stats() }, { status: 429 });
      this.lastOf1Test = Date.now();
      try { return Response.json({ ...(await selfTest(this.env)), feed: this.of1.stats() }); } catch (e) { return Response.json({ error: String(e) }, { status: 502 }); }
    }
    // client websocket
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const sim = url.searchParams.get("sim");
    this.ctx.acceptWebSocket(server, [sim ? "sim" : "live"]);
    if (sim) await this.startSim(server, url);
    else await this.joinLive(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------------------------------------------------------------- live
  async joinLive(ws) {
    const st = await this.getStatus();
    this.noClientsSince = 0;
    this.send(ws, { type: "hello", mode: st.live ? "live" : "offline", status: st, now: Date.now() });
    if (st.live && this.upState === "open" && Object.keys(this.state).length) {
      this.send(ws, { type: "snap", clock: Date.now(), state: this.state });
    } else {
      this.ensureLive(st).catch(() => {});
    }
    await this.ensureAlarm(this.nextAlarmMs(st));
  }

  /**
   * Open whatever is not open yet for a session window (live, or ~15 min before the start). The F1 SignalR
   * stream and the OpenF1 feed are independent: a failure of one must never keep the other closed.
   */
  async ensureLive(st) {
    if (!st.connect) return;
    if (this.upState === "connecting" && Date.now() - this.upTryAt > 30_000) this.upState = "closed"; // hung attempt
    const f1 = this.upState === "open" || this.upState === "connecting" ? null : this.connectUpstream();
    const of1 = this.of1.want && this.of1.state !== "off" ? this.of1.tick() : this.of1.start();
    await Promise.allSettled([f1, of1]);
  }

  /** Cron / manual wake: no client needed. */
  async wake() {
    const st = await this.getStatus(true);
    if (st.connect) await this.ensureLive(st);
    else if (this.up || this.of1.want) this.dropUpstream("session ended");
    await this.ctx.storage.setAlarm(Date.now() + this.nextAlarmMs(st));
    return { woke: true, live: st.live, connect: st.connect, upstream: this.upState, openf1: this.of1.state };
  }

  async connectUpstream() {
    if (this.upState === "connecting" || this.upState === "open") return;
    this.upState = "connecting";
    this.upTryAt = Date.now();
    try {
      // F1's load balancer sometimes sends the websocket upgrade to a node that never saw the negotiate
      // (404 "websocket upgrade"); a fresh negotiate usually lands, so retry a few times back to back.
      let opened, lastErr;
      for (let i = 0; i < UP_TRIES && !opened; i++) {
        if (i) await new Promise((r) => setTimeout(r, UP_RETRY_MS));
        try { opened = await upstreamOpen(this.env); } catch (e) { lastErr = e; this.upError = String(e?.message || e).slice(0, 200); this.upErrorAt = Date.now(); }
      }
      if (!opened) throw lastErr;
      const { ws } = opened;
      this.up = ws;
      this.upState = "open";
      this.upSince = Date.now();
      this.upError = null;
      this.lastMsg = Date.now();
      let subscribed = false;
      ws.addEventListener("message", (ev) => {
        this.lastMsg = Date.now();
        for (const f of splitFrames(ev.data)) {
          if (!subscribed) {
            subscribed = true;
            ws.send(JSON.stringify({ type: 1, target: "Subscribe", arguments: [TOPICS], invocationId: "0" }) + RS);
            continue;
          }
          this.onFrame(f).catch(() => {});
        }
      });
      const gone = () => {
        if (this.up !== ws) return;
        this.up = null;
        this.upState = "closed";
        this.broadcast({ type: "upstream", state: "closed" });
      };
      ws.addEventListener("close", gone);
      ws.addEventListener("error", gone);
    } catch (e) {
      this.upState = "closed";
      this.upError = String(e?.message || e).slice(0, 200); this.upErrorAt = Date.now();
      this.broadcast({ type: "upstream", state: "error", error: String(e) });
    }
  }

  async onFrame(f) {
    if (f.type === 3 && f.invocationId === "0") {
      this.state = {};
      for (const [k, v] of Object.entries(f.result || {})) {
        const [topic, data] = await decodeTopic(k, v);
        this.topicsSeen[topic] = (this.topicsSeen[topic] || 0) + 1;
        if (DROP.has(topic)) continue;
        if (topic === "Position") { const p = latestPositions(data); if (p) this.state.Position = p; continue; }
        this.state[topic] = data;
      }
      this.msgCount++;
      await this.publishSession(true);
      return;
    }
    if (f.type === 1 && f.target === "feed" && Array.isArray(f.arguments)) {
      const [rawTopic, payload] = f.arguments;
      const [topic, data] = await decodeTopic(rawTopic, payload);
      this.msgCount++;
      this.topicsSeen[topic] = (this.topicsSeen[topic] || 0) + 1;
      if (DROP.has(topic)) return;
      if (topic === "Position") {
        const p = latestPositions(data);
        if (!p) return;
        this.state.Position = p;
        const now = Date.now();
        if (now - this.posSentAt >= POS_EVERY_MS) { this.posSentAt = now; this.broadcast({ type: "d", clock: now, items: [["Position", p, true]] }); }
        return;
      }
      this.state[topic] = merge(this.state[topic] ?? (Array.isArray(data) ? [] : {}), data);
      this.broadcast({ type: "d", clock: Date.now(), items: [[topic, data]] });
      if (topic === "SessionStatus" || topic === "SessionInfo") await this.publishSession(false);
    }
  }

  /** Recompute live from the feed SessionStatus and tell browsers; drop the upstream once the session is over. */
  async publishSession(fromSnap) {
    const wasLive = this._wasLive;
    const st = await this.getStatus(true);
    this._wasLive = st.live;
    if (st.live) {
      if (fromSnap || !wasLive) this.broadcast({ type: "hello", mode: "live", status: st, now: Date.now() });
      // snapshot on subscribe, and once more when we first go live so warmup clients have state
      if (fromSnap || (!wasLive && Object.keys(this.state).length)) this.broadcast({ type: "snap", clock: Date.now(), state: this.state });
    } else {
      this.broadcast({ type: "status", status: st, now: Date.now() });
      if (!st.connect) this.dropUpstream("session ended");
    }
  }

  async ensureAlarm(ms) {
    const cur = await this.ctx.storage.getAlarm();
    const want = Date.now() + ms;
    if (!cur || cur > want) await this.ctx.storage.setAlarm(want);
  }

  async alarm() {
    if (this.sim || this.clients().some((ws) => this.ctx.getTags(ws).includes("sim"))) return this.simTick();
    const n = this.clients().length;
    if (n) this.noClientsSince = 0; else if (!this.noClientsSince) this.noClientsSince = Date.now();
    // keep-alive first: the status fetch below can be slow and F1 drops a silent client after ~30 s
    if (this.upState === "open" && this.up) {
      try { this.up.send(JSON.stringify({ type: 6 }) + RS); } catch {}
      if (Date.now() - this.lastMsg > 90_000) { try { this.up.close(1000, "stale"); } catch {} this.up = null; this.upState = "closed"; }
    }
    const st = await this.getStatus(true);
    if (!st.connect) {
      if (this.up || this.of1.want) this.dropUpstream("session ended");
      if (n) this.broadcast({ type: "status", status: st, now: Date.now() });
      // keep the chain alive (cheap) so the next session opens on its own, with or without clients
      await this.ctx.storage.setAlarm(Date.now() + this.nextAlarmMs(st));
      return;
    }
    // inside a session window: open both feeds even with nobody watching, so the first client gets data at once
    if (n && this.upState !== "open") {
      if (st.live) this.broadcast({ type: "hello", mode: "live", status: st, now: Date.now() });
      else this.broadcast({ type: "status", status: st, now: Date.now() });
    }
    await this.ensureLive(st);
    await this.ctx.storage.setAlarm(Date.now() + PING_MS);
  }

  webSocketMessage(ws, msg) {
    if (msg === "ping") this.send(ws, "pong");
  }
  webSocketClose(ws) {
    try { ws.close(); } catch {}
    if (!this.clients().length) this.noClientsSince = Date.now();
  }
  webSocketError() {}

  // ---------------------------------------------------------------- simulator
  async startSim(ws, url) {
    const name = url.searchParams.get("sim");
    let SIM;
    try { SIM = await loadSim(this.env, name); } catch (e) { this.send(ws, { type: "error", error: String(e) }); return; }
    const ev = SIM.events;
    const speed = Math.max(0.25, Math.min(16, Number(url.searchParams.get("speed")) || 1));
    let t = SIM.meta.start - 20_000;
    const lap = Number(url.searchParams.get("lap"));
    if (lap > 1) {
      const lc = ev.find((e) => e[1] === "LapCount" && e[2].CurrentLap === lap);
      if (lc) t = lc[0] - 5000;
    }
    const state = {};
    let i = 0;
    for (; i < ev.length && ev[i][0] <= t; i++) {
      const [, topic, d] = ev[i];
      state[topic] = merge(state[topic] ?? {}, d);
    }
    this.sim = { i, t, speed, wall: Date.now(), data: SIM };
    // ?pos=1: replay real OpenF1 car locations for this session alongside the timing feed
    if (url.searchParams.get("pos") === "1" && SIM.meta.sessionKey) this.sim.pos = { q: [], car: {}, to: SIM.meta.t0 + t, busy: false, n: 0 };
    ws.serializeAttachment({ sim: true, speed });
    const m = SIM.meta;
    const st = { live: true, streaming: "Simulated", session: { key: m.sessionKey, type: "Race", name: "Race", meeting: m.meeting, circuitKey: m.circuitKey, circuit: m.circuit }, sim: m };
    this.send(ws, { type: "hello", mode: "sim", status: st, now: Date.now(), speed });
    this.send(ws, { type: "snap", clock: SIM.meta.t0 + t, state });
    await this.ctx.storage.setAlarm(Date.now() + 500);
  }

  /** sim: fetch historical OpenF1 location/car_data ahead of the sim clock and emit them as live "pos" batches */
  simPositions(s, clock, socks) {
    const P = s.pos, CHUNK = 30_000;
    if (!P.busy && P.to < clock + 20_000 * s.speed && P.n < 400) {
      P.busy = true; P.n++;
      const a = P.to, b = a + CHUNK, sk = s.data.meta.sessionKey;
      const q = (ep) => `${OF1_API}/v1/${ep}?session_key=${sk}&date>=${new Date(a).toISOString()}&date<${new Date(b).toISOString()}`;
      (async () => {
        let H = {};
        if (this.of1.configured()) { try { H = { Authorization: `Bearer ${await this.of1.token()}` }; } catch {} }
        const [loc, car] = await Promise.all(["location", "car_data"].map((ep) => fetch(q(ep), { headers: H }).then((r) => (r.ok ? r.json() : [])).catch(() => [])));
        for (const m of loc) { const t = Date.parse(m.date); if (Number.isFinite(t) && (m.x || m.y)) P.q.push([t, String(m.driver_number), Math.round(m.x) / 10, Math.round(m.y) / 10, Math.round(m.z || 0) / 10]); }
        for (const m of car) { const t = Date.parse(m.date); if (Number.isFinite(t)) P.q.push([t, String(m.driver_number), "c", m.speed ?? 0, m.n_gear ?? 0, m.rpm ?? 0, m.throttle ?? 0, m.brake ?? 0, m.drs ?? 0]); }
        P.q.sort((x, y) => x[0] - y[0]);
        P.to = b;
      })().finally(() => { P.busy = false; });
    }
    const cars = {}, car = {};
    let k = 0;
    while (k < P.q.length && P.q[k][0] <= clock) {
      const r = P.q[k++];
      if (r[2] === "c") car[r[1]] = [r[3], r[4], r[5], r[6], r[7], r[8], r[0]];
      else (cars[r[1]] ||= []).push([r[0], r[2], r[3], r[4]]);
    }
    if (!k) return;
    P.q.splice(0, k);
    const msg = JSON.stringify({ type: "pos", src: "openf1-sim", session: s.data.meta.sessionKey, now: clock, rate: s.speed, cars, car });
    for (const ws of socks) this.send(ws, msg);
  }

  async simTick() {
    const s = this.sim;
    if (!s) return;
    const SIM = s.data;
    const socks = this.clients();
    if (!s || !socks.length) { this.sim = null; return; }
    const now = Date.now();
    const t1 = s.t + (now - s.wall) * s.speed;
    s.wall = now;
    const ev = SIM.events;
    const items = [];
    while (s.i < ev.length && ev[s.i][0] <= t1) { items.push([ev[s.i][1], ev[s.i][2]]); s.i++; }
    s.t = t1;
    const msg = JSON.stringify({ type: "d", clock: SIM.meta.t0 + t1, items });
    for (const ws of socks) this.send(ws, msg);
    if (s.pos) this.simPositions(s, SIM.meta.t0 + t1, socks);
    if (s.i >= ev.length) { for (const ws of socks) this.send(ws, { type: "end" }); return; }
    await this.ctx.storage.setAlarm(now + 500);
  }
}
