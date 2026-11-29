ALTER TABLE classlyai.users ADD COLUMN email_verified_at timestamptz;

-- Accounts that exist now were created before verification, so they count as verified.
UPDATE classlyai.users SET email_verified_at = created_at;

-- One-time links for confirming an address or resetting a password. Only the SHA-256 of the token is stored.
CREATE TABLE classlyai.auth_tokens (
    token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    user_id uuid NOT NULL REFERENCES classlyai.users ON DELETE CASCADE,
    purpose text NOT NULL CHECK (purpose IN ('verify-email', 'reset-password')),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
    used_at timestamptz CHECK (used_at >= created_at)
);

CREATE INDEX auth_tokens_user_idx ON classlyai.auth_tokens (user_id, purpose, created_at DESC);
