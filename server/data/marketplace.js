const { escapeLike } = require('./courses');
const visible = "course.is_marketplace AND course.status = 'Published' AND NOT course.is_admin_blocked";
const ordering = new Map([
    ['newest', 'course.created_at DESC'], ['popular', 'stats.enrollment_count DESC'],
    ['rating', 'stats.rating_average DESC'], ['price-low', 'course.price'], ['price-high', 'course.price DESC']
]);

async function list(db, { page, limit, offset, category, level, minPrice, maxPrice, minRating, sortBy, keyword }) {
    const pattern = keyword ? `%${escapeLike(keyword)}%` : null;
    const { rows: [row] } = await db.query(`
        WITH filtered AS (
            SELECT course.id FROM classly.courses AS course JOIN classly.course_stats AS stats ON stats.course_id = course.id
            WHERE ${visible} AND ($1::text IS NULL OR course.category = $1) AND ($2::text IS NULL OR course.level = $2)
                AND ($3::numeric IS NULL OR course.price >= $3) AND ($4::numeric IS NULL OR course.price <= $4)
                AND ($5::numeric IS NULL OR stats.rating_average >= $5)
                AND ($6::text IS NULL OR course.title ILIKE $6 OR course.description ILIKE $6 OR course.category ILIKE $6
                    OR EXISTS (SELECT 1 FROM unnest(course.tags) AS tag WHERE tag ILIKE $6))
        )
        SELECT (SELECT count(*)::int FROM filtered) AS total,
            ARRAY(SELECT jsonb_build_object('_id', course.id, 'title', course.title, 'description', course.description,
                'thumbnail', course.thumbnail, 'price', course.price, 'originalPrice', course.original_price, 'currency', course.currency,
                'category', course.category, 'level', course.level, 'tags', course.tags, 'createdAt', course.created_at,
                'rating', jsonb_build_object('average', stats.rating_average, 'count', stats.rating_count),
                'enrollmentCount', stats.enrollment_count, 'user', jsonb_build_object('_id', owner.id, 'name', owner.name, 'profileImage', owner.profile_image))
                FROM filtered JOIN classly.courses AS course USING (id) JOIN classly.course_stats AS stats ON stats.course_id = course.id
                JOIN classly.users AS owner ON owner.id = course.owner_id
                ORDER BY ${ordering.get(sortBy) ?? ordering.get('newest')}, course.id LIMIT $7 OFFSET $8) AS courses
    `, [category, level, minPrice, maxPrice, minRating, pattern, limit, offset]);
    return { courses: row.courses, pagination: { page, limit, total: row.total, pages: Math.ceil(row.total / limit) } };
}

async function categories(db) {
    const { rows } = await db.query(`SELECT DISTINCT category FROM classly.courses AS course WHERE ${visible} AND category <> '' ORDER BY category`);
    return rows.map(row => row.category);
}

async function instructor(db, courseId) {
    const { rows: [row] } = await db.query(`
        SELECT owner.id AS "_id", owner.name, owner.bio, owner.profile_image AS "profileImage"
        FROM classly.courses AS course JOIN classly.users AS owner ON owner.id = course.owner_id
        WHERE course.id = $1 AND ${visible}
    `, [courseId]);
    return row ?? null;
}

module.exports = { list, categories, instructor };
