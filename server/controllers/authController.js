const bcrypt = require('bcryptjs');
const asyncHandler = require('express-async-handler');
const { OAuth2Client } = require('google-auth-library');
const sessions = require('../data/sessions');
const users = require('../data/users');
const { getPool } = require('../data/pool');

// Compared against when no account matches, so that sign-in takes the same time either way.
const dummyPasswordHash = '$2b$12$QkpJq/Ux/x39GrZerOHCJeaAqZ/8UIk7VlELat0LpbASLN539quEy';
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normalizeEmail = value => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const validEmail = email => email.length <= 254 && !email.includes('\0') && emailPattern.test(email);
const validPassword = password => typeof password === 'string' && Array.from(password).length >= 8 && !bcrypt.truncates(password);
const passwordMessage = 'Use a password of at least 8 characters and at most 72 bytes.';

// Asks Google who the authorization code belongs to. Only an address Google has verified is accepted.
async function verifyGoogleCode(code) {
    const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, 'postmessage');
    const { tokens } = await client.getToken(code);
    const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: process.env.GOOGLE_CLIENT_ID });
    const { sub, email, name, picture, email_verified: verified } = ticket.getPayload();
    if (!verified) throw Object.assign(new Error('Your Google account email is not verified.'), { status: 400 });
    return { googleId: sub, email: email.toLowerCase(), name, picture };
}

function createAuthController({ getDb = getPool, verifyGoogle = verifyGoogleCode } = {}) {
    // The sign-in response: the user as the client reads it, plus the session token.
    async function session(user, token) {
        return { ...users.toApi(user, await users.warnings(getDb(), user.id)), token };
    }

    const registerUser = asyncHandler(async (req, res) => {
        // A role in the request is ignored: everyone starts as a student, and only an admin promotes.
        const { name, email: rawEmail, password } = req.body ?? {};
        const email = normalizeEmail(rawEmail);
        const displayName = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
        if (!displayName || !email || typeof password !== 'string' || !password) {
            res.status(400);
            throw new Error('Please add all fields');
        }
        if (displayName.length > 100 || displayName.includes('\0')) {
            res.status(400);
            throw new Error('Enter a name of up to 100 characters.');
        }
        if (!validEmail(email)) {
            res.status(400);
            throw new Error('Enter a valid email address.');
        }
        if (!validPassword(password)) {
            res.status(400);
            throw new Error(passwordMessage);
        }

        let user;
        try {
            user = await users.create(getDb(), { name: displayName, email, passwordHash: await bcrypt.hash(password, 12) });
        } catch (error) {
            if (!users.isUniqueViolation(error)) throw error;
            res.status(400);
            throw new Error('User already exists');
        }

        res.locals.user = user;
        const { token } = await sessions.create(getDb(), user.id);
        res.status(201).json({ _id: user.id, name: user.name, email: user.email, role: user.role, token });
    });

    const loginUser = asyncHandler(async (req, res) => {
        const { email: rawEmail, password } = req.body ?? {};
        const email = normalizeEmail(rawEmail);
        const user = validEmail(email) ? await users.findByEmail(getDb(), email) : null;
        const matches = typeof password === 'string' && password !== '' && !bcrypt.truncates(password)
            && await bcrypt.compare(password, user?.passwordHash ?? dummyPasswordHash);
        if (!user || !matches) {
            res.status(400);
            throw new Error('Invalid credentials');
        }
        // The password is checked first, so only the account's owner learns that it is blocked.
        if (user.isBlocked) {
            res.status(403);
            throw new Error(user.blockReason || 'Your account has been blocked. Please contact support.');
        }

        res.locals.user = user;
        const { token } = await sessions.create(getDb(), user.id);
        res.json(await session(user, token));
    });

    const googleLogin = asyncHandler(async (req, res) => {
        const { code } = req.body ?? {};
        if (!code || typeof code !== 'string') {
            res.status(400);
            throw new Error('Google authorization code is required');
        }

        const profile = await verifyGoogle(code).catch(error => {
            res.status(error.status ?? 401);
            throw new Error(error.status ? error.message : 'Google sign-in failed.');
        });
        let user = await users.findByGoogleOrEmail(getDb(), profile.googleId, profile.email);
        if (user && !user.googleId) {
            await users.linkGoogle(getDb(), user.id, profile.googleId, profile.picture);
            user = await users.findById(getDb(), user.id);
        } else if (!user) {
            user = await users.create(getDb(), { name: profile.name || profile.email, email: profile.email, googleId: profile.googleId, profileImage: profile.picture || '' });
        }
        if (user.isBlocked) {
            res.status(403);
            throw new Error(user.blockReason || 'Your account has been blocked. Please contact support.');
        }

        res.locals.user = user;
        const { token } = await sessions.create(getDb(), user.id);
        res.json(await session(user, token));
    });

    const getMe = asyncHandler(async (req, res) => {
        res.json(users.toApi(req.user, await users.warnings(getDb(), req.user.id)));
    });

    const logout = asyncHandler(async (req, res) => {
        await sessions.revoke(getDb(), req.sessionToken);
        res.json({ message: 'Signed out' });
    });

    const updatePassword = asyncHandler(async (req, res) => {
        const { currentPassword, newPassword } = req.body ?? {};
        const user = await users.findById(getDb(), req.user.id);
        if (!user.passwordHash) {
            res.status(400);
            throw new Error('This account signs in with Google and has no password to change.');
        }
        if (typeof currentPassword !== 'string' || !currentPassword || bcrypt.truncates(currentPassword) || !(await bcrypt.compare(currentPassword, user.passwordHash))) {
            res.status(400);
            throw new Error('Invalid current password');
        }
        if (!validPassword(newPassword)) {
            res.status(400);
            throw new Error(passwordMessage);
        }

        await users.setPasswordHash(getDb(), user.id, await bcrypt.hash(newPassword, 12));
        // Anywhere else this account was signed in is signed out; this device stays signed in.
        await sessions.revokeAll(getDb(), user.id, req.sessionToken);
        res.json({ message: 'Password updated successfully' });
    });

    const updateProfile = asyncHandler(async (req, res) => {
        const { name, bio, profileImage } = req.body ?? {};
        const fields = {};
        for (const [key, value, limit] of [['name', name, 100], ['bio', bio, 1000], ['profileImage', profileImage, 50_000]]) {
            if (value === undefined) continue;
            if (typeof value !== 'string' || value.includes('\0') || value.trim().length > limit || (key === 'name' && !value.trim())) {
                res.status(400);
                throw new Error(key === 'name' ? 'Enter a name of up to 100 characters.' : `${key} is too long.`);
            }
            fields[key] = value.trim();
        }

        const updated = await users.updateProfile(getDb(), req.user.id, fields);
        res.json(users.toApi(updated, await users.warnings(getDb(), updated.id)));
    });

    return { registerUser, loginUser, googleLogin, getMe, logout, updatePassword, updateProfile };
}

module.exports = { createAuthController, ...createAuthController() };
