# f1dash-live relay

Cloudflare Worker + Durable Objects (`LiveHub` and `ChatRoom`, SQLite-backed, free plan) that relays F1's live-timing SignalR Core stream to F1Dash. See the main README's "Live mode" section for the protocol and the legal note.

```bash
cd relay
npx wrangler dev --var ALLOW_LOCALHOST:1      # local, http://localhost:8787
npx wrangler deploy                           # needs `wrangler login` on the Cloudflare account
python3 tools/make_sim.py                     # rebuild sim/silverstone-2024.json from web/data
```

Endpoints: `/health`, `/status`, `/probe` (rate-limited to once a minute), `/ws` (live), `/ws?sim=silverstone-2024&speed=4&lap=10` (simulated feed; the recording is fetched from this repo on GitHub).

Optional secret: `F1TV_TOKEN` (an F1 TV subscription token) unlocks `Position.z`/`CarData.z`. It is not set.

OpenF1 live positions: secrets `OPENF1_USERNAME` and `OPENF1_PASSWORD` (an OpenF1 paid account). Set them with `wrangler secret put` or the Cloudflare API, never in files. `/openf1` self-tests the login without revealing it.

Accounts (Sign in with Google): `src/auth.js`, D1 binding `DB` (database `f1dash`), `migrations/0001_accounts.sql`, var `GOOGLE_CLIENT_ID` (public). Endpoints: `/auth/config`, `/auth/nonce`, `/auth/google`, `/auth/google/redirect`, `/auth/me`, `/auth/logout`, `/auth/ws-ticket`. Chat: `/chat`, `/chat/ws`. Tests: `node --test test/*.test.mjs`. Deploy: `node tools/make-deploy.mjs [--client-id <id>] > deploy.js` and run it with the Cloudflare MCP `execute` tool (it uploads the modules and keeps the `secret_text` bindings). See the main README for the full flow.
