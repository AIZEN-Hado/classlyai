CREATE TABLE classly.courses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES classly.users ON DELETE RESTRICT,
    title text NOT NULL CHECK (btrim(title) <> '' AND char_length(title) <= 200),
    description text NOT NULL CHECK (btrim(description) <> ''),
    status text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Published', 'Archived')),
    completed_status text NOT NULL DEFAULT 'Completed' CHECK (btrim(completed_status) <> ''),
    allow_student_broadcasts boolean NOT NULL DEFAULT false,
    allow_peer_progress boolean NOT NULL DEFAULT false,
    allow_student_uploads boolean NOT NULL DEFAULT false,
    allow_student_ai boolean NOT NULL DEFAULT false,
    notify_new_content boolean NOT NULL DEFAULT false,
    notify_new_broadcast boolean NOT NULL DEFAULT false,
    notify_new_quiz boolean NOT NULL DEFAULT false,
    notify_due_date_reminder boolean NOT NULL DEFAULT false,
    notify_ai_access_change boolean NOT NULL DEFAULT false,
    notify_progress_milestone boolean NOT NULL DEFAULT false,
    is_marketplace boolean NOT NULL DEFAULT false,
    price numeric(12, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
    currency text NOT NULL DEFAULT 'INR' CHECK (currency IN ('INR', 'USD')),
    original_price numeric(12, 2) NOT NULL DEFAULT 0 CHECK (original_price >= 0),
    thumbnail text NOT NULL DEFAULT '',
    preview_video text NOT NULL DEFAULT '',
    category text NOT NULL DEFAULT '',
    level text NOT NULL DEFAULT '' CHECK (level IN ('Beginner', 'Intermediate', 'Advanced', '')),
    requirements text[] NOT NULL DEFAULT '{}',
    what_you_will_learn text[] NOT NULL DEFAULT '{}',
    tags text[] NOT NULL DEFAULT '{}',
    language text NOT NULL DEFAULT 'English',
    total_duration integer NOT NULL DEFAULT 0 CHECK (total_duration >= 0),
    is_admin_blocked boolean NOT NULL DEFAULT false,
    admin_block_reason text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX courses_owner_idx ON classly.courses (owner_id);
CREATE INDEX courses_marketplace_idx ON classly.courses (created_at DESC) WHERE is_marketplace AND status = 'Published' AND NOT is_admin_blocked;
CREATE TRIGGER courses_updated BEFORE UPDATE ON classly.courses FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

-- The labels a course uses for lecture progress. Every course starts with the same three.
CREATE TABLE classly.course_statuses (
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE CASCADE,
    position integer NOT NULL CHECK (position >= 0),
    label text NOT NULL CHECK (btrim(label) <> ''),
    color text NOT NULL DEFAULT '#475569',
    PRIMARY KEY (course_id, position),
    UNIQUE (course_id, label)
);

CREATE FUNCTION classly.seed_course_statuses() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO classly.course_statuses (course_id, position, label, color) VALUES
        (NEW.id, 0, 'Not Started', '#64748b'),
        (NEW.id, 1, 'In Progress', '#f59e0b'),
        (NEW.id, 2, 'Completed', '#10b981');
    RETURN NEW;
END
$$;
CREATE TRIGGER courses_seed_statuses AFTER INSERT ON classly.courses FOR EACH ROW EXECUTE FUNCTION classly.seed_course_statuses();

CREATE TABLE classly.ai_blocked_students (
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    PRIMARY KEY (course_id, user_id)
);

CREATE TABLE classly.sections (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE CASCADE,
    position integer NOT NULL CHECK (position >= 0),
    title text NOT NULL CHECK (btrim(title) <> ''),
    is_public boolean NOT NULL DEFAULT false,
    is_preview boolean NOT NULL DEFAULT false,
    importance text NOT NULL DEFAULT '' CHECK (importance IN ('Optional', 'Normal', 'Important', 'Very Important', '')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (course_id, id),
    UNIQUE (course_id, position) DEFERRABLE INITIALLY DEFERRED
);
CREATE TRIGGER sections_updated BEFORE UPDATE ON classly.sections FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

CREATE TABLE classly.lectures (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id uuid NOT NULL,
    section_id uuid NOT NULL,
    position integer NOT NULL CHECK (position >= 0),
    number integer NOT NULL,
    title text NOT NULL CHECK (btrim(title) <> ''),
    resource_url text NOT NULL DEFAULT '',
    description text NOT NULL DEFAULT '',
    due_date timestamptz,
    status text NOT NULL DEFAULT 'Pending',
    is_preview boolean NOT NULL DEFAULT false,
    is_public boolean NOT NULL DEFAULT false,
    importance text NOT NULL DEFAULT '' CHECK (importance IN ('None', 'Optional', 'Normal', 'Important', 'Very Important', '')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    -- A lecture belongs to a section of its own course.
    FOREIGN KEY (course_id, section_id) REFERENCES classly.sections (course_id, id) ON DELETE CASCADE,
    UNIQUE (course_id, id),
    UNIQUE (section_id, position) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX lectures_course_idx ON classly.lectures (course_id, number);
CREATE TRIGGER lectures_updated BEFORE UPDATE ON classly.lectures FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

-- Co-teachers hold the permissions listed here. The course owner needs no row.
CREATE TABLE classly.course_teachers (
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE CASCADE,
    teacher_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    added_by uuid NOT NULL REFERENCES classly.users ON DELETE RESTRICT,
    manage_content boolean NOT NULL DEFAULT false,
    manage_students boolean NOT NULL DEFAULT false,
    full_access boolean NOT NULL DEFAULT false,
    manage_teachers boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (course_id, teacher_id)
);
CREATE INDEX course_teachers_teacher_idx ON classly.course_teachers (teacher_id);
CREATE TRIGGER course_teachers_updated BEFORE UPDATE ON classly.course_teachers FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

-- Enrolment is a row, so enrolled students and enrolment counts come from the same place.
CREATE TABLE classly.enrollments (
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE CASCADE,
    student_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (course_id, student_id)
);
CREATE INDEX enrollments_student_idx ON classly.enrollments (student_id);

CREATE TABLE classly.lecture_progress (
    course_id uuid NOT NULL,
    student_id uuid NOT NULL,
    lecture_id uuid NOT NULL,
    status text NOT NULL DEFAULT 'Not Started',
    notes text NOT NULL DEFAULT '',
    completed_at timestamptz,
    marked_for_revision boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (student_id, lecture_id),
    FOREIGN KEY (course_id, student_id) REFERENCES classly.enrollments (course_id, student_id) ON DELETE CASCADE,
    FOREIGN KEY (course_id, lecture_id) REFERENCES classly.lectures (course_id, id) ON DELETE CASCADE
);
CREATE INDEX lecture_progress_course_idx ON classly.lecture_progress (course_id, student_id);
CREATE TRIGGER lecture_progress_updated BEFORE UPDATE ON classly.lecture_progress FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

CREATE TABLE classly.resources (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id uuid NOT NULL,
    uploaded_by uuid NOT NULL REFERENCES classly.users ON DELETE RESTRICT,
    title text NOT NULL CHECK (btrim(title) <> ''),
    description text NOT NULL DEFAULT '',
    file_type text NOT NULL CHECK (file_type IN ('image', 'pdf', 'document', 'link')),
    -- Uploaded files are stored inline for now. Moving them to private object storage is a later step.
    file_data text,
    mime_type text,
    file_name text,
    file_size bigint CHECK (file_size >= 0),
    url text,
    uploader_role text NOT NULL DEFAULT 'teacher' CHECK (uploader_role IN ('teacher', 'student')),
    linked_type text NOT NULL DEFAULT 'course' CHECK (linked_type IN ('course', 'section', 'lecture')),
    section_id uuid,
    lecture_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (course_id) REFERENCES classly.courses ON DELETE CASCADE,
    FOREIGN KEY (course_id, section_id) REFERENCES classly.sections (course_id, id) ON DELETE CASCADE,
    FOREIGN KEY (course_id, lecture_id) REFERENCES classly.lectures (course_id, id) ON DELETE CASCADE,
    CHECK (file_type <> 'link' OR url IS NOT NULL),
    CHECK ((linked_type = 'section') = (section_id IS NOT NULL) AND (linked_type = 'lecture') = (lecture_id IS NOT NULL))
);
CREATE INDEX resources_course_idx ON classly.resources (course_id, created_at DESC);
CREATE INDEX resources_uploader_idx ON classly.resources (course_id, uploaded_by);
CREATE INDEX resources_lecture_idx ON classly.resources (lecture_id) WHERE lecture_id IS NOT NULL;
CREATE TRIGGER resources_updated BEFORE UPDATE ON classly.resources FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();
