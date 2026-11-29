const asyncHandler = require('express-async-handler');
const { getPool } = require('../data/pool');
const { loadAccess } = require('../data/access');
const policy = require('../auth/policy');
const courses = require('../data/courses');
const users = require('../data/users');
const finance = require('../data/finance');
const { fail, text, number, audit } = require('../middleware/http');

function readCourse(res, body, creating) {
    const patch = {};
    for (const [field, max] of [['title', 200], ['description', 5000], ['category', 100], ['language', 100],
        ['thumbnail', 100_000], ['previewVideo', 2048]]) {
        const required = ['title', 'description'].includes(field);
        if (body[field] !== undefined || (creating && required)) patch[field] = text(res, body[field], field, max, { required });
    }
    for (const [field, valid] of [['currency', finance.currencies], ['level', ['', 'Beginner', 'Intermediate', 'Advanced']],
        ['status', ['Draft', 'Published', 'Archived']]]) {
        if (body[field] === undefined) continue;
        if (!valid.includes(body[field])) fail(res, 400, `Invalid ${field}`);
        patch[field] = body[field];
    }
    for (const field of ['price', 'originalPrice']) {
        if (body[field] !== undefined || (creating && field === 'price')) patch[field] = Math.round(number(res, body[field], field, 0, 10_000_000) * 100) / 100;
    }
    for (const field of ['requirements', 'whatYouWillLearn']) {
        if (body[field] === undefined) continue;
        if (!Array.isArray(body[field]) || body[field].length > 30) fail(res, 400, `Invalid ${field}`);
        patch[field] = body[field].map(item => text(res, item, field, 300)).filter(Boolean);
    }
    return patch;
}

function createInstructorController({ getDb = getPool } = {}) {
    const becomeInstructor = asyncHandler(async (req, res) => {
        if (!policy.isStudent(req.user)) fail(res, 400, 'Only student accounts can become instructors');
        const bio = text(res, req.body?.bio, 'bio', 2000);
        const db = getDb();
        const { rowCount } = await db.query("UPDATE classly.users SET role = 'instructor', bio = $2 WHERE id = $1 AND role = 'student'", [req.user.id, bio]);
        if (!rowCount) fail(res, 409, 'This role is already assigned');
        audit(res, 'Became Instructor');
        res.json({ message: 'You are now an instructor!', user: users.toApi(await users.findById(db, req.user.id)) });
    });

    const getInstructorCourses = asyncHandler(async (req, res) => res.json(await finance.instructorCourses(getDb(), req.user.id)));
    const getInstructorDashboard = asyncHandler(async (req, res) => {
        const db = getDb();
        const id = req.user.id;
        const [list, recentPurchases, balances, { rows: [{ totalStudents }] }] = await Promise.all([
            finance.instructorCourses(db, id), finance.sales(db, { instructorId: id, limit: 10 }), finance.balances(db, id),
            db.query('SELECT count(DISTINCT user_id)::int AS "totalStudents" FROM classly.purchases WHERE instructor_id = $1 AND status = \'completed\'', [id])
        ]);
        const totals = finance.summary(balances);
        res.json({ courses: list, totalCourses: list.length, totalSales: totals.totalSales, totalRevenue: totals.totalEarnings, totalStudents, recentPurchases, balances });
    });

    async function managed(db, req, res) {
        const access = await loadAccess(db, req.user, req.params.id);
        if (!access) fail(res, 404, 'Course not found');
        if (!policy.can.ownCourse(access)) fail(res, 403, 'Not authorized to manage sales');
        return access.course.id;
    }

    const createMarketplaceCourse = asyncHandler(async (req, res) => {
        const patch = readCourse(res, req.body ?? {}, true);
        const db = getDb();
        const { rows: [{ id }] } = await db.query(`
            INSERT INTO classly.courses (owner_id, title, description, is_marketplace, price, original_price, currency, thumbnail, preview_video,
                category, level, requirements, what_you_will_learn, language)
            VALUES ($1, $2, $3, true, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id
        `, [req.user.id, patch.title, patch.description, patch.price, patch.originalPrice ?? patch.price, patch.currency ?? 'INR',
            patch.thumbnail ?? '', patch.previewVideo ?? '', patch.category ?? '', patch.level ?? '',
            patch.requirements ?? [], patch.whatYouWillLearn ?? [], patch.language ?? 'English']);
        audit(res, 'Course Created', id);
        res.status(201).json(await courses.structure(db, id));
    });

    const updateMarketplaceCourse = asyncHandler(async (req, res) => {
        const db = getDb();
        const id = await managed(db, req, res);
        const row = await courses.update(db, id, readCourse(res, req.body ?? {}, false));
        if (!row) fail(res, 404, 'Course not found');
        audit(res, 'Course Updated', id);
        res.json(courses.toApi(row));
    });

    const getInstructorProfile = asyncHandler(async (req, res) => {
        const db = getDb();
        const { rows: [counts] } = await db.query(`
            SELECT (SELECT count(*)::int FROM classly.courses WHERE owner_id = $1 AND status = 'Published' AND is_marketplace) AS "courseCount",
                (SELECT count(DISTINCT user_id)::int FROM classly.purchases WHERE instructor_id = $1 AND status = 'completed') AS "studentCount"
        `, [req.user.id]);
        res.json({ ...users.toApi(req.user), ...counts });
    });

    const updateInstructorProfile = asyncHandler(async (req, res) => {
        const body = req.body ?? {};
        const bio = text(res, body.bio, 'bio', 2000, { fallback: null });
        const profileImage = text(res, body.profileImage, 'profile image', 100_000, { fallback: null });
        audit(res, 'Profile Updated');
        res.json(users.toApi(await users.updateProfile(getDb(), req.user.id, { bio, profileImage })));
    });

    const getCourseSales = asyncHandler(async (req, res) => {
        const db = getDb();
        const id = await managed(db, req, res);
        const [[{ title, price, enrollmentCount }], purchases, { rows: [totals] }] = await Promise.all([
            db.query(`SELECT title, price::float8 AS price, enrollment_count AS "enrollmentCount" FROM classly.courses
                JOIN classly.course_stats ON course_id = id WHERE id = $1`, [id]).then(result => result.rows),
            finance.sales(db, { courseId: id }),
            db.query(`SELECT count(*)::int AS "totalSales", COALESCE(sum(amount) FILTER (WHERE currency = 'INR'), 0)::float8 AS "totalRevenue"
                FROM classly.purchases WHERE course_id = $1 AND status = 'completed'`, [id])
        ]);
        res.json({ course: { title, price, enrollmentCount }, purchases, ...totals });
    });

    const getBankDetails = asyncHandler(async (req, res) => {
        res.set('Cache-Control', 'private, no-store');
        res.json(await finance.bank(getDb(), req.user.id));
    });

    const saveBankDetails = asyncHandler(async (req, res) => {
        const body = req.body ?? {};
        const preferredMethod = body.preferredMethod ?? 'bank_transfer';
        if (!finance.methods.includes(preferredMethod)) fail(res, 400, 'Invalid payout method');
        const data = Object.fromEntries(finance.privateFields.map(field => [
            field, text(res, body[field], field, 254, { required: field === 'accountHolderName' })
        ]));
        audit(res, 'Bank Details Updated');
        res.set('Cache-Control', 'private, no-store');
        res.json(await finance.saveBank(getDb(), req.user.id, { ...data, preferredMethod }));
    });

    const getEarnings = asyncHandler(async (req, res) => {
        const db = getDb();
        const id = req.user.id;
        const [balances, payouts, { rows: months }] = await Promise.all([
            finance.balances(db, id), finance.payouts(db, { instructorId: id }),
            db.query(`SELECT to_char(purchased_at AT TIME ZONE 'UTC', 'YYYY-MM') AS "_id", sum(amount)::float8 AS total, count(*)::int
                FROM classly.purchases WHERE instructor_id = $1 AND status = 'completed' AND currency = 'INR' GROUP BY 1 ORDER BY 1 DESC LIMIT 6`, [id])
        ]);
        res.json({ ...finance.summary(balances), payouts, monthlyEarnings: months.reverse() });
    });

    return { becomeInstructor, getInstructorDashboard, getInstructorCourses, createMarketplaceCourse, updateMarketplaceCourse,
        getInstructorProfile, updateInstructorProfile, getCourseSales, getBankDetails, saveBankDetails, getEarnings };
}

module.exports = { createInstructorController };
