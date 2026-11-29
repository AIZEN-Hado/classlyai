if (require.main === module) require('dotenv').config({ quiet: true });

const express = require('express');
const cors = require('cors');
const { getPool } = require('./data/pool');
const { errorHandler } = require('./middleware/errorMiddleware');
const { createActivityLogger } = require('./middleware/activityLogger');
const { apiLimiter } = require('./middleware/rateLimiter');
const { dueReminders } = require('./data/notifications');
const { dueAbsenceAlerts } = require('./data/attendance');
const { createMailer } = require('./services/mailer');
const { createPurchaseController } = require('./controllers/purchaseController');

const routers = [
    ['auth', require('./routes/authRoutes').createAuthRouter],
    ['courses', require('./routes/courseRoutes').createCourseRouter],
    ['broadcasts', require('./routes/broadcastRoutes').createBroadcastRouter],
    ['activities', require('./routes/activityRoutes').createActivityRouter],
    ['quizzes', require('./routes/quizRoutes').createQuizRouter],
    ['marketplace', require('./routes/marketplaceRoutes').createMarketplaceRouter],
    ['purchase', require('./routes/purchaseRoutes').createPurchaseRouter],
    ['instructor', require('./routes/instructorRoutes').createInstructorRouter],
    ['coupons', require('./routes/couponRoutes').createCouponRouter],
    ['reviews', require('./routes/reviewRoutes').createReviewRouter],
    ['resources', require('./routes/resourceRoutes').createResourceRouter],
    ['student-ai', require('./routes/studentAiRoutes').createStudentAiRouter],
    ['admin', require('./routes/adminRoutes').createAdminRouter],
    ['notifications', require('./routes/notificationRoutes').createNotificationRouter],
    ['attendance', require('./routes/attendanceRoutes').createAttendanceRouter]
];

function createApp({ getDb = getPool, stripe, webhookSecret, answer, limiters, limiter = apiLimiter } = {}) {
    const app = express();
    const proxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 0);
    if (!Number.isInteger(proxyHops) || proxyHops < 0) throw new Error('TRUST_PROXY_HOPS must be a non-negative integer');
    app.set('trust proxy', proxyHops);
    app.use(cors({
        origin: process.env.CLIENT_URL || 'http://localhost:5173',
        credentials: true,
        exposedHeaders: ['Content-Disposition']
    }));

    const purchase = createPurchaseController({ getDb, stripe, webhookSecret });
    app.post('/api/purchase/webhook', express.raw({ type: 'application/json', limit: '1mb' }), purchase.handleStripeWebhook);
    app.use(express.json({ limit: '1mb' }));
    app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
    app.use('/api', limiter);
    app.use(createActivityLogger(getDb));

    for (const [path, createRouter] of routers) {
        app.use(`/api/${path}`, createRouter({ getDb, limiters, answer, ...(path === 'purchase' && { controller: purchase }) }));
    }
    app.use('/api/ai', (_req, res) => res.status(410).json({ message: 'Hosted AI generation and API keys have been retired' }));
    app.use('/api', (_req, res) => res.status(404).json({ message: 'Not found' }));
    app.use(errorHandler);
    return app;
}

async function start() {
    const db = getPool();
    // Check the newest schema dependencies before accepting traffic.
    await db.query(`
        SELECT (SELECT due_at FROM classly.due_date_reminders LIMIT 0), (SELECT expires_at FROM classly.quiz_attempts LIMIT 0),
            (SELECT citations FROM classly.conversation_messages LIMIT 0), (SELECT alert_send_at FROM classly.attendance LIMIT 0)
    `);
    const app = createApp();
    const port = Number(process.env.PORT ?? 5000);
    const server = app.listen(port);
    server.once('listening', () => {
        console.log(`Classly is listening on port ${server.address().port}`);
        const remind = () => dueReminders(db).catch(error => console.error('Due reminders failed.', error.code ?? error.name));
        remind();
        const timer = setInterval(remind, 60 * 60 * 1000);
        timer.unref();
        server.once('close', () => clearInterval(timer));

        // Absence alerts go out an hour after marking. Without SMTP settings they stay pending in the database until mail is configured.
        const sendMail = createMailer();
        if (!sendMail) return console.warn('SMTP is not configured: absence alerts will stay pending.');
        const alert = () => dueAbsenceAlerts(db, sendMail).catch(error => console.error('Absence alerts failed.', error.code ?? error.name));
        alert();
        const alertTimer = setInterval(alert, 60 * 1000);
        alertTimer.unref();
        server.once('close', () => clearInterval(alertTimer));
    });
    server.once('error', async error => {
        console.error('Classly could not listen.', error.code ?? error.name);
        process.exitCode = 1;
        await db.end();
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => db.end()));
}

if (require.main === module) start().catch(error => {
    console.error('Classly startup failed. Check DATABASE_URL and apply the migrations.', error.code ?? error.name);
    process.exitCode = 1;
});

module.exports = { createApp };
