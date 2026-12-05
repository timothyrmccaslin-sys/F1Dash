#!/usr/bin/env node
// Builds the JavaScript for the Cloudflare MCP `execute` tool (or any `cloudflare.request` runner) that
// uploads the f1dash-live Worker as plain ES modules (no bundler) and keeps the OPENF1_* secrets:
//   node tools/make-deploy.mjs [--client-id <id>.apps.googleusercontent.com] [--d1 <database id>] [--migrate-chat] > /tmp/deploy.js
// The Google client ID is public (it is also shipped to browsers); it is NOT a secret. No secrets belong here.
import { readFileSync, readdirSync } from "node:fs";
const arg = (n, d = "") => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const clientId = arg("client-id");
const d1 = arg("d1", "ec0687ad-cccf-4287-be8a-0f984dbaf632"); // D1 database "f1dash"
if (clientId && !/^[0-9A-Za-z._-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw new Error("not a Google OAuth client ID");
const dir = new URL("../src/", import.meta.url);
const modules = Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => [f, readFileSync(new URL(f, dir), "utf8")]));
const bindings = [
  { type: "durable_object_namespace", name: "HUB", class_name: "LiveHub" },
  { type: "durable_object_namespace", name: "CHAT", class_name: "ChatRoom" },
  { type: "plain_text", name: "ALLOWED_ORIGINS", text: "https://timothyrmccaslin-sys.github.io" },
  { type: "plain_text", name: "ALLOW_LOCALHOST", text: "0" },
  { type: "d1", name: "DB", id: d1 },
];
if (clientId) bindings.push({ type: "plain_text", name: "GOOGLE_CLIENT_ID", text: clientId });
const metadata = { main_module: "index.js", compatibility_date: "2026-11-01", bindings, keep_bindings: ["secret_text"], observability: { enabled: true } };
// First deploy of ChatRoom must tell the API about the new sqlite class. Do not resend after it has been applied.
if (process.argv.includes("--migrate-chat")) {
  // The script-upload API takes a single ActorMigrations object, not wrangler's array.
  metadata.migrations = { old_tag: "v1", new_tag: "v2", new_sqlite_classes: ["ChatRoom"] };
}
process.stdout.write(`async () => {
  const modules = ${JSON.stringify(modules)};
  const metadata = ${JSON.stringify(metadata)};
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  for (const [name, src] of Object.entries(modules)) form.append(name, new Blob([src], { type: "application/javascript+module" }), name);
  const up = await cloudflare.request({ method: "PUT", path: \`/accounts/\${accountId}/workers/scripts/f1dash-live\`, body: form });
  const st = await cloudflare.request({ method: "GET", path: \`/accounts/\${accountId}/workers/scripts/f1dash-live/settings\` });
  return { ok: up.success, etag: up.result?.etag, modified: up.result?.modified_on, bindings: (st.result.bindings || []).map((b) => b.type + ":" + b.name) };
}`);
