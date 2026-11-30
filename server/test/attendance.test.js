const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { after, before, describe, it } = require('node:test');
const express = require('express');
const { createAuthRouter } = require('../routes/authRoutes');
const { createCourseCoreRouter } = require('../routes/courseCoreRoutes');
const { createAttendanceRouter } = require('../routes/attendanceRoutes');
const { errorHandler } = require('../middleware/errorMiddleware');
const { dueAbsenceAlerts } = require('../data/attendance');
const { createTestDatabase } = require('./helpers');

const adminUrl = process.env.TEST_DATABASE_URL;
const password = 'a long enough password';
const noLimit = (_req, _res, next) => next();

describe('Attendance and absence alerts on PostgreSQL', { skip: !adminUrl }, () => {
    let database;
    let server;
    let base;

    before(async () => {
        database = await createTestDatabase(adminUrl);
        const getDb = () => database.pool;
        const app = express();
        app.use(express.json());
        app.use('/api/auth', createAuthRouter({ getDb, limiters: { authLimiter: noLimit, registerLimiter: noLimit } }));
        app.use('/api/courses', createCourseCoreRouter({ getDb, limiters: { createCourseLimiter: noLimit } }));
        app.use('/api/attendance', createAttendanceRouter({ getDb }));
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
        try { data = text ? JSON.parse(text) : null; } catch { /* the CSV export is not JSON */ }
        return { status: response.status, data, text };
    }
    let counter = 0;
    async function person(name, role) {
        const email = `${name.replace(/\s+/g, '').toLowerCase()}${++counter}@example.test`;
        const { data } = await call('POST', '/api/auth/register', null, { name, email, password });
        if (role) await q('UPDATE classly.users SET role = $2 WHERE id = $1', [data._id, role]);
        return { id: data._id, token: data.token, email, name };
    }
    // A teacher with a course, one enrolled student with a guardian email, one without, and a class session.
    async function fixture() {
        const teacher = await person('Teacher', 'instructor');
        const course = (await call('POST', '/api/courses', teacher, { title: 'Maths batch A', description: 'Weekly classes' })).data;
        const withGuardian = await person('Asha Kumar');
        const withoutGuardian = await person('Ravi Singh');
        const enroll = (student, extra) => call('POST', `/api/courses/${course._id}/enroll`, teacher, { email: student.email, ...extra });
        assert.equal((await enroll(withGuardian, { guardianEmail: 'Parent@Example.test', guardianPhone: '+91 98000 00000' })).status, 201);
        assert.equal((await enroll(withoutGuardian)).status, 201);
        const session = (await call('POST', `/api/attendance/${course._id}/sessions`, teacher, { title: 'Algebra revision' })).data;
        const mark = (who, ...marks) => call('PUT', `/api/attendance/${course._id}/sessions/${session._id}/marks`, who, { marks: marks.map(([student, status]) => ({ studentId: student.id, status })) });
        return { teacher, course, session, withGuardian, withoutGuardian, mark };
    }
    const alertOf = async (session, student) => (await q('SELECT alert_status AS status, alert_send_at AS "sendAt", alert_attempts AS attempts FROM classly.attendance WHERE session_id = $1 AND student_id = $2', [session._id, student.id])).rows[0];
    const dueNow = (session, student) => q("UPDATE classly.attendance SET alert_send_at = now() - interval '1 minute' WHERE session_id = $1 AND student_id = $2", [session._id, student.id]);

    it('rejects a bad guardian email and stores a good one normalised', async () => {
        const { teacher, course } = await fixture();
        const student = await person('Meera Rao');
        const bad = await call('POST', `/api/courses/${course._id}/enroll`, teacher, { email: student.email, guardianEmail: 'not-an-email' });
        assert.equal(bad.status, 400);
        const { rows } = await q('SELECT guardian_email, guardian_phone FROM classly.enrollments WHERE course_id = $1 AND guardian_email <> $2', [course._id, '']);
        assert.deepEqual(rows, [{ guardian_email: 'parent@example.test', guardian_phone: '+919800000000' }]);
    });

    it('lets only a teacher with the manage-students permission mark attendance', async () => {
        const { course, session, withGuardian, mark } = await fixture();
        const outsider = await person('Outsider');
        assert.equal((await mark(withGuardian, [withGuardian, 'present'])).status, 403);
        assert.equal((await mark(outsider, [withGuardian, 'present'])).status, 403);
        assert.equal((await call('GET', `/api/attendance/${course._id}/sessions/${session._id}`, withGuardian)).status, 403);
    });

    it('schedules an alert an hour after an absence and ignores students who are not enrolled', async () => {
        const { teacher, session, withGuardian, mark } = await fixture();
        const stranger = await person('Not Enrolled');
        const result = await mark(teacher, [withGuardian, 'absent'], [stranger, 'absent']);
        assert.equal(result.data.count, 1);
        const { status, sendAt } = await alertOf(session, withGuardian);
        assert.equal(status, 'pending');
        const minutes = (new Date(sendAt) - Date.now()) / 60000;
        assert.ok(minutes > 58 && minutes <= 60, `expected about 60 minutes, got ${minutes}`);
        assert.equal(await alertOf(session, stranger), undefined);
    });

    it('cancels the alert when the mark is corrected, and schedules a new one if marked absent again', async () => {
        const { teacher, session, withGuardian, mark } = await fixture();
        await mark(teacher, [withGuardian, 'absent']);
        await mark(teacher, [withGuardian, 'present']);
        assert.equal((await alertOf(session, withGuardian)).status, 'cancelled');
        const sent = [];
        await dueNow(session, withGuardian);
        assert.deepEqual(await dueAbsenceAlerts(database.pool, async mail => sent.push(mail)), { claimed: 0, sent: 0 });
        await mark(teacher, [withGuardian, 'absent']);
        assert.equal((await alertOf(session, withGuardian)).status, 'pending');
        assert.equal(sent.length, 0);
    });

    it('sends the alert to the guardian once, and to the student when no guardian email was given', async () => {
        const { teacher, session, withGuardian, withoutGuardian, mark } = await fixture();
        await mark(teacher, [withGuardian, 'absent'], [withoutGuardian, 'absent']);
        const sent = [];
        const sendMail = async mail => sent.push(mail);
        assert.deepEqual(await dueAbsenceAlerts(database.pool, sendMail), { claimed: 0, sent: 0 }, 'not due yet');
        await dueNow(session, withGuardian);
        await dueNow(session, withoutGuardian);
        assert.deepEqual(await dueAbsenceAlerts(database.pool, sendMail), { claimed: 2, sent: 2 });
        assert.deepEqual(sent.map(mail => mail.to).sort(), ['parent@example.test', withoutGuardian.email].sort());
        assert.match(sent.find(mail => mail.to === 'parent@example.test').text, /Asha Kumar was marked absent from "Algebra revision" \(Maths batch A\)/);
        assert.equal((await alertOf(session, withGuardian)).status, 'sent');
        assert.deepEqual(await dueAbsenceAlerts(database.pool, sendMail), { claimed: 0, sent: 0 }, 'never sent twice');
        assert.equal(sent.length, 2);
        // Marking an already-alerted student absent again does not send a second email.
        await mark(teacher, [withGuardian, 'absent']);
        assert.equal((await alertOf(session, withGuardian)).status, 'sent');
    });

    it('retries a failed send later and gives up after three attempts', async () => {
        const { teacher, session, withGuardian, mark } = await fixture();
        await mark(teacher, [withGuardian, 'absent']);
        const broken = async () => { throw Object.assign(new Error('smtp down'), { code: 'ECONNECTION' }); };
        const quietly = async run => { const original = console.error; console.error = () => {}; try { return await run(); } finally { console.error = original; } };
        for (const attempt of [1, 2]) {
            await dueNow(session, withGuardian);
            await quietly(() => dueAbsenceAlerts(database.pool, broken));
            const state = await alertOf(session, withGuardian);
            assert.equal(state.status, 'pending');
            assert.equal(state.attempts, attempt);
            assert.ok(new Date(state.sendAt) > Date.now(), 'pushed into the future so the next pass does not retry at once');
        }
        await dueNow(session, withGuardian);
        await quietly(() => dueAbsenceAlerts(database.pool, broken));
        assert.deepEqual(await alertOf(session, withGuardian).then(({ status, attempts }) => ({ status, attempts })), { status: 'failed', attempts: 3 });
    });

    it('summarises attendance, flags low attendance, exports a spreadsheet-safe CSV and shows students their own record', async () => {
        const { teacher, course, session, withGuardian, withoutGuardian, mark } = await fixture();
        const second = (await call('POST', `/api/attendance/${course._id}/sessions`, teacher, { title: 'Geometry' })).data;
        await mark(teacher, [withGuardian, 'present'], [withoutGuardian, 'absent']);
        await call('PUT', `/api/attendance/${course._id}/sessions/${second._id}/marks`, teacher, { marks: [{ studentId: withoutGuardian.id, status: 'late' }, { studentId: withGuardian.id, status: 'absent' }] });
        await q('UPDATE classly.users SET name = $2 WHERE id = $1', [withoutGuardian.id, '=HYPERLINK("x")']);
        const { data } = await call('GET', `/api/attendance/${course._id}/summary?threshold=60`, teacher);
        const byId = Object.fromEntries(data.students.map(row => [row._id, row]));
        assert.deepEqual([byId[withGuardian.id].percent, byId[withGuardian.id].flagged], [50, true]);
        assert.deepEqual([byId[withoutGuardian.id].percent, byId[withoutGuardian.id].flagged], [50, true]);
        assert.equal((await call('GET', `/api/attendance/${course._id}/summary?threshold=40`, teacher)).data.students.every(row => !row.flagged), true);
        assert.equal((await call('GET', `/api/attendance/${course._id}/summary?threshold=abc`, teacher)).status, 400);
        const csv = await call('GET', `/api/attendance/${course._id}/export.csv`, teacher);
        assert.equal(csv.status, 200);
        assert.match(csv.text, /"'=HYPERLINK\(""x""\)"/, 'a formula in a name is made plain text');
        const mine = (await call('GET', `/api/attendance/${course._id}/mine`, withGuardian)).data;
        assert.deepEqual([mine.marked, mine.attended, mine.percent], [2, 1, 50]);
        assert.equal((await call('GET', `/api/attendance/${course._id}/mine`, await person('Outsider'))).status, 403);
        assert.equal(session._id !== second._id, true);
    });

    it('shows parent contacts only to people who may manage students, and lets them correct one', async () => {
        const { teacher, course, session, withGuardian, withoutGuardian } = await fixture();
        const coTeacher = await person('Co Teacher', 'instructor');
        await q('INSERT INTO classly.course_teachers (course_id, teacher_id, added_by, manage_content) VALUES ($1, $2, $3, true)', [course._id, coTeacher.id, teacher.id]);
        const roster = who => call('GET', `/api/attendance/${course._id}/sessions/${session._id}`, who);
        const asTeacher = (await roster(teacher)).data.students.find(student => student._id === withGuardian.id);
        assert.deepEqual([asTeacher.guardianEmail, asTeacher.guardianPhone], ['parent@example.test', '+919800000000']);
        const asCoTeacher = await roster(coTeacher);
        assert.equal(asCoTeacher.status, 200, 'a co-teacher may still read the register');
        assert.ok(asCoTeacher.data.students.every(student => !('guardianEmail' in student) && !('guardianPhone' in student)));

        const put = (who, body) => call('PUT', `/api/attendance/${course._id}/students/${withoutGuardian.id}/guardian`, who, body);
        assert.equal((await put(coTeacher, { guardianEmail: 'x@example.test' })).status, 403);
        assert.equal((await put(teacher, { guardianEmail: 'broken' })).status, 400);
        assert.equal((await put(teacher, { guardianEmail: ' Mum@Example.test ', guardianPhone: '98000-33333' })).status, 200);
        const saved = (await roster(teacher)).data.students.find(student => student._id === withoutGuardian.id);
        assert.deepEqual([saved.guardianEmail, saved.guardianPhone], ['mum@example.test', '9800033333']);
    });

    it('imports a spreadsheet: enrols new students, updates contacts, keeps progress, and reports the rows it skipped', async () => {
        const { teacher, course, withGuardian } = await fixture();
        const fresh = await person('Fresh Student');
        const importRows = (who, rows) => call('POST', `/api/attendance/${course._id}/import`, who, { rows });
        const contact = async student => (await q('SELECT guardian_email AS email, guardian_phone AS phone FROM classly.enrollments WHERE course_id = $1 AND student_id = $2', [course._id, student.id])).rows[0];

        assert.equal((await importRows(withGuardian, [{ email: fresh.email }])).status, 403, 'a student cannot import');
        assert.equal((await importRows(teacher, [])).status, 400);

        const result = await importRows(teacher, [
            { email: ` ${fresh.email.toUpperCase()} `, guardianEmail: 'Mum@Example.test', guardianPhone: '98000 11111' },
            { email: fresh.email, guardianEmail: 'dad@example.test', guardianPhone: '9800011111' }, // the last row for an email wins
            { email: withGuardian.email, guardianEmail: '', guardianPhone: '+919800099999' }, // blank cell keeps the existing guardian email
            { email: 'nobody@example.test', guardianEmail: 'x@example.test' },
            { email: 'not-an-email' },
            { email: withGuardian.email, guardianEmail: 'broken' }
        ]);
        assert.equal(result.status, 200);
        assert.deepEqual([result.data.added, result.data.updated], [1, 1]);
        assert.deepEqual(result.data.skipped.map(item => item.email).sort(), [withGuardian.email, 'nobody@example.test', 'not-an-email'].sort());
        assert.deepEqual(await contact(fresh), { email: 'dad@example.test', phone: '9800011111' });
        assert.deepEqual(await contact(withGuardian), { email: 'parent@example.test', phone: '+919800099999' });
        assert.equal((await q('SELECT 1 FROM classly.users WHERE email = $1', ['nobody@example.test'])).rowCount, 0, 'no account is created');
    });
});
