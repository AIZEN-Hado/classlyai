CREATE TABLE classly.quizzes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id uuid NOT NULL REFERENCES classly.courses ON DELETE CASCADE,
    section_id uuid,
    title text NOT NULL CHECK (btrim(title) <> ''),
    description text NOT NULL DEFAULT '',
    passing_score integer NOT NULL DEFAULT 70 CHECK (passing_score BETWEEN 0 AND 100),
    time_limit_minutes integer NOT NULL DEFAULT 0 CHECK (time_limit_minutes >= 0),
    -- -1 means unlimited attempts.
    attempts_allowed integer NOT NULL DEFAULT -1 CHECK (attempts_allowed = -1 OR attempts_allowed >= 1),
    is_required boolean NOT NULL DEFAULT false,
    is_active boolean NOT NULL DEFAULT true,
    created_by uuid NOT NULL REFERENCES classly.users ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (course_id, section_id) REFERENCES classly.sections (course_id, id) ON DELETE SET NULL (section_id),
    UNIQUE (course_id, id)
);
CREATE INDEX quizzes_course_idx ON classly.quizzes (course_id, section_id);
CREATE TRIGGER quizzes_updated BEFORE UPDATE ON classly.quizzes FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

CREATE TABLE classly.quiz_questions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    quiz_id uuid NOT NULL REFERENCES classly.quizzes ON DELETE CASCADE,
    position integer NOT NULL CHECK (position >= 0),
    question_text text NOT NULL CHECK (btrim(question_text) <> ''),
    question_type text NOT NULL DEFAULT 'mcq' CHECK (question_type IN ('mcq', 'true-false', 'short-answer')),
    options text[] NOT NULL DEFAULT '{}',
    -- An option index for multiple choice, a boolean for true or false, text for a short answer.
    correct_answer jsonb NOT NULL,
    points numeric(6, 2) NOT NULL DEFAULT 1 CHECK (points > 0),
    UNIQUE (quiz_id, position) DEFERRABLE INITIALLY DEFERRED,
    CHECK (question_type <> 'mcq' OR (cardinality(options) >= 2 AND jsonb_typeof(correct_answer) = 'number'
        AND (correct_answer #>> '{}')::numeric >= 0 AND (correct_answer #>> '{}')::numeric < cardinality(options))),
    CHECK (question_type <> 'true-false' OR jsonb_typeof(correct_answer) = 'boolean'),
    CHECK (question_type <> 'short-answer' OR jsonb_typeof(correct_answer) = 'string')
);

CREATE TABLE classly.quiz_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    course_id uuid NOT NULL,
    quiz_id uuid NOT NULL,
    student_id uuid NOT NULL REFERENCES classly.users ON DELETE CASCADE,
    score numeric(8, 2) NOT NULL DEFAULT 0 CHECK (score >= 0),
    total_points numeric(8, 2) NOT NULL DEFAULT 0 CHECK (total_points >= 0),
    percentage numeric(5, 2) NOT NULL DEFAULT 0 CHECK (percentage BETWEEN 0 AND 100),
    passed boolean NOT NULL DEFAULT false,
    status text NOT NULL DEFAULT 'in-progress' CHECK (status IN ('in-progress', 'completed', 'timed-out')),
    started_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    time_taken_seconds integer NOT NULL DEFAULT 0 CHECK (time_taken_seconds >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (course_id, quiz_id) REFERENCES classly.quizzes (course_id, id) ON DELETE CASCADE,
    CHECK ((status = 'in-progress') = (completed_at IS NULL)),
    CHECK (score <= total_points)
);
CREATE INDEX quiz_attempts_quiz_student_idx ON classly.quiz_attempts (quiz_id, student_id);
CREATE INDEX quiz_attempts_course_student_idx ON classly.quiz_attempts (course_id, student_id);
CREATE INDEX quiz_attempts_open_idx ON classly.quiz_attempts (student_id) WHERE status = 'in-progress';
CREATE TRIGGER quiz_attempts_updated BEFORE UPDATE ON classly.quiz_attempts FOR EACH ROW EXECUTE FUNCTION classly.set_updated_at();

CREATE TABLE classly.quiz_attempt_answers (
    attempt_id uuid NOT NULL REFERENCES classly.quiz_attempts ON DELETE CASCADE,
    question_index integer NOT NULL CHECK (question_index >= 0),
    answer jsonb,
    is_correct boolean NOT NULL DEFAULT false,
    points_earned numeric(6, 2) NOT NULL DEFAULT 0 CHECK (points_earned >= 0),
    PRIMARY KEY (attempt_id, question_index)
);
