import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handleAuth, createJwksProvider, b64urlEncode, issueWsTicket, consumeWsTicket, isChatOwner, authenticate } from "../src/auth.js";
import {
  sanitizeBody, normalizeRoom, roomFromStatus, takeBucket, isDuplicate,
  ChatRoom, BODY_MAX, BURST, REFILL_PER_MS, DUP_WINDOW_MS,
} from "../src/chat.js";
import { makeDB } from "./d1shim.mjs";

const CLIENT_ID = "1234567890-abcdefg.apps.googleusercontent.com";
const ORIGIN = "https://timothyrmccaslin-sys.github.io";
const te = new TextEncoder();
const NOW = 1_800_000_000;

async function makeKey(kid) {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { kid, priv: pair.privateKey, jwk: { ...jwk, kid, alg: "RS256", use: "sig" } };
}
async function sign(key, payload) {
  const h = b64urlEncode(te.encode(JSON.stringify({ alg: "RS256", kid: key.kid, typ: "JWT" })));
  const p = b64urlEncode(te.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.priv, te.encode(`${h}.${p}`)));
  return `${h}.${p}.${b64urlEncode(sig)}`;
}
const claims = (o = {}) => ({ iss: "https://accounts.google.com", aud: CLIENT_ID, sub: "108", email: "Fan@Example.com", email_verified: true,
  name: "Fan Person", picture: "https://lh3.googleusercontent.com/a/abc", iat: NOW - 10, exp: NOW + 3000, nonce: "n1", ...o });
function jwksFor(keys) {
  const fetchImpl = async () => new Response(JSON.stringify({ keys: keys.map((k) => k.jwk) }), { headers: { "Cache-Control": "public, max-age=600" } });
  return createJwksProvider(fetchImpl, "https://jwks.test", () => NOW * 1000);
}
const allowedOrigin = (o) => o === ORIGIN;
const env = (extra = {}) => ({ DB: makeDB(), GOOGLE_CLIENT_ID: CLIENT_ID, ...extra });
async function call(e, jwks, method, path, { body, token, origin = ORIGIN, headers = {} } = {}) {
  const h = { ...headers };
  if (origin) h.Origin = origin;
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h["Content-Type"] = "application/json";
  const req = new Request(`https://relay.test${path}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  return handleAuth(req, e, { allowedOrigin, jwks, now: () => NOW * 1000 });
}
async function signIn(e, jwks, extraClaims = {}) {
  const n = (await (await call(e, jwks, "POST", "/auth/nonce")).json()).nonce;
  const r = await call(e, jwks, "POST", "/auth/google", { body: { credential: await sign(await keyOf(jwks), claims({ nonce: n, ...extraClaims })) } });
  return r.json();
}
// jwks provider doesn't expose the key; keep it beside
let _key;
async function keyOf(jwks) { return _key; }

test("sanitizeBody: trims, collapses whitespace, strips controls, caps at 280", () => {
  assert.equal(sanitizeBody("  hello   world \n\t "), "hello world");
  assert.equal(sanitizeBody("a\u0000b\u0007c"), "abc");
  assert.equal(sanitizeBody("x".repeat(400)).length, BODY_MAX);
  assert.equal(sanitizeBody("   "), "");
  assert.equal(sanitizeBody("<b>hi</b>"), "<b>hi</b>"); // not interpreted; client uses textContent
  assert.equal(normalizeRoom("lobby"), "lobby");
  assert.equal(normalizeRoom("weekend:r2026-24"), "weekend:r2026-24");
  assert.equal(normalizeRoom("weekend:../x"), "");
  assert.equal(normalizeRoom("global"), "");
  assert.equal(normalizeRoom(""), "");
});

test("roomFromStatus: weekend when live/upcoming, lobby otherwise", () => {
  assert.equal(roomFromStatus({ live: true, session: { meetingKey: 1254 } }), "weekend:1254");
  assert.equal(roomFromStatus({ connect: true, session: { meetingKey: "ABU" } }), "weekend:ABU");
  const now = Date.parse("2026-12-05T10:00:00Z");
  assert.equal(roomFromStatus({ next: { round: 24, start: "2026-12-06T08:00:00Z" } }, now), "weekend:r2026-24");
  assert.equal(roomFromStatus({ next: { round: 1, start: "2027-03-01T00:00:00Z" } }, now), "lobby");
  assert.equal(roomFromStatus({}, now), "lobby");
});

test("rate limit: burst of 5, then one every 2s; duplicate guard", () => {
  let t = 1_000_000;
  let tokens = BURST, updatedAt = t, ok = 0;
  for (let i = 0; i < 8; i++) {
    const b = takeBucket({ tokens, updatedAt, now: t });
    tokens = b.tokens; updatedAt = b.updatedAt;
    if (b.ok) ok++;
  }
  assert.equal(ok, 5);
  t += 2000;
  const later = takeBucket({ tokens, updatedAt, now: t });
  assert.equal(later.ok, true);
  assert.equal(isDuplicate("hi", t - 1000, "hi", t, DUP_WINDOW_MS), true);
  assert.equal(isDuplicate("hi", t - 20_000, "hi", t, DUP_WINDOW_MS), false);
  assert.equal(isDuplicate("hi", t - 1000, "bye", t, DUP_WINDOW_MS), false);
});

test("POST /auth/ws-ticket is single-use, 30s, and requires a session", async () => {
  _key = await makeKey("k1");
  const jwks = jwksFor([_key]);
  const e = env();
  const signed = await (async () => {
    const n = (await (await call(e, jwks, "POST", "/auth/nonce")).json()).nonce;
    return (await call(e, jwks, "POST", "/auth/google", { body: { credential: await sign(_key, claims({ nonce: n })) } })).json();
  })();
  assert.equal(signed.ok ?? true, true);
  const token = signed.token;
  assert.match(token, /^f1s_/);

  const denied = await call(e, jwks, "POST", "/auth/ws-ticket");
  assert.equal(denied.status, 401);

  const r = await call(e, jwks, "POST", "/auth/ws-ticket", { token });
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.match(body.ticket, /^f1t_/);
  assert.equal(body.ttl, 30);
  assert.equal(body.expiresAt, NOW + 30);

  const user = await consumeWsTicket(e, body.ticket, NOW);
  assert.equal(user.id, signed.user.id);
  assert.equal(user.email.toLowerCase(), "fan@example.com");
  assert.equal(await consumeWsTicket(e, body.ticket, NOW), null); // single-use

  const r2 = await call(e, jwks, "POST", "/auth/ws-ticket", { token });
  const t2 = (await r2.json()).ticket;
  assert.equal(await consumeWsTicket(e, t2, NOW + 31), null); // expired
});

test("isChatOwner matches Worker var, not a hardcoded client string", () => {
  const u = { email: "owner@example.com", google_sub: "sub-1", role: "user" };
  assert.equal(isChatOwner(u, {}), false);
  assert.equal(isChatOwner(u, { CHAT_OWNER_EMAIL: "Owner@Example.com" }), true);
  assert.equal(isChatOwner(u, { CHAT_OWNER_SUB: "sub-1" }), true);
  assert.equal(isChatOwner({ ...u, role: "admin" }, {}), true);
  assert.equal(isChatOwner({ ...u, role: "mod" }, {}), true);
});

class FakeSql {
  constructor() { this.db = new DatabaseSync(":memory:"); }
  exec(q, ...binds) {
    const stmt = this.db.prepare(q);
    if (/^\s*SELECT\b/i.test(q)) return stmt.all(...binds);
    stmt.run(...binds);
    return [];
  }
}
class FakeWs {
  constructor() { this.sent = []; this.closed = false; this._att = null; }
  send(s) { this.sent.push(JSON.parse(s)); }
  close() { this.closed = true; }
  serializeAttachment(a) { this._att = a; }
  deserializeAttachment() { return this._att; }
  last(type) { return this.sent.filter((m) => m.type === type).at(-1); }
}
class FakeCtx {
  constructor() { this.storage = { sql: new FakeSql() }; this.sockets = []; }
  acceptWebSocket(ws) { this.sockets.push(ws); }
  getWebSockets() { return this.sockets.filter((s) => !s.closed); }
}

function attach(room, { userId, name = "Fan", owner = false, canPost = true } = {}) {
  const ws = new FakeWs();
  room.ctx.acceptWebSocket(ws);
  ws.serializeAttachment({ userId, name, avatar: "", owner, canPost });
  return ws;
}

test("ChatRoom: history, rate limit, sanitization, delete, mute", async () => {
  const room = new ChatRoom(new FakeCtx(), { CHAT_OWNER_EMAIL: "owner@example.com" });
  await room.ready;
  const a = attach(room, { userId: "u1", name: "Alice" });
  const b = attach(room, { userId: "u2", name: "Bob" });
  const owner = attach(room, { userId: "u3", name: "Owner", owner: true });

  await room.webSocketMessage(a, JSON.stringify({ type: "post", body: "  hello   pack  " }));
  const msg = a.last("msg");
  assert.equal(msg.body, "hello pack");
  assert.equal(b.last("msg").id, msg.id);

  await room.webSocketMessage(a, JSON.stringify({ type: "post", body: "hello pack" }));
  assert.equal(a.last("error").error, "duplicate");

  for (let i = 0; i < 6; i++) await room.webSocketMessage(b, JSON.stringify({ type: "post", body: "n" + i }));
  assert.equal(b.last("error").error, "rate_limited");
  assert.equal(b.sent.filter((m) => m.type === "msg" && m.userId === "u2").length, 5);

  await room.webSocketMessage(b, JSON.stringify({ type: "delete", id: msg.id }));
  assert.equal(b.last("error").error, "forbidden");
  await room.webSocketMessage(a, JSON.stringify({ type: "delete", id: msg.id }));
  assert.equal(a.last("delete").id, msg.id);
  assert.equal(b.last("delete").id, msg.id);

  const mid = b.sent.find((m) => m.type === "msg").id;
  await room.webSocketMessage(owner, JSON.stringify({ type: "delete", id: mid }));
  assert.equal(a.last("delete").id, mid);

  await room.webSocketMessage(owner, JSON.stringify({ type: "mute", userId: "u1", seconds: 600 }));
  assert.equal(a.last("muted").userId, "u1");
  await room.webSocketMessage(a, JSON.stringify({ type: "post", body: "still here" }));
  assert.equal(a.last("error").error, "muted");

  const guest = attach(room, { userId: null, canPost: false });
  await room.webSocketMessage(guest, JSON.stringify({ type: "post", body: "hi" }));
  assert.equal(guest.last("error").error, "auth");
});

test("ChatRoom history uses the author's current D1 display name", async () => {
  const db = makeDB();
  const now = NOW;
  db.raw.prepare(
    "INSERT INTO users(id,google_sub,email,name,display_name,avatar_url,created_at,last_login) VALUES(?,?,?,?,?,?,?,?)"
  ).run("u1", "sub-u1", "fan@example.com", "Old Name", "Current Name", "https://lh3.googleusercontent.com/a/pic", now, now);
  const room = new ChatRoom(new FakeCtx(), { DB: db });
  await room.ready;
  room.ctx.storage.sql.exec(
    "INSERT INTO msgs(id,user_id,name,avatar,body,created_at) VALUES(?,?,?,?,?,?)",
    "m1", "u1", "Old Name", "", "hello pack", now * 1000
  );
  const hist = await room.history();
  assert.equal(hist.length, 1);
  assert.equal(hist[0].name, "Current Name");
  assert.equal(hist[0].avatar, "https://lh3.googleusercontent.com/a/pic");
  // The stored row is also refreshed so later hibernated reads stay current.
  const stored = room.ctx.storage.sql.exec("SELECT name, avatar FROM msgs WHERE id=?", "m1")[0];
  assert.equal(stored.name, "Current Name");
  assert.equal(stored.avatar, "https://lh3.googleusercontent.com/a/pic");
});
