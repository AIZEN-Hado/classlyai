# Session handoff

Use this file as the current checkpoint.

## Status

| Item | State |
| --- | --- |
| Product | The original Classly (Skill Path): React client, Express API, currently on MongoDB. |
| Direction | Improve the original and move it to PostgreSQL on Neon; see [roadmap.md](roadmap.md). |
| Phase | Phase 1 (untangle) finished. Phase 2 (PostgreSQL) in progress: schema done; users, sessions and authentication moved (step 1 of 7); the other controllers still use Mongoose. |
| Models | `ml/` holds the fine-tuned grader and reranker. `npm run check --prefix ml` reproduces the recorded blind-set result (35 of 40 exact scores, 2 false full-credit cases). |
| Database | A Neon database exists and its URLs are in the ignored `server/.env`. It still contains the earlier experiment's `classlyai` schema, demo accounts and demo courses. They are unused and should be dropped once the new schema is in place, on the owner's say-so. |
| Git | Remote `classlyai` (`main` tracks `classlyai/main`). Tag `classlyai-snapshot` marks the full earlier ClasslyAI application. The user runs the commit and push commands. |

## What the repository was, and what changed

The tree held two applications side by side. The earlier experiment, ClasslyAI (PostgreSQL, accounts, announcements, tutor, assignments, the Aurora UI), was removed from the main tree by the owner's decision. It is complete at `git checkout classlyai-snapshot`. Its useful ideas are in the roadmap (Phase 3) and its trained models are in `ml/`.

`server/db/postgres.js` (connection pool) and `server/db/migrate.js` (migration runner) were kept. The runner still names its tracking table `public.classlyai_schema_migrations`; adapt it in Phase 2. `server/db/migrations/` is empty.

## Phase 2 progress

**Schema (done, tested).** `server/db/migrations/001` to `005` define the `classly` schema: users, warnings and revocable sessions; courses with statuses, sections, lectures, co-teachers, enrolments, lecture progress and resources; quizzes, questions, attempts and answers; reviews and votes, coupons, purchases, invoice counter, Stripe events, payouts and bank details; notifications, broadcasts, activity log and chat conversations. The migration runner now tracks history in `public.schema_migrations`. `server/test/schema.test.js` builds a throwaway database, applies the migrations and checks that bad data is refused and cascades behave (9 tests pass). Run it with `TEST_DATABASE_URL` set to a server where the role can create databases. The migrations have not been applied to the owner's Neon database yet: `npm run db:migrate --prefix server`.

Decisions made while designing it, open to objection:

- The hosted-AI tables (`TeacherAIConfig`, a conversation's "use instructor key") are not carried over, following the handoff's rule of no hosted LLM calls. The AI routes will answer that they are being replaced until the local tutor lands in Phase 3.
- `enrollmentCount` and the stored rating are computed (`classly.course_stats` view), not stored. "Helpful" on a review is one vote per person (`review_votes`).
- Invoice numbers come from a per-year counter (`next_invoice_number()`), not from "last invoice plus one", which could repeat under concurrency. Stripe events are recorded once each, so a repeated delivery cannot fulfil an order twice.
- Bank account numbers are still plain text, as in the original, and uploaded files are stored inline. Both are flagged in the migrations as hardening steps.
- The original server cannot run until the data layer is finished, because it needs MongoDB. Domains are migrated in dependency order and verified by tests against PostgreSQL, not by running the whole app, until the last step.

**Step 1, users and sessions (done, tested).** `server/data/` holds the SQL (`users.js`, `sessions.js`, `pool.js`), `server/auth/` the token helpers and `policy.js` (admin and instructor checks, the one place roles are decided). `authMiddleware`, `authController` and `authRoutes` now run on PostgreSQL with the same API the React client already uses (`_id`, `token`, `warnings`). Sessions are opaque random tokens sent as `Authorization: Bearer`, stored only as a SHA-256 hash, 30 days, revocable. The client's sign-out now calls `POST /api/auth/logout`. 19 server tests pass (`npm test --prefix server` with `TEST_DATABASE_URL` set; the database tests skip without it).

Problems found in the original and fixed in this step:

- **Anyone could register as admin**: `registerUser` took `role` from the request body. Sign-up now ignores it; everyone starts as a student. An admin promotes people (`POST /api/admin/users/:id/role`), and the first admin is made with `npm run user:make-admin --prefix server -- someone@example.com`.
- Sign-in told strangers which accounts were blocked; it now checks the password first. A wrong password and an unknown account give the same answer.
- A password change now signs out every other session.
- Google sign-in links an existing account only when Google says the email is verified.
- Not-allowed was returned as 401, which the client reads as "session expired"; admin and instructor denials are now 403.
- Password rule: at least 8 characters (the original had none). Per-address limits loosened to 10 sign-ins per 15 minutes and 20 sign-ups an hour, so a classroom on one connection is not locked out.

Role model, unchanged from the original: a global role (student, instructor, admin) plus per-course ownership and co-teacher permissions. Instructors sell courses and run coupons and payouts. Anyone may run a private course.

**Order of the remaining data-layer work.** (1) users, sessions and the authorization policy, replacing the JWT (done); (2) courses, sections, lectures, teachers and enrolment; (3) progress, resources and the activity log; (4) quizzes and attempts; (5) reviews, the marketplace, coupons and purchases with idempotent Stripe handling; (6) notifications, broadcasts and chat; (7) remove Mongoose and run the client against the whole API.

## Next action

Apply the migrations to the owner's Neon database (`npm run db:migrate --prefix server`) if not done. Then step 2: read `server/controllers/courseController.js`, `courseTeacherController.js`, `instructorController.js` and `server/middleware/ownershipMiddleware.js` (437 lines, the course-level authorization), and move courses, sections, lectures, co-teachers and enrolment to PostgreSQL. The ownership checks become functions in `server/auth/policy.js` with tests.

## Decided

- There is no data in MongoDB. The PostgreSQL schema starts fresh and there is no import.

## Open questions for the owner

- Product name: the code and README say Skill Path; an upstream branch (`feature/rebrand-classlyai`) renames it. Pick one before UI work.
- When to drop the earlier experiment's tables and demo accounts from the Neon database.

## Rules that carry over

- Runpod budget: about $0.31 of a $1 cumulative cap remains. Check the balance before renting anything (see `ml/TRAINING-LOG.md`).
- All labels behind the models are synthetic. Marks are advisory until instructors review real answers.
- Secrets stay in ignored environment files.
