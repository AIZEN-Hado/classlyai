const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { after, before, describe, it } = require('node:test');
const express = require('express');
const { createAuthRouter } = require('../routes/authRoutes');
const { createCourseCoreRouter } = require('../routes/courseCoreRoutes');
const { createActivityRouter } = require('../routes/activityRoutes');
const { createResourceRouter } = require('../routes/resourceRoutes');
const { createActivityLogger } = require('../middleware/activityLogger');
const { errorHandler } = require('../middleware/errorMiddleware');
const { createTestDatabase } = require('./helpers');

const adminUrl = process.env.TEST_DATABASE_URL;
const noLimit = (_req, _res, next) => next();
const missingId = '00000000-0000-4000-8000-000000000000';

describe('Course analytics, resources and activity feeds on PostgreSQL', { skip: !adminUrl }, () => {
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
        app.use('/api/resources', createResourceRouter({ getDb }));
        app.use('/api/activities', createActivityRouter({ getDb }));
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

    const q = (sql, args) => database.pool.query(sql, args);
    async function call(method, path, who, body) {
        const multipart = body instanceof FormData;
        const response = await fetch(base + path, {
            method,
            headers: {
                ...(body !== undefined && !multipart && { 'content-type': 'application/json' }),
                ...(who && { authorization: `Bearer ${who.token}` })
            },
            body: multipart ? body : JSON.stringify(body)
        });
        const bytes = Buffer.from(await response.arrayBuffer());
        const data = response.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(bytes.toString()) : null;
        return { status: response.status, headers: response.headers, text: bytes.toString(), bytes, data };
    }

    async function person(name, role = 'student') {
        const email = `user${++counter}@example.test`;
        const response = await call('POST', '/api/auth/register', null, { name, email, password: 'a long enough password' });
        assert.equal(response.status, 201);
        const { _id: id, token } = response.data;
        if (role !== 'student') await q('UPDATE classly.users SET role = $1 WHERE id = $2', [role, id]);
        return { name, id, token, email };
    }

    async function courseFor(owner) {
        const { rows: [{ id }] } = await q(`INSERT INTO classly.courses (owner_id, title, description, status, completed_status)
            VALUES ($1, 'SQL course', 'Queries', 'Published', 'Mastered') RETURNING id`, [owner.id]);
        await q("UPDATE classly.course_statuses SET label = 'Mastered' WHERE course_id = $1 AND label = 'Completed'", [id]);
        return id;
    }

    async function curriculum(courseId) {
        const { rows: [open, hidden, empty] } = await q(`
            INSERT INTO classly.sections (course_id, position, title, is_public)
            VALUES ($1, 0, 'Open', true), ($1, 1, 'Private section', false), ($1, 2, 'Empty', true) RETURNING id
        `, [courseId]);
        const { rows: [first, second, privateLecture] } = await q(`
            INSERT INTO classly.lectures (course_id, section_id, position, number, title, is_public, due_date)
            VALUES ($1, $2, 0, 1, 'First', true, '2025-01-02'), ($1, $2, 1, 2, 'Second', true, '2025-01-02'),
                ($1, $3, 0, 3, 'Private lecture', true, NULL) RETURNING id
        `, [courseId, open.id, hidden.id]);
        return { open: open.id, hidden: hidden.id, empty: empty.id, first: first.id, second: second.id, privateLecture: privateLecture.id };
    }

    const enroll = (courseId, who) => q('INSERT INTO classly.enrollments (course_id, student_id) VALUES ($1, $2)', [courseId, who.id]);
    const addTeacher = (courseId, who, owner, content, students) => q(`
        INSERT INTO classly.course_teachers (course_id, teacher_id, added_by, manage_content, manage_students)
        VALUES ($1, $2, $3, $4, $5)`, [courseId, who.id, owner.id, content, students]);

    async function analyticsRoom() {
        const [owner, student, idle] = await Promise.all([person('Owner'), person('Learner'), person('Idle learner')]);
        const id = await courseFor(owner);
        const letters = await curriculum(id);
        await q(`INSERT INTO classly.enrollments (course_id, student_id, created_at)
            VALUES ($1, $2, now()), ($1, $3, now() - interval '8 days')`, [id, student.id, idle.id]);
        await q(`INSERT INTO classly.lecture_progress (course_id, student_id, lecture_id, status, completed_at, notes)
            VALUES ($1, $2, $3, 'Mastered', '2025-01-02T00:00:00Z', 'private study note'),
                ($1, $2, $4, 'Mastered', '2025-01-03T00:00:00Z', ''), ($1, $2, $5, 'Mastered', '2025-01-03T00:00:00Z', ''),
                ($1, $6, $3, 'Completed', '2025-01-02T00:00:00Z', '')`,
        [id, student.id, letters.first, letters.second, letters.privateLecture, idle.id]);
        await q(`INSERT INTO classly.activities (course_id, user_id, lecture_id, action, method, details, created_at)
            VALUES ($1, $2, $3, 'Completed', 'PUT', 'Finished First', now()),
                ($1, $2, $4, 'Started', 'PUT', 'Saw Private lecture', now()),
                ($1, $5, $3, 'Started', 'PUT', 'Second learner activity', now()),
                ($1, $2, $3, 'Note Updated', 'PUT', 'private study note', now()),
                ($1, $2, $3, 'Old', 'PUT', 'Outside course timeline', now() - interval '40 days')`,
        [id, student.id, letters.first, letters.privateLecture, idle.id]);
        return { owner, student, idle, id, url: `/api/courses/${id}`, ...letters };
    }

    it('aggregates course progress using the current completion label and includes idle enrollments and empty sections', async () => {
        const room = await analyticsRoom();
        const [admin, other, content] = await Promise.all([person('Admin', 'admin'), person('Other instructor', 'instructor'), person('Content teacher')]);
        await addTeacher(room.id, content, room.owner, true, false);
        const path = `${room.url}/analytics`;
        const response = await call('GET', path, room.owner);
        assert.equal(response.status, 200, response.text);
        assert.deepEqual(response.data.overview, {
            totalStudents: 2, totalLectures: 3, studentsCompleted: 1, averageProgress: 50, recentEnrollments: 1
        });
        assert.deepEqual(response.data.progressDistribution, { '0-25': 1, '25-50': 0, '50-75': 0, '75-100': 1 });
        assert.deepEqual(response.data.sectionStats, [
            { title: 'Open', lectureCount: 2, averageCompletion: 50 },
            { title: 'Private section', lectureCount: 1, averageCompletion: 50 },
            { title: 'Empty', lectureCount: 0, averageCompletion: 0 }
        ]);
        assert.deepEqual(response.data.lectureStats.map(item => [item.number, item.completedCount, item.completionRate]), [[1, 1, 50], [2, 1, 50], [3, 1, 50]]);
        assert.deepEqual(response.data.topStudents.map(item => [item.studentId, item.completedLectures, item.progressPercent]), [[room.student.id, 3, 100], [room.idle.id, 0, 0]]);
        assert.equal(response.data.dailyActivity.length, 30);
        assert.deepEqual(response.data.dailyActivity.at(-1), { date: new Date().toISOString().slice(0, 10), total: 3, completed: 1 });
        assert.deepEqual(response.data.recentActivity.map(item => item.action).sort(), ['Completed', 'Started', 'Started']);
        assert.doesNotMatch(response.text, /private study note|Outside course timeline/);
        for (const who of [admin, content]) assert.equal((await call('GET', path, who)).status, 200);
        for (const who of [room.student, other]) assert.equal((await call('GET', path, who)).status, 403);
        assert.equal((await call('GET', path, null)).status, 401);
        for (const id of ['not-a-uuid', missingId]) assert.equal((await call('GET', `/api/courses/${id}/analytics`, room.owner)).status, 404);

        const empty = await courseFor(room.owner);
        const emptyOverview = await call('GET', `/api/courses/${empty}/analytics`, room.owner);
        assert.deepEqual(emptyOverview.data.overview, { totalStudents: 0, totalLectures: 0, studentsCompleted: 0, averageProgress: 0, recentEnrollments: 0 });
    });

    it('shows enrolled student details to student managers with custom statuses and without private notes', async () => {
        const room = await analyticsRoom();
        const [manager, content, admin, outsider] = await Promise.all([person('Student manager'), person('Content teacher'), person('Admin', 'admin'), person('Outsider')]);
        await Promise.all([addTeacher(room.id, manager, room.owner, false, true), addTeacher(room.id, content, room.owner, true, false)]);
        const path = `${room.url}/progress/${room.student.id}`;
        const response = await call('GET', path, manager);
        assert.equal(response.status, 200, response.text);
        assert.deepEqual(response.data.student, { _id: room.student.id, name: room.student.name, email: room.student.email });
        assert.equal(response.data.course.completedStatus, 'Mastered');
        assert.ok(response.data.course.lectureStatuses.some(status => status.label === 'Mastered'));
        assert.deepEqual(response.data.progress, { completedLectures: 3, totalLectures: 3, progressPercent: 100 });
        assert.deepEqual(response.data.sections.map(section => [section.sectionNumber, section.completedCount, section.totalCount]), [[1, 2, 2], [2, 1, 1], [3, 0, 0]]);
        const first = response.data.sections[0].lectures[0];
        assert.deepEqual([first._id, first.title, first.status, new Date(first.statusDate).toISOString()], [room.first, 'First', 'Mastered', '2025-01-02T00:00:00.000Z']);
        assert.equal(Object.hasOwn(first, 'notes'), false);
        assert.doesNotMatch(response.text, /private study note/);
        for (const who of [room.owner, admin]) assert.equal((await call('GET', path, who)).status, 200);
        for (const who of [room.student, content, outsider]) assert.equal((await call('GET', path, who)).status, 403);
        assert.equal((await call('GET', path, null)).status, 401);
        for (const id of ['not-a-uuid', missingId, manager.id]) assert.equal((await call('GET', `${room.url}/progress/${id}`, room.owner)).status, 404);
    });

    it('returns learner analytics for visible curriculum and the caller’s attempts, including zero-point passes', async () => {
        const room = await analyticsRoom();
        const { rows: [quiz] } = await q(`
            INSERT INTO classly.quizzes (course_id, section_id, title, created_by, passing_score, is_active)
            VALUES ($1, $2, 'Open quiz', $4, 0, true), ($1, $3, 'Private quiz', $4, 70, true),
                ($1, $2, 'Disabled quiz', $4, 70, false) RETURNING id
        `, [room.id, room.open, room.hidden, room.owner.id]);
        await q(`
            INSERT INTO classly.quiz_attempts (course_id, quiz_id, student_id, percentage, passed, status, completed_at)
            VALUES ($1, $2, $3, 0, true, 'timed-out', now()), ($1, $2, $3, 0, false, 'in-progress', NULL),
                ($1, $2, $4, 100, true, 'completed', now())
        `, [room.id, quiz.id, room.student.id, room.idle.id]);
        const path = `${room.url}/my-analytics`;
        const response = await call('GET', `${path}?studentId=${room.idle.id}`, room.student);
        assert.equal(response.status, 200, response.text);
        assert.deepEqual(response.data.overview, { totalLectures: 2, completedLectures: 2, overallPercent: 100, totalQuizzes: 1, quizzesPassed: 1 });
        assert.deepEqual(response.data.sectionProgress, [{ title: 'Open', total: 2, completed: 2, percent: 100 }, { title: 'Empty', total: 0, completed: 0, percent: 0 }]);
        assert.deepEqual(response.data.statusDistribution, { Mastered: 2 });
        assert.deepEqual(response.data.submissions, { onTime: 1, late: 1 });
        assert.deepEqual(response.data.completionTimeline, { '2025-01-02': 1, '2025-01-03': 1 });
        assert.equal(response.data.activityTimeline.length, 30);
        assert.equal(response.data.activityTimeline.at(-1).count, 2);
        assert.deepEqual(response.data.recentActivity.map(item => item.action).sort(), ['Completed', 'Note Updated', 'Old']);
        assert.deepEqual(response.data.quizPerformance.map(({ title, passingScore, totalAttempts, bestScore, passed, scores }) =>
            [title, passingScore, totalAttempts, bestScore, passed, scores.map(score => score.score)]), [['Open quiz', 0, 1, 0, true, [0]]]);
        assert.doesNotMatch(response.text, /Private (lecture|section|quiz)|Disabled quiz|Second learner activity/);
        assert.deepEqual((await call('GET', path, room.idle)).data.statusDistribution, { Completed: 1, 'Not Started': 1 });
        const [admin, outsider] = await Promise.all([person('Admin', 'admin'), person('Outsider')]);
        for (const who of [room.owner, admin, outsider]) assert.equal((await call('GET', path, who)).status, 404);
        assert.equal((await call('GET', path, null)).status, 401);
        assert.equal((await call('GET', '/api/courses/not-a-uuid/my-analytics', room.student)).status, 404);
        for (const status of ['Draft', 'Archived']) {
            await q('UPDATE classly.courses SET status = $1 WHERE id = $2', [status, room.id]);
            assert.equal((await call('GET', path, room.student)).status, 404);
        }
        await q("UPDATE classly.courses SET status = 'Published', is_admin_blocked = true WHERE id = $1", [room.id]);
        assert.equal((await call('GET', path, room.student)).status, 404);
    });

    async function resourceRoom() {
        const [owner, student, peer, outsider, manager, content, admin] = await Promise.all([
            person('Owner'), person('Learner'), person('Peer'), person('Outside instructor', 'instructor'),
            person('Student manager'), person('Content teacher'), person('Admin', 'admin')
        ]);
        const id = await courseFor(owner);
        const lessons = await curriculum(id);
        await Promise.all([enroll(id, student), enroll(id, peer), addTeacher(id, manager, owner, false, true), addTeacher(id, content, owner, true, false)]);
        return { id, url: `/api/resources/${id}`, owner, student, peer, outsider, manager, content, admin, ...lessons };
    }

    const link = { url: 'https://example.test/handout' };

    function fileForm(bytes, type = 'text/plain', name = 'reading.txt') {
        const form = new FormData();
        form.set('file', new Blob([bytes], { type }), name);
        return form;
    }

    it('shares only resources in accessible curriculum and validates course, section, lecture and resource boundaries', async () => {
        const room = await resourceRoom();
        const make = body => call('POST', room.url, room.owner, { ...link, ...body });
        const course = await make({ title: ' Course checklist ' });
        const open = await make({ title: 'Public reading', linkedType: 'lecture', sectionId: room.open, lectureId: room.first });
        const secret = await make({ title: 'Secret reading', linkedType: 'lecture', lectureId: room.privateLecture });
        const secretSection = await make({ title: 'Secret section resource', linkedType: 'section', sectionId: room.hidden });
        assert.equal(course.status, 201, course.text);
        assert.equal(course.data.title, 'Course checklist');
        assert.equal(open.status, 201, open.text);
        assert.equal(open.data.sectionId, room.open, 'lecture resources derive their section from the lecture');
        assert.equal(secret.status, 201, secret.text);
        assert.equal(secretSection.status, 201, secretSection.text);
        const hiddenFile = fileForm('hidden bytes');
        hiddenFile.set('linkedType', 'lecture');
        hiddenFile.set('lectureId', room.privateLecture);
        const file = await call('POST', room.url, room.owner, hiddenFile);
        assert.equal(file.status, 201, file.text);

        const response = await call('GET', room.url, room.student);
        assert.equal(response.status, 200, response.text);
        assert.equal(response.data.isTeacher, false);
        assert.equal(response.data.allowStudentUploads, false);
        assert.deepEqual(response.data.resources.map(r => r._id).sort(), [course.data._id, open.data._id].sort());
        assert.deepEqual(response.data.resources[0].uploadedBy, { _id: room.owner.id, name: room.owner.name });
        assert.doesNotMatch(response.text, /Secret|fileData|@example\.test/);
        assert.equal((await call('GET', room.url, room.manager)).data.resources.length, 5);
        assert.equal((await call('GET', room.url, room.admin)).data.resources.length, 5);

        const counts = `${room.url}/counts`;
        const lecture = `${room.url}/lecture/${room.first}`;
        assert.deepEqual((await call('GET', counts, room.student)).data, { counts: { [room.first]: 1 } });
        assert.deepEqual((await call('GET', counts, room.owner)).data, { counts: { [room.first]: 1, [room.privateLecture]: 2 } });
        assert.deepEqual((await call('GET', lecture, room.student)).data.resources.map(r => r._id), [open.data._id]);
        assert.equal((await call('GET', `${room.url}/lecture/${room.privateLecture}`, room.student)).status, 404);
        assert.equal((await call('GET', `${room.url}/lecture/${room.privateLecture}`, room.admin)).data.resources.length, 2);
        for (const endpoint of ['view', 'download']) {
            assert.equal((await call('GET', `${room.url}/${file.data._id}/${endpoint}`, room.student)).status, 404);
            assert.equal((await call('GET', `${room.url}/${file.data._id}/${endpoint}`, room.outsider)).status, 403);
            assert.equal((await call('GET', `${room.url}/${file.data._id}/${endpoint}`, null)).status, 401);
            assert.equal((await call('GET', `${room.url}/${course.data._id}/${endpoint}`, room.student)).status, 400);
            assert.equal((await call('GET', `${room.url}/not-a-uuid/${endpoint}`, room.student)).status, 404);
        }
        for (const path of [room.url, lecture, counts]) {
            assert.equal((await call('GET', path, room.outsider)).status, 403);
            assert.equal((await call('GET', path, null)).status, 401);
        }
        for (const path of ['/api/resources/not-a-uuid', '/api/resources/not-a-uuid/counts', `${room.url}/lecture/not-a-uuid`]) {
            assert.equal((await call('GET', path, room.owner)).status, 404);
        }
        const anotherId = await courseFor(room.owner);
        const another = await curriculum(anotherId);
        assert.equal((await call('GET', `${room.url}/lecture/${another.first}`, room.owner)).status, 404);
        assert.equal((await make({ linkedType: 'lecture', lectureId: another.first })).status, 404);
        assert.equal((await make({ linkedType: 'lecture', lectureId: room.first, sectionId: room.hidden })).status, 404);
        assert.equal((await make({ linkedType: 'section', sectionId: another.open })).status, 404);
        assert.equal((await call('GET', `/api/resources/${anotherId}/${file.data._id}/download`, room.owner)).status, 404);
        await q("UPDATE classly.courses SET status = 'Archived' WHERE id = $1", [room.id]);
        assert.equal((await call('GET', counts, room.student)).status, 403);
        assert.equal((await call('GET', counts, room.owner)).status, 200);
    });

    it('enforces upload settings, derives the uploader, and applies the same permission to edits and deletes', async () => {
        const room = await resourceRoom();
        const toggle = `${room.url}/toggle-student-uploads`;
        const post = (who, body = link) => call('POST', room.url, who, body);
        assert.equal((await post(room.student)).status, 403);
        for (const who of [room.manager, room.outsider, room.student]) assert.equal((await call('PUT', toggle, who)).status, 403);
        assert.equal((await call('PUT', toggle, null)).status, 401);
        assert.equal((await call('PUT', '/api/resources/not-a-uuid/toggle-student-uploads', room.owner)).status, 404);
        assert.deepEqual((await call('PUT', toggle, room.content)).data, { allowStudentUploads: true });
        assert.equal((await post(room.manager)).status, 403);
        assert.equal((await post(room.outsider)).status, 403);
        assert.equal((await post(null)).status, 401);
        assert.equal((await call('POST', '/api/resources/not-a-uuid', room.owner, link)).status, 404);
        assert.equal((await post(room.student, { ...link, linkedType: 'section', sectionId: room.hidden })).status, 404);

        const teacherLink = await post(room.admin);
        const created = await post(room.student, { ...link, uploaderRole: 'teacher', uploadedBy: room.owner.id, course: missingId, fileSize: 0 });
        assert.equal(teacherLink.data.uploaderRole, 'teacher');
        assert.equal(created.status, 201, created.text);
        assert.deepEqual([created.data.course, created.data.uploadedBy._id, created.data.uploaderRole, created.data.fileSize], [room.id, room.student.id, 'student', null]);
        const path = `${room.url}/${created.data._id}`;
        const patch = (who, body = { title: 'Revised' }) => call('PUT', path, who, body);
        const remove = who => call('DELETE', path, who);
        for (const who of [room.peer, room.outsider, room.manager]) {
            assert.equal((await patch(who)).status, 403);
            assert.equal((await remove(who)).status, 403);
        }
        assert.equal((await patch(null)).status, 401);
        assert.equal((await remove(null)).status, 401);
        assert.equal((await call('PUT', `${room.url}/not-a-uuid`, room.owner, { title: 'x' })).status, 404);
        assert.equal((await call('DELETE', `${room.url}/not-a-uuid`, room.owner)).status, 404);
        assert.equal((await patch(room.content)).data.resource.title, 'Revised');
        assert.deepEqual((await call('PUT', toggle, room.owner)).data, { allowStudentUploads: false });
        assert.equal((await post(room.student)).status, 403);
        assert.equal((await patch(room.student, { description: '  updated  ', uploaderRole: 'teacher', url: 'https://example.test/elsewhere' })).data.resource.description, 'updated');
        assert.equal((await patch(room.student, { description: '' })).data.resource.url, link.url);
        assert.equal((await patch(room.student, { title: '' })).status, 400);
        assert.equal((await patch(room.student, { description: 'contains\0null' })).status, 400);
        assert.equal((await patch(room.student, {})).status, 400);
        assert.equal((await remove(room.student)).status, 200);
        assert.equal((await remove(room.student)).status, 404);
        assert.equal((await call('DELETE', `${room.url}/${teacherLink.data._id}`, room.content)).status, 200);

        const results = await Promise.all([call('PUT', toggle, room.owner), call('PUT', toggle, room.content)]);
        assert.deepEqual(results.map(result => result.data.allowStudentUploads).sort(), [false, true]);
        assert.equal((await call('GET', room.url, room.student)).data.allowStudentUploads, false);
    });

    it('validates links and bounded multipart uploads and serves bytes only through protected file endpoints', async () => {
        const [owner, student] = await Promise.all([person('Owner'), person('Learner')]);
        const id = await courseFor(owner);
        await enroll(id, student);
        const url = `/api/resources/${id}`;
        const upload = body => call('POST', url, owner, body);
        for (const body of [
            {}, { url: 'javascript:alert(1)' }, { url: 'data:text/html,test' }, { url: 'https://name:password@example.test' },
            { url: ['https://example.test'] }, { ...link, title: 'a'.repeat(201) }, { ...link, description: 'd'.repeat(5001) },
            { ...link, linkedType: 'other' }, { ...link, linkedType: 'section', sectionId: 'bad-id' },
            { ...link, linkedType: 'lecture' }, { ...link, sectionId: missingId }
        ]) assert.equal((await upload(body)).status, 400, JSON.stringify(body).slice(0, 150));
        assert.equal((await upload(fileForm('<svg></svg>', 'image/svg+xml', 'test.svg'))).status, 400);
        assert.equal((await upload(fileForm('data', 'text/fake-csv'))).status, 400);
        assert.equal((await upload(fileForm(''))).status, 400);
        assert.equal((await upload(fileForm(Buffer.alloc(10 * 1024 * 1024 + 1)))).status, 413);
        const both = fileForm('file');
        both.set('url', link.url);
        assert.equal((await upload(both)).status, 400);

        const bytes = Buffer.from('test bytes\n');
        const made = await upload(fileForm(bytes, 'text/plain', 'reading "quoted".txt'));
        assert.equal(made.status, 201, made.text);
        assert.equal(made.data.fileSize, bytes.length);
        assert.equal(made.data.uploadedBy._id, owner.id);
        assert.equal(made.data.fileType, 'document');
        assert.equal(Object.hasOwn(made.data, 'fileData'), false);
        const path = `${url}/${made.data._id}`;
        const updated = await call('PUT', path, owner, { title: 'Readable' });
        assert.equal(updated.data.resource.title, 'Readable');
        assert.equal(Object.hasOwn(updated.data.resource, 'fileData'), false);
        for (const [suffix, disposition] of [['download', 'attachment'], ['view', 'inline']]) {
            const response = await call('GET', `${path}/${suffix}`, student);
            assert.equal(response.status, 200, response.text);
            assert.deepEqual(response.bytes, bytes);
            assert.match(response.headers.get('content-disposition'), new RegExp(`^${disposition}; filename=`));
            assert.match(response.headers.get('content-type'), /^text\/plain/);
            assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
            assert.equal(response.headers.get('content-security-policy'), 'sandbox');
            assert.equal(response.headers.get('cache-control'), 'private, no-store');
        }
        assert.equal((await call('GET', url, student)).data.resources.length, 1, 'invalid uploads leave no rows');
        const logs = await q("SELECT data FROM classly.activities WHERE course_id = $1 AND action = 'Resource Uploaded'", [id]);
        assert.deepEqual(logs.rows, [{ data: null }], 'the upload audit does not contain the request body or file');
    });

    it('limits the global activity feed to admins and filters literal searches, dates and pages in SQL', async () => {
        const [admin, actor, subject] = await Promise.all([person('Admin', 'admin'), person('Actor %_(name)'), person('Subject', 'instructor')]);
        const id = await courseFor(actor);
        const lessons = await curriculum(id);
        await q(`
            INSERT INTO classly.activities (user_id, student_id, course_id, lecture_id, action, method, details, url, created_at)
            VALUES ($1, NULL, $3, $4, 'Started', 'POST', 'Look for %_(', '/first', '2025-02-04T00:00:00Z'),
                ($1, NULL, $3, $4, 'Completed', 'PUT', 'Look for %_(', '/first', '2025-02-04T23:59:59.999999Z'),
                (NULL, $2, $3, $4, 'Completed', 'SYSTEM', 'Other detail', '/second', '2025-02-04T19:00:00Z'),
                ($1, NULL, $3, $4, 'Completed', 'PUT', 'Look for %_(', '/next-day', '2025-02-05T00:00:00Z')
        `, [actor.id, subject.id, id, lessons.first]);
        const path = '/api/activities';
        for (const who of [actor, subject]) assert.equal((await call('GET', path, who)).status, 403);
        assert.equal((await call('GET', path, null)).status, 401);
        assert.equal((await call('GET', `${path}/not-a-uuid`, admin)).status, 404);
        const day = 'dateFrom=2025-02-04&dateTo=2025-02-04';
        const filtered = `${path}?${day}&user=%25_%28&search=%25_%28&method=post,put&action=Started,Completed&limit=1`;
        const results = await call('GET', filtered, admin);
        assert.equal(results.status, 200, results.text);
        const [row] = results.data.activities;
        assert.deepEqual([results.data.page, results.data.pages, results.data.total], [1, 2, 2]);
        assert.equal(row.action, 'Completed');
        assert.equal(row.user._id, actor.id);
        assert.equal(row.course._id, id);
        assert.deepEqual(row.lecture, { _id: lessons.first, title: 'First', number: 1 });
        assert.equal((await call('GET', `${filtered}&page=2`, admin)).data.activities[0].action, 'Started');
        assert.deepEqual((await call('GET', `${filtered}&page=3`, admin)).data, { activities: [], total: 2, page: 3, pages: 2 });
        const actions = ['Completed', ...Array.from({ length: 45 }, (_, index) => `Another valid audit action ${index}`)].join(',');
        assert.equal((await call('GET', `${path}?${day}&action=${encodeURIComponent(actions)}`, admin)).data.total, 2);
        const fallback = await call('GET', `${path}?${day}&user=${subject.email}`, admin);
        assert.equal(fallback.data.activities[0].student.email, subject.email);
        assert.equal(fallback.data.activities[0].user, null);
        assert.deepEqual((await call('GET', `${path}?${day}&search=%5B`, admin)).data.activities, []);
        for (const query of ['dateFrom=2025-02-30', 'dateFrom=2025-03-02&dateTo=2025-03-01', 'method=made-up', 'page=-1', 'page=2x', 'limit=101', 'limit=2&limit=3', 'user=%00']) {
            assert.equal((await call('GET', `${path}?${query}`, admin)).status, 400, query);
        }
    });

    it('limits personal activity to the session and keeps actor details and impersonation out of subject history', async () => {
        const [admin, student, stranger] = await Promise.all([person('Admin', 'admin'), person('Learner'), person('Stranger')]);
        await q(`
            INSERT INTO classly.activities (user_id, student_id, action, method, details, data, ip, url, created_at)
            VALUES ($1, $2, 'Enrolled', 'SYSTEM', 'actor-only detail', '{"key":"actor-only data"}', '192.0.2.1', '/internal', '2025-04-01T08:00:00Z'),
                ($1, $2, 'Impersonated', 'POST', 'actor impersonation', NULL, NULL, NULL, '2025-04-01T09:00:00Z'),
                ($2, NULL, 'Started', 'PUT', 'Literal (', '{"nested":{"notes":"private note","token":"secret value","status":"Started"}}', NULL, '/mine', '2025-04-01T10:00:00Z'),
                ($3, NULL, 'Started', 'PUT', 'Other learner', NULL, NULL, NULL, '2025-04-01T11:00:00Z'),
                ($3, NULL, 'Note Updated', 'PUT', 'legacy private note', '{"old":"legacy private note"}', NULL, NULL, '2025-04-02T11:00:00Z')
        `, [admin.id, student.id, stranger.id]);
        const path = '/api/activities/me';
        const day = 'dateFrom=2025-04-01&dateTo=2025-04-01';
        const response = await call('GET', `${path}?${day}&user=${admin.email}&userId=${stranger.id}`, student);
        assert.equal(response.status, 200, response.text);
        assert.deepEqual(response.data.activities.map(row => row.action), ['Started', 'Enrolled']);
        assert.equal(response.data.total, 2);
        assert.equal(response.data.activities[0].user._id, student.id);
        assert.deepEqual(response.data.activities[0].data, { nested: { status: 'Started' } });
        assert.equal(response.data.activities[1].user, null);
        assert.equal(response.data.activities[1].data, null);
        assert.doesNotMatch(response.text, /actor-only|actor impersonation|\/internal|192\.0\.2\.1|private note|secret value|Other learner/);
        assert.ok(!response.text.includes(admin.email));
        assert.equal((await call('GET', `${path}?${day}&search=actor-only`, student)).data.total, 0);
        assert.equal((await call('GET', `${path}?${day}&search=%28&action=Started&method=put`, student)).data.total, 1);
        assert.equal((await call('GET', `${path}?${day}`, stranger)).data.total, 1);
        assert.equal((await call('GET', `${path}?${day}`, admin)).data.total, 1, 'impersonation is excluded even for the actor');
        const noteFilter = '/api/activities?action=Note+Updated&dateFrom=2025-04-02&dateTo=2025-04-02';
        const noteActivity = await call('GET', noteFilter, admin);
        assert.equal(noteActivity.data.activities[0].details, 'Updated progress notes');
        assert.equal(noteActivity.data.activities[0].data, null);
        assert.doesNotMatch(noteActivity.text, /legacy private note/);
        assert.equal((await call('GET', `${noteFilter}&search=legacy`, admin)).data.total, 0);

        assert.equal((await call('GET', `${path}?${day}`, null)).status, 401);
        assert.equal((await call('GET', `${path}/not-a-uuid`, student)).status, 404);
        for (const query of ['page=0', 'limit=-1', 'dateTo=invalid', 'search=%00']) {
            assert.equal((await call('GET', `${path}?${query}`, student)).status, 400, query);
        }
    });
});
