const fields = `id AS "_id", code, course_id AS course, instructor_id AS instructor,
    discount_type AS "discountType", discount_value::float8 AS "discountValue", max_uses AS "maxUses",
    used_count AS "usedCount", valid_from AS "validFrom", valid_until AS "validUntil",
    is_active AS "isActive", created_at AS "createdAt", updated_at AS "updatedAt"`;

async function find(db, id, lock = false) {
    const { rows: [row] } = await db.query(`SELECT ${fields} FROM classly.coupons WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
    return row ?? null;
}

async function byCode(db, courseId, code, lock = false) {
    const { rows: [row] } = await db.query(`
        SELECT ${fields}, now() AS "asOf", (SELECT count(*)::int FROM classly.purchases
            WHERE coupon_id = coupons.id AND status = 'pending') AS reserved
        FROM classly.coupons WHERE course_id = $1 AND code = $2 ${lock ? 'FOR UPDATE' : ''}
    `, [courseId, code]);
    return row ?? null;
}

function quote(coupon, price) {
    if (!coupon?.isActive || coupon.validFrom > coupon.asOf || coupon.validUntil <= coupon.asOf ||
        (coupon.maxUses !== null && coupon.usedCount + coupon.reserved >= coupon.maxUses)) return null;
    const value = Math.round(price * 100);
    const discount = coupon.discountType === 'fixed' ? Math.round(coupon.discountValue * 100) : Math.round(value * coupon.discountValue / 100);
    const discountAmount = Math.min(value, discount) / 100;
    return { valid: true, discountType: coupon.discountType, discountValue: coupon.discountValue, discountAmount,
        originalPrice: price, finalPrice: (value - Math.min(value, discount)) / 100 };
}

async function save(db, course, code, data) {
    const values = [data.discountType, data.discountValue, data.maxUses, data.validFrom, data.validUntil, data.isActive];
    const { rows: [row] } = await (data._id ? db.query(`
        UPDATE classly.coupons SET discount_type = $2, discount_value = $3, max_uses = $4, valid_from = $5,
            valid_until = $6, is_active = $7 WHERE id = $1 RETURNING ${fields}`, [data._id, ...values]) : db.query(`
        INSERT INTO classly.coupons (course_id, instructor_id, code, discount_type, discount_value, max_uses, valid_from, valid_until, is_active)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (code, course_id) DO NOTHING RETURNING ${fields}`,
    [course.id, course.ownerId, code, ...values]));
    return row ?? null;
}

async function list(db, courseId, { page, limit, offset }) {
    const [items, count] = await Promise.all([
        db.query(`SELECT ${fields} FROM classly.coupons WHERE course_id = $1 ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`, [courseId, limit, offset]),
        db.query('SELECT count(*)::int AS total FROM classly.coupons WHERE course_id = $1', [courseId])
    ]);
    const { total } = count.rows[0];
    return { coupons: items.rows, page, pages: Math.ceil(total / limit), total };
}

module.exports = { find, byCode, quote, save, list };
