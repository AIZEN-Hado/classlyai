const columns = `id, name, email, password_hash AS "passwordHash", google_id AS "googleId", role, bio, profile_image AS "profileImage",
    stripe_account_id AS "stripeAccountId", is_blocked AS "isBlocked", block_reason AS "blockReason", max_warnings AS "maxWarnings",
    created_at AS "createdAt", updated_at AS "updatedAt"`;

const isUniqueViolation = error => error?.code === '23505';

async function create(db, { name, email, passwordHash = null, googleId = null, role = 'student', profileImage = '' }) {
    const { rows: [user] } = await db.query(
        `INSERT INTO classly.users (name, email, password_hash, google_id, role, profile_image) VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${columns}`,
        [name, email, passwordHash, googleId, role, profileImage]);
    return user;
}

const findByEmail = async (db, email) => (await db.query(`SELECT ${columns} FROM classly.users WHERE email = $1`, [email])).rows[0] ?? null;
const findById = async (db, id) => (await db.query(`SELECT ${columns} FROM classly.users WHERE id = $1`, [id])).rows[0] ?? null;
const findByGoogleOrEmail = async (db, googleId, email) =>
    (await db.query(`SELECT ${columns} FROM classly.users WHERE google_id = $1 OR email = $2 ORDER BY (google_id = $1) DESC LIMIT 1`, [googleId, email])).rows[0] ?? null;

async function linkGoogle(db, id, googleId, picture) {
    await db.query(`UPDATE classly.users SET google_id = $2, profile_image = CASE WHEN profile_image = '' THEN $3 ELSE profile_image END WHERE id = $1`, [id, googleId, picture ?? '']);
}

async function updateProfile(db, id, { name, bio, profileImage }) {
    const { rows: [user] } = await db.query(`
        UPDATE classly.users SET name = COALESCE($2, name), bio = COALESCE($3, bio), profile_image = COALESCE($4, profile_image)
        WHERE id = $1 RETURNING ${columns}
    `, [id, name ?? null, bio ?? null, profileImage ?? null]);
    return user;
}

const setPasswordHash = (db, id, passwordHash) => db.query('UPDATE classly.users SET password_hash = $2 WHERE id = $1', [id, passwordHash]);

async function warnings(db, userId) {
    const { rows } = await db.query(`SELECT id AS "_id", reason, issued_at AS "issuedAt", issued_by AS "issuedBy" FROM classly.user_warnings WHERE user_id = $1 ORDER BY issued_at`, [userId]);
    return rows;
}

// The shape the React client already reads: `_id` rather than `id`, never the password hash.
function toApi(user, userWarnings = []) {
    return {
        _id: user.id, id: user.id, name: user.name, email: user.email, role: user.role, bio: user.bio, profileImage: user.profileImage,
        stripeAccountId: user.stripeAccountId, googleId: user.googleId ?? null, isBlocked: user.isBlocked,
        warnings: userWarnings, maxWarnings: user.maxWarnings, createdAt: user.createdAt, updatedAt: user.updatedAt
    };
}

module.exports = { isUniqueViolation, create, findByEmail, findById, findByGoogleOrEmail, linkGoogle, updateProfile, setPasswordHash, warnings, toApi };
