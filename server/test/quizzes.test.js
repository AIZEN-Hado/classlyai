const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { after, before, describe, it } = require('node:test');
const express = require('express');
const { createAuthRouter } = require('../routes/authRoutes');
const { createQuizRouter } = require('../routes/quizRoutes');
const { createActivityLogger } = require('../middleware/activityLogger');
const { errorHandler } = require('../middleware/errorMiddleware');
const { createTestDatabase } = require('./helpers');

const adminUrl = process.env.TEST_DATABASE_URL;
const noLimit = (_req, _res, next) => next();
const missingId = '00000000-0000-4000-8000-000000000000';
const root = '/api/quizzes';
const answerKey = 'private solution';
const questions = [
    { questionText: 'Pick the second option', questionType: 'mcq', options: ['First', 'Second'], correctAnswer: 1, points: 1.25 },
    { questionText: 'False statement', questionType: 'true-false', correctAnswer: false, points: 0.50 },
    { questionText: 'Give the solution', questionType: 'short-answer', correctAnswer: answerKey, points: 1.75 }
];

describe('Quizzes and attempts on PostgreSQL', { skip: !adminUrl }, () => {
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
        app.use(root, createQuizRouter({ getDb, judge: async pairs => pairs.map(() => false) }));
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
        return { status: response.status, raw, data: JSON.parse(raw) };
    }

    async function person(name, role = 'student') {
        const email = `quiz${++counter}@example.test`;
        const response = await call('POST', '/api/auth/register', null, { name, email, password: 'a long enough password' });
        assert.equal(response.status, 201, response.raw);
        const { _id: id, token } = response.data;
        if (role !== 'student') await q('UPDATE classly.users SET role = $1 WHERE id = $2', [role, id]);
        return { name, id, token, email };
    }

    async function course(owner, status = 'Published', notify = false) {
        const { rows: [{ id }] } = await q(`
            INSERT INTO classly.courses (owner_id, title, description, status, notify_new_quiz)
            VALUES ($1, 'Course', 'Quiz testing', $2, $3) RETURNING id`, [owner.id, status, notify]);
        return id;
    }

    async function section(courseId, isPublic, position = 0) {
        const { rows: [{ id }] } = await q(`
            INSERT INTO classly.sections (course_id, position, title, is_public)
            VALUES ($1, $2, 'Section', $3) RETURNING id`, [courseId, position, isPublic]);
        return id;
    }

    const enroll = (id, who) => q('INSERT INTO classly.enrollments (course_id, student_id) VALUES ($1, $2)', [id, who.id]);
    const teacher = (id, owner, who, content = false, students = false) => q(`
        INSERT INTO classly.course_teachers (course_id, teacher_id, added_by, manage_content, manage_students)
        VALUES ($1, $2, $3, $4, $5)`, [id, who.id, owner.id, content, students]);

    async function classroom() {
        const [owner, learner] = await Promise.all([person('Owner'), person('Learner')]);
        const id = await course(owner);
        await enroll(id, learner);
        return { owner, learner, id };
    }

    function payload(courseId, patch = {}) {
        return { courseId, title: 'Assessment', questions, ...patch };
    }

    async function create(room, patch) {
        const response = await call('POST', root, room.owner, payload(room.id, patch));
        assert.equal(response.status, 201, response.raw);
        return response.data;
    }

    const url = id => `${root}/${id}`;
    const attemptUrl = id => `${root}/attempts/${id}`;
    const start = (quiz, who) => call('POST', `${url(quiz)}/start`, who);
    const submit = (quiz, who, attemptId, answers, extra = {}) => call('POST', `${url(quiz)}/submit`, who, { attemptId, answers, ...extra });

    function noKeys(response) {
        assert.doesNotMatch(response.raw, /correctAnswer|private solution|quiz_snapshot|snapshot/);
    }

    async function eventually(query, values, expected) {
        for (let attempt = 0; attempt < 30; attempt++) {
            const { rows } = await q(query, values);
            if (rows.length >= expected) return rows;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        return (await q(query, values)).rows;
    }

    it('lets content managers author quizzes, rejects invalid settings and cross-course links, and never audits answer keys', async () => {
        const room = await classroom();
        const [author, manager, stranger, admin] = await Promise.all([
            person('Author'), person('Student manager'), person('Other instructor', 'instructor'), person('Admin', 'admin')
        ]);
        const other = await course(stranger);
        const wrongSection = await section(other, true);
        const ownSection = await section(room.id, true);
        await Promise.all([teacher(room.id, room.owner, author, true), teacher(room.id, room.owner, manager, false, true)]);
        for (const who of [room.learner, manager, stranger]) assert.equal((await call('POST', root, who, payload(room.id))).status, 403);
        assert.equal((await call('POST', root, null, payload(room.id))).status, 401);
        assert.equal((await call('POST', root, room.owner, payload(missingId))).status, 404);
        assert.equal((await call('POST', root, room.owner, payload('bad-id'))).status, 400);

        for (const patch of [
            { sectionId: wrongSection }, { sectionId: 'bad-id' }, { title: ' ' }, { title: 'key\0' }, { questions: [] },
            { questions: [{ ...questions[0], correctAnswer: 1.5 }] }, { questions: [{ ...questions[0], correctAnswer: 2 }] },
            { questions: [{ ...questions[1], correctAnswer: 'false' }] }, { questions: [{ ...questions[2], correctAnswer: ' ' }] },
            { questions: [{ ...questions[2], points: 0.005 }] }, { passingScore: 101 }, { attemptsAllowed: 0 },
            { timeLimit: 1.5 }, { isRequired: 'true' }
        ]) assert.equal((await call('POST', root, room.owner, payload(room.id, patch))).status, 400, JSON.stringify(patch));

        const made = await call('POST', root, author, payload(room.id, { title: '  Answers  ', passingScore: 0, sectionId: ownSection, createdBy: stranger.id }));
        assert.equal(made.status, 201, made.raw);
        const quiz = made.data._id;
        const path = url(quiz);
        assert.deepEqual([made.data.title, made.data.passingScore, made.data.totalPoints, made.data.section, made.data.createdBy],
            ['Answers', 0, 3.5, ownSection, author.id]);
        assert.deepEqual(made.data.questions.map(item => item.correctAnswer), [1, false, answerKey]);
        for (const who of [room.learner, manager, stranger]) {
            assert.equal((await call('PUT', path, who, { title: 'Unauthorized' })).status, 403);
            assert.equal((await call('DELETE', path, who)).status, 403);
        }
        assert.equal((await call('PUT', path, null, { title: 'x' })).status, 401);
        assert.equal((await call('DELETE', path, null)).status, 401);
        assert.equal((await call('PUT', url('bad-id'), author, { title: 'x' })).status, 404);
        assert.equal((await call('DELETE', url('bad-id'), author)).status, 404);
        assert.equal((await call('PUT', path, author, { sectionId: wrongSection, title: 'Do not save' })).status, 400);
        assert.equal((await call('PUT', path, author, { questions: [{ ...questions[0], points: -10 }] })).status, 400);
        assert.equal((await call('PUT', path, author, {})).status, 400);

        const changed = await call('PUT', path, admin, { sectionId: null, isRequired: true, isActive: true, courseId: other });
        assert.equal(changed.status, 200, changed.raw);
        assert.deepEqual([changed.data.title, changed.data.section, changed.data.isRequired, changed.data.course],
            ['Answers', null, true, room.id]);
        const opened = await start(quiz, room.learner);
        assert.equal(opened.status, 201, opened.raw);
        assert.equal((await call('DELETE', path, author)).status, 200);
        assert.equal((await call('DELETE', path, author)).status, 404);
        assert.equal((await call('GET', attemptUrl(opened.data.attempt._id), room.learner)).status, 404);
        const records = await eventually(`
            SELECT action, data FROM classly.activities WHERE course_id = $1 AND action IN ('Quiz Created', 'Quiz Updated', 'Quiz Deleted')
            ORDER BY action`, [room.id], 3);
        assert.deepEqual(records, ['Quiz Created', 'Quiz Deleted', 'Quiz Updated'].map(action => ({ action, data: null })));
    });

    it('shows quizzes only to eligible readers and keeps solutions out of every open learner response', async () => {
        const room = await classroom();
        const [other, author, manager] = await Promise.all([person('Outsider', 'instructor'), person('Author'), person('Manager')]);
        await Promise.all([teacher(room.id, room.owner, author, true), teacher(room.id, room.owner, manager, false, true)]);
        const hiddenSection = await section(room.id, false);
        const active = await create(room);
        const hidden = await create(room, { sectionId: hiddenSection });
        const inactive = await create(room, { isActive: false });
        const listPath = `${root}/course/${room.id}`;
        const list = await call('GET', listPath, room.learner);
        assert.equal(list.status, 200, list.raw);
        assert.deepEqual(list.data.map(quiz => quiz._id), [active._id]);
        assert.equal(list.data[0].attemptCount, 0);
        noKeys(list);
        const staffList = await call('GET', listPath, author);
        assert.equal(staffList.data.length, 3);
        assert.deepEqual(staffList.data[0].questions.map(question => question.correctAnswer), [1, false, answerKey]);
        noKeys(await call('GET', listPath, manager));
        assert.equal((await call('GET', listPath, other)).status, 403);
        assert.equal((await call('GET', listPath, null)).status, 401);
        assert.equal((await call('GET', `${root}/course/bad-id`, room.owner)).status, 404);

        const path = url(active._id);
        assert.equal((await call('GET', path, room.learner)).status, 200);
        noKeys(await call('GET', path, room.learner));
        assert.equal((await call('GET', path, author)).data.questions[2].correctAnswer, answerKey);
        noKeys(await call('GET', path, manager));
        assert.equal((await call('GET', path, other)).status, 403);
        assert.equal((await call('GET', path, null)).status, 401);
        assert.equal((await call('GET', url('bad-id'), room.learner)).status, 404);
        assert.equal((await start(active._id, other)).status, 403);
        assert.equal((await start(active._id, room.owner)).status, 403);
        assert.equal((await start(active._id, null)).status, 401);
        assert.equal((await start('bad-id', room.learner)).status, 404);

        for (const quiz of [hidden, inactive]) {
            assert.equal((await call('GET', url(quiz._id), room.learner)).status, 404);
            assert.equal((await start(quiz._id, room.learner)).status, 404);
            assert.equal((await call('GET', url(quiz._id), author)).status, 200);
        }
        await q("UPDATE classly.courses SET status = 'Draft' WHERE id = $1", [room.id]);
        assert.equal((await call('GET', listPath, room.learner)).status, 404);
        assert.equal((await start(active._id, room.learner)).status, 404);
        await q("UPDATE classly.courses SET status = 'Published', is_admin_blocked = true WHERE id = $1", [room.id]);
        assert.equal((await call('GET', path, room.learner)).status, 404);
        await q('UPDATE classly.courses SET is_admin_blocked = false WHERE id = $1', [room.id]);
        const open = await start(active._id, room.learner);
        assert.equal(open.status, 201, open.raw);
        noKeys(open);
        const result = await call('GET', attemptUrl(open.data.attempt._id), room.learner);
        assert.equal(result.status, 200, result.raw);
        noKeys(result);
        assert.deepEqual(result.data.answers, []);
        assert.equal((await call('GET', attemptUrl(open.data.attempt._id), author)).status, 403);
        const managerResult = await call('GET', attemptUrl(open.data.attempt._id), manager);
        assert.equal(managerResult.status, 200, managerResult.raw);
        noKeys(managerResult);
        assert.equal((await call('GET', attemptUrl(open.data.attempt._id), null)).status, 401);
        assert.equal((await call('GET', attemptUrl('bad-id'), room.learner)).status, 404);
        const history = `${path}/my-attempts`;
        const mine = await call('GET', history, room.learner);
        assert.deepEqual(mine.data.map(item => item._id), [open.data.attempt._id]);
        noKeys(mine);
        assert.equal((await call('GET', history, other)).status, 403);
        assert.equal((await call('GET', history, null)).status, 401);
        assert.equal((await call('GET', `${url('bad-id')}/my-attempts`, room.learner)).status, 404);
    });

    it('grades typed unique answers on the server and binds attempts to both the URL quiz and the learner', async () => {
        const room = await classroom();
        const [peer, stranger] = await Promise.all([person('Peer'), person('Outside teacher', 'instructor')]);
        await enroll(room.id, peer);
        const first = await create(room, { attemptsAllowed: 1 });
        const second = await create(room);
        const open = await start(first._id, room.learner);
        assert.equal(open.status, 201, open.raw);
        const { _id: attemptId } = open.data.attempt;
        assert.equal((await submit(first._id, peer, attemptId, [])).status, 404);
        assert.equal((await submit(first._id, stranger, attemptId, [])).status, 403);
        assert.equal((await submit(first._id, null, attemptId, [])).status, 401);
        assert.equal((await submit('bad-id', room.learner, attemptId, [])).status, 404);
        assert.equal((await submit(second._id, room.learner, attemptId, [])).status, 404);
        assert.equal((await submit(first._id, room.learner, 'bad-id', [])).status, 400);
        assert.equal((await submit(first._id, room.learner, missingId, [])).status, 404);
        const valid = { questionIndex: 0, answer: 1 };
        for (const answers of [null, [valid, valid], [{ questionIndex: -1, answer: 0 }], [{ questionIndex: 3, answer: 0 }],
            [{ questionIndex: 0, answer: '1' }], [{ questionIndex: 0, answer: 2 }], [{ questionIndex: 1, answer: 0 }],
            [{ questionIndex: 2, answer: [] }], [{ questionIndex: 2, answer: 'bad\0value' }], [null]]) {
            assert.equal((await submit(first._id, room.learner, attemptId, answers)).status, 400, JSON.stringify(answers));
        }
        const result = await submit(first._id, room.learner, attemptId, [
            { ...valid, isCorrect: false, pointsEarned: 0 },
            { questionIndex: 1, answer: false },
            { questionIndex: 2, answer: '  PrIvAtE sOlUTiON ' }
        ], { score: 100, passed: false, timeTaken: 999 });
        assert.equal(result.status, 200, result.raw);
        assert.deepEqual(result.data.result, { score: 3.5, totalPoints: 3.5, percentage: 100, passed: true, passingScore: 70 });
        assert.deepEqual(result.data.attempt.answers.map(answer => [answer.isCorrect, answer.pointsEarned]), [[true, 1.25], [true, 0.5], [true, 1.75]]);
        assert.equal(result.data.quiz.questions[2].correctAnswer, answerKey);
        assert.equal((await submit(first._id, room.learner, attemptId, [])).status, 409);
        assert.equal((await start(first._id, room.learner)).status, 400);
        assert.equal((await call('GET', attemptUrl(attemptId), peer)).status, 403);
        const review = await call('GET', attemptUrl(attemptId), room.learner);
        assert.equal(review.status, 200, review.raw);
        assert.equal(review.data.quiz.questions[1].correctAnswer, false);
        const list = await call('GET', `${root}/course/${room.id}`, room.learner);
        assert.deepEqual([list.data[0].attemptCount, list.data[0].bestScore, list.data[0].hasPassed], [1, 100, true]);
        assert.equal((await call('GET', `${url(first._id)}/my-attempts`, peer)).data.length, 0);
        noKeys(list);
    });

    it('pins grading, review and deadlines to the original quiz when questions and settings change', async () => {
        const room = await classroom();
        const original = await create(room, { timeLimit: 20, passingScore: 40 });
        const opened = await start(original._id, room.learner);
        assert.equal(opened.status, 201, opened.raw);
        const oldAttempt = opened.data.attempt;
        const edited = await call('PUT', url(original._id), room.owner, { questions: [
            questions[0], { ...questions[1], correctAnswer: true }, questions[2]
        ], timeLimit: 0, passingScore: 90 });
        assert.equal(edited.status, 200, edited.raw);
        const resumed = await start(original._id, room.learner);
        assert.equal(resumed.status, 200, resumed.raw);
        assert.equal(resumed.data.attempt._id, oldAttempt._id);
        assert.equal(resumed.data.attempt.expiresAt, oldAttempt.expiresAt);
        assert.equal(resumed.data.quiz.timeLimit, 20);
        noKeys(resumed);
        const done = await submit(original._id, room.learner, oldAttempt._id, [
            { questionIndex: 0, answer: 1 }, { questionIndex: 1, answer: false }
        ]);
        assert.equal(done.status, 200, done.raw);
        assert.deepEqual(done.data.result, { score: 1.75, totalPoints: 3.5, percentage: 50, passed: true, passingScore: 40 });
        const review = await call('GET', attemptUrl(oldAttempt._id), room.learner);
        assert.equal(review.data.quiz.questions[1].correctAnswer, false);
        const analytics = await call('GET', `${url(original._id)}/analytics`, room.owner);
        assert.equal(analytics.status, 200, analytics.raw);
        assert.deepEqual(analytics.data.questionStats.map(item => item.totalAnswers), [1, 0, 0]);
        const retake = await start(original._id, room.learner);
        assert.equal(retake.status, 201, retake.raw);
        assert.equal(retake.data.quiz.passingScore, 90);
        assert.equal(retake.data.attempt.expiresAt, null);
        noKeys(retake);
    });

    it('consumes expired attempts, refuses late answers without the old grace period, and cannot resume an expired timer', async () => {
        const room = await classroom();
        const first = await create(room, { timeLimit: 1, attemptsAllowed: 1 });
        const second = await create(room, { timeLimit: 1, attemptsAllowed: 2 });
        const [a, b] = await Promise.all([start(first._id, room.learner), start(second._id, room.learner)]);
        assert.equal(a.status, 201, a.raw);
        assert.equal(b.status, 201, b.raw);
        await q(`UPDATE classly.quiz_attempts SET started_at = now() - interval '61 seconds', expires_at = now() - interval '1 second'
            WHERE id IN ($1, $2)`, [a.data.attempt._id, b.data.attempt._id]);

        const list = await call('GET', `${root}/course/${room.id}`, room.learner);
        assert.deepEqual(list.data.map(item => item.attemptCount), [1, 1]);
        assert.deepEqual(list.data.map(item => item.userAttempts[0].status), ['timed-out', 'timed-out']);
        const late = await submit(first._id, room.learner, a.data.attempt._id, [{ questionIndex: 0, answer: 1 }]);
        assert.equal(late.status, 400, late.raw);
        assert.equal(late.data.code, 'QUIZ_TIMED_OUT');
        const expired = await call('GET', attemptUrl(a.data.attempt._id), room.learner);
        assert.equal(expired.data.status, 'timed-out');
        assert.deepEqual(expired.data.answers, []);
        assert.equal(expired.data.score, 0);
        noKeys(expired);
        assert.equal((await start(first._id, room.learner)).status, 400);
        const next = await start(second._id, room.learner);
        assert.equal(next.status, 201, next.raw);
        assert.notEqual(next.data.attempt._id, b.data.attempt._id);
        const old = await call('GET', attemptUrl(b.data.attempt._id), room.learner);
        assert.equal(old.data.status, 'timed-out');
        noKeys(old);
        assert.equal((await submit(second._id, room.learner, b.data.attempt._id, [])).data.code, 'QUIZ_TIMED_OUT');
        await q('DELETE FROM classly.enrollments WHERE course_id = $1 AND student_id = $2', [room.id, room.learner.id]);
        assert.equal((await submit(second._id, room.learner, next.data.attempt._id, [])).status, 403);
        const events = await q("SELECT action FROM classly.activities WHERE course_id = $1 AND action = 'Quiz Timed Out'", [room.id]);
        assert.equal(events.rowCount, 2);
    });

    it('serializes simultaneous starts and submissions and records successful attempts exactly once', async () => {
        const room = await classroom();
        const quiz = await create(room, { attemptsAllowed: 1 });
        const starts = await Promise.all([start(quiz._id, room.learner), start(quiz._id, room.learner)]);
        assert.deepEqual(starts.map(result => result.status).sort((a, b) => a - b), [200, 201], starts.map(result => result.raw).join('\n'));
        const [first, second] = starts.map(result => result.data.attempt._id);
        assert.equal(first, second);
        const submits = await Promise.all([
            submit(quiz._id, room.learner, first, [{ questionIndex: 0, answer: 1 }]),
            submit(quiz._id, room.learner, second, [])
        ]);
        assert.deepEqual(submits.map(result => result.status).sort((a, b) => a - b), [200, 409]);
        const logs = await q(`
            SELECT action, data, user_id, student_id FROM classly.activities WHERE course_id = $1 AND user_id = $2
            ORDER BY action`, [room.id, room.learner.id]);
        assert.deepEqual(logs.rows, ['Quiz Started', 'Quiz Submitted'].map(action => ({
            action, data: null, user_id: room.learner.id, student_id: room.learner.id
        })));
        assert.equal((await q('SELECT 1 FROM classly.quiz_attempts WHERE quiz_id = $1', [quiz._id])).rowCount, 1);
        assert.equal((await start(quiz._id, room.learner)).status, 400);
    });

    it('aggregates completed attempts and limits personal details to staff who manage students', async () => {
        const room = await classroom();
        const [peer, outsider, author, manager] = await Promise.all([
            person('Peer'), person('Outsider'), person('Content editor'), person('Student manager')
        ]);
        await Promise.all([enroll(room.id, peer), teacher(room.id, room.owner, author, true), teacher(room.id, room.owner, manager, false, true)]);
        const quiz = await create(room, { passingScore: 40 });
        const path = `${url(quiz._id)}/analytics`;
        const empty = await call('GET', path, room.owner);
        assert.equal(empty.status, 200, empty.raw);
        assert.deepEqual(empty.data.overview, { totalAttempts: 0, uniqueStudents: 0, passedAttempts: 0, passRate: 0, avgScore: 0, avgTimeTaken: 0 });
        const a = await start(quiz._id, room.learner);
        const b = await start(quiz._id, peer);
        assert.equal((await submit(quiz._id, room.learner, a.data.attempt._id, [{ questionIndex: 2, answer: answerKey }])).status, 200);
        assert.equal((await submit(quiz._id, peer, b.data.attempt._id, [{ questionIndex: 0, answer: 0 }])).status, 200);
        const retake = await start(quiz._id, room.learner);
        assert.equal(retake.status, 201, retake.raw);
        assert.equal((await submit(quiz._id, room.learner, retake.data.attempt._id, [{ questionIndex: 0, answer: 1 }])).status, 200);
        const response = await call('GET', path, author);
        assert.equal(response.status, 200, response.raw);
        const { overview, topPerformers, questionStats, recentAttempts } = response.data;
        assert.deepEqual([overview.totalAttempts, overview.uniqueStudents, overview.passedAttempts, overview.passRate, overview.avgScore], [3, 2, 1, 33, 29]);
        assert.deepEqual(topPerformers.map(item => [item.student._id, item.student.email, item.percentage]), [[room.learner.id, null, 50], [peer.id, null, 0]]);
        assert.deepEqual(questionStats.map(item => [item.totalAnswers, item.correctCount, item.correctRate]), [[2, 1, 50], [0, 0, 0], [1, 1, 100]]);
        assert.equal(recentAttempts[0]._id, retake.data.attempt._id);
        assert.equal(Object.hasOwn(recentAttempts[0], 'answers'), false);
        noKeys(response);
        assert.equal((await call('GET', path, manager)).data.topPerformers[0].student.email, room.learner.email);
        assert.equal((await call('GET', path, room.learner)).status, 403);
        assert.equal((await call('GET', path, outsider)).status, 403);
        assert.equal((await call('GET', path, null)).status, 401);
        assert.equal((await call('GET', `${url('bad-id')}/analytics`, author)).status, 404);
    });

    it('notifies enrolled learners of visible new quizzes when the course enables quiz notifications', async () => {
        const [owner, learner] = await Promise.all([person('Owner'), person('Learner')]);
        const id = await course(owner, 'Published', true);
        await enroll(id, learner);
        const hiddenSection = await section(id, false);
        await create({ owner, id }, { title: 'Hidden', sectionId: hiddenSection });
        await create({ owner, id }, { title: 'Disabled', isActive: false });
        await create({ owner, id }, { title: 'Visible quiz' });
        const found = await eventually(`SELECT user_id, title, type, link FROM classly.notifications WHERE course_id = $1`, [id], 1);
        assert.deepEqual(found, [{ user_id: learner.id, title: 'New Quiz: Visible quiz', type: 'quiz', link: `/course/${id}?tab=quizzes` }]);
    });
});
