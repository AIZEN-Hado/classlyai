const { createHash, randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { rateLimit } = require('express-rate-limit');
const { canCreateCourses } = require('./course-creators');

const sessionSeconds = 8 * 60 * 60;
const verifySeconds = 24 * 60 * 60;
const resetSeconds = 60 * 60;
// Used to perform the same bcrypt work when an account is absent.
const dummyPasswordHash = '$2b$12$QkpJq/Ux/x39GrZerOHCJeaAqZ/8UIk7VlELat0LpbASLN539quEy';
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

function hashToken(token) {
    return createHash('sha256').update(token).digest('hex');
}

const validPassword = password => typeof password === 'string' && Array.from(password).length >= 12 && !bcrypt.truncates(password);
const passwordMessage = 'Use a password of at least 12 characters and at most 72 bytes.';

// What the client may know about the signed-in account. Where email works, creating a course needs a confirmed address; where it cannot, nobody can confirm one, so it is not asked for.
function publicUser({ id, email, displayName, emailVerifiedAt }, confirmationRequired = true) {
    const emailVerified = Boolean(emailVerifiedAt);
    return { id, email, displayName, emailVerified, confirmationRequired, canCreateCourses: (emailVerified || !confirmationRequired) && canCreateCourses(email) };
}

function limiter(windowMs, limit, message, keyGenerator) {
    return rateLimit({ windowMs, limit, keyGenerator, standardHeaders: 'draft-8', legacyHeaders: false, message: { message } });
}

// Per-address limits. A class sharing one connection needs room, so registration allows 30 an hour.
const defaultLimits = { login: 12, register: 30, forgot: 5, links: 60, resend: 5 };

function createSessions(pool, { secure, mailer, origin, limits: overrides }) {
    const max = { ...defaultLimits, ...overrides };
    const confirmationRequired = mailer.enabled ?? true;
    const emailOffMessage = 'Email is not set up on this server, so this is unavailable. Ask the administrator.';
    const cookieName = secure ? '__Host-classlyai-session' : 'classlyai-session';
    const cookieOptions = { httpOnly: true, secure, sameSite: 'lax', path: '/' };

    function readTokenHash(req) {
        const prefix = `${cookieName}=`;
        const cookie = (req.get('cookie') || '').split(';').map(value => value.trim()).find(value => value.startsWith(prefix));
        const token = cookie?.slice(prefix.length);
        return token && tokenPattern.test(token) ? hashToken(token) : null;
    }

    const limitLogin = limiter(10 * 60 * 1000, max.login, 'Too many sign-in attempts. Try again later.');
    const limitRegister = limiter(60 * 60 * 1000, max.register, 'Too many accounts were created from this address. Try again later.');
    const limitForgot = limiter(15 * 60 * 1000, max.forgot, 'Too many reset requests. Try again in a few minutes.');
    const limitLinks = limiter(15 * 60 * 1000, max.links, 'Too many attempts. Try again in a few minutes.');
    const limitResend = limiter(60 * 60 * 1000, max.resend, 'A link was sent several times already. Check your inbox or try again later.', req => req.user?.id ?? 'anonymous');

    async function login(req, res) {
        if (!req.is('application/json')) {
            return res.status(415).json({ message: 'Send credentials as JSON.' });
        }

        const { email, password } = req.body ?? {};
        const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        const validEmail = normalizedEmail.length <= 254 && !normalizedEmail.includes('\0') && emailPattern.test(normalizedEmail);
        if (!validEmail || typeof password !== 'string' || !password || bcrypt.truncates(password)) {
            return res.status(400).json({ message: 'Enter a valid email and password.' });
        }

        const { rows: [account] } = await pool.query(`
            SELECT id, email, display_name AS "displayName", password_hash, email_verified_at AS "emailVerifiedAt"
            FROM classlyai.users
            WHERE email = $1
        `, [normalizedEmail]);

        const matches = await bcrypt.compare(password, account?.password_hash ?? dummyPasswordHash);
        if (!account || !matches) {
            return res.status(401).json({ message: 'Invalid email or password.' });
        }

        res.json({ user: await startSession(req, res, account) });
    }

    async function startSession(req, res, account) {
        const token = randomBytes(32).toString('base64url');
        await pool.query(`
            WITH previous_session AS (
                UPDATE classlyai.sessions
                SET revoked_at = now()
                WHERE token_hash = $4 AND revoked_at IS NULL
            )
            INSERT INTO classlyai.sessions (token_hash, user_id, expires_at)
            VALUES ($1, $2, now() + $3::integer * interval '1 second')
        `, [hashToken(token), account.id, sessionSeconds, readTokenHash(req)]);

        res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionSeconds * 1000 });
        return publicUser(account, confirmationRequired);
    }

    // A new link replaces any earlier unused one of the same kind.
    async function issueToken(userId, purpose, seconds) {
        const token = randomBytes(32).toString('base64url');
        await pool.query("UPDATE classlyai.auth_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL", [userId, purpose]);
        await pool.query(`
            INSERT INTO classlyai.auth_tokens (token_hash, user_id, purpose, expires_at)
            VALUES ($1, $2, $3, now() + $4::integer * interval '1 second')
        `, [hashToken(token), userId, purpose, seconds]);
        return token;
    }

    async function sendLink(account, purpose) {
        const verify = purpose === 'verify-email';
        const token = await issueToken(account.id, purpose, verify ? verifySeconds : resetSeconds);
        const link = `${origin}/${verify ? 'verify-email' : 'reset-password'}?token=${token}`;
        try {
            await mailer.send({
                to: account.email,
                subject: verify ? 'Confirm your ClasslyAI email address' : 'Reset your ClasslyAI password',
                text: verify
                    ? `Hello ${account.displayName},\n\nConfirm this address to finish setting up your account:\n${link}\n\nThe link works once and expires in 24 hours. If you did not create an account, ignore this message.`
                    : `Hello ${account.displayName},\n\nChoose a new password here:\n${link}\n\nThe link works once and expires in 1 hour. If you did not ask for this, ignore this message and your password stays the same.`
            });
        } catch (error) {
            console.warn('ClasslyAI could not send mail.', { purpose, type: error.name });
        }
    }

    async function register(req, res) {
        if (!req.is('application/json')) {
            return res.status(415).json({ message: 'Send the account details as JSON.' });
        }

        const { email, password, displayName } = req.body ?? {};
        const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
        const name = typeof displayName === 'string' ? displayName.trim().replace(/\s+/g, ' ') : '';
        if (normalizedEmail.length > 254 || normalizedEmail.includes('\0') || !emailPattern.test(normalizedEmail)) {
            return res.status(400).json({ message: 'Enter a valid email address.' });
        }
        if (!name || name.length > 80 || name.includes('\0')) {
            return res.status(400).json({ message: 'Enter your name, up to 80 characters.' });
        }
        if (!validPassword(password)) return res.status(400).json({ message: passwordMessage });

        const { rows: [account] } = await pool.query(`
            INSERT INTO classlyai.users (email, display_name, password_hash)
            VALUES ($1, $2, $3)
            ON CONFLICT (email) DO NOTHING
            RETURNING id, email, display_name AS "displayName", email_verified_at AS "emailVerifiedAt"
        `, [normalizedEmail, name, await bcrypt.hash(password, 12)]);
        if (!account) return res.status(409).json({ message: 'An account with that email already exists. Sign in instead.' });

        if (confirmationRequired) await sendLink(account, 'verify-email');
        res.status(201).json({ user: await startSession(req, res, account) });
    }

    async function resendVerification(req, res) {
        if (!confirmationRequired) return res.status(503).json({ message: emailOffMessage });
        const { rows: [account] } = await pool.query('SELECT id, email, display_name AS "displayName", email_verified_at AS "emailVerifiedAt" FROM classlyai.users WHERE id = $1', [req.user.id]);
        if (account.emailVerifiedAt) return res.json({ alreadyVerified: true });
        await sendLink(account, 'verify-email');
        res.json({ sent: true });
    }

    async function useToken(client, token, purpose) {
        if (typeof token !== 'string' || !tokenPattern.test(token)) return null;
        const { rows: [used] } = await client.query(`
            UPDATE classlyai.auth_tokens SET used_at = now()
            WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
            RETURNING user_id AS "userId"
        `, [hashToken(token), purpose]);
        return used?.userId ?? null;
    }

    async function inTransaction(work) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query(result === null ? 'ROLLBACK' : 'COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            client.release();
        }
    }

    async function verifyEmail(req, res) {
        const verified = await inTransaction(async client => {
            const userId = await useToken(client, req.body?.token, 'verify-email');
            if (!userId) return null;
            await client.query('UPDATE classlyai.users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [userId]);
            return userId;
        });
        if (!verified) return res.status(400).json({ message: 'This link is invalid or has expired. Sign in and ask for a new one.' });
        res.json({ verified: true });
    }

    async function forgotPassword(req, res) {
        if (!confirmationRequired) return res.status(503).json({ message: emailOffMessage });
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        if (email.length > 254 || email.includes('\0') || !emailPattern.test(email)) {
            return res.status(400).json({ message: 'Enter a valid email address.' });
        }
        const { rows: [account] } = await pool.query('SELECT id, email, display_name AS "displayName" FROM classlyai.users WHERE email = $1', [email]);
        if (account) await sendLink(account, 'reset-password');
        // The same answer whether or not the account exists.
        res.json({ message: 'If that address has an account, a reset link is on its way.' });
    }

    async function resetPassword(req, res) {
        if (!validPassword(req.body?.password)) return res.status(400).json({ message: passwordMessage });
        const hash = await bcrypt.hash(req.body.password, 12);
        const done = await inTransaction(async client => {
            const userId = await useToken(client, req.body?.token, 'reset-password');
            if (!userId) return null;
            // Following the emailed link proves the address, and every signed-in session of the account ends.
            await client.query('UPDATE classlyai.users SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [userId, hash]);
            await client.query('UPDATE classlyai.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
            return userId;
        });
        if (!done) return res.status(400).json({ message: 'This link is invalid or has expired. Ask for a new one.' });
        res.json({ message: 'Password changed. Sign in with the new password.' });
    }

    async function logout(req, res) {
        const tokenHash = readTokenHash(req);
        if (tokenHash) {
            await pool.query(`
                UPDATE classlyai.sessions
                SET revoked_at = now()
                WHERE token_hash = $1 AND revoked_at IS NULL
            `, [tokenHash]);
        }
        res.clearCookie(cookieName, cookieOptions);
        res.status(204).end();
    }

    async function requireSession(req, res, next) {
        const tokenHash = readTokenHash(req);
        if (!tokenHash) {
            return res.status(401).json({ message: 'Sign in to continue.' });
        }

        const { rows: [user] } = await pool.query(`
            SELECT account.id, account.email, account.display_name AS "displayName", account.email_verified_at AS "emailVerifiedAt"
            FROM classlyai.sessions AS session
            JOIN classlyai.users AS account ON account.id = session.user_id
            WHERE session.token_hash = $1
                AND session.revoked_at IS NULL
                AND session.expires_at > now()
        `, [tokenHash]);

        if (!user) {
            return res.status(401).json({ message: 'Sign in to continue.' });
        }
        req.user = publicUser(user, confirmationRequired);
        next();
    }

    return {
        login, logout, register, requireSession, verifyEmail, resendVerification, forgotPassword, resetPassword,
        limitLogin, limitRegister, limitForgot, limitLinks, limitResend
    };
}

module.exports = { createSessions, publicUser };
