-- Apply on already-deployed D1 databases that already ran 0001_accounts.sql.
CREATE TABLE IF NOT EXISTS ws_tickets (
  ticket_h   TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ws_tickets_exp ON ws_tickets(expires_at);
