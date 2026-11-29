const columns = `broadcast.id AS "_id", broadcast.course_id AS course, broadcast.title, broadcast.message,
    broadcast.priority, broadcast.is_active AS "isActive", broadcast.created_at AS "createdAt", broadcast.updated_at AS "updatedAt",
    jsonb_build_object('_id', author.id, 'name', author.name) AS "createdBy"`;
const authorJoin = 'JOIN classly.users AS author ON author.id = broadcast.created_by';

async function list(db, courseId, active, { page, limit, offset }) {
    const filter = 'WHERE course_id = $1 AND (NOT $2::boolean OR is_active)';
    const [items, counts] = await Promise.all([
        db.query(`SELECT ${columns} FROM classly.broadcasts AS broadcast ${authorJoin} ${filter}
            ORDER BY broadcast.created_at DESC, broadcast.id LIMIT $3 OFFSET $4`, [courseId, active, limit, offset]),
        db.query(`SELECT count(*)::int AS total FROM classly.broadcasts ${filter}`, [courseId, active])
    ]);
    const { total } = counts.rows[0];
    return { broadcasts: items.rows, pagination: { page, limit, total, pages: Math.ceil(total / limit) } };
}

async function find(db, id) {
    const { rows: [row] } = await db.query('SELECT course_id AS course, created_by AS "authorId" FROM classly.broadcasts WHERE id = $1', [id]);
    return row ?? null;
}

async function save(db, { id, course, author, title, message, priority, isActive }) {
    const { rows: [row] } = await db.query(`
        WITH saved AS (
            ${id ? `UPDATE classly.broadcasts SET title = COALESCE($2, title), message = COALESCE($3, message),
                    priority = COALESCE($4, priority), is_active = COALESCE($5, is_active) WHERE id = $1 RETURNING *`
        : `INSERT INTO classly.broadcasts (course_id, created_by, title, message, priority)
                VALUES ($1, $2, $3, $4, $5) RETURNING *`}
        ) SELECT ${columns} FROM saved AS broadcast ${authorJoin}
    `, id ? [id, title, message, priority, isActive] : [course, author, title, message, priority]);
    return row ?? null;
}

async function unread(db, courseId, userId) {
    const { rows: [row] } = await db.query(`
        SELECT count(*)::int AS "unreadCount" FROM classly.broadcasts
        WHERE course_id = $1 AND is_active AND created_by <> $2
            AND created_at > COALESCE((SELECT last_viewed_at FROM classly.broadcast_views WHERE course_id = $1 AND user_id = $2), '-infinity')
    `, [courseId, userId]);
    return row;
}

const markRead = (db, courseId, userId) => db.query(`
    INSERT INTO classly.broadcast_views (course_id, user_id) VALUES ($1, $2)
    ON CONFLICT (course_id, user_id) DO UPDATE SET last_viewed_at = greatest(classly.broadcast_views.last_viewed_at, EXCLUDED.last_viewed_at)
`, [courseId, userId]);

module.exports = { list, find, save, unread, markRead };
