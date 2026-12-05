// ChatRoom Durable Object: one instance per race-weekend room (or the 'lobby' between
// weekends). Uses the WebSocket Hibernation API so idle rooms don't hold an isolate open.
// History lives in the DO's SQLite storage (last 200 messages). Reading is open; posting
// needs a short-lived ticket issued by POST /auth/ws-ticket.

import { consumeWsTicket, isChatOwner } from "./auth.js";

export const ROOM_RE = /^(lobby|weekend:[A-Za-z0-9_-]{1,40})$/;
export const BODY_MAX = 280;
export const HISTORY = 200;
export const BURST = 5;
export const REFILL_PER_MS = 0.5 / 1000; // 1 message / 2 s
export const DUP_WINDOW_MS = 15_000;
export const DEFAULT_MUTE_S = 24 * 3600;
const TICKET_HEADER = "X-F1Dash-Chat";

export function normalizeRoom(s) {
  const v = String(s || "").trim();
  return ROOM_RE.test(v) ? v : "";
}

// Plain text only: strip controls, collapse whitespace, trim, cap at 280.
export function sanitizeBody(s) {
  const t = String(s ?? "")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, BODY_MAX);
  return t;
}

export function takeBucket({ tokens, updatedAt, now, capacity = BURST, refillPerMs = REFILL_PER_MS }) {
  const t = Math.min(capacity, Number(tokens) + Math.max(0, now - updatedAt) * refillPerMs);
  if (t < 1) return { ok: false, tokens: t, updatedAt: now };
  return { ok: true, tokens: t - 1, updatedAt: now };
}

export function isDuplicate(lastBody, lastAt, body, now, windowMs = DUP_WINDOW_MS) {
  return !!body && body === lastBody && now - lastAt < windowMs;
}

// Pick the room for the current moment from a /status payload.
export function roomFromStatus(st, now = Date.now()) {
  const year = new Date(now).getUTCFullYear();
  const mk = st?.session?.meetingKey;
  const liveish = !!(st?.live || st?.connect);
  if (liveish && mk) return `weekend:${mk}`;
  if (st?.session?.end) {
    const end = Date.parse(st.session.end);
    if (Number.isFinite(end) && now - end < 6 * 3600_000 && mk) return `weekend:${mk}`;
  }
  const next = st?.next;
  if (next?.round) {
    const start = Date.parse(next.start);
    if (Number.isFinite(start) && start - now < 3 * 86400_000) {
      return `weekend:r${year}-${Number(next.round)}`;
    }
  }
  if (liveish && st?.session?.key) return `weekend:s${st.session.key}`;
  return "lobby";
}

function publicUser(u, env) {
  if (!u) return null;
  return {
    id: u.id,
    name: u.display_name || u.name || "Fan",
    avatar: u.avatar_url || "",
    owner: isChatOwner(u, env),
    canPost: !u.banned,
  };
}

// Look up the current Google-backed display name/avatar for chat authors.
async function currentProfiles(env, ids) {
  const out = new Map();
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!env?.DB || !unique.length) return out;
  for (let i = 0; i < unique.length; i += 40) {
    const chunk = unique.slice(i, i + 40);
    const q = `SELECT id, display_name, name, avatar_url FROM users WHERE id IN (${chunk.map(() => "?").join(",")})`;
    const res = await env.DB.prepare(q).bind(...chunk).all();
    for (const u of (res?.results || [])) {
      out.set(u.id, { name: u.display_name || u.name || "Fan", avatar: u.avatar_url || "" });
    }
  }
  return out;
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

export async function handleChat(req, env, { allowedOrigin, roomFromStatusFn = roomFromStatus, statusFn } = {}) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const origin = req.headers.get("Origin");
  const cors = {};
  if (allowedOrigin(origin, env)) cors["Access-Control-Allow-Origin"] = origin;
  cors["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
  cors["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
  cors["Access-Control-Max-Age"] = "86400";
  cors.Vary = "Origin";

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

  if (path === "/chat" || path === "/chat/room") {
    let room = "lobby";
    try {
      const st = statusFn ? await statusFn(env) : null;
      if (st) room = roomFromStatusFn(st);
    } catch {}
    return json({ room }, 200, cors);
  }

  if (path !== "/chat/ws") return json({ error: "not_found" }, 404, cors);
  if (req.headers.get("Upgrade") !== "websocket") return json({ error: "expected websocket" }, 426, cors);
  if (!allowedOrigin(origin, env)) return new Response("origin not allowed", { status: 403 });

  const room = normalizeRoom(url.searchParams.get("room")) || "lobby";
  let user = null;
  const ticket = url.searchParams.get("ticket") || "";
  if (ticket) {
    user = await consumeWsTicket(env, ticket);
    if (!user) return json({ error: "bad_ticket" }, 401, cors);
  }
  if (!env.CHAT) return json({ error: "not_configured" }, 503, cors);
  const stub = env.CHAT.get(env.CHAT.idFromName(room));
  const headers = new Headers(req.headers);
  headers.delete(TICKET_HEADER);
  headers.set(TICKET_HEADER, JSON.stringify({ room, user }));
  return stub.fetch(new Request(req.url, { method: req.method, headers }));
}

export class ChatRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.ready = this.init();
  }

  async init() {
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS msgs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      avatar TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS rate (
      user_id TEXT PRIMARY KEY,
      tokens REAL NOT NULL,
      updated_at INTEGER NOT NULL,
      last_body TEXT NOT NULL DEFAULT '',
      last_at INTEGER NOT NULL DEFAULT 0
    )`);
    sql.exec(`CREATE TABLE IF NOT EXISTS mutes (
      user_id TEXT PRIMARY KEY,
      until INTEGER NOT NULL
    )`);
  }

  async fetch(req) {
    await this.ready;
    if (req.headers.get("Upgrade") !== "websocket") return json({ error: "expected websocket" }, 426);
    let meta = { room: "lobby", user: null };
    try { meta = JSON.parse(req.headers.get(TICKET_HEADER) || "") || meta; } catch {}
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const you = publicUser(meta.user, this.env);
    server.serializeAttachment({
      room: meta.room || "lobby",
      userId: you?.id || null,
      name: you?.name || "",
      avatar: you?.avatar || "",
      owner: !!you?.owner,
      canPost: !!you?.canPost,
    });
    if (you?.id) this.rememberProfile(you.id, you.name, you.avatar);
    this.send(server, { type: "hello", room: meta.room || "lobby", you, online: this.online(), history: await this.history() });
    this.broadcast({ type: "online", n: this.online() }, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  rememberProfile(userId, name, avatar) {
    if (!userId) return;
    this.ctx.storage.sql.exec(
      "UPDATE msgs SET name=?, avatar=? WHERE user_id=?",
      name || "Fan", avatar || "", userId
    );
  }

  async history() {
    const rows = [...this.ctx.storage.sql.exec(
      "SELECT id, user_id, name, avatar, body, created_at FROM msgs ORDER BY created_at ASC, id ASC LIMIT ?",
      HISTORY
    )];
    let profiles = new Map();
    try {
      profiles = await currentProfiles(this.env, rows.map((r) => r.userId ?? r.user_id));
    } catch { /* keep the names stored with each message */ }
    for (const [id, p] of profiles) this.rememberProfile(id, p.name, p.avatar);
    return rows.map((r) => {
      const id = r.userId ?? r.user_id;
      const p = profiles.get(id);
      return {
        id: r.id, userId: id,
        name: p?.name ?? r.name,
        avatar: p?.avatar ?? r.avatar,
        body: r.body, at: r.at ?? r.created_at,
      };
    });
  }

  online() { return this.ctx.getWebSockets().length; }

  send(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch {}
  }

  broadcast(obj, except) {
    const data = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets()) {
      if (except && ws === except) continue;
      try { ws.send(data); } catch {}
    }
  }

  att(ws) { return ws.deserializeAttachment() || {}; }

  mutedUntil(userId, now) {
    if (!userId) return 0;
    const row = [...this.ctx.storage.sql.exec("SELECT until FROM mutes WHERE user_id=?", userId)][0];
    return row && row.until > now ? row.until : 0;
  }

  async webSocketMessage(ws, raw) {
    await this.ready;
    let msg;
    try { msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)); }
    catch { return this.send(ws, { type: "error", error: "bad_message" }); }
    if (!msg || typeof msg !== "object") return;
    const a = this.att(ws);
    const now = Date.now();
    if (msg.type === "ping") return this.send(ws, { type: "pong" });

    if (msg.type === "post") {
      if (!a.userId || !a.canPost) return this.send(ws, { type: "error", error: "auth" });
      const until = this.mutedUntil(a.userId, now);
      if (until) return this.send(ws, { type: "error", error: "muted", until });
      const body = sanitizeBody(msg.body);
      if (!body) return this.send(ws, { type: "error", error: "empty" });
      if (String(msg.body || "").replace(/\s+/g, " ").trim().length > BODY_MAX) {
        // already sliced; still accept the trimmed cap, no error
      }
      const rate = [...this.ctx.storage.sql.exec("SELECT tokens, updated_at, last_body, last_at FROM rate WHERE user_id=?", a.userId)][0]
        || { tokens: BURST, updated_at: now, last_body: "", last_at: 0 };
      const lastBody = rate.lastBody ?? rate.last_body ?? "";
      const lastAt = rate.lastAt ?? rate.last_at ?? 0;
      if (isDuplicate(lastBody, lastAt, body, now)) return this.send(ws, { type: "error", error: "duplicate" });
      const bucket = takeBucket({ tokens: rate.tokens, updatedAt: rate.updatedAt ?? rate.updated_at, now });
      this.ctx.storage.sql.exec(
        "INSERT INTO rate(user_id,tokens,updated_at,last_body,last_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET tokens=excluded.tokens, updated_at=excluded.updated_at, last_body=excluded.last_body, last_at=excluded.last_at",
        a.userId, bucket.tokens, bucket.updatedAt, body, now
      );
      if (!bucket.ok) return this.send(ws, { type: "error", error: "rate_limited" });
      const id = "m_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
      this.ctx.storage.sql.exec(
        "INSERT INTO msgs(id,user_id,name,avatar,body,created_at) VALUES(?,?,?,?,?,?)",
        id, a.userId, a.name || "Fan", a.avatar || "", body, now
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM msgs WHERE id NOT IN (SELECT id FROM msgs ORDER BY created_at DESC, id DESC LIMIT ?)",
        HISTORY
      );
      const out = { type: "msg", id, userId: a.userId, name: a.name || "Fan", avatar: a.avatar || "", body, at: now };
      this.broadcast(out);
      return;
    }

    if (msg.type === "delete") {
      const id = String(msg.id || "");
      if (!a.userId || !id) return this.send(ws, { type: "error", error: "auth" });
      const row = [...this.ctx.storage.sql.exec("SELECT user_id FROM msgs WHERE id=?", id)][0];
      if (!row) return this.send(ws, { type: "error", error: "not_found" });
      const ownerId = row.userId ?? row.user_id;
      if (ownerId !== a.userId && !a.owner) return this.send(ws, { type: "error", error: "forbidden" });
      this.ctx.storage.sql.exec("DELETE FROM msgs WHERE id=?", id);
      this.broadcast({ type: "delete", id });
      return;
    }

    if (msg.type === "mute") {
      if (!a.owner) return this.send(ws, { type: "error", error: "forbidden" });
      const userId = String(msg.userId || "");
      if (!userId || userId === a.userId) return this.send(ws, { type: "error", error: "bad_message" });
      const seconds = Math.max(60, Math.min(30 * 86400, Number(msg.seconds) || DEFAULT_MUTE_S));
      const until = now + seconds * 1000;
      this.ctx.storage.sql.exec(
        "INSERT INTO mutes(user_id,until) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET until=excluded.until",
        userId, until
      );
      this.broadcast({ type: "muted", userId, until });
      return;
    }
  }

  async webSocketClose(ws) {
    await this.ready;
    this.broadcast({ type: "online", n: this.online() }, ws);
  }

  async webSocketError(ws) {
    try { ws.close(1011, "error"); } catch {}
    await this.webSocketClose(ws);
  }
}
