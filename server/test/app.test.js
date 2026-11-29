const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const { after, before, describe, it, test } = require('node:test');
const Stripe = require('stripe');
const { createApp } = require('../index');
const { createTestDatabase } = require('./helpers');
const { dueReminders } = require('../data/notifications');
const { answerQuestion } = require('../services/tutorService');

const signingSecret = 'whsec_test_fixture';
const stripe = new Stripe('sk_test_fixture');
const noLimit = (_req, _res, next) => next();
const adminUrl = process.env.TEST_DATABASE_URL;

test('the local tutor cites exact text and abstains below its reranker threshold', async () => {
    const lessons = [{ id: 'lesson', title: 'Transactions', description: 'Transactions prevent partial changes. The database rolls back a failed operation.' }];
    const scorer = score => ({ score: async (_name, pairs) => pairs.map((_, index) => index === 0 ? score : 0), metadata: async () => ({ threshold: 0.63 }) });
    const answer = await answerQuestion('How do transactions work?', lessons, scorer(0.95));
    assert.deepEqual(answer.citations, [{ lectureId: 'lesson', title: 'Transactions', quote: 'Transactions prevent partial changes.' }]);
    assert.equal(answer.content, answer.citations[0].quote);
    assert.deepEqual((await answerQuestion('How do transactions work?', lessons, scorer(0.1))).citations, []);
});

describe('Complete Classly app on PostgreSQL', { skip: !adminUrl }, () => {
    let db;
    let server;
    let base;
    let counter = 0;
    const sessions = new Map();
    const scores = {
        score: async (_name, pairs) => pairs.map(() => 0.95),
        metadata: async () => ({ threshold: 0.63 })
    };

    before(async () => {
        process.env.BANK_DETAILS_KEY = randomBytes(32).toString('base64');
        db = await createTestDatabase(adminUrl);
        const provider = () => ({
            webhooks: stripe.webhooks,
            checkout: { sessions: {
                create: async data => {
                    const id = `cs_test_${sessions.size + 1}`;
                    const item = data.line_items[0].price_data;
                    const session = { id, status: 'open', payment_status: 'unpaid', url: `https://checkout.example.test/${id}`,
                        currency: item.currency, amount_total: item.unit_amount };
                    sessions.set(id, session);
                    return session;
                },
                retrieve: async id => sessions.get(id)
            } }
        });
        const app = createApp({ getDb: () => db.pool, stripe: provider, webhookSecret: () => signingSecret,
            answer: (question, lessons) => answerQuestion(question, lessons, scores), limiter: noLimit,
            limiters: { authLimiter: noLimit, registerLimiter: noLimit, createCourseLimiter: noLimit } });
        server = createServer(app);
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        base = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
        if (server) {
            server.closeAllConnections();
            await new Promise(resolve => server.close(resolve));
        }
        await db?.drop();
        delete process.env.BANK_DETAILS_KEY;
    });

    const q = (sql, values) => db.pool.query(sql, values);
    async function call(method, path, who, payload, headers = {}) {
        const response = await fetch(`${base}/api${path}`, { method, headers: {
            ...(who && { authorization: `Bearer ${who.token}` }),
            ...(payload !== undefined && { 'content-type': 'application/json' }), ...headers
        }, body: payload === undefined ? undefined : JSON.stringify(payload) });
        const raw = await response.text();
        return { status: response.status, data: response.headers.get('content-type')?.includes('application/json') ? JSON.parse(raw) : null, raw };
    }

    async function account(name, role = 'student') {
        const email = `app${++counter}@example.test`;
        const response = await call('POST', '/auth/register', null, { name, email, password: 'a long enough password' });
        assert.equal(response.status, 201, response.raw);
        const { _id: id, token } = response.data;
        if (role !== 'student') await q('UPDATE classly.users SET role = $2 WHERE id = $1', [id, role]);
        return { id, token, email };
    }

    async function course(owner, { title = 'Practical SQL', price = 0, marketplace = false, status = 'Published' } = {}) {
        const { rows: [row] } = await q(`
            INSERT INTO classly.courses (owner_id, title, description, status, price, is_marketplace, category)
            VALUES ($1, $2, 'Read and write data', $3, $4, $5, 'Database') RETURNING id
        `, [owner.id, title, status, price, marketplace]);
        return row.id;
    }

    async function lesson(courseId, { open = true, title = 'Transactions', content = 'Transactions prevent partial changes.', due = false } = {}) {
        const { rows: [section] } = await q(`INSERT INTO classly.sections (course_id, title, is_public, position)
            VALUES ($1, 'Section', $2, (SELECT count(*)::int FROM classly.sections WHERE course_id = $1)) RETURNING id, position`, [courseId, open]);
        const { rows: [item] } = await q(`
            INSERT INTO classly.lectures (course_id, section_id, title, description, position, number, is_public, due_date, resource_url)
            VALUES ($1, $2, $3, $4, 0, $5, true, CASE WHEN $6::boolean THEN now() + interval '2 hours' END, 'https://media.example.test/private')
            RETURNING id
        `, [courseId, section.id, title, content, section.position + 1, due]);
        return item.id;
    }

    const enroll = (id, student) => q('INSERT INTO classly.enrollments (course_id, student_id) VALUES ($1, $2)', [id, student.id]);

    async function webhook(type, id, eventId, override = {}) {
        const payload = { id: eventId, type, data: { object: { ...sessions.get(id), ...override } } };
        const signature = stripe.webhooks.generateTestHeaderString({ payload: JSON.stringify(payload), secret: signingSecret });
        return call('POST', '/purchase/webhook', null, payload, { 'stripe-signature': signature });
    }

    it('serves health and the published catalog with SQL ratings, literal search and visible curriculum', async () => {
        const [owner, learner] = await Promise.all([account('Instructor', 'instructor'), account('Reviewer')]);
        const published = await course(owner, { title: 'SQL 100%_', price: 10, marketplace: true });
        const draft = await course(owner, { title: 'SQL draft', marketplace: true, status: 'Draft' });
        await lesson(published);
        await lesson(published, { open: false, title: 'Hidden lesson', content: 'Hidden material' });
        await enroll(published, learner);
        await q("INSERT INTO classly.reviews (course_id, user_id, rating, comment) VALUES ($1, $2, 5, 'Good review')", [published, learner.id]);
        assert.deepEqual((await call('GET', '/health')).data, { status: 'ok' });
        const catalog = await call('GET', '/marketplace/search?q=%25_');
        assert.equal(catalog.status, 200, catalog.raw);
        assert.deepEqual(catalog.data.courses.map(item => [item._id, item.rating.average, item.enrollmentCount]), [[published, 5, 1]]);
        assert.equal((await call('GET', '/marketplace/search?q=%5B')).data.courses.length, 0);
        const landing = await call('GET', `/marketplace/${published}`);
        assert.equal(landing.status, 200, landing.raw);
        assert.equal(landing.data.reviews[0].comment, 'Good review');
        assert.equal(landing.data.totalLectures, 1);
        assert.doesNotMatch(landing.raw, /Hidden lesson|Hidden material|media.example.test|@example.test/);
        assert.equal((await call('GET', `/marketplace/${draft}`)).status, 404);
    });

    it('reserves the last coupon once, fulfills only signed paid orders, and keeps invoices private', async () => {
        const [owner, a, b, admin] = await Promise.all([account('Seller', 'instructor'), account('Buyer A'), account('Buyer B'), account('Admin', 'admin')]);
        const id = await course(owner, { marketplace: true, price: 200 });
        const coupon = await call('POST', '/coupons', owner, { courseId: id, code: ' only ', discountType: 'percentage',
            discountValue: 50, maxUses: 1, validUntil: new Date(Date.now() + 86_400_000).toISOString() });
        assert.equal(coupon.status, 201, coupon.raw);
        const checkout = who => call('POST', '/purchase/checkout', who, { courseId: id, couponCode: 'ONLY', amount: 1 });
        const results = await Promise.all([checkout(a), checkout(b)]);
        assert.deepEqual(results.map(result => result.status).sort(), [200, 400], results.map(item => item.raw).join('\n'));
        const index = results.findIndex(item => item.status === 200);
        const [buyer, stranger] = index === 0 ? [a, b] : [b, a];
        const idOnStripe = results[index].data.sessionId;
        assert.equal(sessions.get(idOnStripe).amount_total, 10000);
        assert.equal((await checkout(buyer)).data.sessionId, idOnStripe);
        assert.equal((await call('POST', '/purchase/webhook', null, { type: 'checkout.session.completed' })).status, 400);
        assert.equal((await webhook('checkout.session.completed', idOnStripe, 'evt_unpaid')).status, 200);
        assert.equal((await call('GET', `/purchase/verify/${id}`, buyer)).data.hasPurchased, false);

        const paid = { payment_status: 'paid', payment_intent: 'pi_test_paid' };
        const deliveries = await Promise.all([webhook('checkout.session.completed', idOnStripe, 'evt_once', paid),
            webhook('checkout.session.completed', idOnStripe, 'evt_once', paid), webhook('checkout.session.async_payment_succeeded', idOnStripe, 'evt_second', paid)]);
        for (const response of deliveries) assert.equal(response.status, 200, response.raw);
        assert.equal((await q('SELECT used_count FROM classly.coupons WHERE id = $1', [coupon.data._id])).rows[0].used_count, 1);
        assert.equal((await q('SELECT 1 FROM classly.enrollments WHERE course_id = $1 AND student_id = $2', [id, buyer.id])).rowCount, 1);
        const owned = await call('GET', '/purchase/my-purchases', buyer);
        assert.equal(owned.status, 200, owned.raw);
        const invoice = `/purchase/invoice/${owned.data[0].invoiceNumber}`;
        assert.equal((await call('GET', invoice)).status, 401);
        assert.equal((await call('GET', invoice, stranger)).status, 404);
        assert.equal((await call('GET', `${invoice}/pdf`, stranger)).status, 404);
        for (const who of [buyer, owner, admin]) assert.equal((await call('GET', invoice, who)).data.amount, 100);
        const pdf = await call('GET', `${invoice}/pdf`, buyer);
        assert.equal(pdf.status, 200);
        assert.ok(pdf.raw.startsWith('%PDF'));
        assert.equal((await call('GET', `/purchase/session/${idOnStripe}`, stranger)).status, 404);
    });

    it('encrypts payout details, rejects excess payouts and revokes moderated sessions', async () => {
        const [owner, admin, buyer] = await Promise.all([account('Instructor', 'instructor'), account('Admin', 'admin'), account('Student')]);
        const id = await course(owner, { marketplace: true });
        await q(`INSERT INTO classly.purchases (user_id, instructor_id, course_id, amount, stripe_session_id, status)
            VALUES ($1, $2, $3, 100, 'cs_test_admin_payout', 'completed')`, [buyer.id, owner.id, id]);
        const bank = await call('POST', '/instructor/bank-details', owner, { accountHolderName: 'Instructor Name', accountNumber: '123456789' });
        assert.equal(bank.status, 200, bank.raw);
        assert.match((await q('SELECT account_number FROM classly.bank_details WHERE user_id = $1', [owner.id])).rows[0].account_number, /^v1\./);
        assert.equal((await call('GET', '/instructor/bank-details', owner)).data.accountNumber, '123456789');
        assert.equal((await call('GET', '/instructor/bank-details', buyer)).status, 403);
        const detail = await call('GET', `/admin/instructors/${owner.id}`, admin);
        assert.equal(detail.status, 200, detail.raw);
        assert.equal(detail.data.bankDetail.accountNumber, '123456789');
        const payout = (amount, transactionId) => call('POST', '/admin/payouts', admin, { instructorId: owner.id, method: 'bank_transfer', amount, transactionId });
        assert.equal((await payout(101, 'payment-too-high')).status, 400);
        const created = await payout(40, 'payment-a');
        assert.equal(created.status, 201, created.raw);
        assert.equal((await payout(40, 'payment-a')).status, 409);
        assert.equal((await call('GET', '/instructor/earnings', owner)).data.pendingAmount, 60);
        assert.equal((await call('GET', '/admin/dashboard', buyer)).status, 403);
        assert.equal((await call('POST', '/admin/impersonate', admin, { email: buyer.email })).status, 410);

        const warning = await call('POST', `/admin/users/${buyer.id}/warn`, admin, { reason: 'First warning' });
        assert.equal(warning.status, 200, warning.raw);
        assert.equal(warning.data.warnings[0].reason, 'First warning');
        assert.equal((await call('POST', `/admin/users/${buyer.id}/warn`, admin, { reason: 'Second warning' })).data.isBlocked, true);
        assert.equal((await call('GET', '/auth/me', buyer)).status, 401);
    });

    it('protects course announcements, notification recipients and idempotent due reminders', async () => {
        const [owner, learner, outsider] = await Promise.all([account('Owner'), account('Learner'), account('Outsider')]);
        const id = await course(owner);
        await enroll(id, learner);
        await q('UPDATE classly.courses SET notify_due_date_reminder = true WHERE id = $1', [id]);
        const lecture = await lesson(id, { due: true });
        await lesson(id, { due: true, open: false, title: 'Private deadline' });
        const broadcast = `/broadcasts/course/${id}`;
        assert.equal((await call('GET', `${broadcast}/active`, outsider)).status, 403);
        assert.equal((await call('POST', broadcast, learner, { title: 'Hi', message: 'Hi' })).status, 403);
        const posted = await call('POST', broadcast, owner, { title: 'New material', message: 'Open the course' });
        assert.equal(posted.status, 201, posted.raw);
        assert.equal((await call('GET', `${broadcast}/unread-count`, learner)).data.unreadCount, 1);
        assert.equal((await call('POST', `${broadcast}/mark-read`, learner)).status, 200);
        assert.equal((await call('GET', `${broadcast}/unread-count`, learner)).data.unreadCount, 0);
        const sent = await call('POST', `/notifications/course/${id}/send`, owner, { title: 'Read this', studentIds: [learner.id, outsider.id] });
        assert.equal(sent.status, 200, sent.raw);
        assert.equal(sent.data.count, 1);
        assert.equal((await call('POST', `/notifications/course/${id}/send`, learner, { title: 'Spam' })).status, 403);
        await Promise.all([dueReminders(db.pool), dueReminders(db.pool)]);
        const inbox = await call('GET', '/notifications', learner);
        assert.equal(inbox.status, 200, inbox.raw);
        assert.equal(inbox.data.notifications.filter(item => item.type === 'due_date' && item.link.endsWith(lecture)).length, 1);
        assert.doesNotMatch(inbox.raw, /Private deadline/);
        const notification = inbox.data.notifications[0]._id;
        assert.equal((await call('PUT', `/notifications/${notification}/read`, outsider)).status, 404);
        assert.equal((await call('PUT', `/notifications/${notification}/read`, learner)).data.read, true);
    });

    it('grounds the local tutor in course-visible text and keeps chat history private', async () => {
        const [owner, learner, stranger] = await Promise.all([account('Tutor owner'), account('Learner'), account('Stranger')]);
        const id = await course(owner);
        await enroll(id, learner);
        const publicLesson = await lesson(id, { content: 'Transactions prevent partial changes.' });
        await lesson(id, { open: false, content: 'Transactions reveal hidden evidence.' });
        const conversation = '/student-ai/conversations';
        assert.equal((await call('POST', conversation, learner, { courseId: id })).status, 403);
        assert.equal((await call('PUT', `/courses/${id}/toggle-student-ai`, owner)).data.allowStudentAI, true);
        assert.equal((await call('POST', conversation, stranger, { courseId: id })).status, 403);
        const created = await call('POST', conversation, learner, { courseId: id });
        assert.equal(created.status, 201, created.raw);
        const path = `${conversation}/${created.data._id}`;
        assert.equal((await call('GET', path, owner)).status, 404);
        const sent = await call('POST', `${path}/messages`, learner, { message: 'How do transactions work?' });
        assert.equal(sent.status, 200, sent.raw);
        assert.equal(sent.data.assistantMessage.citations[0].lectureId, publicLesson);
        assert.doesNotMatch(sent.raw, /hidden evidence/);
        const loaded = await call('GET', path, learner);
        assert.deepEqual(loaded.data.messages.map(item => item.role), ['user', 'assistant']);
        assert.equal((await call('GET', `/courses/lectures/${publicLesson}/telegram`, learner)).status, 410);
        await call('PUT', `/courses/${id}/ai-block/${learner.id}`, owner);
        assert.equal((await call('POST', `${path}/messages`, learner, { message: 'New question' })).status, 403);
    });
});
