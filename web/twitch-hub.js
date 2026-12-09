// One shared, anonymous, read-only Twitch chat connection for the whole site. The right-side chat drawer and the
// Chat Race game both use it, so the page never opens two sockets to the same channel.
//
// Lazy: nothing connects until someone asks for chat (wantChat). Backoff lives in TwitchChat. Battery: while the page
// is hidden the socket is paused (closed, no reconnects) and it reconnects when the page is shown again.
import { TwitchChat, normalizeChannel } from "./twitch.js";

export const DEFAULT_CHANNEL = "thir13n";
export const K_CHANNEL = "f1dash-twitch-channel";

const wants = new Set();          // who needs chat: "drawer", "game", ...
const msgSubs = new Set();
const statusSubs = new Set();
let client = null;
let paused = false;
let status = { state: "idle", channel: "", text: "Not connected" };

export function savedChannel() {
  let v = "";
  try { v = localStorage.getItem(K_CHANNEL) || ""; } catch {}
  return normalizeChannel(v) || DEFAULT_CHANNEL;
}

function getClient() {
  if (client) return client;
  client = new TwitchChat({
    onStatus: (s) => { status = s; for (const f of statusSubs) f(s); },
    onMessage: (m) => { for (const f of msgSubs) f(m); },
  });
  return client;
}

function sync() {
  const c = getClient();
  const ch = savedChannel();
  if (!wants.size) { if (c.want) c.disconnect(); return; }
  if (paused) { c.pause(); return; }
  if (c.want && c.channel === ch && !c.paused) return;   // already on the right channel
  c.connect(ch);
}

/** Ask for (on = true) or release (on = false) the shared connection on behalf of `who`. */
export function wantChat(who, on) {
  if (on) wants.add(who); else wants.delete(who);
  sync();
}

/** Re-check after the saved channel changed. */
export function refreshChannel() { sync(); }

export function onTwitchMessage(fn) { msgSubs.add(fn); return () => msgSubs.delete(fn); }
export function onTwitchStatus(fn) { statusSubs.add(fn); fn(status); return () => statusSubs.delete(fn); }
export function twitchStatus() { return status; }
export function chatWanted() { return wants.size > 0; }

/** A TwitchChat-shaped view for code that used to own its own client (the game). */
export function sharedChat(who) {
  return {
    connect(channel) {
      const ch = normalizeChannel(channel);
      if (ch) { try { localStorage.setItem(K_CHANNEL, ch); } catch {} }
      wants.add(who);
      sync();
      return !!ch;
    },
    disconnect() { wants.delete(who); sync(); },
    get channel() { return client?.channel || ""; },
  };
}

function setPaused(p) {
  if (p === paused) return;
  paused = p;
  sync();
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => setPaused(document.visibilityState === "hidden"));
  addEventListener("pagehide", () => setPaused(true));
  addEventListener("pageshow", () => setPaused(document.visibilityState === "hidden"));
  paused = document.visibilityState === "hidden";
}
