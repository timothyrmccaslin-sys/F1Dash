import test from "node:test";
import assert from "node:assert/strict";
import { defaultOpen, nameColor, readableOnDark, cleanText } from "./chat-drawer.js";
import { parseCommand } from "./twitch.js";

test("drawer default: open on first visit on iPad/desktop, closed on phones; saved choice wins", () => {
  assert.equal(defaultOpen(null, false), true);
  assert.equal(defaultOpen(null, true), false);
  assert.equal(defaultOpen("closed", false), false);
  assert.equal(defaultOpen("open", true), true);
  assert.equal(defaultOpen("junk", false), true);
});

test("name colour uses the IRC color tag, else a stable Twitch default", () => {
  assert.equal(nameColor({ color: "#1E90FF" }, "a"), "#1E90FF");
  const a = nameColor({ color: "" }, "viewer1");
  assert.match(a, /^#[0-9A-F]{6}$/);
  assert.equal(a, nameColor({}, "viewer1"));
  assert.equal(nameColor({ color: "red" }, "viewer1"), a);
});

test("dark Twitch colours are lightened for the dark drawer; bright ones are kept", () => {
  const lum = (h) => { const n = parseInt(h.slice(1), 16); return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255; };
  assert.ok(lum(readableOnDark("#0000FF")) >= 0.42);
  assert.ok(lum(readableOnDark("#008000")) >= 0.42);
  assert.equal(readableOnDark("#FFD700"), "#ffd700");
});

test("/me actions lose their framing; game commands are detected", () => {
  assert.equal(cleanText("\x01ACTION waves\x01"), "waves");
  assert.equal(cleanText("hello"), "hello");
  for (const c of ["!join", "!PUSH", "!save now", " !pit soft"]) assert.ok(parseCommand(c));
  assert.equal(parseCommand("hello !join"), "");
});
