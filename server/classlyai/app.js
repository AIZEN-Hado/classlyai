const express = require('express');
const { extname, join } = require('node:path');
const { createAnnouncementsRouter } = require('./announcements');
const { createCourseAdminRouter } = require('./course-admin');
const { createCoursesRouter } = require('./courses');
const { createLessonEditorRouter } = require('./lesson-editor');
const { createMailer } = require('./mail');
const { createSessions } = require('./session');
const { createShortAnswerRouter } = require('./short-answer');
const { createTutorRouter } = require('./tutor');
const { createAssignmentsRouter } = require('./assignments');

// trustProxy is the number of reverse proxies in front of the app. Without it every visitor shares the proxy's address and the rate limits become one limit for everyone.
function createApp({ pool, origin, clientDirectory, mailer = createMailer(), limits, trustProxy = 0 }) {
    const app = express();
    if (trustProxy) app.set('trust proxy', trustProxy);
    const sessions = createSessions(pool, { secure: origin.startsWith('https://'), mailer, origin, limits });

    app.disable('x-powered-by');
    app.use('/api', (req, res, next) => {
        res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('origin') !== origin) {
            return res.status(403).json({ message: 'Request origin is not allowed.' });
        }
        next();
    });
    app.use('/api', express.json({ limit: '32kb' }));

    app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
    // What the sign-in page needs before anyone is signed in.
    app.get('/api/config', (_req, res) => res.json({ emailEnabled: mailer.enabled ?? true }));
    app.post('/api/auth/login', sessions.limitLogin, sessions.login);
    app.post('/api/auth/register', sessions.limitRegister, sessions.register);
    app.post('/api/auth/verify-email', sessions.limitLinks, sessions.verifyEmail);
    app.post('/api/auth/forgot-password', sessions.limitForgot, sessions.forgotPassword);
    app.post('/api/auth/reset-password', sessions.limitLinks, sessions.resetPassword);
    app.post('/api/auth/resend-verification', sessions.requireSession, sessions.limitResend, sessions.resendVerification);
    app.post('/api/auth/logout', sessions.logout);
    app.get('/api/auth/me', sessions.requireSession, (req, res) => res.json({ user: req.user }));
    app.use('/api/courses', sessions.requireSession, createCourseAdminRouter(pool, { confirmationRequired: mailer.enabled ?? true }), createAnnouncementsRouter(pool), createCoursesRouter(pool), createLessonEditorRouter(pool),
        createTutorRouter(pool), createShortAnswerRouter(pool), createAssignmentsRouter(pool));

    app.use('/api', (_req, res) => res.status(404).json({ message: 'Route not found.' }));
    if (clientDirectory) {
        app.use(express.static(clientDirectory, { index: false }));
        app.get('/{*path}', (req, res, next) => {
            if (extname(req.path) || !req.accepts('html')) return next();
            res.sendFile(join(clientDirectory, 'index.html'));
        });
    }

    app.use((_req, res) => res.status(404).json({ message: 'Route not found.' }));
    app.use((error, _req, res, next) => {
        if (res.headersSent) return next(error);
        const messages = { 400: 'Invalid request.', 413: 'Request body is too large.', 415: 'Unsupported request format.' };
        const message = messages[error.status];
        if (message) return res.status(error.status).json({ message });
        console.error('ClasslyAI request failed.', error.code ?? error.name);
        res.status(500).json({ message: 'The request could not be completed.' });
    });

    return app;
}

module.exports = { createApp };
