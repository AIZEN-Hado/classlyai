// Sets a new password for one account and signs it out everywhere:
//   npm run user:reset-password --prefix server -- someone@example.com
// The password is typed at a hidden prompt, or taken from CLASSLYAI_NEW_PASSWORD for scripts. It is never an argument.
const readline = require('node:readline');
const bcrypt = require('bcryptjs');
const { createPostgresPool, describePostgresError } = require('./postgres');

function promptHidden(question) {
    return new Promise(resolve => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
        rl._writeToOutput = text => { if (text.includes(question)) process.stdout.write(text); };
        rl.question(question, answer => { rl.close(); process.stdout.write('\n'); resolve(answer); });
    });
}

async function readNewPassword() {
    if (process.env.CLASSLYAI_NEW_PASSWORD) return process.env.CLASSLYAI_NEW_PASSWORD;
    const first = await promptHidden('New password: ');
    if (first !== await promptHidden('Repeat it: ')) throw new Error('The two passwords differ.');
    return first;
}

async function main() {
    const email = (process.argv[2] ?? '').trim().toLowerCase();
    if (!email) throw new Error('Usage: npm run user:reset-password --prefix server -- someone@example.com');

    const password = await readNewPassword();
    if (Array.from(password).length < 12 || bcrypt.truncates(password)) {
        throw new Error('Use a password of at least 12 characters and at most 72 bytes.');
    }

    const pool = createPostgresPool();
    try {
        const { rowCount: exists } = await pool.query('SELECT 1 FROM classlyai.users WHERE email = $1', [email]);
        if (!exists) throw new Error(`No account uses ${email}.`);
        const { rows: [{ ended }] } = await pool.query(`
            WITH changed AS (
                UPDATE classlyai.users SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, now())
                WHERE email = $1 RETURNING id
            ), revoked AS (
                UPDATE classlyai.sessions SET revoked_at = now()
                WHERE user_id IN (SELECT id FROM changed) AND revoked_at IS NULL RETURNING 1
            )
            SELECT count(*)::int AS ended FROM revoked
        `, [email, await bcrypt.hash(password, 12)]);
        console.log(`Password changed for ${email}. ${ended} signed-in session(s) ended.`);
    } finally {
        await pool.end();
    }
}

main().catch(error => {
    console.error(`Reset failed: ${error.code ? describePostgresError(error) : error.message}`);
    process.exitCode = 1;
});
