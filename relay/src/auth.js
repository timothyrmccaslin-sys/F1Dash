// F1Dash accounts: "Sign in with Google" for a cross-site static client (github.io -> workers.dev).
//
// Flow: the page gets a Google ID token (Google Identity Services, popup or redirect), POSTs it to
// /auth/google, and this module verifies it (Google JWKS signature, iss, aud = GOOGLE_CLIENT_ID, exp,
// email_verified, one-time server nonce), upserts the user in D1 and returns an opaque random session
// token. Only the SHA-256 of that token is stored. The client keeps it in localStorage and sends it as
// `Authorization: Bearer ...`, so nothing depends on third-party cookies (iOS Safari / ITP).
//
// Dormant until the Worker var GOOGLE_CLIENT_ID is set and a D1 binding named DB exists.

export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const CLIENT_ID_RE = /^[0-9A-Za-z._-]+\.apps\.googleusercontent\.com$/;
const SESSION_TTL_S = 30 * 86400;
const SESSION_REFRESH_S = 15 * 86400; // sliding: re-extend when less than this is left
const NONCE_TTL_S = 30 * 60;
const MAX_SESSIONS = 10;
const CLOCK_SKEW_S = 120;
const TOKEN_PREFIX = "f1s_";
const PICKUP_PREFIX = "f1c_";
const TICKET_TTL_S = 10 * 60;
const WS_TICKET_PREFIX = "f1t_";
const WS_TICKET_TTL_S = 30;
const DEFAULT_APP_URL = "https://timothyrmccaslin-sys.github.io/F1Dash/";

export class AuthError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

// ---- small crypto helpers ------------------------------------------------
const enc = new TextEncoder();
export function b64urlEncode(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function b64urlDecode(str) {
  const s = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
export async function sha256Hex(text) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const randomToken = (bytes = 32) => b64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)));

// ---- Google ID token verification ---------------------------------------
// provider(force) -> Map<kid, CryptoKey>. Cached per isolate for the JWKS max-age (min 5 min, default 1 h);
// an unknown kid triggers one forced refetch (at most once a minute).
export function createJwksProvider(fetchImpl = fetch, url = GOOGLE_JWKS_URL, nowMs = () => Date.now()) {
  let keys = null, exp = 0, lastForce = 0, inflight = null;
  async function load() {
    const r = await fetchImpl(url, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!r.ok) throw new AuthError("jwks_unavailable", 503);
    const body = await r.json();
    const map = new Map();
    for (const jwk of body.keys || []) {
      if (jwk.kty !== "RSA" || !jwk.kid || (jwk.alg && jwk.alg !== "RS256")) continue;
      map.set(jwk.kid, await crypto.subtle.importKey(
        "jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
    }
    const m = /max-age=(\d+)/.exec(r.headers.get("Cache-Control") || "");
    const ttl = Math.min(86400, Math.max(300, m ? Number(m[1]) : 3600));
    keys = map; exp = nowMs() + ttl * 1000;
    return map;
  }
  return async function provider(force = false) {
    const t = nowMs();
    if (keys && !force && t < exp) return keys;
    if (force && keys && t - lastForce < 60_000) return keys;
    if (force) lastForce = t;
    inflight ||= load().finally(() => { inflight = null; });
    return inflight;
  };
}
const defaultJwks = createJwksProvider();

function decodePart(part) {
  try { return JSON.parse(new TextDecoder().decode(b64urlDecode(part))); }
  catch { throw new AuthError("bad_token"); }
}

// Throws AuthError on any failure; returns the verified claims.
export async function verifyGoogleIdToken(token, { clientId, jwks = defaultJwks, now = Date.now() / 1000 }) {
  if (typeof token !== "string" || token.length > 4096) throw new AuthError("bad_token");
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) throw new AuthError("bad_token");
  const header = decodePart(parts[0]);
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new AuthError("bad_token");
  let keys = await jwks(false);
  let key = keys.get(header.kid);
  if (!key) { keys = await jwks(true); key = keys.get(header.kid); }
  if (!key) throw new AuthError("unknown_key", 401);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new AuthError("bad_signature", 401);
  const c = decodePart(parts[1]);
  if (!ISSUERS.has(c.iss)) throw new AuthError("bad_issuer", 401);
  if (c.aud !== clientId) throw new AuthError("bad_audience", 401);
  if (typeof c.exp !== "number" || c.exp + CLOCK_SKEW_S < now) throw new AuthError("expired", 401);
  if (typeof c.iat === "number" && c.iat - CLOCK_SKEW_S > now) throw new AuthError("bad_iat", 401);
  if (c.email_verified !== true && c.email_verified !== "true") throw new AuthError("email_unverified", 403);
  if (typeof c.sub !== "string" || !c.sub || c.sub.length > 64) throw new AuthError("bad_token");
  if (typeof c.email !== "string" || !c.email || c.email.length > 254) throw new AuthError("bad_token");
  return c;
}

// ---- config / small utils ------------------------------------------------
export const authEnabled = (env) => !!(env.DB && CLIENT_ID_RE.test(String(env.GOOGLE_CLIENT_ID || "")));
const appUrl = (env) => env.APP_URL || DEFAULT_APP_URL;
const cleanText = (s, max) => String(s ?? "").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().slice(0, max);
function cleanAvatar(u) {
  try {
    const x = new URL(String(u || ""));
    return x.protocol === "https:" && x.href.length <= 500 ? x.href : "";
  } catch { return ""; }
}
const publicUser = (u) => ({ id: u.id, name: u.display_name || u.name, email: u.email, avatar: u.avatar_url, role: u.role });

function corsHeaders(req, env, allowedOrigin, extra = {}) {
  const h = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Vary: "Origin", ...extra };
  const o = req.headers.get("Origin");
  if (allowedOrigin(o, env)) {
    h["Access-Control-Allow-Origin"] = o;
    h["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
    h["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}

// In-isolate limiter for cheap read endpoints (no D1 write); D1-backed one for sign-in.
const mem = new Map();
function memLimit(key, limit, windowMs, now = Date.now()) {
  if (mem.size > 5000) for (const [k, v] of mem) if (v.t < now) mem.delete(k);
  const e = mem.get(key);
  if (!e || e.t < now) { mem.set(key, { t: now + windowMs, n: 1 }); return true; }
  return ++e.n <= limit;
}
async function dbLimit(env, key, limit, windowS, nowS) {
  const w = Math.floor(nowS / windowS);
  const row = await env.DB.prepare("INSERT INTO rate_limits(k,w,n) VALUES(?,?,1) ON CONFLICT(k,w) DO UPDATE SET n=n+1 RETURNING n").bind(key, w).first();
  return row.n <= limit;
}
async function sweep(env, nowS) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(nowS),
    env.DB.prepare("DELETE FROM nonces WHERE expires_at < ?").bind(nowS),
    env.DB.prepare("DELETE FROM tickets WHERE expires_at < ?").bind(nowS),
    env.DB.prepare("DELETE FROM ws_tickets WHERE expires_at < ?").bind(nowS),
    env.DB.prepare("DELETE FROM rate_limits WHERE w < ?").bind(Math.floor(nowS / 60) - 120),
  ]);
}

// ---- sessions ------------------------------------------------------------
export async function createSession(env, userId, ua, nowS) {
  const token = TOKEN_PREFIX + randomToken(32);
  const h = await sha256Hex(token);
  const expiresAt = nowS + SESSION_TTL_S;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sessions(token_hash,user_id,created_at,expires_at,ua) VALUES(?,?,?,?,?)").bind(h, userId, nowS, expiresAt, cleanText(ua, 160)),
    env.DB.prepare("DELETE FROM sessions WHERE user_id=? AND token_hash NOT IN (SELECT token_hash FROM sessions WHERE user_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?)").bind(userId, userId, MAX_SESSIONS),
  ]);
  return { token, expiresAt };
}
export function bearerToken(req) {
  const m = /^Bearer (f1s_[A-Za-z0-9_-]{43})$/.exec(req.headers.get("Authorization") || "");
  return m ? m[1] : null;
}
// Resolves the session behind the request's bearer token: { user, tokenHash, expiresAt } or null.
// Banned users and expired sessions resolve to null. Chat code should call this.
export async function authenticate(req, env, nowS = Math.floor(Date.now() / 1000)) {
  const token = bearerToken(req);
  if (!token || !env.DB) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    "SELECT s.expires_at, u.id, u.email, u.name, u.display_name, u.avatar_url, u.role, u.banned, u.google_sub FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?"
  ).bind(tokenHash).first();
  if (!row || row.expires_at <= nowS || row.banned) return null;
  let expiresAt = row.expires_at;
  if (expiresAt - nowS < SESSION_REFRESH_S) {
    expiresAt = nowS + SESSION_TTL_S;
    await env.DB.prepare("UPDATE sessions SET expires_at=? WHERE token_hash=?").bind(expiresAt, tokenHash).run();
  }
  return { user: row, tokenHash, expiresAt };
}


async function consumeNonce(env, nonce, nowS) {
  if (typeof nonce !== "string" || nonce.length > 100) throw new AuthError("bad_nonce", 400);
  const used = await env.DB.prepare("DELETE FROM nonces WHERE h=? AND expires_at>? RETURNING h").bind(await sha256Hex(nonce), nowS).first();
  if (!used) throw new AuthError("bad_nonce", 400);
}
async function upsertUser(env, claims, nowS) {
  const name = cleanText(claims.name || claims.given_name || claims.email.split("@")[0], 60);
  const user = await env.DB.prepare(
    `INSERT INTO users(id,google_sub,email,name,display_name,avatar_url,created_at,last_login) VALUES(?,?,?,?,?,?,?,?)
     ON CONFLICT(google_sub) DO UPDATE SET email=excluded.email, name=excluded.name, display_name=excluded.display_name, avatar_url=excluded.avatar_url, last_login=excluded.last_login
     RETURNING id,email,name,display_name,avatar_url,role,banned`
  ).bind(crypto.randomUUID(), claims.sub, claims.email.toLowerCase(), name, name, cleanAvatar(claims.picture), nowS, nowS).first();
  if (user.banned) throw new AuthError("banned", 403);
  return user;
}
async function issueTicket(env, userId, nonce, nowS) {
  const code = PICKUP_PREFIX + randomToken(24);
  await env.DB.prepare("INSERT INTO tickets(nonce_h,pickup_h,user_id,expires_at) VALUES(?,?,?,?)").bind(
    await sha256Hex(nonce), await sha256Hex(code), userId, nowS + TICKET_TTL_S
  ).run();
  return code;
}


// Owner of the chat room (delete anyone's messages, mute). Matched by Worker
// secret/var CHAT_OWNER_EMAIL or CHAT_OWNER_SUB — never hardcode these in the client.
export function isChatOwner(user, env) {
  if (!user) return false;
  if (user.role === "admin" || user.role === "mod") return true;
  const emails = String(env?.CHAT_OWNER_EMAIL || "").toLowerCase().split(/[,;\s]+/).filter(Boolean);
  const subs = String(env?.CHAT_OWNER_SUB || "").split(/[,;\s]+/).filter(Boolean);
  if (user.email && emails.includes(String(user.email).toLowerCase())) return true;
  if (user.google_sub && subs.includes(String(user.google_sub))) return true;
  return false;
}

export async function issueWsTicket(env, userId, nowS) {
  const ticket = WS_TICKET_PREFIX + randomToken(24);
  await env.DB.prepare("INSERT INTO ws_tickets(ticket_h,user_id,expires_at) VALUES(?,?,?)").bind(
    await sha256Hex(ticket), userId, nowS + WS_TICKET_TTL_S
  ).run();
  return { ticket, expiresAt: nowS + WS_TICKET_TTL_S };
}

const WS_TICKET_RE = /^f1t_[A-Za-z0-9_-]{32}$/;
export async function consumeWsTicket(env, ticket, nowS = Math.floor(Date.now() / 1000)) {
  if (!env?.DB || !WS_TICKET_RE.test(String(ticket || ""))) return null;
  const row = await env.DB.prepare(
    `DELETE FROM ws_tickets WHERE ticket_h=? AND expires_at>? RETURNING user_id`
  ).bind(await sha256Hex(ticket), nowS).first();
  if (!row) return null;
  const user = await env.DB.prepare(
    "SELECT id, email, name, display_name, avatar_url, role, banned, google_sub FROM users WHERE id=?"
  ).bind(row.user_id).first();
  if (!user || user.banned) return null;
  return user;
}

// ---- route handler -------------------------------------------------------
// Returns a Response for /auth/* paths. `allowedOrigin(origin, env)` is the Worker's CORS allowlist.
export async function handleAuth(req, env, { allowedOrigin, jwks = defaultJwks, now = () => Date.now() } = {}) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "");
  const nowS = Math.floor(now() / 1000);
  const origin = req.headers.get("Origin");
  const H = (extra) => corsHeaders(req, env, allowedOrigin, extra);
  const reply = (body, status = 200, extra) => new Response(JSON.stringify(body), { status, headers: H(extra) });
  const fail = (code, status = 400) => reply({ error: code }, status);

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: H() });

  const ip = req.headers.get("CF-Connecting-IP") || "anon";
  try {
    // Google redirect-mode endpoint (iOS / installed PWA). Google POSTs the ID token here (cross-site, so
    // no Origin allowlist and no cookies). The session is created on this request: returning the JWT in a
    // fragment often never reaches the page (the installed PWA reopens at its start URL). The app is sent
    // back with a short pickup code and can also collect the session by polling with the nonce it already has.
    if (path === "/auth/google/redirect") {
      if (req.method !== "POST") return fail("method_not_allowed", 405);
      const back = (target) => {
        const u = new URL(appUrl(env));
        if (target.error) u.hash = "f1auth_error=" + target.error;
        else { u.searchParams.set("f1s", target.code); u.hash = "f1s=" + target.code; }
        return new Response(null, { status: 303, headers: { Location: u.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
      };
      if (!authEnabled(env)) return back({ error: "not_configured" });
      if (!memLimit(`rd:${ip}`, 20, 60_000, now())) return back({ error: "rate_limited" });
      let cred = "";
      try {
        const fd = await req.formData();
        cred = String(fd.get("credential") || fd.get("id_token") || "");
      } catch {}
      if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(cred) || cred.length > 8192) return back({ error: "missing" });
      try {
        const claims = await verifyGoogleIdToken(cred, { clientId: env.GOOGLE_CLIENT_ID, jwks, now: now() / 1000 });
        await consumeNonce(env, claims.nonce, nowS);
        const user = await upsertUser(env, claims, nowS);
        const code = await issueTicket(env, user.id, claims.nonce, nowS);
        return back({ code });
      } catch (e) {
        if (e instanceof AuthError) return back({ error: e.code });
        throw e;
      }
    }

    if (path === "/auth/config") {
      if (req.method !== "GET") return fail("method_not_allowed", 405);
      const on = authEnabled(env);
      return reply({ enabled: on, clientId: on ? env.GOOGLE_CLIENT_ID : null, redirectUri: on ? `${url.origin}/auth/google/redirect` : null });
    }
    if (!authEnabled(env)) return fail("auth_not_configured", 503);

    if (path === "/auth/nonce") {
      if (req.method !== "POST") return fail("method_not_allowed", 405);
      if (!allowedOrigin(origin, env)) return fail("origin_not_allowed", 403);
      if (!(await dbLimit(env, `nonce:${ip}`, 30, 60, nowS))) return fail("rate_limited", 429);
      if (Math.random() < 0.02) await sweep(env, nowS);
      const nonce = randomToken(24);
      await env.DB.prepare("INSERT INTO nonces(h,expires_at) VALUES(?,?)").bind(await sha256Hex(nonce), nowS + NONCE_TTL_S).run();
      return reply({ nonce, expiresIn: NONCE_TTL_S });
    }

    if (path === "/auth/google") {
      if (req.method !== "POST") return fail("method_not_allowed", 405);
      if (!allowedOrigin(origin, env)) return fail("origin_not_allowed", 403);
      if (!(await dbLimit(env, `login:${ip}`, 10, 60, nowS))) return fail("rate_limited", 429);
      let body;
      try {
        const raw = await req.text();
        if (raw.length > 8192) return fail("too_large", 413);
        body = JSON.parse(raw);
      } catch { return fail("bad_request"); }
      const claims = await verifyGoogleIdToken(body?.credential, { clientId: env.GOOGLE_CLIENT_ID, jwks, now: now() / 1000 });
      await consumeNonce(env, claims.nonce, nowS);
      const user = await upsertUser(env, claims, nowS);
      const sess = await createSession(env, user.id, req.headers.get("User-Agent"), nowS);
      return reply({ token: sess.token, expiresAt: sess.expiresAt, user: publicUser(user) });
    }

    if (path === "/auth/claim") {
      if (req.method !== "POST") return fail("method_not_allowed", 405);
      if (!allowedOrigin(origin, env)) return fail("origin_not_allowed", 403);
      if (!(await dbLimit(env, `claim:${ip}`, 30, 60, nowS))) return fail("rate_limited", 429);
      let body;
      try { body = await req.json(); } catch { return fail("bad_request"); }
      const code = typeof body?.code === "string" ? body.code : "";
      const nonce = typeof body?.nonce === "string" ? body.nonce : "";
      if (code && !/^f1c_[A-Za-z0-9_-]{32}$/.test(code)) return fail("bad_request");
      if (!code && (!nonce || nonce.length > 100)) return fail("bad_request");
      const h = await sha256Hex(code || nonce);
      const row = await env.DB.prepare(
        "SELECT user_id, expires_at FROM tickets WHERE " + (code ? "pickup_h=?" : "nonce_h=?")
      ).bind(h).first();
      if (!row || row.expires_at <= nowS) return fail("pending", 404);
      const user = await env.DB.prepare(
        "SELECT id,email,name,display_name,avatar_url,role,banned FROM users WHERE id=?"
      ).bind(row.user_id).first();
      if (!user || user.banned) throw new AuthError("banned", 403);
      const sess = await createSession(env, user.id, req.headers.get("User-Agent"), nowS);
      return reply({ token: sess.token, expiresAt: sess.expiresAt, user: publicUser(user) });
    }

    if (path === "/auth/me") {
      if (req.method !== "GET") return fail("method_not_allowed", 405);
      if (!memLimit(`me:${ip}`, 120, 60_000, now())) return fail("rate_limited", 429);
      const a = await authenticate(req, env, nowS);
      if (!a) return fail("unauthorized", 401);
      return reply({ user: publicUser(a.user), expiresAt: a.expiresAt });
    }

    if (path === "/auth/ws-ticket") {
      if (req.method !== "POST") return fail("method_not_allowed", 405);
      if (!allowedOrigin(origin, env)) return fail("origin_not_allowed", 403);
      if (!authEnabled(env)) return fail("not_configured", 503);
      if (!(await dbLimit(env, `wst:${ip}`, 30, 60, nowS))) return fail("rate_limited", 429);
      const a = await authenticate(req, env, nowS);
      if (!a) return fail("unauthorized", 401);
      const t = await issueWsTicket(env, a.user.id, nowS);
      return reply({ ticket: t.ticket, expiresAt: t.expiresAt, ttl: WS_TICKET_TTL_S });
    }

    if (path === "/auth/logout") {
      if (req.method !== "POST") return fail("method_not_allowed", 405);
      if (!memLimit(`out:${ip}`, 30, 60_000, now())) return fail("rate_limited", 429);
      const a = await authenticate(req, env, nowS);
      if (a) {
        let all = false;
        try { all = (await req.json())?.all === true; } catch {}
        await (all
          ? env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(a.user.id)
          : env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(a.tokenHash)).run();
      }
      return reply({ ok: true });
    }
    return fail("not_found", 404);
  } catch (e) {
    if (e instanceof AuthError) return fail(e.code, e.status);
    console.error("auth error", String(e?.message || e));
    return fail("server_error", 500);
  }
}
