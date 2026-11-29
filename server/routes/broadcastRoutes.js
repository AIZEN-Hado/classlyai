const { routerWithIds } = require('../middleware/http');
const { getPool } = require('../data/pool');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { createBroadcastController } = require('../controllers/broadcastController');

function createBroadcastRouter({ getDb = getPool } = {}) {
    const router = routerWithIds('id', 'courseId');
    const { protect } = createAuthMiddleware(getDb);
    const controller = createBroadcastController({ getDb });
    router.use(protect);
    router.get('/course/:courseId/active', controller.getActiveBroadcasts);
    router.get('/course/:courseId/can-broadcast', controller.checkBroadcastPermission);
    router.get('/course/:courseId/unread-count', controller.getUnreadCount);
    router.post('/course/:courseId/mark-read', controller.markBroadcastsAsRead);
    router.put('/course/:courseId/settings', controller.toggleStudentBroadcasts);
    router.post('/course/:courseId', controller.createBroadcast);
    router.get('/course/:courseId', controller.getCourseBroadcasts);
    router.put('/:id', controller.updateBroadcast);
    router.delete('/:id', controller.deleteBroadcast);
    return router;
}
module.exports = createBroadcastRouter();
module.exports.createBroadcastRouter = createBroadcastRouter;
