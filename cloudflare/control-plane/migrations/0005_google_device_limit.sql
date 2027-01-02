-- Track one opaque browser installation per Google identity. Existing sessions
-- remain valid and are counted individually until they expire or are logged out.
ALTER TABLE app_sessions ADD COLUMN device_hash TEXT;

-- One active control-plane session per user/browser installation. NULL values
-- remain allowed for legacy sessions created before this migration.
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_sessions_user_device
  ON app_sessions(user_id, device_hash);

-- Legacy sessions do not have a device identifier and therefore cannot be
-- safely counted as distinct browser installations. Invalidate them once at
-- rollout so every subsequent session is covered by the two-device limit.
DELETE FROM app_sessions WHERE device_hash IS NULL;
