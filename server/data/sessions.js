const { hashToken, newToken, sessionDays, tokenPattern } = require('../auth/tokens');

async function create(db, userId) {
    const token = newToken();
    const { rows: [{ expiresAt }] } = await db.query(`
        INSERT INTO classly.sessions (token_hash, user_id, expires_at)
        VALUES ($1, $2, now() + $3::integer * interval '1 day')
        RETURNING expires_at AS "expiresAt"
    `, [hashToken(token), userId, sessionDays]);
    return { token, expiresAt };
}

// The signed-in user for a token, or null when it is malformed, unknown, revoked or expired.
async function findUser(db, token) {
    if (typeof token !== 'string' || !tokenPattern.test(token)) return null;
    const { rows: [row] } = await db.query(`
        SELECT account.id, account.name, account.email, account.role, account.bio, account.profile_image AS "profileImage",
            account.stripe_account_id AS "stripeAccountId", account.google_id AS "googleId", account.is_blocked AS "isBlocked",
            account.block_reason AS "blockReason", account.max_warnings AS "maxWarnings",
            account.created_at AS "createdAt", account.updated_at AS "updatedAt"
        FROM classly.sessions AS session
        JOIN classly.users AS account ON account.id = session.user_id
        WHERE session.token_hash = $1 AND session.revoked_at IS NULL AND session.expires_at > now()
    `, [hashToken(token)]);
    return row ?? null;
}

async function revoke(db, token) {
    if (typeof token !== 'string' || !tokenPattern.test(token)) return;
    await db.query('UPDATE classly.sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [hashToken(token)]);
}

// Ends every session of a user, optionally keeping the one in use (after a password change).
async function revokeAll(db, userId, keepToken) {
    const keep = typeof keepToken === 'string' && tokenPattern.test(keepToken) ? hashToken(keepToken) : '';
    await db.query('UPDATE classly.sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND token_hash <> $2', [userId, keep]);
}

module.exports = { create, findUser, revoke, revokeAll };
