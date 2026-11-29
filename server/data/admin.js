const accountColumns = `account.id AS "_id", account.name, account.email, account.role, account.bio, account.profile_image AS "profileImage",
    account.is_blocked AS "isBlocked", account.block_reason AS "blockReason", account.blocked_at AS "blockedAt",
    account.max_warnings AS "maxWarnings", account.created_at AS "createdAt",
    ARRAY(SELECT jsonb_build_object('_id', warning.id, 'reason', warning.reason, 'issuedAt', warning.issued_at,
        'issuedBy', CASE WHEN actor.id IS NULL THEN NULL ELSE jsonb_build_object('_id', actor.id, 'name', actor.name) END)
        FROM classly.user_warnings AS warning LEFT JOIN classly.users AS actor ON actor.id = warning.issued_by
        WHERE warning.user_id = account.id ORDER BY warning.issued_at, warning.id) AS warnings`;

async function accounts(db, id = null) {
    const { rows } = await db.query(`
        SELECT ${accountColumns} FROM classly.users AS account
        WHERE account.role <> 'admin' AND ($1::uuid IS NULL OR account.id = $1) ORDER BY account.created_at DESC, account.id
    `, [id]);
    return rows;
}

async function instructors(db) {
    const { rows } = await db.query(`
        SELECT account.id AS "_id", account.name, account.email, account.bio, account.profile_image AS "profileImage",
            account.created_at AS "createdAt", COALESCE(revenue.total, 0)::float8 AS "totalEarnings",
            revenue.sales AS "totalSales", COALESCE(ledger.paid, 0)::float8 AS "totalPaidOut",
            (COALESCE(revenue.total, 0) - COALESCE(ledger.paid, 0))::float8 AS "pendingAmount",
            (SELECT count(*)::int FROM classly.courses WHERE owner_id = account.id AND is_marketplace) AS "courseCount",
            bank.user_id IS NOT NULL AS "hasBankDetails", bank.preferred_method AS "preferredMethod"
        FROM classly.users AS account LEFT JOIN classly.bank_details AS bank ON bank.user_id = account.id
        CROSS JOIN LATERAL (
            SELECT sum(amount) FILTER (WHERE currency = 'INR') AS total, count(*)::int AS sales
            FROM classly.purchases WHERE instructor_id = account.id AND status = 'completed'
        ) AS revenue
        CROSS JOIN LATERAL (SELECT sum(amount) AS paid FROM classly.payouts
            WHERE instructor_id = account.id AND status = 'completed' AND currency = 'INR') AS ledger
        WHERE account.role = 'instructor' ORDER BY account.created_at DESC, account.id
    `);
    return rows;
}

const warningBlock = 'Maximum warnings reached. Account has been blocked.';

async function reviewWarnings(db, userId, actorId) {
    await db.query(`
        UPDATE classly.users AS account SET is_blocked = true, blocked_at = now(), blocked_by = $2, block_reason = $3
        WHERE id = $1 AND NOT is_blocked
            AND (SELECT count(*) FROM classly.user_warnings WHERE user_id = account.id) >= greatest(1, max_warnings)
    `, [userId, actorId, warningBlock]);
    await db.query(`
        UPDATE classly.users AS account SET is_blocked = false, blocked_at = NULL, blocked_by = NULL, block_reason = ''
        WHERE id = $1 AND block_reason = $2
            AND (SELECT count(*) FROM classly.user_warnings WHERE user_id = account.id) < greatest(1, max_warnings)
    `, [userId, warningBlock]);
}

async function counts(db) {
    const { rows: [row] } = await db.query(`
        SELECT count(*)::int AS "totalUsers", count(*) FILTER (WHERE role = 'instructor')::int AS "totalInstructors",
            count(*) FILTER (WHERE role = 'student')::int AS "totalStudents",
            (SELECT count(*)::int FROM classly.courses WHERE is_marketplace) AS "totalCourses",
            (SELECT count(*)::int FROM classly.courses WHERE is_marketplace AND status = 'Published' AND NOT is_admin_blocked) AS "publishedCourses"
        FROM classly.users
    `);
    return row;
}

module.exports = { accounts, instructors, reviewWarnings, counts };
