-- F1Dash accounts (Sign in with Google) + chat-ready messages. D1 / SQLite. Times are epoch seconds.
CREATE TABLE IF NOT EXISTS users (
  id           TEXT PRIMARY KEY,                 -- random UUID, the id the rest of the app uses
  google_sub   TEXT NOT NULL UNIQUE,             -- Google's stable account id
  email        TEXT NOT NULL,                    -- verified email (private: only ever returned to its owner)
  name         TEXT NOT NULL DEFAULT '',         -- name as Google reports it (refreshed each login)
  display_name TEXT NOT NULL DEFAULT '',         -- what other users will see in chat (editable later)
  avatar_url   TEXT NOT NULL DEFAULT '',         -- Google profile picture URL (https only)
  created_at   INTEGER NOT NULL,
  last_login   INTEGER NOT NULL,
  role         TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','mod','admin')),
  banned       INTEGER NOT NULL DEFAULT 0 CHECK (banned IN (0,1))
);
CREATE INDEX IF NOT EXISTS users_email ON users(email);

-- Opaque bearer tokens: only the SHA-256 of the token is stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ua         TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id, created_at);
CREATE INDEX IF NOT EXISTS sessions_exp ON sessions(expires_at);

-- One-time nonces: the client asks for one, Google puts it in the ID token, the server consumes it on sign-in.
CREATE TABLE IF NOT EXISTS nonces (
  h          TEXT PRIMARY KEY,                   -- SHA-256 of the nonce
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS nonces_exp ON nonces(expires_at);

-- Fixed-window rate limit counters.
CREATE TABLE IF NOT EXISTS rate_limits (
  k TEXT NOT NULL,
  w INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (k, w)
);

-- Chat (schema only for now; the chat room itself is not built yet).
CREATE TABLE IF NOT EXISTS messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  room       TEXT NOT NULL DEFAULT 'global',     -- e.g. 'global' or 'session:<F1 session key>'
  user_id    TEXT NOT NULL REFERENCES users(id),
  body       TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  created_at INTEGER NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0,1)),
  deleted_by TEXT
);
CREATE INDEX IF NOT EXISTS messages_room ON messages(room, id);
CREATE INDEX IF NOT EXISTS messages_user ON messages(user_id, id);

-- One-time (or briefly reusable) tickets so a redirect-mode sign-in can finish even if the
-- return URL never reaches the page (common in an installed iOS / Android PWA).
CREATE TABLE IF NOT EXISTS tickets (
  nonce_h    TEXT PRIMARY KEY,                  -- SHA-256 of the Google nonce
  pickup_h   TEXT NOT NULL UNIQUE,              -- SHA-256 of the short pickup code
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tickets_pickup ON tickets(pickup_h);
CREATE INDEX IF NOT EXISTS tickets_exp ON tickets(expires_at);

-- Short-lived, single-use tickets so a browser can authenticate a Chat WebSocket
-- (browsers can't set Authorization on the WebSocket handshake).
CREATE TABLE IF NOT EXISTS ws_tickets (
  ticket_h   TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ws_tickets_exp ON ws_tickets(expires_at);
