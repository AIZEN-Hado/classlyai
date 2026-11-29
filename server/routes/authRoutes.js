const express = require('express');
const { createAuthController } = require('../controllers/authController');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { getPool } = require('../data/pool');
const { authLimiter, registerLimiter } = require('../middleware/rateLimiter');

// The collaborators can be replaced, which is how tests run the real routes against a throwaway database.
function createAuthRouter({ getDb = getPool, verifyGoogle, limiters = { authLimiter, registerLimiter } } = {}) {
    const router = express.Router();
    const controller = createAuthController({ getDb, verifyGoogle });
    const { protect } = createAuthMiddleware(getDb);

    router.post('/register', limiters.registerLimiter, controller.registerUser);
    router.post('/login', limiters.authLimiter, controller.loginUser);
    router.post('/google', limiters.authLimiter, controller.googleLogin);
    router.post('/logout', protect, controller.logout);
    router.get('/me', protect, controller.getMe);
    router.put('/profile', protect, controller.updateProfile);
    router.put('/updatepassword', protect, controller.updatePassword);
    return router;
}

module.exports = createAuthRouter();
module.exports.createAuthRouter = createAuthRouter;
