const activities = require('./activities');

async function courseAnalytics(db, course) {
    const [{ rows: [summary] }, dailyActivity, recentActivity] = await Promise.all([
        db.query(`
            WITH completed AS (
                SELECT student_id, lecture_id FROM classly.lecture_progress
                WHERE course_id = $1 AND status = $2
            ), lecture_totals AS (
                SELECT count(*) AS total FROM classly.lectures WHERE course_id = $1
            ), student_counts AS (
                SELECT enrollment.student_id, enrollment.created_at, count(completed.lecture_id) AS completed
                FROM classly.enrollments AS enrollment
                LEFT JOIN completed ON completed.student_id = enrollment.student_id
                WHERE enrollment.course_id = $1
                GROUP BY enrollment.student_id, enrollment.created_at
            ), student_stats AS (
                SELECT student_counts.*, COALESCE(round(100.0 * completed / NULLIF(total, 0)), 0) AS percent
                FROM student_counts CROSS JOIN lecture_totals
            ), overview AS (
                SELECT count(*) AS students,
                    count(*) FILTER (WHERE total > 0 AND completed = total) AS finished,
                    COALESCE(round(100.0 * sum(completed) / NULLIF(sum(total), 0)), 0) AS average,
                    count(*) FILTER (WHERE created_at >= now() - interval '7 days') AS recent,
                    jsonb_build_object(
                        '0-25', count(*) FILTER (WHERE percent <= 25),
                        '25-50', count(*) FILTER (WHERE percent > 25 AND percent <= 50),
                        '50-75', count(*) FILTER (WHERE percent > 50 AND percent <= 75),
                        '75-100', count(*) FILTER (WHERE percent > 75)
                    ) AS distribution
                FROM student_stats CROSS JOIN lecture_totals
            ), lecture_stats AS (
                SELECT lecture.title, lecture.number, section.title AS "sectionTitle", section.position AS section_position,
                    lecture.section_id, lecture.position, count(completed.student_id) AS "completedCount",
                    COALESCE(round(100.0 * count(completed.student_id) / NULLIF(overview.students, 0)), 0) AS "completionRate"
                FROM classly.lectures AS lecture
                JOIN classly.sections AS section ON section.id = lecture.section_id
                LEFT JOIN completed ON completed.lecture_id = lecture.id
                CROSS JOIN overview
                WHERE lecture.course_id = $1
                GROUP BY lecture.id, section.id, overview.students
            )
            SELECT jsonb_build_object(
                'totalStudents', overview.students, 'totalLectures', lecture_totals.total, 'studentsCompleted', overview.finished,
                'averageProgress', overview.average, 'recentEnrollments', overview.recent
            ) AS overview, overview.distribution AS "progressDistribution",
            ARRAY(
                SELECT jsonb_build_object('title', title, 'number', number, 'sectionTitle', "sectionTitle",
                    'completedCount', "completedCount", 'completionRate', "completionRate")
                FROM lecture_stats ORDER BY "completionRate" DESC, section_position, position
            ) AS "lectureStats",
            ARRAY(
                SELECT jsonb_build_object('title', section.title, 'lectureCount', count(lecture_stats.section_id),
                    'averageCompletion', COALESCE(round(100.0 * sum("completedCount") /
                        NULLIF(count(lecture_stats.section_id)::numeric * overview.students, 0)), 0))
                FROM classly.sections AS section
                LEFT JOIN lecture_stats ON lecture_stats.section_id = section.id
                WHERE section.course_id = $1 GROUP BY section.id ORDER BY section.position
            ) AS "sectionStats",
            ARRAY(
                SELECT jsonb_build_object('studentId', stats.student_id, 'studentName', account.name,
                    'completedLectures', stats.completed, 'progressPercent', stats.percent, 'enrolledAt', stats.created_at)
                FROM student_stats AS stats JOIN classly.users AS account ON account.id = stats.student_id
                ORDER BY stats.percent DESC, stats.created_at, stats.student_id LIMIT 5
            ) AS "topStudents"
            FROM overview CROSS JOIN lecture_totals
        `, [course.id, course.completedStatus]),
        activities.dailyForAnalytics(db, course.id),
        activities.recentForAnalytics(db, course.id)
    ]);
    return { courseTitle: course.title, ...summary, dailyActivity, recentActivity };
}

// Sections and lecture totals are computed over the same curriculum as the detail or learner view.
const sectionProgress = `
    WITH lecture_state AS (
        SELECT lecture.id, lecture.section_id, lecture.title, lecture.number, lecture.position, lecture.due_date,
            COALESCE(progress.status, 'Not Started') AS status, progress.completed_at,
            progress.status = $3 AS completed,
            CASE WHEN progress.status = $3 THEN progress.completed_at ELSE progress.updated_at END AS status_date
        FROM classly.lectures AS lecture
        JOIN classly.sections AS section ON section.id = lecture.section_id
        LEFT JOIN classly.lecture_progress AS progress
            ON progress.course_id = lecture.course_id AND progress.lecture_id = lecture.id AND progress.student_id = $2
        WHERE lecture.course_id = $1 AND ($4::boolean OR (section.is_public AND lecture.is_public))
    ), section_progress AS (
        SELECT section.id, section.title, row_number() OVER (ORDER BY section.position) AS number,
            count(lecture_state.id) AS total, count(*) FILTER (WHERE lecture_state.completed) AS completed,
            COALESCE(round(100.0 * count(*) FILTER (WHERE lecture_state.completed) / NULLIF(count(lecture_state.id), 0)), 0) AS percent
        FROM classly.sections AS section LEFT JOIN lecture_state ON lecture_state.section_id = section.id
        WHERE section.course_id = $1 AND ($4 OR section.is_public)
        GROUP BY section.id
    ), totals AS (
        SELECT count(*) AS total, count(*) FILTER (WHERE completed) AS completed,
            COALESCE(round(100.0 * count(*) FILTER (WHERE completed) / NULLIF(count(*), 0)), 0) AS percent
        FROM lecture_state
    )
`;

async function studentProgressDetail(db, course, studentId) {
    const { rows: [detail] } = await db.query(`
        ${sectionProgress}
        SELECT jsonb_build_object('_id', account.id, 'name', account.name, 'email', account.email) AS student,
            jsonb_build_object('_id', enrollment.course_id, 'title', $5::text, 'completedStatus', $3,
                'lectureStatuses', ARRAY(SELECT jsonb_build_object('label', label, 'color', color)
                    FROM classly.course_statuses WHERE course_id = $1 ORDER BY position)) AS course,
            jsonb_build_object('completedLectures', totals.completed, 'totalLectures', totals.total, 'progressPercent', totals.percent) AS progress,
            ARRAY(SELECT jsonb_build_object('_id', section.id, 'title', section.title, 'sectionNumber', section.number,
                'completedCount', section.completed, 'totalCount', section.total, 'progressPercent', section.percent,
                'lectures', ARRAY(SELECT jsonb_build_object('_id', lecture.id, 'title', lecture.title, 'number', lecture.number,
                    'status', lecture.status, 'statusDate', lecture.status_date)
                    FROM lecture_state AS lecture WHERE lecture.section_id = section.id ORDER BY lecture.position))
                FROM section_progress AS section ORDER BY section.number) AS sections,
            enrollment.created_at AS "enrolledAt"
        FROM classly.enrollments AS enrollment
        JOIN classly.users AS account ON account.id = enrollment.student_id
        CROSS JOIN totals
        WHERE enrollment.course_id = $1 AND enrollment.student_id = $2
    `, [course.id, studentId, course.completedStatus, true, course.title]);
    return detail ?? null;
}

async function learnerProgress(db, course, studentId, showHidden) {
    const { rows: [summary] } = await db.query(`
        ${sectionProgress}, quizzes AS (
            SELECT quiz.id, quiz.title, quiz.passing_score, quiz.created_at,
                count(attempt.id) AS attempts, COALESCE(max(attempt.percentage), 0) AS best,
                COALESCE((array_agg(attempt.passed ORDER BY attempt.percentage DESC, attempt.created_at, attempt.id))[1], false) AS passed,
                COALESCE(jsonb_agg(jsonb_build_object('score', attempt.percentage, 'date', COALESCE(attempt.completed_at, attempt.created_at))
                    ORDER BY attempt.created_at, attempt.id) FILTER (WHERE attempt.id IS NOT NULL), '[]') AS scores
            FROM classly.quizzes AS quiz LEFT JOIN classly.sections AS section ON section.id = quiz.section_id
            LEFT JOIN classly.quiz_attempts AS attempt ON attempt.quiz_id = quiz.id AND attempt.student_id = $2
                AND attempt.status IN ('completed', 'timed-out')
            WHERE quiz.course_id = $1 AND quiz.is_active AND ($4 OR quiz.section_id IS NULL OR section.is_public)
            GROUP BY quiz.id
        )
        SELECT jsonb_build_object('totalLectures', totals.total, 'completedLectures', totals.completed, 'overallPercent', totals.percent,
            'totalQuizzes', (SELECT count(*) FROM quizzes), 'quizzesPassed', (SELECT count(*) FROM quizzes WHERE passed)) AS overview,
            ARRAY(SELECT jsonb_build_object('title', title, 'total', total, 'completed', completed, 'percent', percent)
                FROM section_progress ORDER BY number) AS "sectionProgress",
            COALESCE((SELECT jsonb_object_agg(day, count) FROM (
                SELECT to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(*)
                FROM lecture_state WHERE completed AND completed_at IS NOT NULL GROUP BY 1
            ) AS completions), '{}') AS "completionTimeline",
            COALESCE((SELECT jsonb_object_agg(status, count) FROM (
                SELECT status, count(*) FROM lecture_state GROUP BY status
            ) AS statuses), '{}') AS "statusDistribution",
            (SELECT jsonb_build_object('onTime', count(*) FILTER (WHERE completed_at <= due_date),
                'late', count(*) FILTER (WHERE completed_at > due_date)) FROM lecture_state WHERE completed) AS submissions,
            ARRAY(SELECT jsonb_build_object('title', title, 'passingScore', passing_score, 'totalAttempts', attempts,
                'bestScore', best, 'passed', passed, 'scores', scores) FROM quizzes ORDER BY created_at, id) AS "quizPerformance"
        FROM totals
    `, [course.id, studentId, course.completedStatus, showHidden]);
    return summary;
}

async function myAnalytics(db, course, studentId, showHidden) {
    const [summary, activityTimeline, recentActivity] = await Promise.all([
        learnerProgress(db, course, studentId, showHidden),
        activities.dailyForAnalytics(db, course.id, studentId, showHidden),
        activities.recentForAnalytics(db, course.id, studentId, showHidden)
    ]);
    return { courseTitle: course.title, ...summary, activityTimeline, recentActivity };
}

module.exports = { courseAnalytics, studentProgressDetail, myAnalytics };
