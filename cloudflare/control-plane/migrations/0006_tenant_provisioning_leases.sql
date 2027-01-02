-- Durable checkpoints and a lease prevent duplicate concurrent provisioning.
ALTER TABLE tenant_deployments ADD COLUMN cloudflare_worker_id TEXT;
ALTER TABLE tenant_deployments ADD COLUMN provisioning_lease_id TEXT;
ALTER TABLE tenant_deployments ADD COLUMN provisioning_lease_expires_at INTEGER;
ALTER TABLE tenant_deployments ADD COLUMN provisioning_attempts INTEGER NOT NULL DEFAULT 0;
