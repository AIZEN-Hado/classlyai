const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');

const methods = ['bank_transfer', 'upi', 'paypal'];
const currencies = ['INR', 'USD'];
const profile = account => `jsonb_build_object('_id', ${account}.id, 'name', ${account}.name, 'email', ${account}.email)`;
const payoutFields = `payout.id AS "_id", payout.amount::float8 AS amount, payout.currency, payout.method,
    payout.transaction_id AS "transactionId", payout.note, payout.status, payout.processed_at AS "processedAt",
    payout.created_at AS "createdAt"`;
const bankFields = `user_id AS "user", account_holder_name AS "accountHolderName", bank_name AS "bankName",
    account_number AS "accountNumber", ifsc_code AS "ifscCode", upi_id AS "upiId", paypal_email AS "paypalEmail", preferred_method AS "preferredMethod"`;
const privateFields = ['accountHolderName', 'bankName', 'accountNumber', 'ifscCode', 'upiId', 'paypalEmail'];

function bankKey() {
    const key = Buffer.from(process.env.BANK_DETAILS_KEY ?? '', 'base64');
    if (key.length !== 32) throw Object.assign(new Error('Bank details encryption is unavailable'), { status: 503 });
    return key;
}

function seal(value, key, id, field) {
    if (!value) return '';
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`${id}:${field}`));
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return ['v1', iv, cipher.getAuthTag(), encrypted].map(part => Buffer.isBuffer(part) ? part.toString('base64url') : part).join('.');
}

function unseal(value, key, id, field) {
    if (!value) return '';
    const [version, nonce, tag, data] = value.split('.');
    if (version !== 'v1') throw Object.assign(new Error('Bank details must be entered again'), { status: 409 });
    const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'base64url'));
    cipher.setAAD(Buffer.from(`${id}:${field}`));
    cipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([cipher.update(Buffer.from(data, 'base64url')), cipher.final()]).toString('utf8');
}

async function bank(db, id) {
    const { rows: [row] } = await db.query(`SELECT ${bankFields} FROM classly.bank_details WHERE user_id = $1`, [id]);
    if (!row) return null;
    const key = bankKey();
    for (const field of privateFields) row[field] = unseal(row[field], key, id, field);
    return row;
}

async function saveBank(db, id, details) {
    const key = bankKey();
    await db.query(`
        INSERT INTO classly.bank_details (user_id, account_holder_name, bank_name, account_number, ifsc_code, upi_id, paypal_email, preferred_method)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (user_id) DO UPDATE SET account_holder_name = EXCLUDED.account_holder_name,
            bank_name = EXCLUDED.bank_name, account_number = EXCLUDED.account_number, ifsc_code = EXCLUDED.ifsc_code,
            upi_id = EXCLUDED.upi_id, paypal_email = EXCLUDED.paypal_email, preferred_method = EXCLUDED.preferred_method
    `, [id, ...privateFields.map(field => seal(details[field], key, id, field)), details.preferredMethod]);
    return { user: id, ...details };
}

async function balances(db, instructorId = null) {
    const { rows } = await db.query(`
        WITH earned AS (
            SELECT currency, sum(amount) AS amount, count(*)::int AS sales FROM classly.purchases
            WHERE status = 'completed' AND ($1::uuid IS NULL OR instructor_id = $1) GROUP BY currency
        ), paid AS (
            SELECT currency, sum(amount) AS amount FROM classly.payouts
            WHERE status = 'completed' AND ($1::uuid IS NULL OR instructor_id = $1) GROUP BY currency
        )
        SELECT COALESCE(earned.currency, paid.currency) AS currency, COALESCE(earned.amount, 0)::float8 AS "totalEarnings",
            COALESCE(earned.sales, 0) AS "totalSales", COALESCE(paid.amount, 0)::float8 AS "totalPaidOut",
            (COALESCE(earned.amount, 0) - COALESCE(paid.amount, 0))::float8 AS "pendingAmount"
        FROM earned FULL JOIN paid USING (currency) ORDER BY currency
    `, [instructorId]);
    return rows;
}

function summary(rows) {
    const base = rows.find(row => row.currency === 'INR') ?? { currency: 'INR', totalEarnings: 0, totalPaidOut: 0, pendingAmount: 0 };
    return { ...base, totalSales: rows.reduce((sum, row) => sum + row.totalSales, 0), balances: rows };
}

async function sales(db, { instructorId = null, courseId = null, limit = 100 }) {
    const { rows } = await db.query(`
        SELECT sale.id AS "_id", sale.amount::float8 AS amount, sale.currency, sale.purchased_at AS "purchasedAt",
            sale.status, sale.invoice_number AS "invoiceNumber", ${profile('buyer')} AS "user", ${profile('instructor')} AS instructor,
            jsonb_build_object('_id', course.id, 'title', course.title) AS course
        FROM classly.purchases AS sale JOIN classly.users AS buyer ON buyer.id = sale.user_id
        JOIN classly.users AS instructor ON instructor.id = sale.instructor_id JOIN classly.courses AS course ON course.id = sale.course_id
        WHERE sale.status = 'completed' AND ($1::uuid IS NULL OR sale.instructor_id = $1) AND ($2::uuid IS NULL OR sale.course_id = $2)
        ORDER BY sale.purchased_at DESC, sale.id LIMIT $3
    `, [instructorId, courseId, limit]);
    return rows;
}

async function payouts(db, { id = null, instructorId = null, limit = 20, offset = 0 } = {}) {
    const { rows } = await db.query(`
        SELECT ${payoutFields}, ${profile('instructor')} AS instructor,
            CASE WHEN actor.id IS NULL THEN NULL ELSE jsonb_build_object('_id', actor.id, 'name', actor.name) END AS "processedBy"
        FROM classly.payouts AS payout JOIN classly.users AS instructor ON instructor.id = payout.instructor_id
        LEFT JOIN classly.users AS actor ON actor.id = payout.processed_by
        WHERE ($1::uuid IS NULL OR payout.instructor_id = $1) AND ($2::uuid IS NULL OR payout.id = $2)
        ORDER BY payout.created_at DESC, payout.id LIMIT $3 OFFSET $4
    `, [instructorId, id, limit, offset]);
    return rows;
}

async function recordPayout(db, { instructorId, actorId, amount, currency, method, transactionId, note }) {
    const { rows: [row] } = await db.query(`
        INSERT INTO classly.payouts (instructor_id, processed_by, amount, currency, method, transaction_id, note, processed_at, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, now(), 'completed') RETURNING id
    `, [instructorId, actorId, amount, currency, method, transactionId, note]);
    return (await payouts(db, { id: row.id }))[0];
}

async function instructorCourses(db, id) {
    const { rows } = await db.query(`
        SELECT course.id AS "_id", course.title, course.description, course.thumbnail, course.category, course.level, course.status,
            course.price::float8 AS price, course.original_price::float8 AS "originalPrice", course.currency, course.is_marketplace AS "isMarketplace",
            stats.enrollment_count AS "enrollmentCount", jsonb_build_object('average', stats.rating_average, 'count', stats.rating_count) AS rating,
            course.is_admin_blocked AS "isAdminBlocked", course.admin_block_reason AS "adminBlockReason", course.created_at AS "createdAt"
        FROM classly.courses AS course JOIN classly.course_stats AS stats ON stats.course_id = course.id
        WHERE course.owner_id = $1 AND course.is_marketplace ORDER BY course.created_at DESC, course.id
    `, [id]);
    return rows;
}

module.exports = { methods, currencies, privateFields, bank, saveBank, balances, summary, sales, payouts, recordPayout, instructorCourses };
