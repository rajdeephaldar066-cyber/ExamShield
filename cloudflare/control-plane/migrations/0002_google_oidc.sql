-- Google OIDC login state is separate from Cloudflare OAuth state:
-- login begins before a user or tenant exists.
CREATE TABLE IF NOT EXISTS google_oauth_states (
  state_hash TEXT PRIMARY KEY,
  browser_binding_hash TEXT NOT NULL,
  nonce_hash TEXT NOT NULL,
  return_path TEXT NOT NULL DEFAULT '/',
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_google_oauth_states_expiry
  ON google_oauth_states(expires_at);

-- Existing app_sessions stores only a SHA-256 hash of the opaque cookie value.
-- Expired sessions are rejected at read time and can be purged asynchronously.
