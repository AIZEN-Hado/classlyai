const { createPostgresPool } = require('../db/postgres');

// One shared pool for the process, created on first use so that requiring a module never opens a connection.
let pool;

function getPool() {
    if (!pool) {
        pool = createPostgresPool();
        pool.on('error', error => console.error('PostgreSQL connection failed.', error.code ?? error.name));
    }
    return pool;
}

module.exports = { getPool };
