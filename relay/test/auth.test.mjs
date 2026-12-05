import test from "node:test";
import assert from "node:assert/strict";
import { handleAuth, verifyGoogleIdToken, createJwksProvider, b64urlEncode, AuthError, authEnabled, authenticate } from "../src/auth.js";
import { makeDB } from "./d1shim.mjs";

const CLIENT_ID = "1234567890-abcdefg.apps.googleusercontent.com";
const ORIGIN = "https://timothyrmccaslin-sys.github.io";
const te = new TextEncoder();

async function makeKey(kid) {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { kid, priv: pair.privateKey, jwk: { ...jwk, kid, alg: "RS256", use: "sig" } };
}
async function sign(key, payload, header = {}) {
  const h = b64urlEncode(te.encode(JSON.stringify({ alg: "RS256", kid: key.kid, typ: "JWT", ...header })));
  const p = b64urlEncode(te.encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.priv, te.encode(`${h}.${p}`)));
  return `${h}.${p}.${b64urlEncode(sig)}`;
}
const NOW = 1_800_000_000;
const claims = (o = {}) => ({ iss: "https://accounts.google.com", aud: CLIENT_ID, sub: "108", email: "Fan@Example.com", email_verified: true,
  name: "Fan Person", picture: "https://lh3.googleusercontent.com/a/abc", iat: NOW - 10, exp: NOW + 3000, nonce: "n1", ...o });

function jwksFor(keys, counter = { n: 0 }) {
  const fetchImpl = async () => { counter.n++; return new Response(JSON.stringify({ keys: keys.map((k) => k.jwk) }), { headers: { "Cache-Control": "public, max-age=600" } }); };
  return { provider: createJwksProvider(fetchImpl, "https://jwks.test", () => NOW * 1000), counter };
}
const allowedOrigin = (o, env) => o === ORIGIN;
const env = () => ({ DB: makeDB(), GOOGLE_CLIENT_ID: CLIENT_ID });

async function call(e, jwks, method, path, { body, token, origin = ORIGIN, headers = {}, raw } = {}) {
  const h = { ...headers };
  if (origin) h.Origin = origin;
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h["Content-Type"] = "application/json";
  const req = new Request(`https://relay.test${path}`, { method, headers: h, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  return handleAuth(req, e, { allowedOrigin, jwks, now: () => NOW * 1000 });
}
async function nonce(e, jwks) { return (await (await call(e, jwks, "POST", "/auth/nonce")).json()).nonce; }

test("verify: accepts a valid token and rejects each bad claim", async () => {
  const k = await makeKey("k1");
  const { provider } = jwksFor([k]);
  const ok = await verifyGoogleIdToken(await sign(k, claims()), { clientId: CLIENT_ID, jwks: provider, now: NOW });
  assert.equal(ok.sub, "108");
  const bad = async (payload, code, header, kk = k) => {
    await assert.rejects(verifyGoogleIdToken(await sign(kk, payload, header), { clientId: CLIENT_ID, jwks: provider, now: NOW }), (e) => e instanceof AuthError && e.code === code, code);
  };
  await bad(claims({ aud: "other.apps.googleusercontent.com" }), "bad_audience");
  await bad(claims({ iss: "https://evil.example" }), "bad_issuer");
  await bad(claims({ exp: NOW - 500 }), "expired");
  await bad(claims({ iat: NOW + 1000 }), "bad_iat");
  await bad(claims({ email_verified: false }), "email_unverified");
  await bad(claims({ sub: "" }), "bad_token");
  await bad(claims(), "bad_token", { alg: "none" });
  await bad(claims(), "unknown_key", {}, await makeKey("not-published"));
  // accepted variants
  await verifyGoogleIdToken(await sign(k, claims({ iss: "accounts.google.com", email_verified: "true" })), { clientId: CLIENT_ID, jwks: provider, now: NOW });
  // tampered payload fails the signature
  const t = (await sign(k, claims())).split(".");
  t[1] = b64urlEncode(te.encode(JSON.stringify(claims({ sub: "999" }))));
  await assert.rejects(verifyGoogleIdToken(t.join("."), { clientId: CLIENT_ID, jwks: provider, now: NOW }), (e) => e.code === "bad_signature");
  // signed by a different key that claims the same kid
  const imposter = await makeKey("k1");
  await assert.rejects(verifyGoogleIdToken(await sign(imposter, claims()), { clientId: CLIENT_ID, jwks: provider, now: NOW }), (e) => e.code === "bad_signature");
  for (const junk of ["", "a.b", "a.b.c.d", "x".repeat(5000), null, 5]) await assert.rejects(verifyGoogleIdToken(junk, { clientId: CLIENT_ID, jwks: provider, now: NOW }), AuthError);
});

test("JWKS: cached, refetched once on an unknown kid (key rotation), forced refetch is throttled", async () => {
  const a = await makeKey("a"), b = await makeKey("b");
  const live = [a];
  const counter = { n: 0 };
  let t = NOW * 1000;
  const fetchImpl = async () => { counter.n++; return new Response(JSON.stringify({ keys: live.map((k) => k.jwk) }), { headers: { "Cache-Control": "max-age=600" } }); };
  const provider = createJwksProvider(fetchImpl, "https://jwks.test", () => t);
  const v = async (k) => verifyGoogleIdToken(await sign(k, claims()), { clientId: CLIENT_ID, jwks: provider, now: NOW });
  await v(a); await v(a); await v(a);
  assert.equal(counter.n, 1);
  live.push(b); t += 61_000;               // Google rotated in key b
  await v(b);
  assert.equal(counter.n, 2);
  await assert.rejects(v(await makeKey("zzz")));
  await assert.rejects(v(await makeKey("yyy")));  // unknown kid again within a minute of the last forced fetch: throttled
  assert.equal(counter.n, 2);
  t += 61_000;
  await assert.rejects(v(await makeKey("xxx")));
  assert.equal(counter.n, 3);
});

test("config is dormant without client id / DB", async () => {
  const { provider } = jwksFor([]);
  const off = { DB: makeDB() };
  assert.equal(authEnabled(off), false);
  let r = await call(off, provider, "GET", "/auth/config");
  assert.deepEqual(await r.json(), { enabled: false, clientId: null, redirectUri: null });
  r = await call(off, provider, "POST", "/auth/google", { body: { credential: "a.b.c" } });
  assert.equal(r.status, 503);
  assert.equal((await call({ GOOGLE_CLIENT_ID: CLIENT_ID }, provider, "GET", "/auth/config").then((x) => x.json())).enabled, false);
  assert.equal((await call({ DB: makeDB(), GOOGLE_CLIENT_ID: "not-a-client-id" }, provider, "GET", "/auth/config").then((x) => x.json())).enabled, false);
  const on = await call(env(), provider, "GET", "/auth/config").then((x) => x.json());
  assert.equal(on.enabled, true); assert.equal(on.clientId, CLIENT_ID);
  assert.equal(on.redirectUri, "https://relay.test/auth/google/redirect");
});

test("sign-in, me, logout round trip; token is stored hashed; nonce is one-time", async () => {
  const k = await makeKey("k1"); const { provider } = jwksFor([k]); const e = env();
  const n = await nonce(e, provider);
  const cred = await sign(k, claims({ nonce: n }));
  let r = await call(e, provider, "POST", "/auth/google", { body: { credential: cred } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  const s = await r.json();
  assert.match(s.token, /^f1s_[A-Za-z0-9_-]{43}$/);
  assert.equal(s.user.email, "fan@example.com"); assert.equal(s.user.name, "Fan Person"); assert.equal(s.user.role, "user");
  const stored = e.DB.raw.prepare("SELECT token_hash FROM sessions").all();
  assert.equal(stored.length, 1);
  assert.notEqual(stored[0].token_hash, s.token); assert.equal(stored[0].token_hash.length, 64);
  assert.ok(!JSON.stringify(e.DB.raw.prepare("SELECT * FROM sessions").all()).includes(s.token));
  // replaying the same ID token fails: nonce consumed
  r = await call(e, provider, "POST", "/auth/google", { body: { credential: cred } });
  assert.equal(r.status, 400); assert.equal((await r.json()).error, "bad_nonce");
  // me
  r = await call(e, provider, "GET", "/auth/me", { token: s.token });
  assert.equal(r.status, 200); assert.equal((await r.json()).user.id, s.user.id);
  assert.equal((await call(e, provider, "GET", "/auth/me", { token: "f1s_" + "A".repeat(43) })).status, 401);
  assert.equal((await call(e, provider, "GET", "/auth/me")).status, 401);
  // logout revokes
  r = await call(e, provider, "POST", "/auth/logout", { token: s.token });
  assert.equal(r.status, 200);
  assert.equal((await call(e, provider, "GET", "/auth/me", { token: s.token })).status, 401);
  assert.equal(e.DB.raw.prepare("SELECT count(*) c FROM sessions").get().c, 0);
});

test("missing / unknown / expired nonce and bad tokens are refused", async () => {
  const k = await makeKey("k1"); const { provider } = jwksFor([k]); const e = env();
  for (const claim of [claims({ nonce: undefined }), claims({ nonce: "never-issued" })]) {
    const r = await call(e, provider, "POST", "/auth/google", { body: { credential: await sign(k, claim) } });
    assert.equal(r.status, 400); assert.equal((await r.json()).error, "bad_nonce");
  }
  const n = await nonce(e, provider);
  e.DB.raw.prepare("UPDATE nonces SET expires_at=?").run(NOW - 1);
  assert.equal((await call(e, provider, "POST", "/auth/google", { body: { credential: await sign(k, claims({ nonce: n })) } })).status, 400);
  const n2 = await nonce(e, provider);
  assert.equal((await call(e, provider, "POST", "/auth/google", { body: { credential: await sign(k, claims({ nonce: n2, aud: "x.apps.googleusercontent.com" })) } })).status, 401);
  assert.equal((await call(e, provider, "POST", "/auth/google", { raw: "not json" })).status, 400);
  assert.equal((await call(e, provider, "POST", "/auth/google", { body: { credential: 5 } })).status, 400);
  assert.equal(e.DB.raw.prepare("SELECT count(*) c FROM users").get().c, 0);
});

test("upsert keeps one user per Google account; banned users cannot sign in or use a session", async () => {
  const k = await makeKey("k1"); const { provider } = jwksFor([k]); const e = env();
  const login = async (o) => call(e, provider, "POST", "/auth/google", { body: { credential: await sign(k, claims({ nonce: await nonce(e, provider), ...o })) } });
  const a = await (await login()).json();
  const b = await (await login({ name: "New Name", picture: "javascript:alert(1)" })).json();
  assert.equal(a.user.id, b.user.id);
  assert.equal(b.user.name, "New Name");
  const row = e.DB.raw.prepare("SELECT * FROM users").get();
  assert.equal(row.name, "New Name"); assert.equal(row.display_name, "New Name"); assert.equal(row.avatar_url, "");
  // Existing sessions see the new profile on the next /auth/me (no new token needed).
  const me = await (await call(e, provider, "GET", "/auth/me", { token: a.token })).json();
  assert.equal(me.user.name, "New Name");
  assert.equal(e.DB.raw.prepare("SELECT count(*) c FROM sessions").get().c, 2);
  e.DB.raw.prepare("UPDATE users SET banned=1").run();
  assert.equal((await call(e, provider, "GET", "/auth/me", { token: a.token })).status, 401);
  const r = await login();
  assert.equal(r.status, 403); assert.equal((await r.json()).error, "banned");
  // a different Google account is a different user
  e.DB.raw.prepare("UPDATE users SET banned=0").run();
  await login({ sub: "209", email: "other@example.com" });
  assert.equal(e.DB.raw.prepare("SELECT count(*) c FROM users").get().c, 2);
});

test("sessions: capped at 10 per user, expire, and slide forward", async () => {
  const k = await makeKey("k1"); const { provider } = jwksFor([k]); const e = env();
  let first;
  for (let i = 0; i < 12; i++) {
    const r = await (await call(e, provider, "POST", "/auth/google", { body: { credential: await sign(k, claims({ nonce: await nonce(e, provider) })) }, headers: { "CF-Connecting-IP": `10.0.0.${i}` } })).json();
    first ||= r;
  }
  assert.equal(e.DB.raw.prepare("SELECT count(*) c FROM sessions").get().c, 10);
  assert.equal((await call(e, provider, "GET", "/auth/me", { token: first.token })).status, 401); // oldest pushed out
  // sliding expiry
  const live = await (await call(e, provider, "POST", "/auth/google", { body: { credential: await sign(k, claims({ nonce: await nonce(e, provider) })) }, headers: { "CF-Connecting-IP": "10.9.9.9" } })).json();
  e.DB.raw.prepare("UPDATE sessions SET expires_at=? WHERE expires_at=?").run(NOW + 86400, live.expiresAt);
  const me = await (await call(e, provider, "GET", "/auth/me", { token: live.token })).json();
  assert.equal(me.expiresAt, NOW + 30 * 86400);
  // expiry
  e.DB.raw.prepare("UPDATE sessions SET expires_at=?").run(NOW - 1);
  assert.equal((await call(e, provider, "GET", "/auth/me", { token: live.token })).status, 401);
});

test("logout {all:true} revokes every session of that user", async () => {
  const k = await makeKey("k1"); const { provider } = jwksFor([k]); const e = env();
  const mk = async (ip) => (await (await call(e, provider, "POST", "/auth/google", { body: { credential: await sign(k, claims({ nonce: await nonce(e, provider) })) }, headers: { "CF-Connecting-IP": ip } })).json()).token;
  const t1 = await mk("1.1.1.1"), t2 = await mk("1.1.1.2");
  await call(e, provider, "POST", "/auth/logout", { token: t1, body: { all: true } });
  assert.equal((await call(e, provider, "GET", "/auth/me", { token: t2 })).status, 401);
});

test("CORS allowlist and origin enforcement", async () => {
  const { provider } = jwksFor([]); const e = env();
  let r = await call(e, provider, "OPTIONS", "/auth/me");
  assert.equal(r.status, 204);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.match(r.headers.get("Access-Control-Allow-Headers"), /Authorization/);
  r = await call(e, provider, "OPTIONS", "/auth/me", { origin: "https://evil.example" });
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), null);
  for (const p of ["/auth/google", "/auth/nonce"]) {
    r = await call(e, provider, "POST", p, { origin: "https://evil.example", body: {} });
    assert.equal(r.status, 403);
    r = await call(e, provider, "POST", p, { origin: null, body: {} });   // no Origin header (non-browser) is also refused
    assert.equal(r.status, 403);
  }
  r = await call(e, provider, "GET", "/auth/me", { origin: "https://evil.example" });
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal((await call(e, provider, "GET", "/auth/nope")).status, 404);
  assert.equal((await call(e, provider, "GET", "/auth/google")).status, 405);
});

test("rate limiting: sign-in and nonce are limited per IP per minute", async () => {
  const { provider } = jwksFor([]); const e = env();
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await call(e, provider, "POST", "/auth/google", { body: { credential: "a.b.c" }, headers: { "CF-Connecting-IP": "9.9.9.9" } })).status);
  assert.equal(codes.filter((c) => c === 429).length, 2);
  assert.equal((await call(e, provider, "POST", "/auth/google", { body: { credential: "a.b.c" }, headers: { "CF-Connecting-IP": "9.9.9.8" } })).status, 400);
  const n = [];
  for (let i = 0; i < 32; i++) n.push((await call(e, provider, "POST", "/auth/nonce", { headers: { "CF-Connecting-IP": "8.8.8.8" } })).status);
  assert.equal(n.filter((c) => c === 429).length, 2);
});

test("redirect-mode creates the user and returns a short pickup code, not the ID token", async () => {
  const k = await makeKey("k1"); const { provider } = jwksFor([k]); const e = env();
  const post = (cred, ip = "7.7.7.7") => {
    const fd = new URLSearchParams(); if (cred !== undefined) fd.set("credential", cred); fd.set("g_csrf_token", "x");
    return handleAuth(new Request("https://relay.test/auth/google/redirect", { method: "POST", body: fd, headers: { Origin: "https://accounts.google.com", "CF-Connecting-IP": ip } }), e, { allowedOrigin, jwks: provider, now: () => NOW * 1000 });
  };
  let r = await post("not a token");
  assert.match(r.headers.get("Location"), /#f1auth_error=missing$/);
  r = await post(undefined);
  assert.match(r.headers.get("Location"), /f1auth_error=missing$/);
  const off = { DB: e.DB };
  r = await handleAuth(new Request("https://relay.test/auth/google/redirect", { method: "POST", body: new URLSearchParams({ credential: "a.b.c" }) }), off, { allowedOrigin, jwks: provider, now: () => NOW * 1000 });
  assert.match(r.headers.get("Location"), /f1auth_error=not_configured$/);
  assert.equal((await call(e, provider, "GET", "/auth/google/redirect")).status, 405);

  const n = await nonce(e, provider);
  r = await post(await sign(k, claims({ nonce: n })));
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("Referrer-Policy"), "no-referrer");
  const loc = new URL(r.headers.get("Location"));
  assert.equal(loc.origin + loc.pathname, "https://timothyrmccaslin-sys.github.io/F1Dash/");
  const code = loc.searchParams.get("f1s");
  assert.equal(code, loc.hash.replace(/^#f1s=/, ""));
  assert.match(code, /^f1c_[A-Za-z0-9_-]{32}$/);
  assert.ok(!r.headers.get("Location").includes(n));
  assert.equal(e.DB.raw.prepare("SELECT count(*) c FROM users").get().c, 1);
  assert.equal(e.DB.raw.prepare("SELECT count(*) c FROM sessions").get().c, 0); // session is issued on claim

  // claim by pickup code (the return URL reached the page)
  r = await call(e, provider, "POST", "/auth/claim", { body: { code } });
  assert.equal(r.status, 200);
  const a = await r.json();
  assert.match(a.token, /^f1s_/);
  assert.equal(a.user.email, "fan@example.com");
  assert.equal((await call(e, provider, "GET", "/auth/me", { token: a.token })).status, 200);

  // the same ticket can be claimed again with the original nonce (installed PWA that never saw the return URL)
  r = await call(e, provider, "POST", "/auth/claim", { body: { nonce: n } });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.notEqual(b.token, a.token);
  assert.equal(b.user.id, a.user.id);
  assert.equal(e.DB.raw.prepare("SELECT count(*) c FROM sessions").get().c, 2);

  // a nonce that has not finished at Google yet is "pending", so the page can poll
  const n2 = await nonce(e, provider);
  r = await call(e, provider, "POST", "/auth/claim", { body: { nonce: n2 } });
  assert.equal(r.status, 404);
  assert.equal((await r.json()).error, "pending");

  // a bad token on the redirect is an error, not a user row
  r = await post(await sign(k, claims({ nonce: await nonce(e, provider), aud: "x.apps.googleusercontent.com" })), "7.7.7.8");
  assert.match(r.headers.get("Location"), /f1auth_error=bad_audience/);

  // OpenID Connect form_post (our on-brand button) sends id_token instead of GIS's credential
  const n3 = await nonce(e, provider);
  const fd = new URLSearchParams({ id_token: await sign(k, claims({ nonce: n3 })) });
  r = await handleAuth(new Request("https://relay.test/auth/google/redirect", { method: "POST", body: fd, headers: { "CF-Connecting-IP": "7.7.7.9" } }), e, { allowedOrigin, jwks: provider, now: () => NOW * 1000 });
  const loc3 = new URL(r.headers.get("Location"));
  assert.match(loc3.searchParams.get("f1s"), /^f1c_/);
  r = await call(e, provider, "POST", "/auth/claim", { body: { nonce: n3 } });
  assert.equal(r.status, 200);
});

test("authenticate() helper (for the chat room) and schema constraints", async () => {
  const k = await makeKey("k1"); const { provider } = jwksFor([k]); const e = env();
  const s = await (await call(e, provider, "POST", "/auth/google", { body: { credential: await sign(k, claims({ nonce: await nonce(e, provider) })) } })).json();
  const a = await authenticate(new Request("https://x", { headers: { Authorization: `Bearer ${s.token}` } }), e, NOW);
  assert.equal(a.user.id, s.user.id);
  assert.equal(await authenticate(new Request("https://x"), e, NOW), null);
  const ins = (body) => e.DB.raw.prepare("INSERT INTO messages(user_id,body,created_at) VALUES(?,?,?)").run(s.user.id, body, NOW);
  ins("hello");
  assert.throws(() => ins(""));
  assert.throws(() => ins("x".repeat(501)));
  assert.throws(() => e.DB.raw.prepare("INSERT INTO messages(user_id,body,created_at) VALUES('nobody','hi',1)").run()); // FK to users
  assert.throws(() => e.DB.raw.prepare("UPDATE users SET role='root'").run());
});
