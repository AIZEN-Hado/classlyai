const express = require('express');
const { createReviewController } = require('../controllers/reviewController');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { isId } = require('../data/access');
const { getPool } = require('../data/pool');

function createReviewRouter({ getDb = getPool } = {}) {
    const router = express.Router();
    const { protect, optionalAuth } = createAuthMiddleware(getDb);
    const reviews = createReviewController({ getDb });

    for (const name of ['id', 'courseId']) {
        router.param(name, (_req, res, next, value) => (isId(value) ? next() : res.status(404).json({ message: 'Not found' })));
    }

    router.use((_req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        next();
    });
    router.get('/course/:courseId', optionalAuth, reviews.getCourseReviews);
    router.post('/', protect, reviews.createReview);
    router.get('/my/:courseId', protect, reviews.getMyReview);
    router.put('/:id', protect, reviews.updateReview);
    router.delete('/:id', protect, reviews.deleteReview);
    router.post('/:id/helpful', protect, reviews.markHelpful);
    return router;
}

module.exports = createReviewRouter();
module.exports.createReviewRouter = createReviewRouter;
