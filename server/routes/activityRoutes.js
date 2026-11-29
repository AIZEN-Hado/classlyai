const express = require('express');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { createActivityController } = require('../controllers/activityController');
const { getPool } = require('../data/pool');

function createActivityRouter({ getDb = getPool } = {}) {
    const router = express.Router();
    const { protect, admin } = createAuthMiddleware(getDb);
    const activity = createActivityController({ getDb });

    router.get('/me', protect, activity.getMyActivities);
    router.get('/', protect, admin, activity.getGlobalActivities);
    return router;
}

module.exports = createActivityRouter();
module.exports.createActivityRouter = createActivityRouter;
