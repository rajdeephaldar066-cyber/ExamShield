-- Temporary encrypted handoff between Cloudflare OAuth callback and account selection.
-- Tokens are encrypted by the control plane before insertion; this table is short-lived.
CREATE TABLE IF NOT EXISTS cloudflare_oauth_pending (
  pending_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(tenant_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  access_token_ciphertext BLOB NOT NULL,
  refresh_token_ciphertext BLOB,
  token_expires_at INTEGER,
  granted_scopes_json TEXT NOT NULL,
  accessible_accounts_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cf_oauth_pending_expiry
  ON cloudflare_oauth_pending(expires_at);
