PRAGMA foreign_keys = ON;

-- Metadata-only control plane. Exam questions, answers, attempts and results
-- must live in each tenant's own Cloudflare D1 database, never here.

CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_sessions (
  session_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_sessions_user ON app_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_app_sessions_expiry ON app_sessions(expires_at);

CREATE TABLE IF NOT EXISTS tenants (
  tenant_id TEXT PRIMARY KEY,
  tenant_type TEXT NOT NULL CHECK (tenant_type IN ('personal', 'institution')),
  display_name TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 160),
  owner_user_id TEXT NOT NULL REFERENCES users(user_id),
  status TEXT NOT NULL DEFAULT 'provisioning'
    CHECK (status IN ('provisioning', 'active', 'suspended', 'disconnected', 'provisioning_failed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tenants_owner ON tenants(owner_user_id);

CREATE TABLE IF NOT EXISTS tenant_memberships (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'institution_admin', 'teacher')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  joined_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_memberships_user ON tenant_memberships(user_id, status);

CREATE TABLE IF NOT EXISTS cloudflare_connections (
  connection_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(tenant_id) ON DELETE CASCADE,
  cloudflare_account_id TEXT NOT NULL UNIQUE,
  oauth_access_token_ciphertext BLOB NOT NULL,
  oauth_refresh_token_ciphertext BLOB,
  token_expires_at INTEGER,
  encryption_key_version INTEGER NOT NULL,
  granted_scopes_json TEXT NOT NULL,
  connection_status TEXT NOT NULL DEFAULT 'authorized'
    CHECK (connection_status IN ('authorized', 'expired', 'revoked', 'error')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cf_connection_account ON cloudflare_connections(cloudflare_account_id);

CREATE TABLE IF NOT EXISTS tenant_deployments (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(tenant_id) ON DELETE CASCADE,
  worker_name TEXT NOT NULL,
  worker_url TEXT,
  d1_database_id TEXT,
  d1_database_name TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 0,
  provisioning_step TEXT NOT NULL DEFAULT 'pending_authorization'
    CHECK (provisioning_step IN (
      'pending_authorization', 'authorized', 'creating_database',
      'applying_migrations', 'deploying_worker', 'health_check',
      'healthy', 'failed'
    )),
  last_error_code TEXT,
  last_health_check_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS invitations (
  invitation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  intended_role TEXT NOT NULL DEFAULT 'teacher'
    CHECK (intended_role IN ('institution_admin', 'teacher')),
  created_by_user_id TEXT NOT NULL REFERENCES users(user_id),
  intended_email TEXT,
  expires_at INTEGER NOT NULL,
  redeemed_by_user_id TEXT REFERENCES users(user_id),
  redeemed_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (NOT (redeemed_at IS NOT NULL AND revoked_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_invitations_tenant ON invitations(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invitations_expiry ON invitations(expires_at);

CREATE TABLE IF NOT EXISTS oauth_states (
  state_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id) ON DELETE CASCADE,
  code_verifier_ciphertext BLOB NOT NULL,
  return_path TEXT NOT NULL DEFAULT '/',
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_states_expiry ON oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS audit_events (
  event_id TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES tenants(tenant_id) ON DELETE SET NULL,
  actor_user_id TEXT REFERENCES users(user_id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  safe_metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_time ON audit_events(tenant_id, created_at DESC);
