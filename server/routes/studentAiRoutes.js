const { routerWithIds } = require('../middleware/http');
const { getPool } = require('../data/pool');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { createStudentAiController } = require('../controllers/studentAiController');

function createStudentAiRouter({ getDb = getPool, answer } = {}) {
    const router = routerWithIds('id', 'courseId');
    const { protect } = createAuthMiddleware(getDb);
    const tutor = createStudentAiController({ getDb, answer });
    router.use(protect);
    router.get('/course/:courseId/ai-status', tutor.getCourseAIStatus);
    router.route('/conversations').get(tutor.getConversations).post(tutor.createConversation);
    router.route('/conversations/:id').get(tutor.getConversation).delete(tutor.deleteConversation);
    router.put('/conversations/:id/title', tutor.renameConversation);
    router.post('/conversations/:id/messages', tutor.sendMessage);
    return router;
}
module.exports = createStudentAiRouter();
module.exports.createStudentAiRouter = createStudentAiRouter;
