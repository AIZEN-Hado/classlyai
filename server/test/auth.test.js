const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { after, before, describe, it } = require('node:test');
const express = require('express');
const { createAuthRouter } = require('../routes/authRoutes');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { errorHandler } = require('../middleware/errorMiddleware');
const { createTestDatabase } = require('./helpers');

const adminUrl = process.env.TEST_DATABASE_URL;
const password = 'a long enough password';

describe('Authentication on PostgreSQL', { skip: !adminUrl }, () => {
    let database;
    let server;
    let base;
    // Pretends to be Google. A profile is returned for a code shaped "ok|googleId|email|picture".
    const verifyGoogle = async code => {
        if (code === 'unverified') throw Object.assign(new Error('Your Google account email is not verified.'), { status: 400 });
        if (!code.startsWith('ok|')) throw new Error('bad code');
        const [, googleId, email, picture] = code.split('|');
        return { googleId, email, name: 'Google Person', picture: picture ?? '' };
    };

    before(async () => {
        database = await createTestDatabase(adminUrl);
        const noLimit = (_req, _res, next) => next();
        const app = express();
        app.use(express.json());
        app.use('/api/auth', createAuthRouter({ getDb: () => database.pool, verifyGoogle, limiters: { authLimiter: noLimit, registerLimiter: noLimit } }));
        const { protect, admin, instructorOnly } = createAuthMiddleware(() => database.pool);
        app.get('/api/admin-area', protect, admin, (_req, res) => res.json({ ok: true }));
        app.get('/api/instructor-area', protect, instructorOnly, (_req, res) => res.json({ ok: true }));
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

    async function call(method, path, { token, body } = {}) {
        const response = await fetch(base + path, {
            method,
            headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
            body: body && JSON.stringify(body)
        });
        return { status: response.status, data: await response.json().catch(() => null) };
    }
    const q = (text, values) => database.pool.query(text, values);
    let counter = 0;
    async function signUp(overrides = {}) {
        const email = `person${++counter}@example.test`;
        const response = await call('POST', '/api/auth/register', { body: { name: 'Test Person', email, password, ...overrides } });
        return { email, ...response };
    }

    it('registers a student, stores only a hash of the token, and ignores a requested role', async () => {
        const { status, data, email } = await signUp({ role: 'admin' });
        assert.equal(status, 201);
        assert.equal(data.role, 'student', 'sign-up cannot create an admin');
        assert.match(data.token, /^[A-Za-z0-9_-]{43}$/);
        const { rows: [stored] } = await q('SELECT role, password_hash FROM classly.users WHERE email = $1', [email]);
        assert.equal(stored.role, 'student');
        assert.match(stored.password_hash, /^\$2[aby]\$12\$/, 'the password is stored as a bcrypt hash');
        const { rows } = await q('SELECT token_hash FROM classly.sessions');
        assert.ok(rows.some(row => row.token_hash === createHash('sha256').update(data.token).digest('hex')));
        assert.ok(!rows.some(row => row.token_hash === data.token));
    });

    it('rejects bad sign-ups and repeats, whatever the case of the email', async () => {
        const first = await signUp();
        assert.equal((await call('POST', '/api/auth/register', { body: { name: 'Again', email: first.email.toUpperCase(), password } })).status, 400);
        assert.match((await call('POST', '/api/auth/register', { body: { name: 'Again', email: first.email, password } })).data.message, /already exists/);
        assert.equal((await signUp({ password: 'short' })).status, 400);
        assert.equal((await signUp({ password: 'x'.repeat(80) })).status, 400, 'bcrypt would silently cut a long password');
        assert.equal((await signUp({ email: 'not-an-email' })).status, 400);
        assert.equal((await signUp({ name: '   ' })).status, 400);
        assert.equal((await call('POST', '/api/auth/register', { body: {} })).status, 400);
    });

    it('signs in, reads the profile, and signs out so the token stops working', async () => {
        const { email } = await signUp();
        const wrong = await call('POST', '/api/auth/login', { body: { email, password: 'wrong password!' } });
        const unknown = await call('POST', '/api/auth/login', { body: { email: 'nobody@example.test', password } });
        assert.deepEqual([wrong.status, unknown.status], [400, 400]);
        assert.equal(wrong.data.message, unknown.data.message, 'a wrong password and an unknown account look the same');

        const login = await call('POST', '/api/auth/login', { body: { email: email.toUpperCase(), password } });
        assert.equal(login.status, 200);
        assert.ok(login.data._id && Array.isArray(login.data.warnings) && login.data.token);
        assert.equal('passwordHash' in login.data, false);

        const me = await call('GET', '/api/auth/me', { token: login.data.token });
        assert.equal(me.data.email, email);
        assert.equal((await call('GET', '/api/auth/me')).status, 401);
        assert.equal((await call('GET', '/api/auth/me', { token: 'x'.repeat(43) })).status, 401);
        assert.equal((await call('GET', '/api/auth/me', { token: 'short' })).status, 401);

        const other = await call('POST', '/api/auth/login', { body: { email, password } });
        assert.equal((await call('POST', '/api/auth/logout', { token: login.data.token })).status, 200);
        assert.equal((await call('GET', '/api/auth/me', { token: login.data.token })).status, 401);
        assert.equal((await call('GET', '/api/auth/me', { token: other.data.token })).status, 200, 'other sessions stay signed in');
    });

    it('refuses expired sessions and blocked accounts, telling only the owner why', async () => {
        const { email, data: { token, _id } } = await signUp();
        await q(`UPDATE classly.sessions SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE user_id = $1`, [_id]);
        assert.equal((await call('GET', '/api/auth/me', { token })).status, 401);

        const live = await call('POST', '/api/auth/login', { body: { email, password } });
        await q(`UPDATE classly.users SET is_blocked = true, blocked_at = now(), block_reason = 'Spam' WHERE id = $1`, [_id]);
        const blocked = await call('POST', '/api/auth/login', { body: { email, password } });
        assert.deepEqual([blocked.status, blocked.data.message], [403, 'Spam']);
        assert.equal((await call('POST', '/api/auth/login', { body: { email, password: 'wrong password!' } })).status, 400, 'a stranger is not told the account is blocked');
        assert.equal((await call('GET', '/api/auth/me', { token: live.data.token })).status, 403, 'an open session is stopped too');
    });

    it('changes a password, ending other sessions and keeping this one', async () => {
        const { email } = await signUp();
        const here = (await call('POST', '/api/auth/login', { body: { email, password } })).data.token;
        const elsewhere = (await call('POST', '/api/auth/login', { body: { email, password } })).data.token;
        const change = body => call('PUT', '/api/auth/updatepassword', { token: here, body });
        assert.equal((await change({ currentPassword: 'wrong password!', newPassword: 'another long password' })).status, 400);
        assert.equal((await change({ currentPassword: password, newPassword: 'short' })).status, 400);
        assert.equal((await change({ currentPassword: password, newPassword: 'another long password' })).status, 200);
        assert.equal((await call('GET', '/api/auth/me', { token: here })).status, 200);
        assert.equal((await call('GET', '/api/auth/me', { token: elsewhere })).status, 401);
        assert.equal((await call('POST', '/api/auth/login', { body: { email, password } })).status, 400);
        assert.equal((await call('POST', '/api/auth/login', { body: { email, password: 'another long password' } })).status, 200);
    });

    it('updates the profile with limits and returns the client\'s shape', async () => {
        const { data: { token } } = await signUp();
        const update = body => call('PUT', '/api/auth/profile', { token, body });
        const ok = await update({ name: '  New   Name ', bio: 'About me' });
        assert.deepEqual([ok.status, ok.data.name, ok.data.bio], [200, 'New   Name', 'About me']);
        assert.equal((await update({ name: '   ' })).status, 400);
        assert.equal((await update({ bio: 'x'.repeat(1001) })).status, 400);
        assert.equal((await update({ name: 5 })).status, 400);
        assert.equal((await call('PUT', '/api/auth/profile', { body: { name: 'No token' } })).status, 401);
    });

    it('signs in with Google, linking an existing account only for a verified address', async () => {
        const created = await call('POST', '/api/auth/google', { body: { code: 'ok|g-1|new.google@example.test|https://img.test/a.png' } });
        assert.deepEqual([created.status, created.data.email, created.data.googleId, created.data.profileImage], [200, 'new.google@example.test', 'g-1', 'https://img.test/a.png']);
        const again = await call('POST', '/api/auth/google', { body: { code: 'ok|g-1|new.google@example.test' } });
        assert.equal(again.data._id, created.data._id, 'the same Google account is the same user');

        const existing = await signUp();
        const linked = await call('POST', '/api/auth/google', { body: { code: `ok|g-2|${existing.email}|https://img.test/b.png` } });
        assert.equal(linked.data._id, existing.data._id, 'an existing account is linked, not duplicated');
        assert.equal(linked.data.googleId, 'g-2');
        assert.equal((await call('POST', '/api/auth/login', { body: { email: existing.email, password } })).status, 200, 'the password still works');

        assert.equal((await call('POST', '/api/auth/google', { body: { code: 'unverified' } })).status, 400);
        assert.equal((await call('POST', '/api/auth/google', { body: { code: 'garbage' } })).status, 401);
        assert.equal((await call('POST', '/api/auth/google', { body: {} })).status, 400);

        assert.equal((await call('POST', '/api/auth/login', { body: { email: 'new.google@example.test', password } })).status, 400, 'a Google-only account has no password to try');
        const change = await call('PUT', '/api/auth/updatepassword', { token: created.data.token, body: { currentPassword: password, newPassword: 'another long password' } });
        assert.match(change.data.message, /signs in with Google/);
    });

    it('lets admins into admin areas and instructors or admins into instructor areas', async () => {
        const student = await signUp();
        const instructor = await signUp();
        const boss = await signUp();
        await q(`UPDATE classly.users SET role = 'instructor' WHERE email = $1`, [instructor.email]);
        await q(`UPDATE classly.users SET role = 'admin' WHERE email = $1`, [boss.email]);
        const status = async (path, who) => (await call('GET', path, { token: who.data.token })).status;
        assert.deepEqual([await status('/api/admin-area', student), await status('/api/admin-area', instructor), await status('/api/admin-area', boss)], [403, 403, 200]);
        assert.deepEqual([await status('/api/instructor-area', student), await status('/api/instructor-area', instructor), await status('/api/instructor-area', boss)], [403, 200, 200]);
        assert.equal((await call('GET', '/api/admin-area')).status, 401);
    });
});
