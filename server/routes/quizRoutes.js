const express = require('express');
const { createQuizController } = require('../controllers/quizController');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { isId } = require('../data/access');
const { getPool } = require('../data/pool');

function createQuizRouter({ getDb = getPool, judge } = {}) {
    const router = express.Router();
    const { protect } = createAuthMiddleware(getDb);
    const quiz = createQuizController({ getDb, judge });

    for (const name of ['id', 'courseId', 'attemptId']) {
        router.param(name, (_req, res, next, value) => (isId(value) ? next() : res.status(404).json({ message: 'Not found' })));
    }

    router.post('/', protect, quiz.createQuiz);
    router.get('/course/:courseId', protect, quiz.getCourseQuizzes);
    router.get('/attempts/:attemptId', protect, quiz.getAttemptResult);
    router.get('/:id', protect, quiz.getQuiz);
    router.put('/:id', protect, quiz.updateQuiz);
    router.delete('/:id', protect, quiz.deleteQuiz);
    router.post('/:id/start', protect, quiz.startQuizAttempt);
    router.post('/:id/submit', protect, quiz.submitQuizAttempt);
    router.get('/:id/my-attempts', protect, quiz.getMyAttempts);
    router.get('/:id/analytics', protect, quiz.getQuizAnalytics);
    return router;
}

module.exports = createQuizRouter();
module.exports.createQuizRouter = createQuizRouter;
