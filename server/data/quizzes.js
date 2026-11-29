const quizColumns = `quiz.id AS "_id", quiz.course_id AS course, quiz.section_id AS section, quiz.title, quiz.description,
    quiz.passing_score AS "passingScore", quiz.time_limit_minutes AS "timeLimit", quiz.attempts_allowed AS "attemptsAllowed",
    quiz.is_required AS "isRequired", quiz.is_active AS "isActive", quiz.created_by AS "createdBy",
    quiz.created_at AS "createdAt", quiz.updated_at AS "updatedAt"`;
const sectionJoin = 'LEFT JOIN classly.sections AS section ON section.id = quiz.section_id';
const visibleSection = '(quiz.section_id IS NULL OR section.is_public)';

const questionJson = `jsonb_build_object('_id', question.id, 'questionText', question.question_text,
    'questionType', question.question_type, 'options', question.options, 'points', question.points)`;
const questionList = keys => `
    ARRAY(SELECT ${questionJson} ${keys ? "|| jsonb_build_object('correctAnswer', question.correct_answer)" : ''}
        FROM classly.quiz_questions AS question WHERE question.quiz_id = quiz.id ORDER BY question.position) AS questions,
    COALESCE((SELECT sum(points) FROM classly.quiz_questions WHERE quiz_id = quiz.id), 0)::float8 AS "totalPoints"
`;

const attemptColumns = `attempt.id AS "_id", attempt.quiz_id AS quiz, attempt.course_id AS course, attempt.student_id AS student,
    attempt.score::float8 AS score, attempt.total_points::float8 AS "totalPoints", attempt.percentage::float8 AS percentage,
    attempt.passed, attempt.status, attempt.started_at AS "startedAt", attempt.completed_at AS "completedAt",
    attempt.expires_at AS "expiresAt", attempt.time_taken_seconds AS "timeTaken", attempt.created_at AS "createdAt",
    attempt.updated_at AS "updatedAt"`;
const answers = `ARRAY(SELECT jsonb_build_object('questionIndex', question_index, 'answer', answer,
        'isCorrect', is_correct, 'pointsEarned', points_earned)
    FROM classly.quiz_attempt_answers WHERE attempt_id = attempt.id ORDER BY question_index) AS answers`;
const expired = "(attempt.status = 'in-progress' AND attempt.expires_at <= statement_timestamp())";

async function transaction(db, task) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const result = await task(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function lockQuiz(db, id, exclusive = false) {
    await db.query(`SELECT 1 FROM classly.quizzes WHERE id = $1 FOR ${exclusive ? 'UPDATE' : 'SHARE'}`, [id]);
}

async function get(db, id, { keys = false } = {}) {
    const { rows: [quiz] } = await db.query(`
        SELECT ${quizColumns}, ${visibleSection} AS "sectionVisible", ${questionList(keys)}
        FROM classly.quizzes AS quiz ${sectionJoin} WHERE quiz.id = $1
    `, [id]);
    return quiz ?? null;
}

function present({ sectionVisible, ...quiz }, revealKeys = false) {
    if (revealKeys) return quiz;
    return {
        ...quiz,
        questions: quiz.questions.map(({ correctAnswer, ...question }) => question)
    };
}

async function list(db, courseId, userId, { staff, keys }) {
    const { rows } = await db.query(`
        SELECT ${quizColumns}, ${questionList(keys)}, history.*
        FROM classly.quizzes AS quiz ${sectionJoin}
        CROSS JOIN LATERAL (
            SELECT COALESCE(jsonb_agg(jsonb_build_object('_id', attempt.id, 'quiz', attempt.quiz_id,
                'status', CASE WHEN ${expired} THEN 'timed-out' ELSE attempt.status END,
                'percentage', attempt.percentage, 'passed', attempt.passed)
                ORDER BY attempt.created_at DESC, attempt.id), '[]') AS "userAttempts",
                count(*) FILTER (WHERE attempt.status <> 'in-progress' OR ${expired})::int AS "attemptCount",
                COALESCE(max(attempt.percentage) FILTER (WHERE attempt.status = 'completed'), 0)::float8 AS "bestScore",
                COALESCE(bool_or(attempt.passed AND attempt.status = 'completed'), false) AS "hasPassed"
            FROM classly.quiz_attempts AS attempt WHERE attempt.quiz_id = quiz.id AND attempt.student_id = $2
        ) AS history
        WHERE quiz.course_id = $1 AND ($3::boolean OR (quiz.is_active AND ${visibleSection}))
        ORDER BY quiz.created_at, quiz.id
    `, [courseId, userId, staff]);
    return rows;
}

async function saveQuestions(db, quizId, questions) {
    await db.query('DELETE FROM classly.quiz_questions WHERE quiz_id = $1', [quizId]);
    await db.query(`
        INSERT INTO classly.quiz_questions (quiz_id, position, question_text, question_type, options, correct_answer, points)
        SELECT $1, position, "questionText", "questionType", options, "correctAnswer", points
        FROM jsonb_to_recordset($2::jsonb) AS question(position int, "questionText" text, "questionType" text,
            options text[], "correctAnswer" jsonb, points numeric)
    `, [quizId, JSON.stringify(questions.map((question, position) => ({ ...question, position })))]);
}

const patchColumns = {
    title: 'title', description: 'description', section: 'section_id', passingScore: 'passing_score',
    timeLimit: 'time_limit_minutes', attemptsAllowed: 'attempts_allowed', isRequired: 'is_required', isActive: 'is_active'
};

async function sectionInCourse(db, courseId, sectionId) {
    const { rowCount } = await db.query('SELECT 1 FROM classly.sections WHERE course_id = $1 AND id = $2 FOR KEY SHARE', [courseId, sectionId]);
    return rowCount > 0;
}

async function create(db, courseId, userId, { questions, ...patch }) {
    const fields = Object.keys(patchColumns);
    const { rows: [{ id }] } = await db.query(`
        INSERT INTO classly.quizzes (course_id, created_by, ${Object.values(patchColumns).join(', ')})
        VALUES ($1, $2, ${fields.map((_, index) => `$${index + 3}`).join(', ')}) RETURNING id
    `, [courseId, userId, ...fields.map(field => patch[field])]);
    await saveQuestions(db, id, questions);
    return get(db, id, { keys: true });
}

async function update(db, quizId, { questions, ...patch }) {
    const fields = Object.keys(patch);
    if (fields.length) {
        await db.query(`
            UPDATE classly.quizzes SET ${fields.map((field, index) => `${patchColumns[field]} = $${index + 2}`).join(', ')} WHERE id = $1
        `, [quizId, ...fields.map(field => patch[field])]);
    } else {
        await db.query('UPDATE classly.quizzes SET updated_at = now() WHERE id = $1', [quizId]);
    }
    if (questions) await saveQuestions(db, quizId, questions);
    return get(db, quizId, { keys: true });
}

async function remove(db, quizId) {
    const { rowCount } = await db.query('DELETE FROM classly.quizzes WHERE id = $1', [quizId]);
    return rowCount > 0;
}

// Serialize requests by learner and course while allowing other learners to take the same quiz.
async function lockEnrollment(db, courseId, studentId) {
    const { rowCount } = await db.query(
        'SELECT 1 FROM classly.enrollments WHERE course_id = $1 AND student_id = $2 FOR NO KEY UPDATE',
        [courseId, studentId]);
    return rowCount > 0;
}

async function openAttempt(db, quizId, studentId) {
    const { rows: [row] } = await db.query(`
        SELECT ${attemptColumns}, attempt.quiz_snapshot AS snapshot, statement_timestamp() AS "serverTime",
            COALESCE(attempt.expires_at <= statement_timestamp(), false) AS overdue
        FROM classly.quiz_attempts AS attempt WHERE quiz_id = $1 AND student_id = $2 AND status = 'in-progress'
        ORDER BY started_at, id LIMIT 1
    `, [quizId, studentId]);
    return row ?? null;
}

async function attemptsUsed(db, quizId, studentId) {
    const { rows: [{ total }] } = await db.query(`
        SELECT count(*)::int AS total FROM classly.quiz_attempts
        WHERE quiz_id = $1 AND student_id = $2 AND status IN ('completed', 'timed-out')
    `, [quizId, studentId]);
    return total;
}

async function start(db, quiz, studentId) {
    const { rows: [attempt] } = await db.query(`
        WITH clock AS (SELECT clock_timestamp() AS started)
        INSERT INTO classly.quiz_attempts AS attempt (course_id, quiz_id, student_id, quiz_snapshot, total_points, started_at, expires_at)
        SELECT $1, $2, $3, $4, $5, started, CASE WHEN $6::int > 0 THEN started + make_interval(mins => $6) END FROM clock
        RETURNING ${attemptColumns}
    `, [quiz.course, quiz._id, studentId, quiz, quiz.totalPoints, quiz.timeLimit]);
    return { ...attempt, answers: [] };
}

async function forSubmission(db, attemptId, quizId, studentId) {
    const { rows: [row] } = await db.query(`
        SELECT ${attemptColumns}, attempt.quiz_snapshot AS snapshot, statement_timestamp() AS "serverTime",
            COALESCE(attempt.expires_at <= statement_timestamp(), false) AS overdue
        FROM classly.quiz_attempts AS attempt WHERE attempt.id = $1 AND quiz_id = $2 AND student_id = $3
    `, [attemptId, quizId, studentId]);
    return row ?? null;
}

async function finish(db, { attemptId, status, completedAt, score = 0, percentage = 0, passed = false, graded = [] }) {
    const { rows: [attempt] } = await db.query(`
        UPDATE classly.quiz_attempts AS attempt SET status = $2, completed_at = $3, score = $4, percentage = $5, passed = $6,
            time_taken_seconds = greatest(0, round(extract(epoch FROM ($3::timestamptz - started_at))))::int
        WHERE id = $1 RETURNING ${attemptColumns}
    `, [attemptId, status, completedAt, score, percentage, passed]);
    if (graded.length) {
        await db.query(`
            INSERT INTO classly.quiz_attempt_answers (attempt_id, question_index, answer, is_correct, points_earned)
            SELECT $1, "questionIndex", answer, "isCorrect", "pointsEarned" FROM jsonb_to_recordset($2::jsonb)
            AS entry("questionIndex" int, answer jsonb, "isCorrect" boolean, "pointsEarned" numeric)
        `, [attemptId, JSON.stringify(graded)]);
    }
    return { ...attempt, answers: graded };
}

async function findAttempt(db, attemptId) {
    const { rows: [row] } = await db.query(`
        SELECT ${attemptColumns}, ${answers}, attempt.quiz_snapshot AS snapshot
        FROM classly.quiz_attempts AS attempt WHERE attempt.id = $1
    `, [attemptId]);
    return row ?? null;
}

async function mine(db, quizId, studentId) {
    const { rows } = await db.query(`
        SELECT ${attemptColumns}, ${answers} FROM classly.quiz_attempts AS attempt
        WHERE quiz_id = $1 AND student_id = $2 ORDER BY attempt.created_at DESC, attempt.id DESC
    `, [quizId, studentId]);
    return rows;
}

async function analytics(db, quiz, showEmail) {
    const { rows: [summary] } = await db.query(`
        WITH finished AS (
            SELECT * FROM classly.quiz_attempts WHERE quiz_id = $1 AND status = 'completed'
        ), per_question AS (
            SELECT answer.question_index, count(*) AS total, count(*) FILTER (WHERE answer.is_correct) AS correct
            FROM finished
            JOIN classly.quiz_attempt_answers AS answer ON answer.attempt_id = finished.id
            JOIN classly.quiz_questions AS question ON question.quiz_id = $1 AND question.position = answer.question_index
            WHERE finished.quiz_snapshot IS NULL OR
                (finished.quiz_snapshot->'questions'->answer.question_index) - '_id' =
                (${questionJson} - '_id' || jsonb_build_object('correctAnswer', question.correct_answer))
            GROUP BY answer.question_index
        ), best AS (
            SELECT DISTINCT ON (student_id) * FROM finished ORDER BY student_id, percentage DESC, created_at, id
        )
        SELECT jsonb_build_object('totalAttempts', count(*), 'uniqueStudents', count(DISTINCT student_id),
            'passedAttempts', count(*) FILTER (WHERE passed),
            'passRate', COALESCE(round(100.0 * count(*) FILTER (WHERE passed) / NULLIF(count(*), 0)), 0),
            'avgScore', COALESCE(round(avg(percentage)), 0), 'avgTimeTaken', COALESCE(round(avg(time_taken_seconds)), 0)) AS overview,
            ARRAY(SELECT jsonb_build_object('questionIndex', question.position, 'questionText', question.question_text,
                'totalAnswers', COALESCE(per_question.total, 0), 'correctCount', COALESCE(per_question.correct, 0),
                'correctRate', COALESCE(round(100.0 * per_question.correct / NULLIF(per_question.total, 0)), 0))
                FROM classly.quiz_questions AS question LEFT JOIN per_question ON question.position = per_question.question_index
                WHERE question.quiz_id = $1 ORDER BY question.position) AS "questionStats",
            ARRAY(SELECT jsonb_build_object(
                'student', jsonb_build_object('_id', account.id, 'name', account.name, 'email', CASE WHEN $2 THEN account.email END),
                'percentage', best.percentage, 'passed', best.passed, 'timeTaken', best.time_taken_seconds)
                FROM best JOIN classly.users AS account ON account.id = best.student_id
                ORDER BY best.percentage DESC, best.created_at, best.id LIMIT 10) AS "topPerformers",
            ARRAY(SELECT jsonb_build_object('_id', id, 'quiz', quiz_id, 'student', student_id, 'course', course_id,
                'status', status, 'score', score, 'percentage', percentage, 'passed', passed, 'totalPoints', total_points,
                'timeTaken', time_taken_seconds, 'createdAt', created_at, 'completedAt', completed_at)
                FROM finished ORDER BY created_at DESC, id DESC LIMIT 10) AS "recentAttempts"
        FROM finished
    `, [quiz._id, showEmail]);
    return { quizTitle: quiz.title, totalQuestions: quiz.questions.length, passingScore: quiz.passingScore, ...summary };
}

module.exports = {
    transaction, lockQuiz, get, present, list, sectionInCourse, create, update, remove, lockEnrollment, openAttempt,
    attemptsUsed, start, forSubmission, finish, findAttempt, mine, analytics
};
