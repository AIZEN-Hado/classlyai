const asyncHandler = require('express-async-handler');
const { getPool } = require('../data/pool');
const { transaction } = require('../data/transaction');
const { revokeAll } = require('../data/sessions');
const admin = require('../data/admin');
const finance = require('../data/finance');
const policy = require('../auth/policy');
const { fail, text, number, uuid, pageParams, audit } = require('../middleware/http');

function createAdminController({ getDb = getPool } = {}) {
    const getAdminDashboard = asyncHandler(async (_req, res) => {
        const db = getDb();
        const [stats, balances, recentPurchases, recentPayouts] = await Promise.all([
            admin.counts(db), finance.balances(db), finance.sales(db, { limit: 10 }), finance.payouts(db, { limit: 5 })
        ]);
        const totals = finance.summary(balances);
        res.json({ stats: { ...stats, totalRevenue: totals.totalEarnings, totalSales: totals.totalSales,
            totalPaidOut: totals.totalPaidOut, pendingPayout: totals.pendingAmount, balances }, recentPurchases, recentPayouts });
    });

    const getInstructors = asyncHandler(async (_req, res) => res.json(await admin.instructors(getDb())));
    const getInstructorDetail = asyncHandler(async (req, res) => {
        const db = getDb();
        const id = req.params.id;
        const [instructor] = await admin.accounts(db, id);
        if (!instructor || !policy.isInstructor(instructor)) fail(res, 404, 'Instructor not found');
        const [bankDetail, balances, courses, payouts] = await Promise.all([
            finance.bank(db, id), finance.balances(db, id), finance.instructorCourses(db, id), finance.payouts(db, { instructorId: id })
        ]);
        res.set('Cache-Control', 'private, no-store');
        res.json({ instructor, bankDetail, ...finance.summary(balances), courses, payouts });
    });

    const createPayout = asyncHandler(async (req, res) => {
        const body = req.body ?? {};
        const instructorId = uuid(res, body.instructorId, 'instructor');
        const amount = Math.round(number(res, body.amount, 'amount', 0.01, 10_000_000) * 100) / 100;
        const currency = body.currency ?? 'INR';
        const method = body.method;
        const transactionId = text(res, body.transactionId, 'transaction reference', 200, { required: true });
        const note = text(res, body.note, 'note', 2000);
        if (!finance.currencies.includes(currency) || !finance.methods.includes(method)) fail(res, 400, 'Invalid payout method or currency');
        const payout = await transaction(getDb(), async db => {
            const { rows: [instructor] } = await db.query('SELECT role FROM classly.users WHERE id = $1 FOR UPDATE', [instructorId]);
            if (!instructor || !policy.isInstructor(instructor) || policy.isAdmin(instructor)) fail(res, 404, 'Instructor not found');
            const { rowCount: duplicate } = await db.query(`
                SELECT 1 FROM classly.payouts WHERE instructor_id = $1 AND currency = $2 AND method = $3 AND transaction_id = $4
            `, [instructorId, currency, method, transactionId]);
            if (duplicate) fail(res, 409, 'This payout has already been recorded');
            const balance = (await finance.balances(db, instructorId)).find(row => row.currency === currency);
            if (!balance || amount > balance.pendingAmount) fail(res, 400, 'Amount exceeds the pending balance for this currency');
            return finance.recordPayout(db, { instructorId, actorId: req.user.id, amount, currency, method, transactionId, note });
        });
        audit(res, 'Payout Recorded');
        res.status(201).json(payout);
    });

    const getPayouts = asyncHandler(async (req, res) => {
        const db = getDb();
        const instructorId = req.query.instructorId === undefined ? null : uuid(res, req.query.instructorId, 'instructor');
        const { page, limit, offset } = pageParams(req, res, 20);
        const [payouts, { rows: [{ total }] }] = await Promise.all([
            finance.payouts(db, { instructorId, limit, offset }),
            db.query('SELECT count(*)::int AS total FROM classly.payouts WHERE $1::uuid IS NULL OR instructor_id = $1', [instructorId])
        ]);
        res.json({ payouts, total, page, pages: Math.ceil(total / limit) });
    });

    const getAllUsers = asyncHandler(async (_req, res) => res.json(await admin.accounts(getDb())));

    const moderateUser = (action, change) => asyncHandler(async (req, res) => {
        const id = req.params.id;
        const result = await transaction(getDb(), async db => {
            const { rows: [account] } = await db.query('SELECT role FROM classly.users WHERE id = $1 FOR UPDATE', [id]);
            if (!account) fail(res, 404, 'User not found');
            if (policy.isAdmin(account)) fail(res, 403, 'Administrator accounts cannot be moderated here');
            const specific = await change(db, req, res, id);
            const [updated] = await admin.accounts(db, id);
            if (updated.isBlocked || action === 'Role Changed') await revokeAll(db, id);
            return specific ?? updated;
        });
        audit(res, action);
        res.json(result);
    });

    const warnUser = moderateUser('User Warned', async (db, req, res, id) => {
        const reason = text(res, req.body?.reason, 'warning reason', 2000, { required: true });
        await db.query('INSERT INTO classly.user_warnings (user_id, reason, issued_by) VALUES ($1, $2, $3)', [id, reason, req.user.id]);
        await admin.reviewWarnings(db, id, req.user.id);
    });

    const removeWarning = moderateUser('Warning Removed', async (db, req, res, id) => {
        const index = number(res, req.params.index, 'warning index', 0, 2_147_483_647, true);
        const { rowCount } = await db.query(`
            DELETE FROM classly.user_warnings WHERE id = (SELECT id FROM classly.user_warnings
                WHERE user_id = $1 ORDER BY issued_at, id OFFSET $2 LIMIT 1)
        `, [id, index]);
        if (!rowCount) fail(res, 404, 'Warning not found');
        await admin.reviewWarnings(db, id, req.user.id);
    });

    const setMaxWarnings = moderateUser('Warning Limit Updated', async (db, req, res, id) => {
        const maxWarnings = number(res, req.body?.maxWarnings, 'warning limit', 1, 10_000, true);
        await db.query('UPDATE classly.users SET max_warnings = $2 WHERE id = $1', [id, maxWarnings]);
        await admin.reviewWarnings(db, id, req.user.id);
        return { maxWarnings };
    });

    const blockUser = moderateUser('User Blocked', async (db, req, res, id) => {
        const reason = text(res, req.body?.reason, 'block reason', 2000, { required: true });
        await db.query('UPDATE classly.users SET is_blocked = true, blocked_at = now(), blocked_by = $2, block_reason = $3 WHERE id = $1',
            [id, req.user.id, reason]);
        if (req.body.hideCourses === true) await db.query(`
            UPDATE classly.courses SET is_admin_blocked = true, admin_block_reason = $2 WHERE owner_id = $1 AND NOT is_admin_blocked
        `, [id, `Instructor account blocked: ${reason}`]);
    });

    const unblockUser = moderateUser('User Unblocked', async (db, _req, _res, id) => {
        await db.query("UPDATE classly.users SET is_blocked = false, blocked_at = NULL, blocked_by = NULL, block_reason = '' WHERE id = $1", [id]);
        await db.query(`UPDATE classly.courses SET is_admin_blocked = false, admin_block_reason = ''
            WHERE owner_id = $1 AND admin_block_reason LIKE 'Instructor account blocked:%'`, [id]);
    });

    const changeUserRole = moderateUser('Role Changed', async (db, req, res, id) => {
        const role = req.body?.role;
        if (!['student', 'instructor'].includes(role)) fail(res, 400, 'Invalid user role');
        await db.query('UPDATE classly.users SET role = $2 WHERE id = $1', [id, role]);
    });

    const moderateCourse = blocked => asyncHandler(async (req, res) => {
        const reason = blocked ? text(res, req.body?.reason, 'block reason', 2000, { required: true }) : '';
        if (reason.startsWith('Instructor account blocked:')) fail(res, 400, 'Invalid block reason');
        const { rows: [course] } = await getDb().query(`
            UPDATE classly.courses SET is_admin_blocked = $2, admin_block_reason = $3 WHERE id = $1
            RETURNING id AS "_id", is_admin_blocked AS "isAdminBlocked", admin_block_reason AS "adminBlockReason"
        `, [req.params.id, blocked, reason]);
        if (!course) fail(res, 404, 'Course not found');
        audit(res, blocked ? 'Course Blocked' : 'Course Unblocked', course._id);
        res.json(course);
    });

    const impersonateUser = (_req, res) => res.status(410).json({ message: 'Account impersonation has been removed' });

    return { getAdminDashboard, getInstructors, getInstructorDetail, createPayout, getPayouts, getAllUsers, warnUser, removeWarning,
        setMaxWarnings, blockUser, unblockUser, changeUserRole, blockCourse: moderateCourse(true), unblockCourse: moderateCourse(false), impersonateUser };
}

module.exports = { createAdminController };
