const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { join } = require('node:path');
const { Client, Pool } = require('pg');

// Runs one statement on the admin connection. It is opened and closed each time, because a server may drop a connection that sits
// idle through a long test run.
async function asAdmin(adminUrl, statement) {
    const admin = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 10_000 });
    admin.on('error', () => {});
    await admin.connect();
    try {
        await admin.query(statement);
    } finally {
        await admin.end().catch(() => {});
    }
}

// Builds a throwaway database on a server where the role may create databases, migrates it, and removes it afterwards.
async function createTestDatabase(adminUrl) {
    const name = `classly_test_${randomBytes(8).toString('hex')}`;
    await asAdmin(adminUrl, `CREATE DATABASE ${name}`);
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    const connectionString = url.toString();
    const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: connectionString, DATABASE_URL_DIRECT: connectionString };
    const migrate = () => execFileSync(process.execPath, [join(__dirname, '../db/migrate.js')], { env, encoding: 'utf8', timeout: 60_000 });
    migrate();
    const pool = new Pool({ connectionString, max: 4 });
    pool.on('error', () => {});
    return {
        pool, connectionString, migrate,
        async drop() {
            await pool.end().catch(() => {});
            await asAdmin(adminUrl, `DROP DATABASE ${name} WITH (FORCE)`);
        }
    };
}

module.exports = { createTestDatabase };
