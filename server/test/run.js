// Runs the server tests: npm run test:db --prefix server [-- test/auth.test.js ...]
//
// The database tests build their own throwaway database (named classly_test_...) on a server where the role may create
// databases, migrate it, and drop it. They use TEST_DATABASE_URL, or DATABASE_URL_DIRECT from server/.env when that is not set.
// They never touch the data in the database named in the URL. Without any URL, only the tests that need no database run.
const { spawnSync } = require('node:child_process');

const url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL_DIRECT;
if (!url) console.warn('No TEST_DATABASE_URL or DATABASE_URL_DIRECT: the database tests will be skipped.');

const files = process.argv.slice(2);
const result = spawnSync(process.execPath, ['--test', ...(files.length ? files : ['test/**/*.test.js'])], {
    stdio: 'inherit',
    env: { ...process.env, ...(url && { TEST_DATABASE_URL: url }) }
});
process.exit(result.status ?? 1);
