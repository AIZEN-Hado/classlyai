const fields = `purchase.id AS "_id", purchase.course_id AS "courseId", purchase.user_id AS "userId",
    purchase.instructor_id AS "instructorId", purchase.status, purchase.amount::float8 AS amount, purchase.currency,
    purchase.original_price::float8 AS "originalPrice", purchase.discount_amount::float8 AS "discountAmount",
    purchase.stripe_session_id AS "stripeSessionId", purchase.stripe_payment_intent_id AS "stripePaymentIntentId",
    purchase.coupon_id AS "couponId", purchase.invoice_number AS "invoiceNumber", purchase.invoice_status AS "invoiceStatus",
    purchase.purchased_at AS "purchasedAt", purchase.created_at AS "createdAt"`;

const checkoutLock = (db, userId, courseId) => db.query(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 41))', [`${userId}:${courseId}`]);

async function byUser(db, courseId, userId, lock = false) {
    const { rows: [row] } = await db.query(`
        SELECT ${fields} FROM classly.purchases AS purchase WHERE course_id = $1 AND user_id = $2 ${lock ? 'FOR UPDATE' : ''}
    `, [courseId, userId]);
    return row ?? null;
}

async function pending(db, { userId, courseId, instructorId, amount, currency, originalPrice, discountAmount, couponId, sessionId }) {
    const { rows: [row] } = await db.query(`
        INSERT INTO classly.purchases AS purchase
            (user_id, course_id, instructor_id, amount, currency, original_price, discount_amount, coupon_id, stripe_session_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (user_id, course_id) DO UPDATE SET instructor_id = EXCLUDED.instructor_id, amount = EXCLUDED.amount,
            currency = EXCLUDED.currency, original_price = EXCLUDED.original_price, discount_amount = EXCLUDED.discount_amount,
            coupon_id = EXCLUDED.coupon_id, stripe_session_id = EXCLUDED.stripe_session_id, status = 'pending',
            stripe_payment_intent_id = '', invoice_number = NULL, invoice_status = NULL
        WHERE purchase.status = 'failed'
        RETURNING ${fields}
    `, [userId, courseId, instructorId, amount, currency, originalPrice, discountAmount, couponId, sessionId]);
    return row ?? null;
}

async function bySession(db, sessionId, userId = null, lock = false) {
    const { rows: [row] } = await db.query(`
        SELECT ${fields}, jsonb_build_object('_id', course.id, 'title', course.title) AS course
        FROM classly.purchases AS purchase JOIN classly.courses AS course ON course.id = purchase.course_id
        WHERE stripe_session_id = $1 AND ($2::uuid IS NULL OR user_id = $2) ${lock ? 'FOR UPDATE OF purchase' : ''}
    `, [sessionId, userId]);
    return row ?? null;
}

// The purchase row is locked by the caller. The reserved coupon and enrollment commit with the invoice.
async function complete(db, purchase, paymentId) {
    if (purchase.status !== 'pending') return;
    if (purchase.couponId) {
        await db.query('UPDATE classly.coupons SET used_count = used_count + 1 WHERE id = $1', [purchase.couponId]);
    }
    await db.query(`
        UPDATE classly.purchases SET status = 'completed', stripe_payment_intent_id = $2,
            purchased_at = now(), invoice_number = classly.next_invoice_number(), invoice_status = 'paid'
        WHERE id = $1
    `, [purchase._id, paymentId ?? '']);
    await db.query('INSERT INTO classly.enrollments (course_id, student_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [purchase.courseId, purchase.userId]);
}

const expire = (db, id) => db.query("UPDATE classly.purchases SET status = 'failed' WHERE id = $1 AND status = 'pending'", [id]);

async function recordEvent(db, id, type) {
    const { rowCount } = await db.query('INSERT INTO classly.stripe_events (event_id, type) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, type]);
    return rowCount > 0;
}

async function mine(db, userId) {
    const { rows } = await db.query(`
        SELECT ${fields}, jsonb_build_object('_id', course.id, 'title', course.title, 'description', course.description,
            'thumbnail', course.thumbnail, 'category', course.category, 'level', course.level, 'enrollmentCount', stats.enrollment_count,
            'totalLectures', (SELECT count(*) FROM classly.lectures AS lecture JOIN classly.sections AS section
                ON section.id = lecture.section_id WHERE lecture.course_id = course.id AND lecture.is_public AND section.is_public),
            'rating', jsonb_build_object('average', stats.rating_average, 'count', stats.rating_count)) AS course,
            jsonb_build_object('_id', instructor.id, 'name', instructor.name, 'profileImage', instructor.profile_image) AS instructor
        FROM classly.purchases AS purchase JOIN classly.courses AS course ON course.id = purchase.course_id
        JOIN classly.course_stats AS stats ON stats.course_id = course.id
        JOIN classly.users AS instructor ON instructor.id = purchase.instructor_id
        WHERE purchase.user_id = $1 AND purchase.status = 'completed' ORDER BY purchase.purchased_at DESC, purchase.id
    `, [userId]);
    return rows.map(({ userId: _user, courseId: _course, instructorId: _instructor, stripeSessionId: _session, ...row }) => row);
}

async function invoice(db, invoiceNumber) {
    const { rows: [row] } = await db.query(`
        SELECT ${fields}, jsonb_build_object('name', buyer.name, 'email', buyer.email) AS "user",
            jsonb_build_object('title', course.title, 'category', course.category, 'level', course.level) AS course,
            jsonb_build_object('name', instructor.name) AS instructor
        FROM classly.purchases AS purchase JOIN classly.users AS buyer ON buyer.id = purchase.user_id
        JOIN classly.users AS instructor ON instructor.id = purchase.instructor_id JOIN classly.courses AS course ON course.id = purchase.course_id
        WHERE invoice_number = $1 AND purchase.status IN ('completed', 'refunded')
    `, [invoiceNumber]);
    return row ?? null;
}

module.exports = { checkoutLock, byUser, pending, bySession, complete, expire, recordEvent, mine, invoice };
