-- Physical-class attendance. A course is the batch: its enrolments are the roster.
-- Guardian contact is given at enrolment; the phone is stored now so SMS can be added later without a schema change.
ALTER TABLE classly.enrollments
    ADD COLUMN guardian_email text NOT NULL DEFAULT '' CHECK (char_length(guardian_email) <= 254),
    ADD COLUMN guardian_phone text NOT NULL DEFAULT '' CHECK (char_length(guardian_phone) <= 20);

CREATE TABLE classly.class_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE CASCADE,
    title text NOT NULL CHECK (btrim(title) <> '' AND char_length(title) <= 200),
    held_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX class_sessions_course_idx ON classly.class_sessions (course_id, held_at DESC);

-- One mark per student per session. The absence alert lives on the same row:
--   pending   waiting for alert_send_at (an hour after the absence was marked)
--   cancelled the teacher corrected the mark before the alert went out
--   sent / failed / none as they sound
CREATE TABLE classly.attendance (
    session_id uuid NOT NULL REFERENCES classly.class_sessions ON DELETE CASCADE,
    student_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    status text NOT NULL CHECK (status IN ('present', 'absent', 'late')),
    marked_at timestamptz NOT NULL DEFAULT now(),
    alert_status text NOT NULL DEFAULT 'none' CHECK (alert_status IN ('none', 'pending', 'sent', 'cancelled', 'failed')),
    alert_send_at timestamptz,
    alert_attempts integer NOT NULL DEFAULT 0,
    alert_sent_at timestamptz,
    PRIMARY KEY (session_id, student_id)
);
CREATE INDEX attendance_student_idx ON classly.attendance (student_id);
CREATE INDEX attendance_alert_due_idx ON classly.attendance (alert_send_at) WHERE alert_status = 'pending';
