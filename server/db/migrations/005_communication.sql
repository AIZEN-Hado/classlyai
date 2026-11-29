CREATE TABLE classly.notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    course_id uuid REFERENCES classly.courses ON DELETE CASCADE,
    title text NOT NULL CHECK (btrim(title) <> ''),
    message text NOT NULL DEFAULT '',
    type text NOT NULL CHECK (type IN ('new_content', 'broadcast', 'quiz', 'due_date', 'ai_access', 'milestone', 'custom')),
    link text NOT NULL DEFAULT '',
    read boolean NOT NULL DEFAULT false,
    priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'important', 'urgent')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON classly.notifications (user_id, read, created_at DESC);
CREATE TRIGGER notifications_updated BEFORE UPDATE ON classly.notifications FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

CREATE TABLE classly.broadcasts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE CASCADE,
    created_by uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    title text NOT NULL CHECK (btrim(title) <> ''),
    message text NOT NULL CHECK (btrim(message) <> ''),
    priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'important', 'urgent')),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX broadcasts_course_idx ON classly.broadcasts (course_id, created_at DESC);
CREATE TRIGGER broadcasts_updated BEFORE UPDATE ON classly.broadcasts FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

CREATE TABLE classly.broadcast_views (
    user_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE CASCADE,
    last_viewed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, course_id)
);

-- The audit trail of who did what. History outlives the people and courses it mentions, so those links are nulled, not cascaded.
CREATE TABLE classly.activities (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid REFERENCES classly.users ON DELETE SET NULL,
    student_id uuid REFERENCES classly.users ON DELETE SET NULL,
    course_id uuid REFERENCES classly.courses ON DELETE SET NULL,
    lecture_id uuid REFERENCES classly.lectures ON DELETE SET NULL,
    action text NOT NULL CHECK (btrim(action) <> ''),
    method text NOT NULL CHECK (btrim(method) <> ''),
    url text,
    data jsonb,
    ip text,
    details text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activities_course_idx ON classly.activities (course_id, created_at DESC);
CREATE INDEX activities_user_idx ON classly.activities (user_id, created_at DESC);
CREATE INDEX activities_student_idx ON classly.activities (student_id, created_at DESC);

CREATE TABLE classly.conversations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    course_id uuid REFERENCES classly.courses ON DELETE CASCADE,
    title text NOT NULL DEFAULT 'New Conversation' CHECK (btrim(title) <> ''),
    title_edited boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_user_idx ON classly.conversations (user_id, updated_at DESC);
CREATE INDEX conversations_user_course_idx ON classly.conversations (user_id, course_id);
CREATE TRIGGER conversations_updated BEFORE UPDATE ON classly.conversations FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

CREATE TABLE classly.conversation_messages (
    conversation_id uuid NOT NULL REFERENCES classly.conversations ON DELETE CASCADE,
    ordinal integer NOT NULL CHECK (ordinal >= 0),
    role text NOT NULL CHECK (role IN ('user', 'assistant')),
    content text NOT NULL CHECK (content <> ''),
    attachment_file_name text,
    attachment_file_type text CHECK (attachment_file_type IN ('pdf', 'image')),
    attachment_mime_type text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, ordinal)
);
