CREATE TABLE classlyai.announcements (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id uuid NOT NULL REFERENCES classlyai.courses ON DELETE CASCADE,
    author_id uuid NOT NULL REFERENCES classlyai.users,
    lesson_id uuid REFERENCES classlyai.lessons ON DELETE SET NULL,
    kind text NOT NULL DEFAULT 'manual' CHECK (kind IN ('manual', 'lesson-published')),
    body text NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 1000),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX announcements_course_idx ON classlyai.announcements (course_id, created_at DESC);

-- Announcements newer than this are unread for the member. Existing members start with nothing unread.
ALTER TABLE classlyai.course_memberships ADD COLUMN announcements_seen_at timestamptz NOT NULL DEFAULT now();
