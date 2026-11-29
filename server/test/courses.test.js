const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { after, before, describe, it } = require('node:test');
const express = require('express');
const { createAuthRouter } = require('../routes/authRoutes');
const { createCourseCoreRouter } = require('../routes/courseCoreRoutes');
const { errorHandler } = require('../middleware/errorMiddleware');
const { createTestDatabase } = require('./helpers');

const adminUrl = process.env.TEST_DATABASE_URL;
const password = 'a long enough password';
const noLimit = (_req, _res, next) => next();

describe('Courses, curriculum, enrolment and co-teachers on PostgreSQL', { skip: !adminUrl }, () => {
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
        try { data = text ? JSON.parse(text) : null; } catch { /* a plain-text or HTML body, such as an unmatched route */ }
        return { status: response.status, data, text };
    }
    let counter = 0;
    async function person(name, role) {
        const email = `${name.replace(/\s+/g, '').toLowerCase()}${++counter}@example.test`;
        const { data } = await call('POST', '/api/auth/register', null, { name, email, password });
        if (role) await q('UPDATE classly.users SET role = $2 WHERE id = $1', [data._id, role]);
        return { id: data._id, token: data.token, email, name };
    }
    // A course with one public section and one hidden section, ready to be viewed by different people.
    async function curriculumFixture(owner) {
        const course = (await call('POST', '/api/courses', owner, { title: 'Reliable systems', description: 'About retries' })).data;
        const section = async (title, flags) => (await call('POST', `/api/courses/${course._id}/sections`, owner, { title, ...flags })).data.sections.at(-1)._id;
        const open = await section('Open', { isPublic: true });
        const secret = await section('Secret', { isPublic: false });
        const lecture = async (sectionId, title, flags) => (await call('POST', `/api/courses/${course._id}/sections/${sectionId}/lectures`, owner, { title, resourceUrl: `https://video.test/${title}`, ...flags })).data;
        return {
            course,
            open, secret,
            normal: await lecture(open, 'normal', { isPublic: true }),
            preview: await lecture(open, 'preview', { isPublic: true, isPreview: true }),
            hiddenLecture: await lecture(open, 'hidden', { isPublic: false }),
            inSecret: await lecture(secret, 'insecret', { isPublic: true, isPreview: true })
        };
    }

    it('lets any signed-in person create a course and returns it in the client\'s shape', async () => {
        const owner = await person('Owner');
        const created = await call('POST', '/api/courses', owner, { title: '  Databases  ', description: 'Transactions and retries' });
        assert.equal(created.status, 201);
        const course = created.data;
        assert.deepEqual([course.title, course.user, course.status, course.sections], ['Databases', owner.id, 'Draft', []]);
        assert.deepEqual(course.lectureStatuses.map(status => status.label), ['Not Started', 'In Progress', 'Completed']);
        assert.equal(course.notificationSettings.newContent, false);
        assert.equal((await call('POST', '/api/courses', owner, { title: 'No description' })).status, 400);
        assert.equal((await call('POST', '/api/courses', owner, { title: 'x'.repeat(201), description: 'd' })).status, 400);
        assert.equal((await call('POST', '/api/courses', null, { title: 'Anonymous', description: 'd' })).status, 401);
    });

    it('builds a curriculum, numbers lectures, validates input and deletes sections with their lectures', async () => {
        const owner = await person('Owner');
        const { course, open, normal } = await curriculumFixture(owner);
        assert.equal(normal.number, 1, 'the first lecture is number 1');
        const second = (await call('POST', `/api/courses/${course._id}/sections/${open}/lectures`, owner, { title: 'Second' })).data;
        assert.equal(second.number, 5, 'numbers continue after the highest (the fixture made four)');
        const explicit = (await call('POST', `/api/courses/${course._id}/sections/${open}/lectures`, owner, { title: 'Chosen', number: 20, dueDate: '2030-01-01T00:00:00Z' })).data;
        assert.deepEqual([explicit.number, new Date(explicit.dueDate).getUTCFullYear()], [20, 2030]);

        const add = body => call('POST', `/api/courses/${course._id}/sections/${open}/lectures`, owner, body);
        assert.equal((await add({ title: '   ' })).status, 400);
        assert.equal((await add({ title: 'Bad', number: 1.5 })).status, 400);
        assert.equal((await add({ title: 'Bad', importance: 'Critical' })).status, 400);
        assert.equal((await add({ title: 'Bad', dueDate: 'tomorrow-ish' })).status, 400);
        assert.equal((await call('POST', `/api/courses/${course._id}/sections`, owner, { title: '' })).status, 400);

        const other = await curriculumFixture(await person('Other'));
        assert.equal((await call('POST', `/api/courses/${course._id}/sections/${other.open}/lectures`, owner, { title: 'Wrong course' })).status, 404, 'a section of another course is not found');

        const renamed = await call('PUT', `/api/courses/lectures/${explicit._id}`, owner, { title: 'Renamed', dueDate: null });
        assert.deepEqual([renamed.status, renamed.data.title, renamed.data.dueDate], [200, 'Renamed', null]);
        assert.equal((await call('PUT', `/api/courses/${course._id}/sections/${open}`, owner, { title: 'Open (renamed)', isPreview: true })).data.sections[0].title, 'Open (renamed)');
        assert.equal((await call('DELETE', `/api/courses/lectures/${explicit._id}`, owner)).status, 200);
        assert.equal((await call('DELETE', `/api/courses/${course._id}/sections/${open}`, owner)).status, 200);
        const after = (await call('GET', `/api/courses/${course._id}`, owner)).data;
        assert.deepEqual(after.sections.map(section => section.title), ['Secret']);
        assert.equal(after.totalLectures, 1, 'the deleted section took its lectures with it');
        assert.equal((await call('DELETE', `/api/courses/${course._id}/sections/${open}`, owner)).status, 404);
    });

    it('shows each person only what they may see, and never hands a lecture link to a stranger', async () => {
        const owner = await person('Owner');
        const stranger = await person('Stranger');
        const student = await person('Student');
        const admin = await person('Admin', 'admin');
        const fx = await curriculumFixture(owner);
        const url = `/api/courses/${fx.course._id}`;
        await call('POST', `${url}/enroll`, owner, { email: student.email.toUpperCase() });

        assert.equal((await call('GET', url, stranger)).status, 404, 'a draft course does not exist for outsiders');
        assert.equal((await call('GET', url, student)).status, 404, 'nor for enrolled students until it is published');
        await call('PUT', url, owner, { status: 'Published' });

        const seen = await call('GET', url, stranger);
        assert.deepEqual(seen.data.sections.map(section => section.lectures.map(item => item.title)), [['preview']]);
        assert.ok(!seen.text.includes('https://video.test/normal'), 'a lecture link outside the preview is never sent to a stranger');
        assert.equal(seen.data.userRole, 'student');

        const enrolled = await call('GET', url, student);
        assert.deepEqual(enrolled.data.sections.map(section => section.lectures.map(item => item.title)), [['normal', 'preview']]);
        assert.ok(!enrolled.text.includes('insecret') && !enrolled.text.includes('Secret'), 'hidden sections stay hidden');
        assert.equal(enrolled.data.totalLectures, 2);

        const staff = await call('GET', url, owner);
        assert.deepEqual([staff.data.userRole, staff.data.totalLectures], ['owner', 4]);
        assert.equal((await call('GET', url, admin)).data.userRole, 'admin');

        const lectureStatus = async (lecture, who) => (await call('GET', `/api/courses/lectures/${lecture._id}`, who)).status;
        assert.deepEqual([await lectureStatus(fx.normal, stranger), await lectureStatus(fx.preview, stranger), await lectureStatus(fx.hiddenLecture, student), await lectureStatus(fx.inSecret, stranger)], [403, 200, 403, 403]);
        assert.deepEqual([await lectureStatus(fx.normal, student), await lectureStatus(fx.hiddenLecture, owner), await lectureStatus(fx.inSecret, admin)], [200, 200, 200]);
        assert.equal((await call('GET', `/api/courses/lectures/${fx.normal._id}`, null)).status, 401);
        await call('PUT', url, owner, { status: 'Archived' });
        assert.equal((await call('GET', `/api/courses/lectures/${fx.preview._id}`, stranger)).status, 404, 'an archived course shows nothing to outsiders');
    });

    it('enrols and removes students, lists them safely, and drops their progress with them', async () => {
        const owner = await person('Owner');
        const student = await person('Alice Student');
        const second = await person('Bob Student');
        const fx = await curriculumFixture(owner);
        const url = `/api/courses/${fx.course._id}`;
        await call('PUT', url, owner, { status: 'Published' });

        assert.equal((await call('POST', `${url}/enroll`, student, { email: second.email })).status, 403, 'students cannot enrol people');
        assert.equal((await call('POST', `${url}/enroll`, owner, { email: 'nobody@example.test' })).status, 404);
        assert.equal((await call('POST', `${url}/enroll`, owner, {})).status, 404);
        const enrolled = await call('POST', `${url}/enroll`, owner, { email: student.email });
        assert.deepEqual([enrolled.status, enrolled.data.student], [201, student.id]);
        assert.equal((await call('POST', `${url}/enroll`, owner, { email: student.email })).status, 400, 'enrolling twice is refused');
        await call('POST', `${url}/enroll`, owner, { email: second.email });
        assert.equal((await q(`SELECT count(*)::int AS n FROM classly.activities WHERE action = 'Enrolled' AND course_id = $1`, [fx.course._id])).rows[0].n, 2);

        const names = async query => (await call('GET', `${url}/enrolled-students${query}`, owner)).data.map(entry => entry.name);
        assert.deepEqual((await names('')).sort(), ['Alice Student', 'Bob Student']);
        assert.deepEqual(await names('?keyword=alice'), ['Alice Student']);
        assert.deepEqual(await names('?keyword=%25'), [], 'a percent sign is searched for, not treated as a wildcard');
        assert.deepEqual(await names('?keyword=('), [], 'regular expression characters are plain text');
        assert.equal((await call('GET', `${url}/enrolled-students`, student)).status, 403);

        await q(`INSERT INTO classly.lecture_progress (course_id, student_id, lecture_id, status) VALUES ($1, $2, $3, 'Completed')`, [fx.course._id, student.id, fx.normal._id]);
        const mine = await call('GET', '/api/courses/my/enrolled', student);
        assert.deepEqual([mine.data.length, mine.data[0].course.title, mine.data[0].course.totalLectures, mine.data[0].completedLectures.map(entry => entry.status)], [1, 'Reliable systems', 2, ['Completed']]);

        assert.equal((await call('DELETE', `${url}/enroll/${student.id}`, student)).status, 403);
        assert.equal((await call('DELETE', `${url}/enroll/${student.id}`, owner)).status, 200);
        assert.equal((await call('DELETE', `${url}/enroll/${student.id}`, owner)).status, 404);
        assert.equal((await q('SELECT count(*)::int AS n FROM classly.lecture_progress WHERE student_id = $1', [student.id])).rows[0].n, 0, 'progress goes with the enrolment');
        assert.deepEqual((await call('GET', '/api/courses/my/enrolled', student)).data, []);
    });

    it('lists, counts and searches a person\'s own courses only', async () => {
        const owner = await person('Owner');
        const student = await person('Student');
        const outsider = await person('Outsider');
        const fx = await curriculumFixture(owner);
        await call('PUT', `/api/courses/${fx.course._id}`, owner, { status: 'Published' });
        await call('POST', `/api/courses/${fx.course._id}/enroll`, owner, { email: student.email });
        await call('POST', '/api/courses', owner, { title: '100% Pure_Python', description: 'Underscores and percents' });

        const created = (await call('GET', '/api/courses/my/created', owner)).data;
        assert.deepEqual(created.map(course => course.userRole), ['owner', 'owner']);
        const main = created.find(course => course.title === 'Reliable systems');
        assert.deepEqual([main.totalLectures, main.sectionCount, main.studentCount], [4, 2, 1]);

        const all = (await call('GET', '/api/courses', outsider)).data;
        assert.deepEqual(all, [], 'the list shows only courses the person belongs to');
        assert.equal((await call('GET', '/api/courses', student)).data.length, 1);

        const search = async (query, who) => (await call('GET', `/api/courses/search?q=${encodeURIComponent(query)}`, who)).data;
        assert.deepEqual((await search('reliable', owner)).map(hit => [hit.title, hit.type]), [['Reliable systems', 'created']]);
        assert.deepEqual((await search('reliable', student)).map(hit => hit.type), ['enrolled']);
        assert.deepEqual((await search('100%', owner)).map(hit => hit.title), ['100% Pure_Python']);
        assert.deepEqual(await search('%', owner), [{ _id: (await search('%', owner))[0]?._id, title: '100% Pure_Python', type: 'created' }], 'a percent sign matches only text that contains one');
        assert.deepEqual(await search('(', owner), [], 'a stray bracket is not a regular expression');
        assert.deepEqual(await search('reliable', outsider), []);
        assert.deepEqual(await search('', owner), []);
    });

    it('updates a course with checks, keeps selling for instructors, and replaces progress statuses safely', async () => {
        const teacherAccount = await person('Instructor', 'instructor');
        const studentOwner = await person('StudentOwner');
        const stranger = await person('Stranger');
        const course = (await call('POST', '/api/courses', teacherAccount, { title: 'Sellable', description: 'Course to sell' })).data;
        const url = `/api/courses/${course._id}`;

        const updated = await call('PUT', url, teacherAccount, { title: 'Sellable v2', status: 'Published', category: 'Backend', level: 'Advanced', tags: ['db', 'sql'], notificationSettings: { newContent: true } });
        assert.deepEqual([updated.status, updated.data.title, updated.data.level, updated.data.tags, updated.data.notificationSettings.newContent, 'sections' in updated.data], [200, 'Sellable v2', 'Advanced', ['db', 'sql'], true, false]);
        assert.equal(updated.data.notificationSettings.newQuiz, false, 'unmentioned settings are untouched');

        for (const [body, label] of [[{ status: 'Gone' }, 'status'], [{ level: 'Expert' }, 'level'], [{ price: -5 }, 'price'], [{ currency: 'EUR' }, 'currency'], [{ tags: 'one' }, 'tags'], [{ notificationSettings: { sneaky: true } }, 'settings'], [{ isMarketplace: 'yes' }, 'marketplace flag']]) {
            assert.equal((await call('PUT', url, teacherAccount, body)).status, 400, label);
        }
        const priced = await call('PUT', url, teacherAccount, { isMarketplace: true, price: 99.456, currency: 'USD' });
        assert.deepEqual([priced.data.isMarketplace, priced.data.price, priced.data.currency], [true, 99.46, 'USD']);

        const statuses = [{ label: 'Todo', color: '#111' }, { label: 'Reading', color: 'not-a-colour' }, { label: 'Done', color: '#0a0' }];
        assert.equal((await call('PUT', url, teacherAccount, { lectureStatuses: statuses, completedStatus: 'Finished' })).status, 400, 'the completed status must exist');
        assert.equal((await call('PUT', url, teacherAccount, { lectureStatuses: [{ label: 'Same' }, { label: 'Same' }] })).status, 400, 'labels are unique');
        const replaced = await call('PUT', url, teacherAccount, { lectureStatuses: statuses, completedStatus: 'Done' });
        assert.deepEqual(replaced.data.lectureStatuses.map(status => [status.label, status.color]), [['Todo', '#111'], ['Reading', '#475569'], ['Done', '#0a0']]);
        assert.equal(replaced.data.completedStatus, 'Done');

        // A student-role owner resends their unchanged settings (as the settings page does) but cannot start selling.
        const own = (await call('POST', '/api/courses', studentOwner, { title: 'Study group', description: 'Notes' })).data;
        const ownUrl = `/api/courses/${own._id}`;
        assert.equal((await call('PUT', ownUrl, studentOwner, { title: 'Study group', isMarketplace: false, price: 0, originalPrice: 0, currency: 'INR' })).status, 200);
        assert.equal((await call('PUT', ownUrl, studentOwner, { isMarketplace: true, price: 50 })).status, 403);
        assert.equal((await call('PUT', ownUrl, studentOwner, { price: 50 })).status, 403);
        assert.equal((await call('PUT', url, stranger, { title: 'Hijacked' })).status, 403);
    });

    it('gives co-teachers exactly the permissions they were given, and no way to raise their own', async () => {
        const owner = await person('Owner');
        const contentTeacher = await person('ContentTeacher');
        const managerTeacher = await person('ManagerTeacher');
        const third = await person('Third');
        const student = await person('Student');
        const fx = await curriculumFixture(owner);
        const url = `/api/courses/${fx.course._id}`;
        const permissionsOf = who => call('GET', `${url}/my-permissions`, who).then(result => result.data);

        assert.equal((await call('POST', `${url}/teachers`, owner, { email: owner.email })).status, 400, 'the owner needs no co-teacher row');
        const added = await call('POST', `${url}/teachers`, owner, { email: contentTeacher.email, permissions: { manage_content: true } });
        assert.deepEqual([added.status, added.data.teacher._id, added.data.addedBy._id, added.data.permissions], [201, contentTeacher.id, owner.id, { manage_content: true, manage_students: false, full_access: false, manage_teachers: false }]);
        assert.equal((await call('POST', `${url}/teachers`, owner, { email: contentTeacher.email })).status, 400, 'twice is refused');
        assert.equal((await call('POST', `${url}/teachers`, owner, { email: 'nobody@example.test' })).status, 404);

        // Content permission: may build the curriculum, and edit or delete lectures, but nothing else.
        const section = (await call('POST', `${url}/sections`, contentTeacher, { title: 'By teacher' })).data.sections.at(-1)._id;
        const made = await call('POST', `${url}/sections/${section}/lectures`, contentTeacher, { title: 'Teacher lecture' });
        assert.equal(made.status, 201);
        assert.equal((await call('PUT', `/api/courses/lectures/${made.data._id}`, contentTeacher, { title: 'Edited by teacher' })).status, 200, 'a teacher who may add lectures may also edit them');
        assert.equal((await call('DELETE', `/api/courses/lectures/${made.data._id}`, contentTeacher)).status, 200);
        assert.equal((await call('POST', `${url}/enroll`, contentTeacher, { email: student.email })).status, 403);
        assert.equal((await call('PUT', url, contentTeacher, { title: 'Settings' })).status, 403);
        assert.equal((await call('DELETE', url, contentTeacher)).status, 403);
        assert.equal((await call('POST', `${url}/teachers`, contentTeacher, { email: third.email })).status, 403);
        assert.equal((await call('GET', `${url}/teachers`, contentTeacher)).status, 200, 'any co-teacher may see the teaching team');
        assert.equal((await call('GET', `${url}/teachers`, student)).status, 403);

        // A teacher who can manage teachers cannot hand out full access or teacher management.
        await call('POST', `${url}/teachers`, owner, { email: managerTeacher.email, permissions: { manage_teachers: true } });
        const granted = await call('POST', `${url}/teachers`, managerTeacher, { email: third.email, permissions: { manage_content: true, full_access: true, manage_teachers: true } });
        assert.deepEqual(granted.data.permissions, { manage_content: true, manage_students: false, full_access: false, manage_teachers: false });
        const escalated = await call('PUT', `${url}/teachers/${third.id}`, managerTeacher, { permissions: { full_access: true, manage_students: true } });
        assert.deepEqual(escalated.data.permissions, { manage_content: true, manage_students: true, full_access: false, manage_teachers: false });
        const owned = await call('PUT', `${url}/teachers/${third.id}`, owner, { permissions: { full_access: true } });
        assert.equal(owned.data.permissions.full_access, true, 'the owner may grant full access');
        assert.equal((await call('PUT', url, third, { title: 'Full access may edit' })).status, 200);
        assert.equal((await call('POST', `${url}/enroll`, third, { email: student.email })).status, 201, 'full access includes student management');

        assert.deepEqual(await permissionsOf(owner), { isAdmin: false, isCreator: true, isTeacher: false, permissions: { manage_content: true, manage_students: true, full_access: true, manage_teachers: true } });
        assert.deepEqual((await permissionsOf(contentTeacher)).permissions, { manage_content: true, manage_students: false, full_access: false, manage_teachers: false });
        assert.deepEqual([(await permissionsOf(student)).isTeacher, (await permissionsOf(student)).permissions.manage_content], [false, false]);

        const team = (await call('GET', `${url}/teachers`, owner)).data;
        assert.deepEqual([team.creator._id, team.creator.isCreator, team.teachers.length], [owner.id, true, 3]);
        assert.equal((await call('DELETE', `${url}/teachers/${owner.id}`, managerTeacher)).status, 403, 'the creator cannot be removed');
        assert.equal((await call('DELETE', `${url}/teachers/${contentTeacher.id}`, managerTeacher)).status, 200);
        assert.equal((await call('DELETE', `${url}/teachers/${contentTeacher.id}`, owner)).status, 404);
        assert.equal((await call('DELETE', `${url}/teachers/leave`, third)).status, 200);
        assert.equal((await call('DELETE', `${url}/teachers/leave`, third)).status, 404);
        assert.equal((await call('PUT', url, third, { title: 'Left' })).status, 403, 'having left, they have no rights');
    });

    it('keeps courses apart and answers bad ids with not-found', async () => {
        const ownerA = await person('OwnerA');
        const ownerB = await person('OwnerB');
        const a = await curriculumFixture(ownerA);
        const b = await curriculumFixture(ownerB);
        await call('POST', `/api/courses/${a.course._id}/teachers`, ownerA, { email: ownerB.email, permissions: { full_access: true } });

        assert.equal((await call('PUT', `/api/courses/lectures/${a.normal._id}`, ownerB, { title: 'Mine now' })).status, 200, 'a full-access teacher edits lectures of the course they teach');
        await call('DELETE', `/api/courses/${a.course._id}/teachers/${ownerB.id}`, ownerA);
        assert.equal((await call('PUT', `/api/courses/lectures/${a.normal._id}`, ownerB, { title: 'Not mine' })).status, 403);
        assert.equal((await call('POST', `/api/courses/${a.course._id}/sections`, ownerB, { title: 'Nope' })).status, 403);
        assert.equal((await call('PUT', `/api/courses/lectures/${b.normal._id}`, ownerA, { title: 'Nope' })).status, 403);

        for (const path of ['/api/courses/not-an-id', '/api/courses/lectures/not-an-id', `/api/courses/${a.course._id}/sections/not-an-id`, '/api/courses/00000000-0000-4000-8000-000000000000']) {
            assert.equal((await call('GET', path, ownerA)).status, 404, path);
        }
        assert.equal((await call('PUT', `/api/courses/${a.course._id}/sections/00000000-0000-4000-8000-000000000000`, ownerA, { title: 'x' })).status, 404);
    });

    it('deletes a course with everything in it, unless it has been sold', async () => {
        const owner = await person('Owner');
        const buyer = await person('Buyer');
        const stranger = await person('Stranger');
        const plain = await curriculumFixture(owner);
        await call('POST', `/api/courses/${plain.course._id}/enroll`, owner, { email: buyer.email });
        assert.equal((await call('DELETE', `/api/courses/${plain.course._id}`, stranger)).status, 403);
        assert.equal((await call('DELETE', `/api/courses/${plain.course._id}`, owner)).status, 200);
        assert.equal((await call('GET', `/api/courses/${plain.course._id}`, owner)).status, 404);
        for (const table of ['sections', 'lectures', 'enrollments']) {
            assert.equal((await q(`SELECT count(*)::int AS n FROM classly.${table} WHERE course_id = $1`, [plain.course._id])).rows[0].n, 0, table);
        }

        const sold = await curriculumFixture(owner);
        await q(`INSERT INTO classly.purchases (user_id, course_id, instructor_id, amount, stripe_session_id, status) VALUES ($1, $2, $3, 10, 'cs_sold', 'completed')`, [buyer.id, sold.course._id, owner.id]);
        const refused = await call('DELETE', `/api/courses/${sold.course._id}`, owner);
        assert.deepEqual([refused.status, /Archive/.test(refused.data.message)], [409, true]);
        assert.equal((await call('GET', `/api/courses/${sold.course._id}`, owner)).status, 200, 'the sold course is still there');
    });
});
