const { fork } = require('node:child_process');
const { once } = require('node:events');
const { existsSync } = require('node:fs');
const { createServer } = require('node:http');
const { isIP } = require('node:net');
const { join } = require('node:path');
const { createPostgresPool } = require('../db/postgres');
const { createApp } = require('./app');

function readConfig() {
    const production = process.env.NODE_ENV === 'production';
    const port = Number(process.env.CLASSLYAI_PORT || process.env.PORT || 5001);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('CLASSLYAI_PORT must be an integer between 1 and 65535.');
    }

    let url;
    const value = process.env.CLASSLYAI_ORIGIN || (production ? '' : `http://localhost:${port}`);
    try {
        url = new URL(value);
    } catch {
        throw new Error('CLASSLYAI_ORIGIN must be the public origin of the app.');
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
        throw new Error('CLASSLYAI_ORIGIN must be an HTTP origin with no path or credentials.');
    }
    if (production && url.protocol !== 'https:') {
        throw new Error('CLASSLYAI_ORIGIN must use HTTPS in production.');
    }

    const trustProxy = Number(process.env.CLASSLYAI_TRUST_PROXY || 0);
    if (!Number.isInteger(trustProxy) || trustProxy < 0 || trustProxy > 5) {
        throw new Error('CLASSLYAI_TRUST_PROXY must be the number of reverse proxies in front of the app, from 0 to 5.');
    }

    // A tunnel on the same machine only needs 127.0.0.1; hosts behind a platform router need the default 0.0.0.0.
    const host = process.env.CLASSLYAI_HOST || (production ? '0.0.0.0' : '127.0.0.1');
    if (!isIP(host)) throw new Error('CLASSLYAI_HOST must be an IP address such as 127.0.0.1.');

    return { host, port, origin: url.origin, trustProxy };
}

// CLASSLYAI_RUN_WORKER=1 runs the indexing worker as a child of the API, for hosts that run one process per service.
// The worker is restarted if it exits, and stopped with the API.
function startWorker() {
    let child;
    let stopping = false;
    const launch = () => {
        child = fork(join(__dirname, 'worker.js'), { stdio: 'inherit' });
        child.on('exit', () => { if (!stopping) setTimeout(launch, 5000).unref(); });
    };
    launch();
    return () => { stopping = true; child.kill('SIGTERM'); };
}

async function main() {
    const { host, port, origin, trustProxy } = readConfig();
    const pool = createPostgresPool();
    pool.on('error', error => console.error('ClasslyAI PostgreSQL connection failed.', error.code ?? error.name));
    const clientBuild = join(__dirname, '../../client/dist');
    const clientDirectory = existsSync(join(clientBuild, 'index.html')) ? clientBuild : undefined;
    const server = createServer(createApp({ pool, origin, clientDirectory, trustProxy }));

    try {
        await pool.query('SELECT 1 FROM classlyai.lesson_progress LIMIT 1');
        server.listen(port, host);
        await once(server, 'listening');
    } catch (error) {
        await pool.end();
        throw error;
    }

    const stopWorker = process.env.CLASSLYAI_RUN_WORKER === '1' ? startWorker() : () => {};

    function shutdown() {
        process.off('SIGINT', shutdown);
        process.off('SIGTERM', shutdown);
        stopWorker();
        server.close(() => {
            pool.end().catch(() => {
                console.error('ClasslyAI PostgreSQL pool could not close.');
                process.exitCode = 1;
            });
        });
    }

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    console.log(`ClasslyAI API is listening on port ${port}.`);
}

main().catch(error => {
    console.error(`ClasslyAI API could not start: ${error.message}`);
    process.exitCode = 1;
});
