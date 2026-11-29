const toApi = row => ({
    _id: row.id, user: { _id: row.userId, name: row.userName }, course: row.courseId, lecture: row.lectureId,
    action: 'Comment', details: row.content, content: row.content, createdAt: row.createdAt
});

async function add(db, { courseId, lectureId, userId, content }) {
    const { rows: [row] } = await db.query(`
        WITH inserted AS (INSERT INTO classly.lecture_comments (course_id, lecture_id, user_id, content) VALUES ($1, $2, $3, $4) RETURNING *)
        SELECT inserted.id, inserted.user_id AS "userId", account.name AS "userName", inserted.course_id AS "courseId",
            inserted.lecture_id AS "lectureId", inserted.content, inserted.created_at AS "createdAt"
        FROM inserted JOIN classly.users AS account ON account.id = inserted.user_id
    `, [courseId, lectureId, userId, content]);
    return toApi(row);
}

async function list(db, lectureId) {
    const { rows } = await db.query(`
        SELECT comment.id, comment.user_id AS "userId", account.name AS "userName", comment.course_id AS "courseId",
            comment.lecture_id AS "lectureId", comment.content, comment.created_at AS "createdAt"
        FROM classly.lecture_comments AS comment JOIN classly.users AS account ON account.id = comment.user_id
        WHERE comment.lecture_id = $1 ORDER BY comment.created_at DESC LIMIT 200
    `, [lectureId]);
    return rows.map(toApi);
}

module.exports = { add, list };
