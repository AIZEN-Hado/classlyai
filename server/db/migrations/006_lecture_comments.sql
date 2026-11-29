-- The original stored lecture comments as activity-log rows, mixing a feature with its audit trail. They get their own table;
-- the activity log still records that a comment was made.
CREATE TABLE classly.lecture_comments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id uuid NOT NULL,
    lecture_id uuid NOT NULL,
    user_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    content text NOT NULL CHECK (btrim(content) <> '' AND char_length(content) <= 2000),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (course_id, lecture_id) REFERENCES classly.lectures (course_id, id) ON DELETE CASCADE
);
CREATE INDEX lecture_comments_lecture_idx ON classly.lecture_comments (lecture_id, created_at DESC);
