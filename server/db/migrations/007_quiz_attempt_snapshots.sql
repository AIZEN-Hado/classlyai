-- A quiz can be edited while students are taking it. Preserve what each attempt started with.
ALTER TABLE classly.quiz_attempts
    ADD COLUMN quiz_snapshot jsonb CHECK (jsonb_typeof(quiz_snapshot) = 'object'),
    ADD COLUMN expires_at timestamptz CHECK (expires_at > started_at);

UPDATE classly.quiz_attempts AS attempt
SET expires_at = CASE WHEN quiz.time_limit_minutes > 0 THEN attempt.started_at + make_interval(mins => quiz.time_limit_minutes) END,
    quiz_snapshot = jsonb_build_object(
        '_id', quiz.id, 'course', quiz.course_id, 'section', quiz.section_id, 'title', quiz.title,
        'description', quiz.description, 'passingScore', quiz.passing_score, 'timeLimit', quiz.time_limit_minutes,
        'attemptsAllowed', quiz.attempts_allowed, 'isRequired', quiz.is_required, 'isActive', quiz.is_active,
        'createdBy', quiz.created_by, 'createdAt', quiz.created_at, 'updatedAt', quiz.updated_at,
        'totalPoints', questions.total, 'questions', questions.items
    )
FROM classly.quizzes AS quiz
CROSS JOIN LATERAL (
    SELECT COALESCE(sum(question.points), 0) AS total,
        COALESCE(jsonb_agg(jsonb_build_object('_id', question.id, 'questionText', question.question_text,
            'questionType', question.question_type, 'options', question.options, 'points', question.points,
            'correctAnswer', question.correct_answer) ORDER BY question.position), '[]') AS items
    FROM classly.quiz_questions AS question WHERE question.quiz_id = quiz.id
) AS questions
WHERE attempt.quiz_id = quiz.id;
