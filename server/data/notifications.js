// Tells every student enrolled in a course. A failure here must never fail the request that triggered it, so callers do not await it.
async function notifyCourseStudents(db, courseId, { title, message = '', type, link = '', priority = 'normal' }) {
    await db.query(`
        INSERT INTO classly.notifications (user_id, course_id, title, message, type, link, priority)
        SELECT student_id, $1, $2, $3, $4, $5, $6 FROM classly.enrollments WHERE course_id = $1
    `, [courseId, title, message, type, link, priority]);
}


const columns = `notification.id AS "_id", notification.title, notification.message, notification.type, notification.link,
    notification.priority, notification.read, notification.created_at AS "createdAt", notification.updated_at AS "updatedAt"`;

async function inbox(db, userId, { page, limit, offset }) {
    const [items, counts] = await Promise.all([
        db.query(`SELECT ${columns}, CASE WHEN course.id IS NULL THEN NULL ELSE jsonb_build_object('_id', course.id, 'title', course.title) END AS course
            FROM classly.notifications AS notification LEFT JOIN classly.courses AS course ON course.id = notification.course_id
            WHERE notification.user_id = $1 ORDER BY notification.created_at DESC, notification.id LIMIT $2 OFFSET $3`, [userId, limit, offset]),
        db.query('SELECT count(*)::int AS total FROM classly.notifications WHERE user_id = $1', [userId])
    ]);
    const { total } = counts.rows[0];
    return { notifications: items.rows, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
}

async function markRead(db, userId, id) {
    const { rows: [row] } = await db.query(`
        UPDATE classly.notifications AS notification SET read = true WHERE user_id = $1 AND id = $2 RETURNING ${columns}
    `, [userId, id]);
    return row ?? null;
}

async function custom(db, courseId, { title, message, priority, studentIds }) {
    const { rowCount } = await db.query(`
        INSERT INTO classly.notifications (user_id, course_id, title, message, type, priority)
        SELECT student_id, $1, $2, $3, 'custom', $4 FROM classly.enrollments
        WHERE course_id = $1 AND ($5::uuid[] IS NULL OR student_id = ANY($5))
    `, [courseId, title, message, priority, studentIds]);
    return rowCount;
}

async function dueReminders(db) {
    await db.query(`
        WITH candidates AS (
            SELECT lecture.id, lecture.due_date, enrollment.student_id
            FROM classly.lectures AS lecture JOIN classly.sections AS section ON section.id = lecture.section_id AND section.is_public
            JOIN classly.courses AS course ON course.id = lecture.course_id AND course.status = 'Published'
                AND NOT course.is_admin_blocked AND course.notify_due_date_reminder
            JOIN classly.enrollments AS enrollment ON enrollment.course_id = course.id
            WHERE lecture.is_public AND lecture.due_date BETWEEN now() AND now() + interval '24 hours'
        ), emitted AS (
            INSERT INTO classly.due_date_reminders (lecture_id, user_id, due_at)
            SELECT id, student_id, due_date FROM candidates ON CONFLICT DO NOTHING RETURNING lecture_id, user_id, due_at
        )
        INSERT INTO classly.notifications (user_id, course_id, title, message, type, link, priority)
        SELECT emitted.user_id, lecture.course_id, 'Due soon: ' || lecture.title,
            lecture.title || ' is due on ' || to_char(emitted.due_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC',
            'due_date', '/course/' || lecture.course_id || '/lecture/' || lecture.id, 'important'
        FROM emitted JOIN classly.lectures AS lecture ON lecture.id = emitted.lecture_id
    `);
}

module.exports = { notifyCourseStudents, inbox, markRead, custom, dueReminders };
