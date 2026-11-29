const { isId } = require('./access');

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
    `, [id(userId), id(studentId), id(courseId), id(lectureId), action, method, url, data, ip, details]);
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

module.exports = { record, listForUser };
