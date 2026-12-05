// Accounts: "Sign in with Google" (Google Identity Services, loaded on demand) against the f1dash-live
// Worker. The session is an opaque bearer token kept in localStorage (no cookies, so it works on iOS and in
// the installed PWA). Dormant, with no UI, until the Worker reports a configured Google client ID.
import { RELAY } from "./live.js";

const KEY = "f1dash-auth-v1";        // { token, expiresAt, user }
const NONCE_KEY = "f1dash-auth-nonce"; // { nonce, t } kept across the redirect round trip
const GSI = "https://accounts.google.com/gsi/client";
const listeners = new Set();
let session = null;                  // { token, expiresAt, user } | null
let cfg = null;                      // { enabled, clientId, redirectUri }
let gsiReady = null;
let nonceAt = 0;
let nonceVal = "";

// ---- public API (the future chat panel uses this) --------------------------
export const auth = {
  get user() { return session?.user || null; },
  get token() { return session?.token || null; },
  get enabled() { return !!cfg?.enabled; },
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  signOut: () => signOut(),
};
const emit = () => { for (const fn of listeners) try { fn(auth.user); } catch {} document.dispatchEvent(new CustomEvent("f1auth:change", { detail: { user: auth.user } })); };

// ---- storage ---------------------------------------------------------------
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "null");
    if (s?.token && s.user && s.expiresAt * 1000 > Date.now()) return s;
  } catch {}
  return null;
}
const save = (s) => { try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); } catch {} };

// ---- environment -----------------------------------------------------------
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = () => navigator.standalone === true || ["standalone", "fullscreen", "minimal-ui"].some((m) => matchMedia(`(display-mode: ${m})`).matches);
// Google requires redirect mode on iOS (ITP breaks the popup), and popups are unreliable in installed PWAs.
const useRedirect = () => isIOS() || isStandalone();

// ---- network ---------------------------------------------------------------
async function api(path, { method = "GET", body, token } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(`${RELAY}${path}`, {
      method, signal: ctl.signal, cache: "no-store",
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, ...j };
  } finally { clearTimeout(t); }
}

// ---- UI --------------------------------------------------------------------
let root, btn, pop, msgEl;
const ERR = {
  bad_nonce: "That sign-in expired. Please try again.",
  expired: "That sign-in expired. Please try again.",
  email_unverified: "Your Google email isn't verified.",
  banned: "This account can't sign in.",
  rate_limited: "Too many attempts. Wait a minute and try again.",
  not_configured: "Sign-in isn't available yet.",
  auth_not_configured: "Sign-in isn't available yet.",
  mismatch: "That sign-in couldn't be verified. Please try again.",
};
const errText = (code) => ERR[code] || "Sign-in failed. Please try again.";

const SVG_USER = '<svg class="auth-ico" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="8" cy="5.5" r="2.8"/><path d="M2.6 14c.6-2.7 2.8-4.2 5.4-4.2s4.8 1.5 5.4 4.2"/></svg>';
const initial = (u) => (u?.name || u?.email || "?").trim().charAt(0).toUpperCase();

function avatar(u, cls = "auth-avatar") {
  const wrap = document.createElement("span");
  wrap.className = cls;
  wrap.textContent = initial(u);
  if (u?.avatar) {
    const img = new Image();
    img.className = cls; img.alt = ""; img.width = img.height = 40; img.referrerPolicy = "no-referrer"; img.decoding = "async";
    img.onload = () => wrap.replaceWith(img);
    img.src = u.avatar;
  }
  return wrap;
}

function build() {
  root = document.createElement("div");
  root.className = "auth"; root.id = "auth"; root.hidden = true;
  root.innerHTML = `<button id="auth-btn" class="auth-btn" type="button" popovertarget="auth-pop" aria-haspopup="dialog" aria-expanded="false" aria-controls="auth-pop"></button>
    <div id="auth-pop" class="auth-pop" popover="auto" role="dialog" aria-label="Account" hidden></div>`;
  btn = root.querySelector("#auth-btn"); pop = root.querySelector("#auth-pop");
  const host = document.querySelector(".top-actions") || document.querySelector(".top");
  const layers = host?.querySelector(".layers");
  layers ? layers.after(root) : host?.append(root);

  const hasPopover = Object.hasOwn(HTMLElement.prototype, "popover");
  const hasAnchor = typeof CSS !== "undefined" && CSS.supports("position-area: block-end");
  const place = () => {
    if (!hasPopover || hasAnchor) return;
    const r = btn.getBoundingClientRect();
    pop.style.top = `${Math.round(r.bottom + 6)}px`;
    pop.style.right = `${Math.round(document.documentElement.clientWidth - r.right)}px`;
    pop.style.left = "auto";
  };
  const onOpen = (on) => { btn.setAttribute("aria-expanded", String(on)); if (on) { place(); if (!session) prepareSignIn(); } };
  if (hasPopover) {
    pop.removeAttribute("hidden");
    pop.addEventListener("toggle", (ev) => onOpen(ev.newState === "open"));
    addEventListener("resize", () => { if (pop.matches(":popover-open")) place(); });
  } else {
    pop.removeAttribute("popover"); btn.removeAttribute("popovertarget");
    const open = (v) => { pop.hidden = !v; onOpen(v); };
    btn.addEventListener("click", (ev) => { ev.stopPropagation(); open(pop.hidden); });
    pop.addEventListener("click", (ev) => ev.stopPropagation());
    document.addEventListener("click", () => open(false));
    addEventListener("keydown", (ev) => { if (ev.key === "Escape") open(false); });
  }
}
const openPop = () => { try { pop.matches?.(":popover-open") || (pop.showPopover ? pop.showPopover() : (pop.hidden = false)); } catch {} };
const closePop = () => { try { pop.hidePopover ? pop.hidePopover() : (pop.hidden = true); } catch {} };

function setMsg(text, err = false) { if (msgEl) { msgEl.textContent = text; msgEl.classList.toggle("err", err); } }
const LOADING = "Loading Google sign-in…";
// Clear the "loading" note once the button is up, but never wipe an error the user still needs to read.
const clearLoading = () => { if (msgEl?.textContent === LOADING) setMsg(""); };

function render() {
  if (!root) return;
  root.hidden = !(cfg?.enabled || session);
  root.classList.toggle("is-in", !!session);
  pop.replaceChildren();
  btn.replaceChildren();
  if (session) {
    const u = session.user;
    btn.append(avatar(u));
    const n = document.createElement("span"); n.className = "auth-name"; n.textContent = u.name || "Account"; btn.append(n);
    btn.setAttribute("aria-label", `Account: ${u.name || u.email}`); btn.title = u.email || "Account";
    const me = document.createElement("div"); me.className = "auth-me";
    me.append(avatar(u));
    const t = document.createElement("div"); t.className = "auth-me-text";
    t.innerHTML = '<span class="auth-me-name"></span><span class="auth-me-mail"></span>';
    t.firstChild.textContent = u.name || "Account"; t.lastChild.textContent = u.email || "";
    me.append(t);
    const out = document.createElement("button"); out.type = "button"; out.className = "auth-out"; out.textContent = "Sign out";
    out.addEventListener("click", () => signOut());
    const legal = document.createElement("p");
    legal.className = "auth-legal";
    legal.innerHTML = '<a href="./privacy.html">Privacy</a> · <a href="./terms.html">Terms</a>';
    pop.append(me, out, legal);
    msgEl = null;
  } else {
    btn.insertAdjacentHTML("beforeend", `${SVG_USER}<span class="auth-txt">Sign in</span>`);
    btn.setAttribute("aria-label", "Sign in with Google"); btn.title = "Sign in";
    pop.innerHTML = `<h2>Sign in to F1Dash</h2><p>An account is needed for the upcoming live chat. Google shares only your name, email and picture.</p>
      <div class="auth-gis" id="auth-gis"></div><p class="auth-msg" id="auth-msg" role="status" aria-live="polite"></p>
      <p class="auth-legal"><a href="./privacy.html">Privacy</a> · <a href="./terms.html">Terms</a></p>`;
    msgEl = pop.querySelector("#auth-msg");
  }
}

// ---- Google Identity Services ---------------------------------------------
function loadGsi() {
  gsiReady ||= new Promise((resolve, reject) => {
    if (window.google?.accounts?.id) return resolve();
    const s = document.createElement("script");
    s.src = GSI; s.async = true; s.defer = true;
    s.onload = () => resolve(); s.onerror = () => { gsiReady = null; reject(new Error("gsi")); };
    document.head.append(s);
  });
  return gsiReady;
}

async function freshNonce() {
  const r = await api("/auth/nonce", { method: "POST", body: {} });
  if (!r.ok || !r.nonce) throw new Error(r.error || "nonce");
  nonceVal = r.nonce; nonceAt = Date.now();
  // Remember it so the page can check the redirect response belongs to this browser.
  try { localStorage.setItem(NONCE_KEY, JSON.stringify({ nonce: r.nonce, t: nonceAt })); } catch {}
  return r.nonce;
}

let preparing = false;
async function prepareSignIn() {
  const box = pop.querySelector("#auth-gis");
  if (!box || preparing || !cfg?.enabled) return;
  if (box.childElementCount && Date.now() - nonceAt < 20 * 60_000) return; // button still valid
  preparing = true;
  if (!msgEl?.textContent) setMsg(LOADING);
  try {
    const [, nonce] = await Promise.all([loadGsi(), freshNonce()]);
    const redirect = useRedirect();
    const opts = { client_id: cfg.clientId, nonce, ux_mode: redirect ? "redirect" : "popup", auto_select: false, itp_support: true };
    if (redirect) opts.login_uri = cfg.redirectUri; else opts.callback = (resp) => exchange(resp.credential);
    google.accounts.id.initialize(opts);
    box.replaceChildren();
    // GIS clips the label if the iframe is wider than its box (common on a phone).
    // Wait a frame so the open popover has a real width, then size the button to fit.
    await new Promise((r) => requestAnimationFrame(r));
    const w = Math.max(200, Math.min(400, Math.floor(box.getBoundingClientRect().width) || 240));
    google.accounts.id.renderButton(box, { type: "standard", theme: "filled_black", size: "large", shape: "pill", text: "continue_with", logo_alignment: "left", width: w });
    clearLoading();
  } catch {
    setMsg("Couldn't reach Google sign-in. Check your connection and try again.", true);
  } finally { preparing = false; }
}

// ---- sign in / out ---------------------------------------------------------
const jwtNonce = (jwt) => { try { return JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).nonce; } catch { return null; } };

async function exchange(credential) {
  setMsg("Signing in…");
  try {
    const r = await api("/auth/google", { method: "POST", body: { credential } });
    if (!r.ok) { setMsg(errText(r.error), true); nonceAt = 0; return; }
    session = { token: r.token, expiresAt: r.expiresAt, user: r.user };
    save(session);
    try { localStorage.removeItem(NONCE_KEY); } catch {}
    render(); emit(); closePop();
  } catch {
    setMsg("Couldn't reach the server. Try again.", true);
  }
}

async function signOut() {
  const s = session;
  session = null; save(null);
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch {}
  render(); emit(); closePop();
  if (s) api("/auth/logout", { method: "POST", body: {}, token: s.token }).catch(() => {});
}

// Back from Google's redirect flow: the token (or an error) is in the URL fragment; strip it right away.
async function handleRedirectReturn() {
  const m = /^#(f1auth|f1auth_error)=(.*)$/.exec(location.hash);
  if (!m) return false;
  history.replaceState(null, "", location.pathname + location.search);
  if (m[1] === "f1auth_error") { render(); openPop(); setMsg(errText(m[2]), true); return true; }
  const saved = (() => { try { return JSON.parse(localStorage.getItem(NONCE_KEY) || "null"); } catch { return null; } })();
  if (!saved || !saved.nonce || jwtNonce(m[2]) !== saved.nonce) { render(); openPop(); setMsg(errText("mismatch"), true); return true; }
  await exchange(m[2]);
  return true;
}

async function validate() {
  if (!session) return;
  try {
    const r = await api("/auth/me", { token: session.token });
    if (r.status === 401) { session = null; save(null); render(); emit(); return; }
    if (r.ok) { session = { ...session, user: r.user, expiresAt: r.expiresAt }; save(session); render(); }
  } catch { /* offline: keep the cached session */ }
}

// ---- boot ------------------------------------------------------------------
async function boot() {
  session = load();
  build();
  render();
  if (session) emit();
  try {
    const c = await api("/auth/config");
    cfg = c.ok ? c : null;
  } catch { cfg = null; }
  render();
  await handleRedirectReturn();
  validate();
}
boot();
