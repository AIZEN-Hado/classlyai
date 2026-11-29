const asyncHandler = require('express-async-handler');
const policy = require('../auth/policy');
const { isId, loadAccess } = require('../data/access');
const reviews = require('../data/reviews');
const { getPool } = require('../data/pool');

function fail(res, status, message) {
    res.status(status);
    throw new Error(message);
}

function readFields(res, { rating, comment }, creating = false) {
    if ((creating || rating !== undefined) && (!Number.isInteger(rating) || rating < 1 || rating > 5)) {
        fail(res, 400, 'Rating must be a whole number between 1 and 5');
    }
    if (comment !== undefined && (typeof comment !== 'string' || comment.includes('\0') || comment.trim().length > 5000)) {
        fail(res, 400, 'Comment must be text of up to 5000 characters');
    }
    if (!creating && rating === undefined && comment === undefined) fail(res, 400, 'Provide a rating or comment');
    return { rating, comment: comment?.trim() ?? (creating ? '' : undefined) };
}

function pageNumber(res, value, label, fallback, max) {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
        fail(res, 400, `${label} must be an integer between 1 and ${max}`);
    }
    return Number(value);
}

function createReviewController({ getDb = getPool } = {}) {
    async function accessFor(req, res, courseId) {
        const access = await loadAccess(getDb(), req.user, courseId);
        if (!access) fail(res, 404, 'Course not found');
        return access;
    }

    async function findReview(res, id) {
        const review = await reviews.find(getDb(), id);
        if (!review) fail(res, 404, 'Review not found');
        return review;
    }

    function audit(res, courseId, action) {
        res.locals.activity = { course: courseId, action, details: action, data: null };
    }

    async function denyReviewChange(req, res, courseId, action) {
        const access = await accessFor(req, res, courseId);
        if (!policy.can.readReviews(access)) fail(res, 404, 'Review not found');
        fail(res, 403, `Not authorized to ${action} this review`);
    }

    const createReview = asyncHandler(async (req, res) => {
        const body = req.body ?? {};
        if (!isId(body.courseId)) fail(res, 400, 'A valid course ID is required');
        const fields = readFields(res, body, true);
        const access = await accessFor(req, res, body.courseId);
        if (!policy.canReadCourse(access, access.course)) fail(res, 404, 'Course not found');
        const { id, isMarketplace } = access.course;
        const bought = isMarketplace && await reviews.purchased(getDb(), id, req.user.id);
        if (!policy.can.createReview(access, bought)) fail(res, 403, 'Only eligible learners can review this course');

        let review;
        try {
            review = await reviews.create(getDb(), id, req.user.id, fields);
        } catch (error) {
            if (error.code === '23503') fail(res, 404, 'Course not found');
            throw error;
        }
        if (!review) fail(res, 409, 'You have already reviewed this course');
        audit(res, review.course, 'Review Created');
        res.status(201).json(review);
    });

    const getCourseReviews = asyncHandler(async (req, res) => {
        const access = await accessFor(req, res, req.params.courseId);
        if (!policy.can.readReviews(access)) fail(res, 404, 'Course not found');
        const { sortBy = 'newest' } = req.query;
        if (!reviews.isReviewSort(sortBy)) fail(res, 400, 'Invalid review sort');
        const page = pageNumber(res, req.query.page, 'Page', 1, 2_147_483_647);
        const limit = pageNumber(res, req.query.limit, 'Limit', 10, 100);
        res.json(await reviews.list(getDb(), access.course.id, { page, limit, sortBy }));
    });

    const updateReview = asyncHandler(async (req, res) => {
        const current = await findReview(res, req.params.id);
        if (!policy.can.editReview(req.user, current.authorId)) await denyReviewChange(req, res, current.courseId, 'update');
        const fields = readFields(res, req.body ?? {});
        const review = await reviews.update(getDb(), req.params.id, fields);
        if (!review) fail(res, 404, 'Review not found');
        audit(res, review.course, 'Review Updated');
        res.json(review);
    });

    const deleteReview = asyncHandler(async (req, res) => {
        const { authorId, courseId } = await findReview(res, req.params.id);
        if (!policy.can.deleteReview(req.user, authorId)) await denyReviewChange(req, res, courseId, 'delete');
        const deleted = await reviews.remove(getDb(), req.params.id);
        if (!deleted) fail(res, 404, 'Review not found');
        audit(res, courseId, 'Review Deleted');
        res.json(deleted);
    });

    const markHelpful = asyncHandler(async (req, res) => {
        const { courseId } = await findReview(res, req.params.id);
        const access = await accessFor(req, res, courseId);
        if (!policy.can.readReviews(access)) fail(res, 404, 'Review not found');
        let vote;
        try {
            vote = await reviews.vote(getDb(), req.params.id, req.user.id);
        } catch (error) {
            if (error.code === '23503') fail(res, 404, 'Review not found');
            throw error;
        }
        if (!vote) fail(res, 404, 'Review not found');
        if (vote.added) audit(res, courseId, 'Review Marked Helpful');
        else res.locals.activity = { skip: true };
        res.json({ helpful: vote.helpful });
    });

    const getMyReview = asyncHandler(async (req, res) => {
        const access = await accessFor(req, res, req.params.courseId);
        const review = await reviews.mine(getDb(), access.course.id, req.user.id);
        if (!review && !policy.canReadCourse(access, access.course)) fail(res, 404, 'Course not found');
        res.json(review);
    });

    return { createReview, getCourseReviews, updateReview, deleteReview, markHelpful, getMyReview };
}

module.exports = { createReviewController };
