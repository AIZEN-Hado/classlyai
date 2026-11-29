const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { join } = require('node:path');
const { after, before, describe, it } = require('node:test');
const { Client, Pool } = require('pg');

// Needs a server where the role may create databases. The suite creates its own throwaway database and drops it.
const adminUrl = process.env.TEST_DATABASE_URL;

describe('PostgreSQL schema', { skip: !adminUrl }, () => {
    const database = `classly_test_${randomBytes(8).toString('hex')}`;
    let admin;
    let pool;
    let connectionString;
    let created = false;
    const env = () => ({ ...process.env, NODE_ENV: 'test', DATABASE_URL: connectionString, DATABASE_URL_DIRECT: connectionString });
    const migrate = () => execFileSync(process.execPath, [join(__dirname, '../db/migrate.js')], { env: env(), encoding: 'utf8', timeout: 60_000 });
    const q = (text, values) => pool.query(text, values);

    before(async () => {
        admin = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 10_000 });
        await admin.connect();
        await admin.query(`CREATE DATABASE ${database}`);
        created = true;
        const url = new URL(adminUrl);
        url.pathname = `/${database}`;
        connectionString = url.toString();
        assert.match(migrate(), /Applied 5 migration/);
        pool = new Pool({ connectionString, max: 4 });
    });

    after(async () => {
        await pool?.end();
        try {
            if (created) await admin.query(`DROP DATABASE ${database}`);
        } finally {
            await admin?.end();
        }
    });

    // The SQLSTATE a statement fails with, so a test says which kind of rule refused it.
    async function refused(promise) {
        try {
            await promise;
        } catch (error) {
            return error.code;
        }
        assert.fail('The database accepted a row it should have refused.');
    }
    const UNIQUE = '23505', FOREIGN_KEY = '23503', CHECK = '23514', RESTRICT = '23001';
    let counter = 0;
    const unique = prefix => `${prefix}${++counter}`;
    const user = async (role = 'student') => (await q(`INSERT INTO classly.users (name, email, password_hash, role) VALUES ('Test', $1, 'x', $2) RETURNING id`, [`${unique('u')}@example.test`, role])).rows[0].id;
    const course = async owner => (await q(`INSERT INTO classly.courses (owner_id, title, description) VALUES ($1, 'Course', 'About') RETURNING id`, [owner])).rows[0].id;
    const section = async (courseId, position = 0) => (await q(`INSERT INTO classly.sections (course_id, position, title) VALUES ($1, $2, 'Section') RETURNING id`, [courseId, position])).rows[0].id;
    const lecture = async (courseId, sectionId, position = 0) => (await q(`INSERT INTO classly.lectures (course_id, section_id, position, number, title) VALUES ($1, $2, $3, 1, 'Lecture') RETURNING id`, [courseId, sectionId, position])).rows[0].id;

    it('applies once and is a no-op the second time', async () => {
        assert.match(migrate(), /Applied 0 migration/);
        const { rows } = await q('SELECT name FROM public.schema_migrations ORDER BY name');
        assert.equal(rows.length, 5);
    });

    it('keeps accounts unique, lower-case, credentialed and consistently blocked', async () => {
        const id = await user();
        const { rows: [{ email }] } = await q('SELECT email FROM classly.users WHERE id = $1', [id]);
        assert.equal(await refused(q(`INSERT INTO classly.users (name, email, password_hash) VALUES ('Dup', $1, 'x')`, [email])), UNIQUE);
        assert.equal(await refused(q(`INSERT INTO classly.users (name, email, password_hash) VALUES ('Case', 'Mixed@Example.test', 'x')`)), CHECK);
        assert.equal(await refused(q(`INSERT INTO classly.users (name, email, password_hash, role) VALUES ('Role', 'r@example.test', 'x', 'owner')`)), CHECK);
        assert.equal(await refused(q(`INSERT INTO classly.users (name, email) VALUES ('NoCredential', 'n@example.test')`)), CHECK);
        assert.equal(await refused(q(`UPDATE classly.users SET is_blocked = true WHERE id = $1`, [id])), CHECK);
        await q(`INSERT INTO classly.users (name, email, google_id) VALUES ('Google', 'g@example.test', 'google-1')`);
        const before = (await q('SELECT updated_at FROM classly.users WHERE id = $1', [id])).rows[0].updated_at;
        await q(`UPDATE classly.users SET bio = 'changed' WHERE id = $1`, [id]);
        assert.ok((await q('SELECT updated_at FROM classly.users WHERE id = $1', [id])).rows[0].updated_at > before);
    });

    it('stores only well-formed, expiring session hashes', async () => {
        const id = await user();
        const hash = 'a'.repeat(64);
        await q(`INSERT INTO classly.sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [hash, id]);
        assert.equal(await refused(q(`INSERT INTO classly.sessions (token_hash, user_id, expires_at) VALUES ('short', $1, now() + interval '1 day')`, [id])), CHECK);
        assert.equal(await refused(q(`INSERT INTO classly.sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() - interval '1 day')`, ['b'.repeat(64), id])), CHECK);
    });

    it('gives every course its three lecture statuses and keeps lectures inside their own course', async () => {
        const owner = await user('instructor');
        const one = await course(owner);
        const two = await course(owner);
        const { rows } = await q('SELECT label FROM classly.course_statuses WHERE course_id = $1 ORDER BY position', [one]);
        assert.deepEqual(rows.map(row => row.label), ['Not Started', 'In Progress', 'Completed']);
        const sectionTwo = await section(two);
        assert.equal(await refused(lecture(one, sectionTwo)), FOREIGN_KEY, 'a lecture cannot sit in another course\'s section');
        assert.equal(await refused(section(one, 0).then(() => section(one, 0))), UNIQUE, 'section positions are unique within a course');
    });

    it('records progress only for enrolled students and removes it with the course', async () => {
        const owner = await user('instructor');
        const student = await user();
        const courseId = await course(owner);
        const sectionId = await section(courseId);
        const lectureId = await lecture(courseId, sectionId);
        const insert = () => q(`INSERT INTO classly.lecture_progress (course_id, student_id, lecture_id) VALUES ($1, $2, $3)`, [courseId, student, lectureId]);
        assert.equal(await refused(insert()), FOREIGN_KEY, 'progress needs an enrolment');
        await q('INSERT INTO classly.enrollments (course_id, student_id) VALUES ($1, $2)', [courseId, student]);
        await insert();
        assert.equal(await refused(insert()), UNIQUE);
        await q('DELETE FROM classly.courses WHERE id = $1', [courseId]);
        for (const table of ['sections', 'lectures', 'enrollments', 'lecture_progress']) {
            assert.equal((await q(`SELECT count(*)::int AS n FROM classly.${table} WHERE course_id = $1`, [courseId])).rows[0].n, 0, table);
        }
        await course(owner);
        assert.equal(await refused(q('DELETE FROM classly.users WHERE id = $1', [owner])), RESTRICT, 'an owner cannot be deleted while courses remain');
    });

    it('requires resources to point at what they claim to be linked to', async () => {
        const owner = await user('instructor');
        const courseId = await course(owner);
        const base = `INSERT INTO classly.resources (course_id, uploaded_by, title, file_type, linked_type, section_id, url) VALUES ($1, $2, 'R', $3, $4, $5, $6)`;
        assert.equal(await refused(q(base, [courseId, owner, 'link', 'course', null, null])), CHECK, 'a link needs a url');
        assert.equal(await refused(q(base, [courseId, owner, 'pdf', 'section', null, null])), CHECK, 'a section link needs a section');
        await q(base, [courseId, owner, 'link', 'course', null, 'https://example.test']);
    });

    it('validates quiz questions by type and attempts by state', async () => {
        const owner = await user('instructor');
        const student = await user();
        const courseId = await course(owner);
        const quiz = (await q(`INSERT INTO classly.quizzes (course_id, title, created_by) VALUES ($1, 'Quiz', $2) RETURNING id`, [courseId, owner])).rows[0].id;
        const question = (position, type, options, answer) => q(
            `INSERT INTO classly.quiz_questions (quiz_id, position, question_text, question_type, options, correct_answer) VALUES ($1, $2, 'Q', $3, $4, $5::jsonb)`,
            [quiz, position, type, options, JSON.stringify(answer)]);
        await question(0, 'mcq', ['a', 'b'], 1);
        assert.equal(await refused(question(1, 'mcq', ['a', 'b'], 2)), CHECK, 'the right option must exist');
        assert.equal(await refused(question(1, 'mcq', ['only'], 0)), CHECK, 'multiple choice needs two options');
        assert.equal(await refused(question(1, 'true-false', [], 'true')), CHECK);
        assert.equal(await refused(question(1, 'short-answer', [], 3)), CHECK);
        await question(1, 'true-false', [], true);
        await question(2, 'short-answer', [], 'an answer');
        assert.equal(await refused(question(2, 'short-answer', [], 'again')), UNIQUE);

        const attempt = (fields, values) => q(`INSERT INTO classly.quiz_attempts (course_id, quiz_id, student_id, ${fields}) VALUES ($1, $2, $3, ${values.map((_, i) => `$${i + 4}`).join(', ')})`, [courseId, quiz, student, ...values]);
        assert.equal(await refused(attempt('score, total_points', [5, 3])), CHECK, 'a score cannot exceed the total');
        assert.equal(await refused(attempt('status', ['completed'])), CHECK, 'a finished attempt needs a finish time');
        assert.equal(await refused(attempt('status, completed_at', ['in-progress', new Date()])), CHECK);
        await attempt('status, completed_at, score, total_points', ['completed', new Date(), 2, 3]);
    });

    it('guards coupons, purchases and reviews, and computes ratings from the reviews', async () => {
        const owner = await user('instructor');
        const [a, b] = [await user(), await user()];
        const courseId = await course(owner);
        const coupon = (code, type, value) => q(`INSERT INTO classly.coupons (code, course_id, instructor_id, discount_type, discount_value, valid_until) VALUES ($1, $2, $3, $4, $5, now() + interval '1 day')`, [code, courseId, owner, type, value]);
        assert.equal(await refused(coupon('lower', 'fixed', 5)), CHECK);
        assert.equal(await refused(coupon('BIG', 'percentage', 150)), CHECK);
        await coupon('SAVE10', 'percentage', 10);
        assert.equal(await refused(coupon('SAVE10', 'fixed', 5)), UNIQUE);

        const purchase = (buyer, session) => q(`INSERT INTO classly.purchases (user_id, course_id, instructor_id, amount, stripe_session_id) VALUES ($1, $2, $3, 10, $4)`, [buyer, courseId, owner, session]);
        await purchase(a, 'cs_1');
        assert.equal(await refused(purchase(a, 'cs_2')), UNIQUE, 'one purchase per person per course');
        assert.equal(await refused(purchase(b, 'cs_1')), UNIQUE, 'a Stripe session is used once');

        const numbers = (await Promise.all(Array.from({ length: 12 }, () => q('SELECT classly.next_invoice_number() AS n')))).map(result => result.rows[0].n);
        assert.equal(new Set(numbers).size, 12, 'concurrent invoice numbers never repeat');
        assert.match(numbers[0], /^INV-\d{4}-\d{5}$/);

        await q('INSERT INTO classly.enrollments (course_id, student_id) VALUES ($1, $2), ($1, $3)', [courseId, a, b]);
        const review = (who, rating) => q('INSERT INTO classly.reviews (user_id, course_id, rating) VALUES ($1, $2, $3) RETURNING id', [who, courseId, rating]);
        assert.equal(await refused(review(a, 6)), CHECK);
        const first = (await review(a, 4)).rows[0].id;
        await review(b, 5);
        assert.equal(await refused(review(a, 3)), UNIQUE, 'one review per person per course');
        const stats = (await q('SELECT rating_average, rating_count, enrollment_count FROM classly.course_stats WHERE course_id = $1', [courseId])).rows[0];
        assert.deepEqual([Number(stats.rating_average), stats.rating_count, stats.enrollment_count], [4.5, 2, 2]);
        await q('INSERT INTO classly.review_votes (review_id, user_id) VALUES ($1, $2)', [first, b]);
        assert.equal(await refused(q('INSERT INTO classly.review_votes (review_id, user_id) VALUES ($1, $2)', [first, b])), UNIQUE, 'a person marks a review helpful once');
    });

    it('keeps the audit trail when the people and courses it mentions are removed', async () => {
        const owner = await user('instructor');
        const actor = await user();
        const courseId = await course(owner);
        await q(`INSERT INTO classly.activities (user_id, course_id, action, method) VALUES ($1, $2, 'Viewed', 'GET')`, [actor, courseId]);
        await q('DELETE FROM classly.users WHERE id = $1', [actor]);
        await q('DELETE FROM classly.courses WHERE id = $1', [courseId]);
        const { rows } = await q(`SELECT user_id, course_id FROM classly.activities WHERE action = 'Viewed' ORDER BY created_at DESC LIMIT 1`);
        assert.deepEqual(rows[0], { user_id: null, course_id: null });
        assert.equal(await refused(q(`INSERT INTO classly.notifications (user_id, title, type) VALUES ($1, 'T', 'unknown')`, [owner])), CHECK);
    });
});
