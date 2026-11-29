const { escapeLike } = require('./courses');
const { isId } = require('./access');

// Keys that must never reach the audit trail, wherever they appear in a request body.
const secretKeys = new Set(['password', 'currentpassword', 'newpassword', 'token', 'code', 'apikey', 'accountnumber', 'ifsccode', 'upiid', 'paypalemail', 'stripeaccountid', 'notes', 'filedata']);
const redact = value => {
    if (Array.isArray(value)) return value.map(redact);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'sections' && !secretKeys.has(key.toLowerCase())).map(([key, inner]) => [key, redact(inner)]));
};

// One line in the audit trail. A course, lecture or person that no longer exists is recorded as empty, never as an error,
// and a lecture with no course named takes the lecture's own course.
async function record(db, { userId = null, studentId = null, courseId = null, lectureId = null, action, method = 'SYSTEM', url = null, data = null, ip = null, details = null }) {
    const id = value => (isId(value) ? value : null);
    await db.query(`
        INSERT INTO classly.activities (user_id, student_id, course_id, lecture_id, action, method, url, data, ip, details)
        VALUES (
            (SELECT id FROM classly.users WHERE id = $1::uuid), (SELECT id FROM classly.users WHERE id = $2::uuid),
            COALESCE((SELECT id FROM classly.courses WHERE id = $3::uuid), (SELECT course_id FROM classly.lectures WHERE id = $4::uuid)),
            (SELECT id FROM classly.lectures WHERE id = $4::uuid), $5, $6, $7, $8, $9, $10)
    `, [id(userId), id(studentId), id(courseId), id(lectureId), action, method, url, redact(data), ip, details]);
}

// A person's activity in one course, newest first, without their private notes.
async function listForUser(db, courseId, userId, { page, limit }) {
    const filter = `activity.course_id = $1 AND activity.user_id = $2 AND activity.action <> 'Note Updated'`;
    const [{ rows: [{ total }] }, { rows }] = await Promise.all([
        db.query(`SELECT count(*)::integer AS total FROM classly.activities AS activity WHERE ${filter}`, [courseId, userId]),
        db.query(`
            SELECT activity.id AS "_id", activity.action, activity.method, activity.url, activity.details, activity.created_at AS "createdAt",
                lecture.id AS "lectureId", lecture.title AS "lectureTitle", lecture.number AS "lectureNumber",
                account.id AS "userId", account.name AS "userName", account.email AS "userEmail", account.role AS "userRole"
            FROM classly.activities AS activity
            LEFT JOIN classly.lectures AS lecture ON lecture.id = activity.lecture_id
            LEFT JOIN classly.users AS account ON account.id = activity.user_id
            WHERE ${filter} ORDER BY activity.created_at DESC, activity.id LIMIT $3 OFFSET $4
        `, [courseId, userId, limit, limit * (page - 1)])
    ]);
    return {
        total,
        activities: rows.map(row => ({
            _id: row._id, action: row.action, method: row.method, url: row.url, details: row.details, createdAt: row.createdAt,
            lecture: row.lectureId ? { _id: row.lectureId, title: row.lectureTitle, number: row.lectureNumber } : null,
            user: { _id: row.userId, name: row.userName, email: row.userEmail, role: row.userRole }
        }))
    };
}

// Course staff get the course timeline. Learners get their own events for curriculum they can see.
const analyticsFrom = `
    FROM classly.activities AS activity
    LEFT JOIN classly.lectures AS lecture ON lecture.id = activity.lecture_id
    LEFT JOIN classly.sections AS section ON section.id = lecture.section_id
    WHERE activity.course_id = $1
        AND (($2::uuid IS NULL AND activity.action <> 'Note Updated') OR activity.user_id = $2)
        AND ($3::boolean OR activity.lecture_id IS NULL OR (lecture.is_public AND section.is_public))
`;

async function dailyForAnalytics(db, courseId, userId = null, showHidden = true) {
    const { rows } = await db.query(`
        WITH bounds AS (
            SELECT (now() AT TIME ZONE 'UTC')::date AS today
        ), counts AS (
            SELECT (activity.created_at AT TIME ZONE 'UTC')::date AS day, count(*)::int AS total,
                count(*) FILTER (WHERE activity.action = 'Completed')::int AS completed
            ${analyticsFrom}
            AND activity.created_at >= (((SELECT today FROM bounds) - 29)::timestamp AT TIME ZONE 'UTC')
            AND activity.created_at < (((SELECT today FROM bounds) + 1)::timestamp AT TIME ZONE 'UTC')
            GROUP BY 1
        )
        SELECT to_char(today - day_offset.day, 'YYYY-MM-DD') AS date, COALESCE(total, 0) AS total, COALESCE(completed, 0) AS completed
        FROM bounds CROSS JOIN generate_series(29, 0, -1) AS day_offset(day)
        LEFT JOIN counts ON counts.day = today - day_offset.day
        ORDER BY date
    `, [courseId, userId, showHidden]);
    return userId ? rows.map(({ date, total }) => ({ date, count: total })) : rows;
}

async function recentForAnalytics(db, courseId, userId = null, showHidden = true) {
    const { rows } = await db.query(`
        SELECT activity.action, activity.details, activity.created_at AS "createdAt" ${analyticsFrom}
        ${userId ? '' : "AND activity.created_at >= ((now() AT TIME ZONE 'UTC')::date - 29)::timestamp AT TIME ZONE 'UTC'"}
        ORDER BY activity.created_at DESC, activity.id DESC LIMIT 10
    `, [courseId, userId, showHidden]);
    return rows;
}

async function feed(db, { viewerId = null, page, limit, dateFrom, dateTo, methods, actions, user, search }) {
    const pattern = value => value ? `%${escapeLike(value)}%` : null;
    const { rows: [{ total, activities }] } = await db.query(`
        WITH matches AS (
            SELECT activity.id, activity.created_at
            FROM classly.activities AS activity
            LEFT JOIN classly.users AS actor ON actor.id = activity.user_id
            LEFT JOIN classly.users AS student ON student.id = activity.student_id
            WHERE ($1::uuid IS NULL OR (activity.action <> 'Impersonated' AND (activity.user_id = $1 OR activity.student_id = $1)))
                AND ($2::timestamptz IS NULL OR activity.created_at >= $2)
                AND ($3::timestamptz IS NULL OR activity.created_at < $3)
                AND ($4::text[] IS NULL OR activity.method = ANY($4))
                AND ($5::text[] IS NULL OR activity.action = ANY($5))
                AND ($6::text IS NULL OR actor.name ILIKE $6 OR actor.email ILIKE $6 OR student.name ILIKE $6 OR student.email ILIKE $6)
                AND ($7::text IS NULL OR activity.action ILIKE $7 OR activity.method ILIKE $7 OR
                    (($1 IS NULL OR activity.user_id = $1) AND ((activity.action <> 'Note Updated' AND activity.details ILIKE $7) OR activity.url ILIKE $7)))
        ), page AS (
            SELECT id FROM matches ORDER BY created_at DESC, id DESC LIMIT $8 OFFSET $9
        )
        SELECT (SELECT count(*)::int FROM matches) AS total,
            ARRAY(
                SELECT jsonb_build_object('_id', activity.id, 'action', activity.action, 'method', activity.method,
                    'createdAt', activity.created_at, 'details', CASE
                        WHEN activity.action = 'Note Updated' THEN 'Updated progress notes'
                        WHEN $1 IS NULL OR activity.user_id = $1 THEN activity.details
                        WHEN activity.action IN ('Enrolled', 'Unenrolled') THEN activity.action || ' in course'
                    END,
                    'url', CASE WHEN $1 IS NULL OR activity.user_id = $1 THEN activity.url END,
                    'ip', CASE WHEN $1 IS NULL OR activity.user_id = $1 THEN activity.ip END,
                    'data', CASE WHEN activity.action <> 'Note Updated' AND ($1 IS NULL OR activity.user_id = $1) THEN activity.data END,
                    'user', CASE WHEN actor.id IS NOT NULL AND ($1 IS NULL OR actor.id = $1)
                        THEN jsonb_build_object('_id', actor.id, 'name', actor.name, 'email', actor.email, 'role', actor.role) END,
                    'student', CASE WHEN student.id IS NOT NULL AND ($1 IS NULL OR student.id = $1)
                        THEN jsonb_build_object('_id', student.id, 'name', student.name, 'email', student.email, 'role', student.role) END,
                    'course', CASE WHEN course.id IS NOT NULL THEN jsonb_build_object('_id', course.id, 'title', course.title) END,
                    'lecture', CASE WHEN lecture.id IS NOT NULL
                        THEN jsonb_build_object('_id', lecture.id, 'title', lecture.title, 'number', lecture.number) END)
                FROM page JOIN classly.activities AS activity ON activity.id = page.id
                LEFT JOIN classly.users AS actor ON actor.id = activity.user_id
                LEFT JOIN classly.users AS student ON student.id = activity.student_id
                LEFT JOIN classly.courses AS course ON course.id = activity.course_id
                LEFT JOIN classly.lectures AS lecture ON lecture.id = activity.lecture_id
                ORDER BY activity.created_at DESC, activity.id DESC
            ) AS activities
    `, [viewerId, dateFrom, dateTo, methods, actions, pattern(user), pattern(search), limit, (page - 1) * limit]);
    return { activities: activities.map(activity => ({ ...activity, data: redact(activity.data) })), page, pages: Math.ceil(total / limit), total };
}

module.exports = { record, redact, listForUser, dailyForAnalytics, recentForAnalytics, feed };
