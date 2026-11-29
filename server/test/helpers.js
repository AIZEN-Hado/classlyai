const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { join } = require('node:path');
const { Client, Pool } = require('pg');

// Builds a throwaway database on a server where the role may create databases, migrates it, and removes it afterwards.
async function createTestDatabase(adminUrl) {
    const name = `classly_test_${randomBytes(8).toString('hex')}`;
    const admin = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 10_000 });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    const connectionString = url.toString();
    const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: connectionString, DATABASE_URL_DIRECT: connectionString };
    const migrate = () => execFileSync(process.execPath, [join(__dirname, '../db/migrate.js')], { env, encoding: 'utf8', timeout: 60_000 });
    migrate();
    const pool = new Pool({ connectionString, max: 4 });
    return {
        pool, connectionString, migrate,
        async drop() {
            await pool.end();
            try {
                await admin.query(`DROP DATABASE ${name}`);
            } finally {
                await admin.end();
            }
        }
    };
}

module.exports = { createTestDatabase };
