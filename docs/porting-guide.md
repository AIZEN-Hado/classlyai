# Porting guide

How a domain moves from Mongoose to PostgreSQL in this codebase. Steps 1 to 3a followed this exactly; read `server/controllers/coursesController.js`, `server/data/courses.js`, `server/auth/policy.js` and `server/test/courses.test.js` as the worked example.

## The checklist for one domain

1. **Read the original** controller, its routes and the models it uses. List every endpoint and its response shape.
2. **Check how the client uses it** (`grep -rn "/the/path" client/src`). Keep the shapes the client reads, including `_id` and nested objects; add fields freely, never rename or drop one it uses. Ignored responses can be simplified.
3. **Look for what the original got wrong** before copying it (see "What to look for"). Fix it, and say so in the handoff.
4. **Write the data module** `server/data/<area>.js`: plain async functions `(db, ...args)` returning plain objects. SQL aliases give camelCase names. Convert `numeric` columns with `Number()` (the driver returns strings).
5. **Put authorization in `server/auth/policy.js`** as pure functions, with unit tests in `server/test/policy.test.js`. Controllers and middleware ask the policy; they never compare roles themselves.
6. **Write the controller** as a factory `createXController({ getDb = getPool })` returning handlers. Routes are a factory too (`createXRouter({ getDb, limiters })`) so tests can pass a throwaway database and no-op rate limiters.
7. **Wire the routes**, then delete the ported handlers (and their exports) from the old controller so there is one implementation.
8. **Write integration tests** (see below). Verify the full suite after implementation. When a failure is isolated, rerun the affected case after fixing it.
9. **Update `docs/handoff.md`**, then give the user the commit commands.

## Conventions

- **Errors**: inside `asyncHandler`, `res.status(code); throw new Error('message')`. The client reads `error.response.data.message`. Use 400 for bad input, 401 for no or invalid session, 403 for signed in but not allowed (never 401, the client reads that as "session expired"), 404 for missing, and also for things the caller must not know exist, 409 for conflicts.
- **IDs** are UUIDs. Validate route params with `isId` (`server/data/access.js`) in a `router.param` so a malformed id is a 404, not a database error.
- **Validation** happens in the controller, before the database: trim text, enforce lengths (the schema has matching `CHECK`s), reject NUL characters, validate enums.
- **Search** uses `ILIKE` with the pattern escaped by `escapeLike`. Never build a regular expression from input.
- **Multi-step writes** use a transaction (`db.connect()`, `BEGIN`, `COMMIT`, `ROLLBACK`, `release()` in `finally`). Positions and numbers taken as "max + 1" use a single `INSERT ... SELECT` and `retryOnConflict` (see `server/data/curriculum.js`).
- **Schema changes** go in a new numbered file in `server/db/migrations/`. Never edit an applied migration. `test/schema.test.js` counts the files, so adding one needs no test change, but add checks for any new constraint.
- **Activity log**: either let `middleware/activityLogger.js` describe the request, or record an entry yourself with `data/activities.js` and set `res.locals.activity = { skip: true }` so it is not logged twice. Put no passwords, tokens, notes or private text in it.
- **Notifications** to a course's students go through `data/notifications.js`; do not await them in the request path.
- **Comments in code** say why, not what. Match the surrounding style (4 spaces, single quotes, semicolons on the server; 2 and 4 in the older client files).

## What to look for in the original

Every domain so far had at least one of these:

- A read endpoint with **no access check** (anyone signed in, or anyone with an id, could read). Ask who may call each route and test that everyone else gets 403 or 404.
- A response that **leaks a field** the reader should not have (links, emails, notes, answers, keys). Build responses field by field.
- A value taken from the **request body** that the server already knows (a course id, a role). Derive it from the database.
- **Counters stored beside the data** that drift; compute them instead.
- **Regular expressions built from input.**
- Writes that **ignore failure** or log failed requests as successes.
- Checks that **disagree** (one handler uses the owner, a sibling uses a permission). Use one policy function for both.

## Integration test pattern

`server/test/courses.test.js` and `progress.test.js` are the templates: an Express app with the real routers on an ephemeral port and a throwaway database from `createTestDatabase(process.env.TEST_DATABASE_URL)`; a `call(method, path, who, body)` helper; `person(name, role)` registering real accounts through the real sign-up endpoint. Each test name states a behaviour. Cover, for every endpoint: the allowed case, each denied role, validation failures, a malformed id, an unauthenticated call, and every leak or bug you fixed (assert the absence of the data, e.g. `assert.ok(!response.text.includes(secret))`). Tests share one database per suite, so use fresh people and courses per test. The activity log is written after the response, so poll for rows (see `activityRows` in `progress.test.js`).

## Things that surprised us

- `numeric` and `bigint` columns come back as strings.
- `ON DELETE RESTRICT` reports SQLSTATE `23001`, not `23503`.
- A failed request's `req.params` is not available to a global `finish` handler reliably; derive ids from the URL.
- `node --test test/` fails on a folder; pass the glob `'test/**/*.test.js'` (the runner script does).
- Hosted databases close idle connections; the test helper connects only when it needs to.
- Mount `createApp` from `server/index.js` to test the complete API against a scratch PostgreSQL database. Use provider fixtures for payment traffic.
