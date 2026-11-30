# Working on Classly

Classly is a React and Express learning platform (formerly "Skill Path") backed by PostgreSQL.

- **Start at [docs/handoff.md](docs/handoff.md)** for the current state and the next step, then read [docs/porting-guide.md](docs/porting-guide.md) before moving any code. [docs/roadmap.md](docs/roadmap.md) has the order of work.
- Check the branch, working tree and recent commits first. Preserve work in progress and continue from the first unfinished step.
- **The user runs every Git command.** After each completed step, report the checks you ran and give exact `git add` (explicit paths), `git commit` and `git push classlyai main` commands. Never commit or push yourself. Keep `docs/handoff.md` current whenever the next action, setup or verification status changes.
- Work in small, self-contained steps: one domain at a time, with tests, ending in a working state.
- Secrets live in the ignored `server/.env` or a deployment secret store, never in the repository. Do not print them.

## Commands

| What | Command |
| --- | --- |
| Install | `npm install --prefix server`, `npm install --prefix client`, `npm install --prefix ml` |
| Server tests, including database tests | `npm run test:db --prefix server` (add file paths after `--` to run some) |
| Server tests that need no database | `npm test --prefix server` |
| Apply migrations to the database in `server/.env` | `npm run db:migrate --prefix server` |
| Make an account an admin | `npm run user:make-admin --prefix server -- someone@example.com` |
| Client build and lint | `npm run build --prefix client`, `npx eslint src` in `client/` |
| Check the trained models | `npm run check --prefix ml` |

Node 24. The database tests create and drop their own scratch database (`classly_test_...`) on the server in `DATABASE_URL_DIRECT`; they never touch your data. The full suite takes about 13 minutes against a hosted database because every test waits on the network, so run the full suite once after the implementation is ready for verification. On the author's machine, connecting to a hosted database sometimes times out, because its network cannot use IPv6; `server/nodemon.json` sets `NODE_OPTIONS="--dns-result-order=ipv4first --network-family-autoselection-attempt-timeout=5000"` for `npm run dev`, and the same value must be set by hand for the migration and test commands.

## Layout

- `server/data/` SQL for each domain (one module per area, plain functions taking a database handle).
- `server/auth/` token helpers and `policy.js`, the single place that decides who may do what.
- `server/controllers/`, `server/routes/`, `server/middleware/` the HTTP layer. Controllers and routers accept `getDb` so integration tests can mount the complete API against a scratch database.
- `server/db/` the connection pool, the migration runner and numbered SQL migrations.
- `server/test/` node:test suites; database tests use `test/helpers.js`.
- `client/` the React app (Vite, Tailwind). It expects `_id` keys and the response shapes the original API produced.
- `ml/` trained models (grader, reranker) and their training code. Do not delete or retrain without checking the Runpod balance first; see `ml/TRAINING-LOG.md`.
