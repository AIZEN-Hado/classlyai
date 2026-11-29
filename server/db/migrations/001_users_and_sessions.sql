CREATE SCHEMA classly;

CREATE FUNCTION classly.set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END
$$;

CREATE TABLE classly.users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 100),
    email text NOT NULL UNIQUE CHECK (email <> '' AND email = lower(btrim(email)) AND char_length(email) <= 254),
    password_hash text,
    google_id text UNIQUE,
    role text NOT NULL DEFAULT 'student' CHECK (role IN ('admin', 'student', 'instructor')),
    bio text NOT NULL DEFAULT '',
    profile_image text NOT NULL DEFAULT '',
    stripe_account_id text NOT NULL DEFAULT '',
    is_blocked boolean NOT NULL DEFAULT false,
    block_reason text NOT NULL DEFAULT '',
    blocked_at timestamptz,
    blocked_by uuid REFERENCES classly.users ON DELETE SET NULL,
    max_warnings integer NOT NULL DEFAULT 2 CHECK (max_warnings >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- An account signs in with a password, with Google, or both.
    CHECK (password_hash IS NOT NULL OR google_id IS NOT NULL),
    CHECK (is_blocked = (blocked_at IS NOT NULL))
);
CREATE TRIGGER users_updated BEFORE UPDATE ON classly.users FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

CREATE TABLE classly.user_warnings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    reason text NOT NULL CHECK (btrim(reason) <> ''),
    issued_at timestamptz NOT NULL DEFAULT now(),
    issued_by uuid REFERENCES classly.users ON DELETE SET NULL
);
CREATE INDEX user_warnings_user_idx ON classly.user_warnings (user_id, issued_at DESC);

-- Revocable server-side sessions. Only the SHA-256 of the token is stored.
CREATE TABLE classly.sessions (
    token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    user_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    CHECK (expires_at > created_at),
    CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE INDEX sessions_user_idx ON classly.sessions (user_id) WHERE revoked_at IS NULL;
