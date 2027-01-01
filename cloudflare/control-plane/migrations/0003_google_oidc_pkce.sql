-- Store only a digest of the short-lived PKCE verifier. The raw verifier
-- is carried only in the HttpOnly browser-binding cookie and sent to Google
-- during the one-time authorization-code exchange.
ALTER TABLE google_oauth_states
  ADD COLUMN code_verifier_hash TEXT NOT NULL DEFAULT '';
