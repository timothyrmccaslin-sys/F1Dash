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
