const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { after, before, describe, it } = require('node:test');
const express = require('express');
const { createAuthRouter } = require('../routes/authRoutes');
const { createReviewRouter } = require('../routes/reviewRoutes');
const { createCourseCoreRouter } = require('../routes/courseCoreRoutes');
const { createActivityLogger } = require('../middleware/activityLogger');
const { errorHandler } = require('../middleware/errorMiddleware');
const { createTestDatabase } = require('./helpers');

const adminUrl = process.env.TEST_DATABASE_URL;
const noLimit = (_req, _res, next) => next();
const root = '/api/reviews';
const missingId = '00000000-0000-4000-8000-000000000000';

describe('Course reviews on PostgreSQL', { skip: !adminUrl }, () => {
    let database;
    let server;
    let base;
    let counter = 0;

    before(async () => {
        database = await createTestDatabase(adminUrl);
        const getDb = () => database.pool;
        const app = express();
        app.use(express.json());
        app.use(createActivityLogger(getDb));
        app.use('/api/auth', createAuthRouter({ getDb, limiters: { authLimiter: noLimit, registerLimiter: noLimit } }));
        app.use('/api/courses', createCourseCoreRouter({ getDb, limiters: { createCourseLimiter: noLimit } }));
        app.use(root, createReviewRouter({ getDb }));
        app.use(errorHandler);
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
        await database?.drop();
    });

    const q = (sql, values) => database.pool.query(sql, values);

    async function call(method, path, who, body) {
        const response = await fetch(base + path, {
            method,
            headers: {
                ...(who && { authorization: `Bearer ${who.token}` }),
                ...(body !== undefined && { 'content-type': 'application/json' })
            },
            body: body !== undefined ? JSON.stringify(body) : undefined
        });
        const raw = await response.text();
        return { status: response.status, data: JSON.parse(raw), raw, headers: response.headers };
    }

    async function person(name, role = 'student') {
        const email = `review${++counter}@example.test`;
        const response = await call('POST', '/api/auth/register', null, { name, email, password: 'a long enough password' });
        assert.equal(response.status, 201, response.raw);
        const { _id: id, token } = response.data;
        if (role !== 'student') await q('UPDATE classly.users SET role = $1 WHERE id = $2', [role, id]);
        return { id, token, name, email };
    }

    async function course(owner, { marketplace = false, status = 'Published' } = {}) {
        const { rows: [{ id }] } = await q(`
            INSERT INTO classly.courses (owner_id, title, description, is_marketplace, status)
            VALUES ($1, 'Course', 'Review fixtures', $2, $3) RETURNING id
        `, [owner.id, marketplace, status]);
        return id;
    }

    const enroll = (id, who) => q('INSERT INTO classly.enrollments (course_id, student_id) VALUES ($1, $2)', [id, who.id]);
    const buy = (id, owner, who, status) => q(`
        INSERT INTO classly.purchases (course_id, instructor_id, user_id, status, amount, stripe_session_id)
        VALUES ($1, $2, $3, $4, 100, $5)`, [id, owner.id, who.id, status, `test_${who.id}_${id}`]);
    const list = (id, who, query = '') => call('GET', `${root}/course/${id}${query}`, who);
    const mine = (id, who) => call('GET', `${root}/my/${id}`, who);
    const add = (id, who, payload = {}) => call('POST', root, who, { courseId: id, rating: 4, ...payload });
    const helpful = (id, who) => call('POST', `${root}/${id}/helpful`, who);

    async function seedReview(id, who, rating, comment = '') {
        const { rows: [{ id: reviewId }] } = await q(`
            INSERT INTO classly.reviews (course_id, user_id, rating, comment) VALUES ($1, $2, $3, $4) RETURNING id
        `, [id, who.id, rating, comment]);
        return reviewId;
    }

    it('accepts verified buyers and enrolled private learners while excluding staff, invalid input and duplicate reviews', async () => {
        const [owner, buyer, outsider, teacher, admin] = await Promise.all([
            person('Owner', 'instructor'), person('Buyer'), person('Outsider'), person('Co-teacher'), person('Admin', 'admin')
        ]);
        const [marketplace, privateCourse] = await Promise.all([course(owner, { marketplace: true }), course(owner)]);
        await Promise.all([
            enroll(marketplace, buyer), enroll(privateCourse, buyer), enroll(privateCourse, teacher),
            q('INSERT INTO classly.course_teachers (course_id, teacher_id, added_by) VALUES ($1, $2, $3)', [privateCourse, teacher.id, owner.id])
        ]);
        for (const who of [owner, outsider, teacher, admin]) assert.equal((await add(privateCourse, who)).status, 403);
        assert.equal((await add(marketplace, buyer)).status, 403, 'manual enrollment is insufficient for a marketplace review');
        await buy(marketplace, owner, buyer, 'pending');
        await buy(marketplace, owner, outsider, 'refunded');
        assert.equal((await add(marketplace, buyer)).status, 403);
        assert.equal((await add(marketplace, outsider)).status, 403);
        assert.equal((await add(marketplace, null)).status, 401);
        assert.equal((await add(missingId, buyer)).status, 404);
        assert.equal((await add('not-a-uuid', buyer)).status, 400);
        for (const payload of [{ rating: 1.5 }, { rating: 0 }, { rating: 6 }, { rating: '4' }, { rating: null },
            { comment: [] }, { comment: 'x\0y' }, { comment: 'x'.repeat(5001) }]) {
            assert.equal((await add(privateCourse, buyer, payload)).status, 400, JSON.stringify(payload).slice(0, 50));
        }

        await q("UPDATE classly.purchases SET status = 'completed' WHERE course_id = $1 AND user_id = $2", [marketplace, buyer.id]);
        const created = await add(marketplace, buyer, { comment: '  Helps with SQL  ', helpful: 999, user: owner.id });
        assert.equal(created.status, 201, created.raw);
        assert.deepEqual([created.data.rating, created.data.comment, created.data.helpful, created.data.course],
            [4, 'Helps with SQL', 0, marketplace]);
        assert.deepEqual(created.data.user, { _id: buyer.id, name: buyer.name, profileImage: '' });
        const simultaneous = await Promise.all([add(privateCourse, buyer), add(privateCourse, buyer)]);
        assert.deepEqual(simultaneous.map(response => response.status).sort(), [201, 409]);
        assert.equal((await q('SELECT 1 FROM classly.reviews WHERE course_id = $1 AND user_id = $2', [privateCourse, buyer.id])).rowCount, 1);
        const drafted = await course(owner, { marketplace: true, status: 'Draft' });
        await buy(drafted, owner, buyer, 'completed');
        assert.equal((await add(drafted, buyer)).status, 404);
    });

    it('keeps private, draft and blocked course reviews private while keeping published marketplace results public and paginated', async () => {
        const [owner, author, second, outsider] = await Promise.all([
            person('Owner', 'instructor'), person('Author'), person('Second'), person('Outsider')
        ]);
        const [marketplace, privateCourse] = await Promise.all([course(owner, { marketplace: true }), course(owner)]);
        const first = await seedReview(marketplace, author, 5, 'Public review');
        const last = await seedReview(marketplace, second, 2);
        const privateReview = await seedReview(privateCourse, author, 3, 'Private course discussion');
        await enroll(privateCourse, author);
        await q('INSERT INTO classly.review_votes (review_id, user_id) VALUES ($1, $2)', [first, second.id]);

        const paged = await list(marketplace, null, '?limit=1');
        assert.equal(paged.status, 200, paged.raw);
        assert.equal(paged.headers.get('cache-control'), 'private, no-store');
        assert.deepEqual(paged.data.pagination, { page: 1, limit: 1, total: 2, pages: 2 });
        assert.deepEqual(paged.data.ratingDistribution, [{ _id: 5, count: 1 }, { _id: 2, count: 1 }]);
        assert.deepEqual(paged.data.reviews.map(item => item._id), [last]);
        assert.doesNotMatch(paged.raw, /@example\.test|password|Private course discussion/);
        assert.deepEqual((await list(marketplace, null, '?limit=1&page=2')).data.reviews.map(item => item._id), [first]);
        for (const [mode, order] of [
            ['highest', [first, last]], ['lowest', [last, first]], ['oldest', [first, last]], ['helpful', [first, last]]
        ]) {
            const sorted = await list(marketplace, null, `?sortBy=${mode}`);
            assert.equal(sorted.status, 200, sorted.raw);
            assert.deepEqual(sorted.data.reviews.map(item => item._id), order);
        }
        assert.deepEqual((await list(marketplace, null, '?limit=1&page=3')).data.reviews, []);
        for (const argument of ['?page=0', '?limit=101', '?page=2x', '?limit=0', '?limit=1&limit=2', '?sortBy=constructor']) {
            assert.equal((await list(marketplace, null, argument)).status, 400, argument);
        }
        assert.equal((await list('not-a-uuid')).status, 404);
        assert.equal((await list(missingId)).status, 404);
        assert.equal((await list(marketplace, { token: 'stale' })).status, 200, 'stale sessions still see public reviews');
        for (const who of [null, outsider, { token: 'stale' }]) {
            const denied = await list(privateCourse, who);
            assert.equal(denied.status, 404);
            assert.doesNotMatch(denied.raw, /Private course discussion/);
        }
        assert.equal((await list(privateCourse, author)).data.reviews[0]._id, privateReview);
        assert.equal((await list(privateCourse, owner)).status, 200);
        await q("UPDATE classly.users SET is_blocked = true, blocked_at = now() WHERE id = $1", [author.id]);
        assert.equal((await list(privateCourse, author)).status, 404, 'blocked members lose protected review access');

        for (const [status, blocked] of [['Draft', false], ['Archived', false], ['Published', true]]) {
            await q('UPDATE classly.courses SET status = $2, is_admin_blocked = $3 WHERE id = $1', [marketplace, status, blocked]);
            assert.equal((await list(marketplace)).status, 404);
        }
    });

    it('only returns and edits the caller’s review, allows admin removal, and keeps the course rating current', async () => {
        const [owner, author, peer, admin] = await Promise.all([
            person('Owner', 'instructor'), person('Author'), person('Peer'), person('Admin', 'admin')
        ]);
        const id = await course(owner, { marketplace: true });
        await buy(id, owner, author, 'completed');
        const created = await add(id, author, { rating: 2, comment: 'private audit input' });
        assert.equal(created.status, 201, created.raw);
        const path = `${root}/${created.data._id}`;
        const own = await mine(id, author);
        assert.deepEqual([own.status, own.data._id, own.data.user, own.data.comment], [200, created.data._id, author.id, 'private audit input']);
        assert.equal((await mine(id, peer)).data, null);
        assert.equal((await mine(id, null)).status, 401);
        assert.equal((await mine('not-a-uuid', author)).status, 404);
        assert.equal((await mine(missingId, author)).status, 404);

        for (const who of [owner, peer, admin]) assert.equal((await call('PUT', path, who, { rating: 5 })).status, 403);
        for (const who of [owner, peer]) assert.equal((await call('DELETE', path, who)).status, 403);
        assert.equal((await call('PUT', path, null, { rating: 5 })).status, 401);
        assert.equal((await call('DELETE', path, null)).status, 401);
        assert.equal((await call('PUT', `${root}/bad-id`, author, { rating: 5 })).status, 404);
        assert.equal((await call('DELETE', `${root}/bad-id`, author)).status, 404);
        for (const fields of [{ rating: 5.5 }, { rating: -1 }, { comment: 123 }, {}]) {
            assert.equal((await call('PUT', path, author, fields)).status, 400);
        }
        const rating = () => call('GET', `/api/courses/${id}`, author).then(response => response.data.rating);
        assert.deepEqual(await rating(), { average: 2, count: 1 });
        const edited = await call('PUT', path, author, { rating: 5, helpful: 900, courseId: missingId });
        assert.equal(edited.status, 200, edited.raw);
        assert.deepEqual([edited.data.rating, edited.data.comment, edited.data.helpful, edited.data.course],
            [5, 'private audit input', 0, id]);
        assert.deepEqual(await rating(), { average: 5, count: 1 });
        assert.equal((await call('PUT', path, author, { comment: '  ' })).data.comment, '');
        await helpful(created.data._id, peer);
        const deleted = await call('DELETE', path, admin);
        assert.deepEqual([deleted.status, deleted.data.id], [200, created.data._id]);
        assert.equal((await call('DELETE', path, author)).status, 404);
        assert.deepEqual(await rating(), { average: 0, count: 0 });
        assert.equal((await q('SELECT 1 FROM classly.review_votes WHERE review_id = $1', [created.data._id])).rowCount, 0);
        const later = await add(id, author);
        assert.equal(later.status, 201, later.raw);
        assert.equal((await call('DELETE', `${root}/${later.data._id}`, author)).status, 200);

        let logs;
        for (let attempt = 0; attempt < 25; attempt++) {
            logs = await q("SELECT data, details FROM classly.activities WHERE course_id = $1 AND action LIKE 'Review %'", [id]);
            if (logs.rowCount >= 7) break;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.equal(logs.rowCount, 7);
        assert.ok(logs.rows.every(row => row.data === null && !row.details.includes('private audit input')));
    });

    it('records at most one helpful vote per account under retries and prevents votes on inaccessible reviews', async () => {
        const [owner, author, voter, other] = await Promise.all([
            person('Owner', 'instructor'), person('Author'), person('Voter'), person('Other voter')
        ]);
        const [marketplace, privateCourse] = await Promise.all([course(owner, { marketplace: true }), course(owner)]);
        const review = await seedReview(marketplace, author, 5);
        const secret = await seedReview(privateCourse, author, 3, 'Private comment');
        await enroll(privateCourse, author);
        const results = await Promise.all([helpful(review, voter), helpful(review, voter), helpful(review, voter)]);
        for (const response of results) assert.deepEqual([response.status, response.data], [200, { helpful: 1 }], response.raw);
        assert.deepEqual((await helpful(review, other)).data, { helpful: 2 });
        assert.deepEqual((await helpful(review, voter)).data, { helpful: 2 });
        assert.equal((await q('SELECT 1 FROM classly.review_votes WHERE review_id = $1', [review])).rowCount, 2);
        assert.equal((await list(marketplace)).data.reviews[0].helpful, 2);
        assert.equal((await helpful(review, null)).status, 401);
        assert.equal((await helpful('not-a-uuid', voter)).status, 404);
        assert.equal((await helpful(missingId, voter)).status, 404);
        assert.equal((await helpful(secret, voter)).status, 404);
        assert.equal((await call('PUT', `${root}/${secret}`, voter, { rating: 2 })).status, 404);
        assert.equal((await call('DELETE', `${root}/${secret}`, voter)).status, 404);
        assert.equal((await helpful(secret, owner)).status, 200);
        await q('UPDATE classly.courses SET is_admin_blocked = true WHERE id = $1', [marketplace]);
        assert.equal((await helpful(review, voter)).status, 404);
    });
});
