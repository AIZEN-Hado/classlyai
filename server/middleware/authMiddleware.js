const asyncHandler = require('express-async-handler');
const policy = require('../auth/policy');
const sessions = require('../data/sessions');
const { getPool } = require('../data/pool');

// `getDb` returns the database to use, so tests can pass their own pool.
function createAuthMiddleware(getDb) {
    const bearer = req => {
        const header = req.headers.authorization ?? '';
        return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    };
    const protect = asyncHandler(async (req, res, next) => {
        const token = bearer(req);
        if (!token) {
            res.status(401);
            throw new Error('Not authorized, no token');
        }

        const user = await sessions.findUser(getDb(), token);
        if (!user) {
            res.status(401);
            throw new Error('Not authorized');
        }
        if (user.isBlocked) {
            res.status(403);
            throw new Error('Your account has been blocked. Please contact support.');
        }

        req.user = user;
        req.sessionToken = token;
        next();
    });

    // Public routes still work with a stale session, but only a valid account gains member access.
    const optionalAuth = asyncHandler(async (req, _res, next) => {
        const token = bearer(req);
        const user = token ? await sessions.findUser(getDb(), token) : null;
        if (user && !user.isBlocked) req.user = user;
        next();
    });

    // Signed in but not allowed is 403, so the client does not mistake it for an expired session.
    const admin = (req, res, next) => {
        if (policy.isAdmin(req.user)) return next();
        res.status(403);
        throw new Error('Not authorized as an admin');
    };

    const instructorOnly = (req, res, next) => {
        if (policy.isInstructor(req.user)) return next();
        res.status(403);
        throw new Error('Instructor access required.');
    };

    return { protect, optionalAuth, admin, instructorOnly };
}

module.exports = { ...createAuthMiddleware(getPool), createAuthMiddleware };
