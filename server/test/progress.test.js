const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { after, before, describe, it } = require('node:test');
const express = require('express');
const { createAuthRouter } = require('../routes/authRoutes');
const { createCourseCoreRouter } = require('../routes/courseCoreRoutes');
const { createActivityLogger } = require('../middleware/activityLogger');
const { errorHandler } = require('../middleware/errorMiddleware');
const { createTestDatabase } = require('./helpers');

const adminUrl = process.env.TEST_DATABASE_URL;
const password = 'a long enough password';
const noLimit = (_req, _res, next) => next();

describe('Progress, comments, peers, stats and the activity log on PostgreSQL', { skip: !adminUrl }, () => {
    let database;
    let server;
    let base;

    before(async () => {
        database = await createTestDatabase(adminUrl);
        const getDb = () => database.pool;
        const app = express();
        app.use(express.json());
        app.use(createActivityLogger(getDb));
        app.use('/api/auth', createAuthRouter({ getDb, limiters: { authLimiter: noLimit, registerLimiter: noLimit } }));
        app.use('/api/courses', createCourseCoreRouter({ getDb, limiters: { createCourseLimiter: noLimit } }));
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

    const q = (text, values) => database.pool.query(text, values);
    async function call(method, path, who, body) {
        const response = await fetch(base + path, {
            method,
            headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...(who && { authorization: `Bearer ${who.token}` }) },
            body: body !== undefined ? JSON.stringify(body) : undefined
        });
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
        return { status: response.status, data, text };
    }
    let counter = 0;
    async function person(name) {
        const email = `${name.replace(/\s+/g, '').toLowerCase()}${++counter}@example.test`;
        const { data } = await call('POST', '/api/auth/register', null, { name, email, password });
        return { id: data._id, token: data.token, email, name };
    }
    // The log is written after the response is sent, so wait until the expected entries appear.
    async function activityRows(where, values, expected) {
        const read = () => q(`SELECT action, details, data FROM classly.activities WHERE ${where} ORDER BY created_at, id`, values).then(result => result.rows);
        for (let attempt = 0; attempt < 40; attempt++) {
            const rows = await read();
            if (rows.length >= expected) return rows;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return read();
    }

    async function classroom() {
        const teacher = await person('Teacher');
        const student = await person('Student');
        const stranger = await person('Stranger');
        const course = (await call('POST', '/api/courses', teacher, { title: 'Reliable systems', description: 'Retries' })).data;
        const url = `/api/courses/${course._id}`;
        const section = (await call('POST', `${url}/sections`, teacher, { title: 'Open', isPublic: true })).data.sections[0]._id;
        const lecture = async (title, flags) => (await call('POST', `${url}/sections/${section}/lectures`, teacher, { title, isPublic: true, ...flags })).data;
        const first = await lecture('First');
        const second = await lecture('Second');
        const preview = await lecture('Preview', { isPreview: true });
        const hidden = await lecture('Hidden', { isPublic: false });
        await call('PUT', url, teacher, { status: 'Published' });
        await call('POST', `${url}/enroll`, teacher, { email: student.email });
        return { teacher, student, stranger, course, url, first, second, preview, hidden };
    }

    it('records a student\'s progress, stamps completion only on the completed status, and logs each change once', async () => {
        const room = await classroom();
        const put = (who, lecture, body) => call('PUT', `/api/courses/lectures/${lecture._id}/progress`, who, body);

        assert.equal((await put(room.student, room.first, { status: 'Reading' })).status, 400, 'a status must be one of the course statuses');
        assert.equal((await put(room.student, room.first, { notes: 'x'.repeat(10_001) })).status, 400);
        assert.equal((await put(room.stranger, room.first, { status: 'In Progress' })).status, 404, 'not enrolled');
        assert.equal((await put(room.student, room.hidden, { status: 'In Progress' })).status, 403, 'a hidden lecture cannot be worked on');
        assert.equal((await put(room.teacher, room.first, { status: 'In Progress' })).status, 404, 'staff are not enrolled students');
        assert.equal((await put(null, room.first, { status: 'In Progress' })).status, 401);

        const started = await put(room.student, room.first, { status: 'In Progress' });
        assert.equal(started.status, 200);
        assert.deepEqual(started.data.completedLectures.map(entry => [entry.lecture, entry.status, entry.completedAt]), [[room.first._id, 'In Progress', null]]);
        const done = await put(room.student, room.first, { status: 'Completed', notes: 'Remember the key' });
        assert.notEqual(done.data.completedLectures[0].completedAt, null, 'completion is stamped');
        const stamped = done.data.completedLectures[0].completedAt;
        const again = await put(room.student, room.first, { notes: 'Edited note' });
        assert.equal(again.data.completedLectures[0].completedAt, stamped, 'editing notes keeps the first completion time');
        const reopened = await put(room.student, room.first, { status: 'In Progress' });
        assert.equal(reopened.data.completedLectures[0].completedAt, null, 'moving away from completed clears it');
        const notesOnly = await put(room.student, room.second, { notes: 'A thought' });
        assert.equal(notesOnly.data.completedLectures.find(entry => entry.lecture === room.second._id).status, 'Not Started');

        const rows = await activityRows('user_id = $1 AND course_id = $2', [room.student.id, room.course._id], 6);
        assert.equal(rows.length, 6, 'each change is logged exactly once, none doubled');
        assert.deepEqual(rows.slice(0, 2).map(row => row.action), ['Started', 'Completed']);
        assert.ok(rows.every(row => !/Remember the key|Edited note|A thought/.test(`${row.details}${JSON.stringify(row.data)}`)), 'notes are not copied into the log');

        assert.equal((await put(room.student, room.hidden, { status: 'Completed' })).status, 403);
        assert.equal((await activityRows(`user_id = $1 AND action <> 'Registered'`, [room.stranger.id], 0)).length, 0, 'refused requests leave no trace');
    });

    it('toggles revision bookmarks and reports a student\'s own progress', async () => {
        const room = await classroom();
        const toggle = who => call('PUT', `/api/courses/lectures/${room.first._id}/toggle-revision`, who);
        assert.deepEqual((await call('GET', `${room.url}/my-progress`, room.stranger)).data, { enrolled: false, completedLectures: [] });
        assert.equal((await toggle(room.student)).data.markedForRevision, true);
        assert.equal((await toggle(room.student)).data.markedForRevision, false);
        assert.equal((await toggle(room.stranger)).status, 404);
        await call('PUT', `/api/courses/lectures/${room.second._id}/progress`, room.student, { status: 'In Progress' });
        const mine = (await call('GET', `${room.url}/my-progress`, room.student)).data;
        assert.deepEqual([mine._id, mine.completedLectures.length], [room.course._id, 2]);
        const rows = await activityRows(`user_id = $1 AND action LIKE '%Revision'`, [room.student.id], 2);
        assert.deepEqual(rows.map(row => row.action), ['Marked for Revision', 'Removed from Revision']);
    });

    it('shows teachers each student\'s progress and activity without their private notes', async () => {
        const room = await classroom();
        const second = await person('Second Student');
        await call('POST', `${room.url}/enroll`, room.teacher, { email: second.email });
        await call('PUT', `/api/courses/lectures/${room.first._id}/progress`, room.student, { status: 'Completed', notes: 'Private thought' });
        const all = await call('GET', `${room.url}/progresses`, room.teacher);
        assert.equal(all.data.length, 2);
        assert.ok(!all.text.includes('Private thought') && !all.text.includes('"notes"'), 'teachers do not receive students\' notes');
        const entry = all.data.find(item => item.student._id === room.student.id);
        assert.deepEqual([entry.student.email, entry.completedLectures[0].status], [room.student.email, 'Completed']);

        const paged = (await call('GET', `${room.url}/progresses?page=1&limit=1`, room.teacher)).data;
        assert.deepEqual([paged.progresses.length, paged.pages, paged.total, paged.page], [1, 2, 2, 1]);
        assert.equal((await call('GET', `${room.url}/progresses?keyword=second`, room.teacher)).data.length, 1);
        assert.equal((await call('GET', `${room.url}/progresses?keyword=%25`, room.teacher)).data.length, 0, 'a percent sign is not a wildcard');
        assert.equal((await call('GET', `${room.url}/progresses`, room.student)).status, 403);

        await activityRows('user_id = $1', [room.student.id], 2);
        const feed = await call('GET', `${room.url}/activity/${room.student.id}`, room.teacher);
        assert.equal(feed.status, 200);
        assert.deepEqual(feed.data.activities.map(item => item.action), ['Completed'], 'private note entries are hidden from teachers');
        assert.equal(feed.data.activities[0].lecture.title, 'First');
        assert.deepEqual([feed.data.student.email, feed.data.total, feed.data.pages], [room.student.email, 1, 1]);
        assert.equal((await call('GET', `${room.url}/activity/${room.stranger.id}`, room.teacher)).status, 404, 'only enrolled students are looked up');
        assert.equal((await call('GET', `${room.url}/activity/${room.student.id}`, room.student)).status, 403);
    });

    it('lets classmates compare progress only when enabled, and never shows their email addresses', async () => {
        const room = await classroom();
        const peer = await person('Peer Student');
        await call('POST', `${room.url}/enroll`, room.teacher, { email: peer.email });
        await call('PUT', `/api/courses/lectures/${room.first._id}/progress`, peer, { status: 'Completed' });

        assert.equal((await call('GET', `${room.url}/peers`, room.student)).status, 403, 'off by default');
        await call('PUT', room.url, room.teacher, { allowPeerProgress: true });
        const list = await call('GET', `${room.url}/peers`, room.student);
        assert.deepEqual(list.data.map(item => Object.keys(item).sort()), [['_id', 'name'], ['_id', 'name']]);
        assert.ok(!list.text.includes('@example.test'));
        assert.deepEqual((await call('GET', `${room.url}/peers?keyword=peer`, room.student)).data.map(item => item.name), ['Peer Student']);
        assert.deepEqual((await call('GET', `${room.url}/peers?keyword=%40example`, room.student)).data, [], 'peers cannot search by email');
        assert.equal((await call('GET', `${room.url}/peers`, room.stranger)).status, 403, 'only enrolled students');

        const view = await call('GET', `${room.url}/peers/${peer.id}/progress`, room.student);
        assert.equal(view.status, 200);
        assert.deepEqual(view.data.progress, { completedLectures: 1, totalLectures: 3, progressPercent: 33 });
        assert.deepEqual(view.data.student, { _id: peer.id, name: 'Peer Student' });
        assert.deepEqual(view.data.sections[0].lectures.map(item => [item.title, item.status]), [['First', 'Completed'], ['Second', 'Not Started'], ['Preview', 'Not Started']]);
        assert.equal((await call('GET', `${room.url}/peers/${room.stranger.id}/progress`, room.student)).status, 404);
        assert.equal((await call('GET', `${room.url}/peers/${peer.id}/progress`, room.stranger)).status, 403);
    });

    it('keeps comments with the lecture they belong to, readable by those who may open it', async () => {
        const room = await classroom();
        const comment = (who, lecture, body) => call('POST', `/api/courses/lectures/${lecture._id}/comments`, who, body);
        const read = (who, lecture) => call('GET', `/api/courses/lectures/${lecture._id}/comments`, who);

        assert.equal((await read(room.stranger, room.first)).status, 403, 'a stranger cannot read comments on a lecture they cannot open');
        assert.equal((await read(room.stranger, room.hidden)).status, 403);
        assert.equal((await comment(room.stranger, room.preview, { content: 'Hello' })).status, 403, 'writing needs enrolment');
        assert.equal((await comment(room.student, room.first, { content: '   ' })).status, 400);
        assert.equal((await comment(room.student, room.first, { content: 'x'.repeat(2001) })).status, 400);
        assert.equal((await comment(null, room.first, { content: 'Anonymous' })).status, 401);

        const posted = await comment(room.student, room.first, { content: '  How do retries work?  ' });
        assert.deepEqual([posted.status, posted.data.details, posted.data.user.name, posted.data.action], [201, 'How do retries work?', 'Student', 'Comment']);
        await comment(room.teacher, room.first, { content: 'Great question' });
        await comment(room.student, room.preview, { content: 'On the preview' });

        const listed = (await read(room.student, room.first)).data;
        assert.deepEqual(listed.map(item => item.content), ['Great question', 'How do retries work?'], 'newest first');
        assert.deepEqual((await read(room.stranger, room.preview)).data.map(item => item.content), ['On the preview'], 'previews are open to read');
        assert.equal((await read(room.teacher, room.hidden)).status, 200, 'staff can open hidden lectures');

        const rows = await activityRows(`action = 'Comment' AND lecture_id = $1`, [room.first._id], 2);
        assert.equal(rows.length, 2, 'each comment is logged once');
        assert.equal((await read(room.student, { _id: '00000000-0000-4000-8000-000000000000' })).status, 404);
    });

    it('works out learning streaks from completions, by the real course status', async () => {
        const room = await classroom();
        const day = offset => new Date(Date.now() - offset * 86_400_000);
        const completed = (offset, lecture) => q(`INSERT INTO classly.activities (user_id, course_id, lecture_id, action, method, created_at) VALUES ($1, $2, $3, 'Completed', 'PUT', $4)`, [room.student.id, room.course._id, lecture._id, day(offset)]);
        assert.deepEqual((await call('GET', '/api/courses/my/stats', room.student)).data, { totalCompletedLectures: 0, currentStreak: 0, maxStreak: 0, dailyActivity: {} });

        for (const [offset, lecture] of [[0, room.first], [0, room.second], [1, room.first], [4, room.first], [5, room.first], [6, room.first]]) await completed(offset, lecture);
        await call('PUT', `/api/courses/lectures/${room.first._id}/progress`, room.student, { status: 'Completed' });
        const stats = (await call('GET', '/api/courses/my/stats', room.student)).data;
        assert.equal(stats.totalCompletedLectures, 1);
        assert.deepEqual([stats.currentStreak, stats.maxStreak], [2, 3], 'today and yesterday, after an older run of three');
        assert.equal(stats.dailyActivity[day(0).toISOString().slice(0, 10)], 2, 'two distinct lectures today');
        assert.equal(Object.keys(stats.dailyActivity).length, 5);

        await q(`DELETE FROM classly.activities WHERE user_id = $1 AND created_at > now() - interval '12 hours'`, [room.student.id]);
        assert.equal((await call('GET', '/api/courses/my/stats', room.student)).data.currentStreak, 1, 'yesterday still counts as current');
        await q(`DELETE FROM classly.activities WHERE user_id = $1 AND created_at > now() - interval '40 hours'`, [room.student.id]);
        assert.equal((await call('GET', '/api/courses/my/stats', room.student)).data.currentStreak, 0, 'a gap of two days ends it');
    });

    it('logs only successful changes, with secrets removed and the course taken from the address', async () => {
        const room = await classroom();
        const email = `login${++counter}@example.test`;
        await call('POST', '/api/auth/register', null, { name: 'Logged In', email, password });
        assert.equal((await call('POST', '/api/auth/login', null, { email, password: 'the wrong password' })).status, 400);
        assert.equal((await call('POST', '/api/auth/login', null, { email, password })).status, 200);
        await call('POST', `${room.url}/sections`, room.stranger, { title: 'Not allowed' });
        await call('POST', `${room.url}/sections`, room.teacher, { title: 'Logged section', password: 'oops', token: 'oops' });

        const logins = await activityRows(`action = 'Login' AND data->>'email' = $1`, [email], 1);
        assert.equal(logins.length, 1, 'only the successful sign-in is recorded');
        assert.ok(!JSON.stringify(logins).includes(password) && !JSON.stringify(logins).includes('wrong password'), 'passwords never reach the log');

        const sections = await activityRows(`action = 'Section Added' AND course_id = $1`, [room.course._id], 2);
        assert.equal(sections.length, 2, 'the fixture\'s section and this one; the refused request left nothing');
        assert.equal(sections.at(-1).details, 'Added new section: Logged section');
        assert.ok(!JSON.stringify(sections.at(-1).data).includes('oops'), 'secret-looking keys are removed from the logged body');
        assert.equal((await q(`SELECT count(*)::int AS n FROM classly.activities WHERE user_id = $1 AND action <> 'Registered'`, [room.stranger.id])).rows[0].n, 0, 'the refused request left nothing');
    });
});
