// Chat Race (Streamer Mode): the streamer opens a lobby, Twitch chat types !join to get a car, then a simulated race
// runs on a random circuit's map. Chat drives their cars with !push, !save and !pit. Client-side only; read-only chat.
//
//   !join  get a car (lobby only)        !push  push harder: faster, more tyre wear, more mistakes (press again = max)
//   !save  save the car: slower, less wear, fewer mistakes (steps back from push)      !pit  box at the line; the car
//   automatically gets the best tyre for the weather. Push/save stay set until changed or the car pits.
import { auth } from "./auth.js";
import { bridge } from "./bridge.js";
import { streamerOn, onStreamerChange, streamerActive } from "./prefs.js";
import { normalizeChannel, parseCommand, RateLimiter } from "./twitch.js";
import { sharedChat, refreshChannel, onTwitchStatus, onTwitchMessage } from "./twitch-hub.js";
import { RaceSim, SIM_SPEED, MAX_ENTRANTS, MIN_LAPS, MAX_LAPS, assignCar, circleLetters, typicalLapTime, defaultLaps, screenSeconds, TYRE_LABEL } from "./race-sim.js";
import { GameEngine } from "./game-engine.js";

export const DEFAULT_CHANNEL = "thir13n";
const K_CHANNEL = "f1dash-twitch-channel";
const K_COUNTDOWN = "f1dash-game-countdown";
const K_LAPS = "f1dash-game-laps";
const COUNTDOWN_DEFAULT = 60, COUNTDOWN_MIN = 15, COUNTDOWN_MAX = 300;
const BOT_NAMES = ["Ada", "Bolt", "Cruz", "Dash", "Echo", "Flux", "Gale", "Hawk"];

const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, String(v)); } catch {} },
};
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const raceClock = (s) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const onCar = (hex) => {
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.62 ? "#0b0c0e" : "#ffffff";
};

const G = {
  phase: "idle",         // idle | lobby | race | results
  panelOpen: false,
  tracks: null, entry: null, laps: 0, lapsManual: false, lapM: 0, lapTime: 0,
  countdown: Number(store.get(K_COUNTDOWN, COUNTDOWN_DEFAULT)) || COUNTDOWN_DEFAULT, endsAt: 0, cdRunning: false,
  entrants: new Map(), // login -> { id, name, n, color, bot }
  sim: null, engine: null, evIdx: 0, timers: [], chatStatus: { state: "idle", text: "Not connected" },
  limiter: new RateLimiter(), chat: null, busy: false, notice: "",
};
if (store.get(K_LAPS, "")) { G.laps = Number(store.get(K_LAPS)) || 0; G.lapsManual = G.laps > 0; }

// ---- UI --------------------------------------------------------------------
let btn, panel, hud, calls, results, help;

function build() {
  const anchor = $("streamer-btn");
  btn = document.createElement("button");
  btn.id = "game-btn"; btn.className = "streamer-btn game-btn"; btn.type = "button"; btn.hidden = true;
  btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-controls", "game-panel");
  btn.title = "Chat Race: viewers join from Twitch chat";
  btn.innerHTML = '<svg class="st-ico" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14V2.5M3 3h8.5l-1.6 2.6L11.5 8H3"/></svg><span class="st-txt">Race</span>';
  anchor.after(btn);
  const stage = document.querySelector(".stage");
  panel = document.createElement("section");
  panel.id = "game-panel"; panel.className = "game-panel"; panel.hidden = true; panel.setAttribute("aria-label", "Chat Race");
  hud = document.createElement("div");
  hud.id = "game-hud"; hud.className = "game-hud"; hud.hidden = true;
  calls = document.createElement("div");
  calls.id = "game-callouts"; calls.className = "game-callouts"; calls.setAttribute("role", "status"); calls.setAttribute("aria-live", "polite");
  help = document.createElement("details");
  help.id = "game-help"; help.className = "game-help"; help.open = !matchMedia("(max-width: 600px)").matches; help.hidden = true;
  help.innerHTML = `<summary>Chat commands</summary>
    <dl>
      <dt>!join</dt><dd>Get a car (lobby only)</dd>
      <dt>!push</dt><dd>Faster, but tyres wear quicker and mistakes are likelier. Stays on until !save or a pit stop</dd>
      <dt>!save</dt><dd>Slower, saves tyres, fewer mistakes. From push it goes back to steady</dd>
      <dt>!pit</dt><dd>Box at the line for fresh tyres, chosen for the weather. Costs about 20 s</dd>
    </dl>
    <p class="gm-fine">The lobby never starts a countdown by itself. The streamer presses Start countdown (then the race starts when it ends, with at least 2 drivers) or Start race.</p>`;
  results = document.createElement("div");
  results.id = "game-results"; results.className = "game-results"; results.hidden = true;
  results.setAttribute("role", "dialog"); results.setAttribute("aria-modal", "false"); results.setAttribute("aria-labelledby", "gr-title");
  stage.append(panel, hud, calls, help, results);
  btn.addEventListener("click", () => { G.panelOpen = !G.panelOpen; if (G.panelOpen && G.phase === "idle") openLobby(); renderAll(); });
  panel.addEventListener("click", onPanelClick);
  panel.addEventListener("change", onPanelChange);
  panel.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && ev.target.id === "gm-channel") { ev.preventDefault(); connect(); } });
  results.addEventListener("click", (ev) => {
    const a = ev.target.closest("[data-act]")?.dataset.act;
    if (a === "again") newLobby();
    else if (a === "close") endGame();
  });
}

function renderAll() {
  const show = !!btn && !btn.hidden;
  btn.setAttribute("aria-expanded", String(G.panelOpen && G.phase !== "race"));
  btn.setAttribute("aria-pressed", String(G.phase !== "idle"));
  renderPanel();
  renderHud();
  help.hidden = !show || G.phase === "idle" || G.phase === "results";
}

function chatBlock() {
  const ch = store.get(K_CHANNEL, DEFAULT_CHANNEL);
  const st = G.chatStatus;
  const live = st.state === "connected" || st.state === "connecting" || st.state === "reconnecting";
  return `<div class="gm-row gm-chan"><label for="gm-channel">Twitch channel</label>
      <div class="gm-inline"><span class="gm-hash" aria-hidden="true">#</span><input id="gm-channel" type="text" value="${esc(ch)}" autocomplete="off" autocapitalize="none" spellcheck="false" inputmode="text" enterkeyhint="go" maxlength="40" />
      <button type="button" data-act="${live ? "disconnect" : "connect"}" class="gm-btn">${live ? "Disconnect" : "Connect"}</button></div>
      <p class="gm-status st-${st.state}" role="status" aria-live="polite"><span class="gm-dot" aria-hidden="true"></span>${esc(st.text)}</p>
      <p class="gm-fine">Read-only: the game only reads chat. It never posts.</p></div>`;
}

function renderPanel() {
  const visible = G.panelOpen && !btn.hidden && (G.phase === "idle" || G.phase === "lobby");
  panel.hidden = !visible;
  if (!visible) return;
  const keepFocus = document.activeElement?.id;
  const caret = document.activeElement?.id === "gm-channel" ? document.activeElement.selectionStart : null;
  let h = `<header class="gm-head"><h2>Chat Race</h2><button type="button" class="gm-x" data-act="hide" aria-label="Hide panel">×</button></header>`;
  h += chatBlock();
  if (G.phase === "idle") {
    h += `<div class="gm-row"><button type="button" class="gm-btn gm-primary" data-act="lobby">Open lobby</button></div>`;
  } else {
    const secs = Math.max(0, Math.ceil((G.endsAt - Date.now()) / 1000));
    const n = G.entrants.size;
    h += `<div class="gm-row gm-track"><span class="gm-lbl">Track</span><strong id="gm-trackname">${esc(G.entry?.name || "Picking a track…")}</strong>
      <button type="button" class="gm-btn gm-small" data-act="reroll">New track</button></div>`;
    h += `<div class="gm-row gm-steppers">
      <div class="gm-step"><span class="gm-lbl" id="gm-lbl-laps">Laps</span><div class="gm-stepper" role="group" aria-labelledby="gm-lbl-laps"><button type="button" data-act="laps-" aria-label="Fewer laps">−</button><output id="gm-laps">${G.laps}</output><button type="button" data-act="laps+" aria-label="More laps">+</button></div><span class="gm-fine" id="gm-len">about ${mmss(screenSeconds(G.laps, G.lapTime || 90))} on screen</span></div>
      <div class="gm-step"><span class="gm-lbl" id="gm-lbl-cd">Countdown</span><div class="gm-stepper" role="group" aria-labelledby="gm-lbl-cd"><button type="button" data-act="cd-" aria-label="Shorter countdown">−</button><output id="gm-cd-set">${G.countdown}s</output><button type="button" data-act="cd+" aria-label="Longer countdown">+</button></div><span class="gm-fine">default ${COUNTDOWN_DEFAULT}s</span></div>
    </div>`;
    h += G.cdRunning
      ? `<div class="gm-row gm-count"><span class="gm-lbl">Race starts in</span><strong class="gm-clock" id="gm-clock">${mmss(secs)}</strong></div>`
      : `<div class="gm-row gm-count"><span class="gm-lbl">Countdown</span><strong class="gm-clock gm-clock-idle" id="gm-clock">Not started</strong></div>`;
    h += `<div class="gm-row"><span class="gm-lbl">Drivers <span id="gm-n">${n}/${MAX_ENTRANTS}</span></span><ul class="gm-chips" id="gm-chips" aria-label="Joined drivers">${[...G.entrants.values()].map((e) => `<li style="--car:#${e.color};--on-car:${onCar(e.color)}"><span class="gm-chip-c" aria-hidden="true">${esc(circleLetters(e.name))}</span>${esc(e.name)}</li>`).join("") || '<li class="gm-none">Waiting for chat to type !join</li>'}</ul></div>`;
    if (G.notice) h += `<p class="gm-notice" role="status">${esc(G.notice)}</p>`;
    h += `<div class="gm-row gm-actions"><button type="button" class="gm-btn gm-primary" data-act="start" ${n < 2 ? "disabled" : ""}>Start race</button>${G.cdRunning ? '<button type="button" class="gm-btn" data-act="cdcancel">Cancel countdown</button>' : '<button type="button" class="gm-btn" data-act="cdstart">Start countdown</button>'}<button type="button" class="gm-btn" data-act="bots">Add bots</button><button type="button" class="gm-btn" data-act="cancel">Cancel</button></div>`;
  }
  panel.innerHTML = h;
  if (keepFocus) { const el = document.getElementById(keepFocus); if (el) { el.focus({ preventScroll: true }); if (caret != null) try { el.setSelectionRange(caret, caret); } catch {} } }
}

// light updates without rebuilding the panel (keeps focus and caret)
function tickLobby() {
  if (G.phase !== "lobby" || !G.cdRunning) return;
  const secs = Math.max(0, Math.ceil((G.endsAt - Date.now()) / 1000));
  const c = $("gm-clock"); if (c) c.textContent = mmss(secs);
  if (secs <= 0) countdownDone();
}

function renderHud() {
  const show = G.phase === "race" && G.sim;
  hud.hidden = !show;
  if (!show) return;
  const s = G.sim;
  const fc = s.forecast();
  const wx = s.weather;
  const fcTxt = fc ? `${fc.to === "dry" ? "Drying" : fc.to === "wet" ? "Heavy rain" : wx === "wet" ? "Easing" : "Rain"} ${fc.laps <= 1 ? "next lap" : `in ${fc.laps} laps`}` : "";
  const key = `${s.leaderLap}|${wx}|${fcTxt}`;
  const tEl = hud.querySelector(".gh-time");
  if (tEl) tEl.textContent = raceClock(s.t);
  if (hud._key === key) return;
  hud._key = key;
  hud.innerHTML = `<div class="gh-lap"><span class="gh-k">LAP</span><strong>${Math.min(s.leaderLap, s.laps)}</strong><span class="gh-of">/ ${s.laps}</span></div>
    <div class="gh-track">${esc(G.entry?.name || "")}</div>
    <div class="gh-wx wx-${wx}" role="img" aria-label="Track is ${wx}${fcTxt ? `. Forecast: ${esc(fcTxt)}` : ""}"><span class="gh-wxi" aria-hidden="true"></span><span class="gh-wxn">${wx.toUpperCase()}</span>${fc ? `<span class="gh-fc fc-${fc.to}"><span aria-hidden="true">→</span> ${fc.to.toUpperCase()} · ${fc.laps <= 1 ? "NEXT LAP" : `${fc.laps} LAPS`}</span>` : ""}</div>
    <div class="gh-time">${raceClock(s.t)}</div>
    <button type="button" class="gm-btn gm-small gh-end" data-act="endrace">End race</button>`;
}

const CALL_KINDS = new Set(["spin", "dnf", "wide", "lockup", "pit", "forecast", "weather", "winner"]);
function callout(ev) {
  if (!CALL_KINDS.has(ev.kind)) return;
  const li = document.createElement("p");
  li.className = `gc gc-${ev.kind}`;
  li.textContent = ev.text;
  calls.append(li);
  while (calls.children.length > 4) calls.firstElementChild.remove();
  const life = ev.kind === "forecast" || ev.kind === "weather" || ev.kind === "winner" ? 6500 : 3600;
  setTimeout(() => li.remove(), life);
}

// ---- results ---------------------------------------------------------------
function showResults() {
  const r = G.sim.results();
  const podium = r.slice(0, 3);
  const order = [podium[1], podium[0], podium[2]].filter(Boolean); // 2nd, 1st, 3rd
  const winner = podium[0];
  const down = (x) => `+${G.sim.laps - x.laps} LAP${G.sim.laps - x.laps === 1 ? "" : "S"}`;
  const fmt = (x) => (x.out ? "OUT" : x.laps < G.sim.laps ? down(x) : x.finished ? raceClock(x.time) : "RUNNING");
  results.innerHTML = `<div class="gr-card">
    <p class="gr-kicker">${esc(G.entry?.name || "")} · ${G.sim.laps} laps</p>
    <h2 id="gr-title" class="gr-title">${winner ? "Winner" : "Race over"}</h2>
    ${winner ? `<div class="gr-win" style="--car:#${winner.color};--on-car:${onCar(winner.color)}"><span class="gr-circle" aria-hidden="true">${esc(circleLetters(winner.name))}</span><strong class="gr-name">${esc(winner.name)}</strong><span class="gr-time">${fmt(winner)}</span></div>` : ""}
    <ol class="gr-podium" aria-label="Podium">${order.map((x) => `<li class="p${x.pos}" style="--car:#${x.color};--on-car:${onCar(x.color)}"><span class="gr-circle sm" aria-hidden="true">${esc(circleLetters(x.name))}</span><span class="gr-pn">${esc(x.name)}</span><span class="gr-block"><b>${x.pos}</b></span></li>`).join("")}</ol>
    <ol class="gr-rest" aria-label="Rest of the field">${r.slice(3, 13).map((x) => `<li><span class="gr-n">${x.pos}</span><span class="gr-who">${esc(x.name)}</span><span class="gr-t">${fmt(x)}</span></li>`).join("")}</ol>
    <div class="gr-actions"><button type="button" class="gm-btn gm-primary" data-act="again">New lobby</button><button type="button" class="gm-btn" data-act="close">Close</button></div>
  </div>`;
  results.hidden = false;
  results.querySelector('[data-act="again"]')?.focus({ preventScroll: true });
}

// ---- chat ------------------------------------------------------------------
function onChat(m) {
  const cmd = parseCommand(m.text);
  if (!cmd) return;
  if (!G.limiter.allow(m.login, cmd, Date.now())) return;
  if (cmd === "join") return join(m.login, m.name);
  if (G.phase === "race" && G.sim) G.sim.command(m.login, cmd);
}
function join(login, name, bot = false) {
  if (G.phase !== "lobby" || G.entrants.has(login) || G.entrants.size >= MAX_ENTRANTS) return false;
  const taken = [...G.entrants.values()];
  const car = assignCar(Math.random, taken);
  G.entrants.set(login, { id: login, name: name || login, n: car.n, color: car.color, bot });
  if (G.panelOpen) renderPanel();
  return true;
}
function connect() {
  const v = ($("gm-channel")?.value ?? store.get(K_CHANNEL, DEFAULT_CHANNEL));
  const ch = normalizeChannel(v);
  if (!ch) { G.chatStatus = { state: "error", text: "Enter a Twitch channel name" }; renderPanel(); return; }
  store.set(K_CHANNEL, ch);
  chat().connect(ch);
}
function chat() {
  G.chat ||= sharedChat("game"); // shared with the chat drawer: one socket for the site
  return G.chat;
}
onTwitchStatus((s) => { G.chatStatus = s; if (G.panelOpen) renderPanel(); });
onTwitchMessage((m) => onChat(m));

// ---- lobby / race flow -----------------------------------------------------
async function pickTrack() {
  G.tracks ||= (await bridge.loadTracks?.()) || [];
  if (!G.tracks.length) return null;
  let e;
  do e = G.tracks[Math.floor(Math.random() * G.tracks.length)]; while (G.tracks.length > 1 && e.id === G.entry?.id);
  return e;
}
async function showTrack() {
  const e = await pickTrack();
  if (!e || G.phase !== "lobby") return;
  G.entry = e;
  await bridge.showTrack(e);
  const cur = bridge.current();
  const outline = cur.track?.outline || [];
  let len = 0;
  for (let i = 0; i < outline.length; i++) { const a = outline[i], b = outline[(i + 1) % outline.length]; len += Math.hypot(b[0] - a[0], b[1] - a[1]); }
  G.lapM = len || cur.track?.len || 5000;
  G.lapTime = typicalLapTime(G.lapM);
  if (!G.lapsManual) G.laps = defaultLaps(G.lapTime);
  renderPanel();
}
function openLobby() {
  if (G.phase === "race") return;
  G.phase = "lobby";
  G.entrants.clear();
  G.notice = "";
  G.cdRunning = false; // manual: viewers can !join as long as the streamer likes
  G.endsAt = 0;
  G.limiter.reset();
  results.hidden = true;
  if (!G.chat || G.chatStatus.state === "idle" || G.chatStatus.state === "error") connect();
  clearInterval(G.tick); G.tick = setInterval(tickLobby, 250);
  renderAll();
  showTrack();
}
function startCountdown() {
  if (G.phase !== "lobby" || G.cdRunning) return;
  G.cdRunning = true;
  G.endsAt = Date.now() + G.countdown * 1000;
  G.notice = "";
  renderPanel();
}
function cancelCountdown() {
  if (!G.cdRunning) return;
  G.cdRunning = false;
  G.endsAt = 0;
  G.notice = "Countdown cancelled. Viewers can keep joining.";
  renderPanel();
}
function countdownDone() {
  if (G.entrants.size >= 2) startRace();
  else { G.cdRunning = false; G.endsAt = 0; G.notice = "Countdown ended, but fewer than 2 drivers joined. The lobby stays open."; renderPanel(); }
}
function startRace() {
  if (G.phase !== "lobby" || G.entrants.size < 2 || !G.entry || !G.lapM) return;
  const cur = bridge.current();
  if (!cur.track?.outline || cur.id !== G.entry.id) { G.notice = "The map changed. Pick the track again."; G.entry = null; showTrack(); return; }
  clearInterval(G.tick);
  const entrants = [...G.entrants.values()];
  const seed = (Math.random() * 2 ** 32) >>> 0;
  G.sim = new RaceSim({ entrants, lapM: G.lapM, laps: G.laps, seed, lapTime: G.lapTime });
  G.engine = new GameEngine({ sim: G.sim, track: cur.track });
  if (!bridge.start(G.engine, G.entry.name)) { G.sim = G.engine = null; return; }
  G.engine.set_playing(true);
  G.phase = "race"; G.evIdx = 0; G.panelOpen = false; G.notice = "";
  clearInterval(G.tick);
  G.tick = setInterval(raceTick, 200);
  renderAll();
}
function raceTick() {
  if (G.phase !== "race" || !G.sim) return;
  if (!bridge.active(G.engine)) { endGame(true); return; } // something else (Live, the Playlist, Tracks) took the screen
  while (G.evIdx < G.sim.events.length) callout(G.sim.events[G.evIdx++]);
  renderHud();
  if (G.sim.over && !G.overSeen) {
    G.overSeen = performance.now();
  }
  if (G.overSeen && performance.now() - G.overSeen > 2500) {
    G.overSeen = 0;
    G.phase = "results";
    clearInterval(G.tick);
    G.engine.set_playing(false);
    hud.hidden = true;
    renderAll();
    showResults();
  }
}
function newLobby() {
  if (G.engine) bridge.stop(G.engine);
  G.sim = G.engine = null;
  G.phase = "idle";
  calls.replaceChildren();
  G.panelOpen = true;
  openLobby();
}
function endGame(external = false) {
  clearInterval(G.tick);
  if (G.engine && !external) bridge.stop(G.engine);
  G.sim = G.engine = null; G.entry = null; G.overSeen = 0;
  G.phase = "idle"; G.panelOpen = false; G.notice = "";
  results.hidden = true;
  calls.replaceChildren();
  hud._key = "";
  renderAll();
}
function shutdown() {
  endGame();
  G.chat?.disconnect();
  G.chatStatus = { state: "idle", text: "Not connected" };
}

function onPanelClick(ev) {
  const a = ev.target.closest("[data-act]")?.dataset.act;
  if (!a) return;
  if (a === "hide") { G.panelOpen = false; renderAll(); }
  else if (a === "connect") connect();
  else if (a === "disconnect") chat().disconnect();
  else if (a === "lobby") openLobby();
  else if (a === "reroll") { G.entry = null; renderPanel(); showTrack(); }
  else if (a === "laps-" || a === "laps+") { G.laps = Math.max(MIN_LAPS, Math.min(MAX_LAPS, G.laps + (a === "laps+" ? 1 : -1) * (G.laps >= 20 ? 2 : 1))); G.lapsManual = true; store.set(K_LAPS, G.laps); renderPanel(); }
  else if (a === "cd-" || a === "cd+") {
    G.countdown = Math.max(COUNTDOWN_MIN, Math.min(COUNTDOWN_MAX, G.countdown + (a === "cd+" ? 15 : -15)));
    store.set(K_COUNTDOWN, G.countdown);
    renderPanel();
  }
  else if (a === "start") startRace();
  else if (a === "cdstart") startCountdown();
  else if (a === "cdcancel") cancelCountdown();
  else if (a === "bots") { for (const n of BOT_NAMES) { if (G.entrants.size >= Math.min(MAX_ENTRANTS, 8) ) break; join(`bot-${n.toLowerCase()}`, `Bot${n}`, true); } renderPanel(); }
  else if (a === "cancel") endGame();
}
function onPanelChange(ev) {
  if (ev.target.id === "gm-channel") { const ch = normalizeChannel(ev.target.value); if (ch) { store.set(K_CHANNEL, ch); refreshChannel(); } }
}

// ---- wiring ----------------------------------------------------------------
function sync() {
  const on = streamerActive(streamerOn(), auth.user);
  btn.hidden = !on;
  if (!on && G.phase !== "idle") shutdown();
  else if (!on) { G.chat?.disconnect(); G.panelOpen = false; }
  renderAll();
}
build();
hud.addEventListener("click", (ev) => { if (ev.target.closest('[data-act="endrace"]')) endGame(); });
onStreamerChange(sync);
auth.onChange(sync);
sync();

// test hook: ?gametest=1 exposes a mock chat feed and the sim (never active in normal use)
if (new URLSearchParams(location.search).has("gametest")) {
  globalThis.__f1game = {
    say: (login, text, name) => onChat({ login, name: name || login, text }),
    state: () => ({ phase: G.phase, entrants: [...G.entrants.keys()], laps: G.laps, track: G.entry?.name, chat: G.chatStatus }),
    sim: () => G.sim, engine: () => G.engine, G,
    setSpeed: (v) => G.engine?.set_speed(v),
    startNow: () => startRace(),
    SIM_SPEED, TYRE_LABEL,
  };
}
