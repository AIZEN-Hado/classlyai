const { routerWithIds } = require('../middleware/http');
const { createCourseCoreRouter } = require('./courseCoreRoutes');
const { createCourseTutorController } = require('../controllers/courseController');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { getPool } = require('../data/pool');

function createCourseRouter({ getDb = getPool, limiters } = {}) {
    const router = routerWithIds('id', 'studentId');
    const { protect } = createAuthMiddleware(getDb);
    const tutor = createCourseTutorController({ getDb });
    router.use(createCourseCoreRouter({ getDb, ...(limiters && { limiters }) }));
    router.get('/lectures/:id/telegram', protect, (_req, res) => res.status(410).json({ message: 'Open private Telegram videos in Telegram' }));
    router.put('/:id/toggle-student-ai', protect, tutor.toggleStudentAI);
    router.put('/:id/ai-block/:studentId', protect, tutor.toggleAIBlockStudent);
    return router;
}
module.exports = createCourseRouter();
module.exports.createCourseRouter = createCourseRouter;
