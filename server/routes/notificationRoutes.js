const { routerWithIds } = require('../middleware/http');
const { getPool } = require('../data/pool');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { createNotificationController } = require('../controllers/notificationController');

function createNotificationRouter({ getDb = getPool } = {}) {
    const router = routerWithIds('id', 'courseId');
    const { protect } = createAuthMiddleware(getDb);
    const controller = createNotificationController({ getDb });
    router.use(protect);
    router.get('/', controller.getNotifications);
    router.get('/unread-count', controller.getUnreadCount);
    router.put('/mark-all-read', controller.markAllAsRead);
    router.put('/:id/read', controller.markAsRead);
    router.delete('/:id', controller.deleteNotification);
    router.post('/course/:courseId/send', controller.sendCustomNotification);
    router.put('/course/:courseId/settings', controller.updateNotificationSettings);
    return router;
}
module.exports = createNotificationRouter();
module.exports.createNotificationRouter = createNotificationRouter;
