const { routerWithIds } = require('../middleware/http');
const { getPool } = require('../data/pool');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { createAdminController } = require('../controllers/adminController');

function createAdminRouter({ getDb = getPool } = {}) {
    const router = routerWithIds('id');
    const { protect, admin } = createAuthMiddleware(getDb);
    const controller = createAdminController({ getDb });
    router.use(protect, admin);
    router.get('/dashboard', controller.getAdminDashboard);
    router.get('/instructors', controller.getInstructors);
    router.get('/instructors/:id', controller.getInstructorDetail);
    router.post('/payouts', controller.createPayout);
    router.get('/payouts', controller.getPayouts);

    // User management
    router.get('/users', controller.getAllUsers);
    router.post('/users/:id/warn', controller.warnUser);
    router.delete('/users/:id/warnings/:index', controller.removeWarning);
    router.post('/users/:id/max-warnings', controller.setMaxWarnings);
    router.post('/users/:id/block', controller.blockUser);
    router.post('/users/:id/unblock', controller.unblockUser);
    router.post('/users/:id/role', controller.changeUserRole);

    // Course moderation
    router.post('/courses/:id/block', controller.blockCourse);
    router.post('/courses/:id/unblock', controller.unblockCourse);

    // Impersonation
    router.post('/impersonate', controller.impersonateUser);

    return router;
}
module.exports = createAdminRouter();
module.exports.createAdminRouter = createAdminRouter;
