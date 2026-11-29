const sortOrders = new Map([
    ['newest', 'review.created_at DESC, review.id DESC'],
    ['oldest', 'review.created_at, review.id'],
    ['highest', 'review.rating DESC, review.created_at DESC, review.id DESC'],
    ['lowest', 'review.rating, review.created_at DESC, review.id DESC'],
    ['helpful', 'votes.helpful DESC, review.created_at DESC, review.id DESC']
]);
const isReviewSort = value => sortOrders.has(value);

const voteCount = '(SELECT count(*)::int FROM classly.review_votes WHERE review_id = review.id)';
const profile = "jsonb_build_object('_id', account.id, 'name', account.name, 'profileImage', account.profile_image)";
const columns = user => `review.id AS "_id", review.course_id AS course, ${user} AS "user", review.rating, review.comment,
    ${voteCount} AS helpful, review.created_at AS "createdAt", review.updated_at AS "updatedAt"`;

async function list(db, courseId, { page = 1, limit = 10, sortBy = 'newest' } = {}) {
    const order = sortOrders.get(sortBy);
    const { rows: [result] } = await db.query(`
        WITH ratings AS (
            SELECT rating, count(*)::int AS count FROM classly.reviews WHERE course_id = $1 GROUP BY rating
        )
        SELECT COALESCE((SELECT rating_count FROM classly.course_stats WHERE course_id = $1), 0) AS total,
            ARRAY(SELECT jsonb_build_object('_id', rating, 'count', count) FROM ratings ORDER BY rating DESC) AS "ratingDistribution",
            ARRAY(SELECT jsonb_build_object(
                '_id', review.id, 'course', review.course_id, 'user', ${profile}, 'rating', review.rating,
                'comment', review.comment, 'helpful', votes.helpful, 'createdAt', review.created_at, 'updatedAt', review.updated_at
            ) FROM classly.reviews AS review
                JOIN classly.users AS account ON account.id = review.user_id
                CROSS JOIN LATERAL (SELECT ${voteCount} AS helpful) AS votes
                WHERE review.course_id = $1 ORDER BY ${order} LIMIT $2 OFFSET $3
            ) AS reviews
    `, [courseId, limit, (page - 1) * limit]);
    return {
        reviews: result.reviews,
        ratingDistribution: result.ratingDistribution,
        pagination: { page, limit, total: result.total, pages: Math.ceil(result.total / limit) }
    };
}

async function purchased(db, courseId, userId) {
    const { rowCount } = await db.query(
        "SELECT 1 FROM classly.purchases WHERE course_id = $1 AND user_id = $2 AND status = 'completed'",
        [courseId, userId]);
    return rowCount > 0;
}

async function create(db, courseId, userId, { rating, comment }) {
    const { rows: [review] } = await db.query(`
        WITH saved AS (
            INSERT INTO classly.reviews (course_id, user_id, rating, comment) VALUES ($1, $2, $3, $4)
            ON CONFLICT (user_id, course_id) DO NOTHING RETURNING *
        )
        SELECT ${columns(profile)} FROM saved AS review JOIN classly.users AS account ON account.id = review.user_id
    `, [courseId, userId, rating, comment]);
    return review ?? null;
}

async function mine(db, courseId, userId) {
    const { rows: [review] } = await db.query(
        `SELECT ${columns('review.user_id')} FROM classly.reviews AS review WHERE course_id = $1 AND user_id = $2`, [courseId, userId]);
    return review ?? null;
}

async function find(db, reviewId) {
    const { rows: [row] } = await db.query('SELECT user_id AS "authorId", course_id AS "courseId" FROM classly.reviews WHERE id = $1', [reviewId]);
    return row ?? null;
}

async function update(db, id, { rating, comment }) {
    const { rows: [review] } = await db.query(`
        WITH saved AS (
            UPDATE classly.reviews SET rating = COALESCE($2, rating), comment = COALESCE($3, comment)
            WHERE id = $1 RETURNING *
        )
        SELECT ${columns(profile)} FROM saved AS review JOIN classly.users AS account ON account.id = review.user_id
    `, [id, rating, comment]);
    return review ?? null;
}

async function remove(db, id) {
    const { rows: [review] } = await db.query('DELETE FROM classly.reviews WHERE id = $1 RETURNING id', [id]);
    return review ?? null;
}

async function vote(db, reviewId, userId) {
    const { rowCount } = await db.query(`
        INSERT INTO classly.review_votes (review_id, user_id) VALUES ($1, $2)
        ON CONFLICT (review_id, user_id) DO NOTHING
    `, [reviewId, userId]);

    // A fresh snapshot sees the winning vote when on-conflict had to wait for a concurrent insert.
    const { rows: [review] } = await db.query(
        `SELECT ${voteCount} AS helpful FROM classly.reviews AS review WHERE id = $1`, [reviewId]);
    return review ? { ...review, added: rowCount > 0 } : null;
}

module.exports = { isReviewSort, list, purchased, create, mine, find, update, remove, vote };
