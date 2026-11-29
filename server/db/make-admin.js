// Makes an existing account an admin: npm run user:make-admin --prefix server -- someone@example.com
// Sign-up never grants admin, so this is how the first one is created.
const { createPostgresPool, describePostgresError } = require('./postgres');

async function main() {
    const email = (process.argv[2] ?? '').trim().toLowerCase();
    if (!email) throw new Error('Usage: npm run user:make-admin --prefix server -- someone@example.com');
    const pool = createPostgresPool();
    try {
        const { rowCount } = await pool.query(`UPDATE classly.users SET role = 'admin' WHERE email = $1`, [email]);
        if (!rowCount) throw new Error(`No account uses ${email}. Sign up first, then run this.`);
        console.log(`${email} is now an admin.`);
    } finally {
        await pool.end();
    }
}

main().catch(error => {
    console.error(`Could not make an admin: ${error.code ? describePostgresError(error) : error.message}`);
    process.exitCode = 1;
});
