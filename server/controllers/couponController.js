const asyncHandler = require('express-async-handler');
const { loadAccess } = require('../data/access');
const { getPool } = require('../data/pool');
const { transaction } = require('../data/transaction');
const coupons = require('../data/coupons');
const policy = require('../auth/policy');
const { fail, number, text, uuid, pageParams, audit } = require('../middleware/http');

function codeOf(res, value) {
    return text(res, value, 'coupon code', 80, { required: true }).toUpperCase();
}

function read(res, body, course, previous = {}) {
    const discountType = body.discountType ?? previous.discountType;
    if (!['fixed', 'percentage'].includes(discountType)) fail(res, 400, 'Invalid discount type');
    const discountValue = number(res, body.discountValue ?? previous.discountValue, 'discount', discountType === 'fixed' ? 0.01 : 1,
        discountType === 'fixed' ? 10_000_000 : 100);
    if (discountType === 'fixed' && discountValue >= course.price) fail(res, 400, 'Fixed discount must be below the course price');
    const maxUses = body.maxUses === undefined ? (previous.maxUses ?? null) : body.maxUses === null ? null : number(res, body.maxUses, 'maximum uses', 1, 2_147_483_647, true);
    const validFrom = new Date(body.validFrom ?? previous.validFrom ?? Date.now());
    const validUntil = new Date(body.validUntil ?? previous.validUntil);
    const isActive = body.isActive ?? previous.isActive ?? true;
    if (!Number.isFinite(+validFrom) || !Number.isFinite(+validUntil) || validUntil <= validFrom) fail(res, 400, 'Invalid coupon date range');
    if (typeof isActive !== 'boolean') fail(res, 400, 'Invalid coupon status');
    return { ...previous, discountType, discountValue, maxUses, validFrom, validUntil, isActive };
}

function createCouponController({ getDb = getPool } = {}) {
    async function managed(db, req, res, id) {
        const access = await loadAccess(db, req.user, id);
        if (!access) fail(res, 404, 'Course not found');
        if (!policy.can.ownCourse(access)) fail(res, 403, 'Not authorized to manage these coupons');
        return access.course;
    }
    const createCoupon = asyncHandler(async (req, res) => {
        const body = req.body ?? {};
        const db = getDb();
        const course = await managed(db, req, res, uuid(res, body.courseId, 'course'));
        const result = await coupons.save(db, course, codeOf(res, body.code), read(res, body, course));
        if (!result) fail(res, 409, 'Coupon code already exists');
        audit(res, 'Coupon Created', course.id);
        res.status(201).json(result);
    });
    const getCourseCoupons = asyncHandler(async (req, res) => {
        const db = getDb();
        const course = await managed(db, req, res, req.params.courseId);
        res.json(await coupons.list(db, course.id, pageParams(req, res)));
    });
    const change = remove => asyncHandler(async (req, res) => {
        const result = await transaction(getDb(), async db => {
            const existing = await coupons.find(db, req.params.id, true);
            if (!existing) fail(res, 404, 'Coupon not found');
            const course = await managed(db, req, res, existing.course);
            const { rows: [{ pending }] } = await db.query(
                "SELECT count(*)::int AS pending FROM classly.purchases WHERE coupon_id = $1 AND status = 'pending'", [existing._id]);
            if (remove) {
                if (pending) fail(res, 409, 'This coupon is reserved by a pending checkout');
                await db.query('DELETE FROM classly.coupons WHERE id = $1', [existing._id]);
                return { id: existing._id, course: course.id };
            }
            const patch = read(res, req.body ?? {}, course, existing);
            if (patch.maxUses !== null && patch.maxUses < existing.usedCount + pending) fail(res, 409, 'Maximum uses is below the uses already committed');
            return coupons.save(db, course, existing.code, patch);
        });
        audit(res, remove ? 'Coupon Deleted' : 'Coupon Updated', result.course);
        res.json(remove ? { id: result.id } : result);
    });
    const validateCoupon = asyncHandler(async (req, res) => {
        const body = req.body ?? {};
        const db = getDb();
        const id = uuid(res, body.courseId, 'course');
        const code = codeOf(res, body.code);
        const access = await loadAccess(db, req.user, id);
        if (!access || !policy.listedCourse(access.course)) fail(res, 404, 'Course not found');
        const quote = coupons.quote(await coupons.byCode(db, id, code), access.course.price);
        if (!quote) fail(res, 400, 'Coupon is invalid, expired, or fully used');
        res.json(quote);
    });
    return { createCoupon, getCourseCoupons, updateCoupon: change(false), deleteCoupon: change(true), validateCoupon };
}

module.exports = { createCouponController, codeOf };
