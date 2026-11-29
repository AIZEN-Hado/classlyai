# Session handoff

The current checkpoint. Read [AGENTS.md](../AGENTS.md) for the working rules and commands, and [porting-guide.md](porting-guide.md) before moving any code.

## Status

| Item | State |
| --- | --- |
| Product | The original Classly (Skill Path): React client, Express API. |
| Direction | Improve it and move it from MongoDB to PostgreSQL on Neon, one domain at a time, keeping the API the client uses. See [roadmap.md](roadmap.md). |
| Phase | Phase 2, the PostgreSQL move: steps 1 through 4 are done. Start at step 5 (reviews, marketplace, coupons and purchases). |
| Server can start? | **No.** About a third of the controllers still use Mongoose and need MongoDB. Each port is proved by tests against PostgreSQL; the whole server runs again at step 7. |
| Tests | 59 server tests passed on scratch Neon databases, zero skipped (auth 8, courses 9, progress 7, quizzes 8, schema 9, policy 10, step 3b 8). All 27 focused quiz, policy and schema tests passed before the full run. The quiz page passed lint and the client build passed. |
| Database | The owner's Neon database has migrations 001–006 applied (schema `classly`: 32 tables, 1 view). Migration 007 has only run on scratch databases. The owner's database still holds the earlier experiment's unused `classlyai` schema (20 tables) and three demo accounts. Drop them only on the owner's say-so. |
| Models | `ml/` holds the fine-tuned grader and reranker. `npm run check --prefix ml` reproduces the recorded result (35 of 40 exact scores, 2 false full-credit cases). |
| Git | Remote `classlyai`. Tag `classlyai-snapshot` marks the earlier ClasslyAI experiment (complete and runnable). The user runs all Git commands. |

## Done

- **Schema** (`server/db/migrations/001` to `006`): users, warnings and revocable sessions; courses, statuses, sections, lectures, co-teachers, enrolments, lecture progress, resources, comments; quizzes, questions, attempts, answers; reviews and votes, coupons, purchases, invoice counter, Stripe events, payouts, bank details; notifications, broadcasts, activity log, chat. Tested in `server/test/schema.test.js`.
- **Step 1, users and sessions.** `server/data/{users,sessions,pool}.js`, `server/auth/{tokens,policy}.js`, `authController`, `authMiddleware`, `authRoutes`. Sessions are opaque random tokens sent as `Authorization: Bearer`, stored as a SHA-256 hash, 30 days, revocable. Sign-up always creates a student (the original let anyone register as admin); the first admin comes from `npm run user:make-admin`.
- **Step 2, courses.** `server/data/{access,courses,curriculum,enrollments,teachers,notifications}.js`, `middleware/courseAccess.js`, controllers `courses`, `curriculum`, `enrollment`, `courseTeacher`, routes in `courseCoreRoutes.js`. Course-level rules are pure functions in `auth/policy.js`.
- **Step 3a, progress.** `data/{progress,comments,activities}.js`, `progressController`, `middleware/activityLogger.js`, routes in `courseCoreRoutes.js`, migration 006. Covers lecture progress and revision bookmarks, comments, peer progress, teacher views, learner stats and the activity log.
- **Step 3b, analytics, resources and activity feeds.** `data/{analytics,resources,activities}.js`, `analyticsController` in `courseCoreRoutes.js`, and factory controllers and routers for resources and activity feeds. SQL calculates the reports and reads the existing quiz tables for learner analytics. All endpoints use the existing six migrations.

Step 3b regression coverage lives in `server/test/step3b.test.js` and `server/test/policy.test.js`:

- Course analytics counts only the configured completion status and excludes note activity. Student detail uses the student-management permission and leaves out notes. Learner analytics requires enrollment and filters hidden curriculum, uses the caller's attempts, and handles a passing score of zero.
- Resource counts and files follow the same access and curriculum visibility rules as metadata. Uploads validate HTTP(S) links, limit inline files to 10 MiB, verify links belong to the course, and derive the uploader's identity and role. Edits and deletes share authorization. Responses leave out file data and uploader emails, and toggling uploads uses one atomic update.
- Activity feeds use literal searches, validated UTC date ranges and bounded pagination. Personal activity is scoped to the signed-in user and omits impersonation and private actor fields on entries about the user. Request data is redacted before logging and before returning it in a feed.

Security and correctness problems found in the original and fixed so far (each has a test): anyone could register as admin; sign-in revealed which accounts were blocked; a password change left other sessions open; the list-all-courses endpoint exposed every course; the course page leaked every lecture link to anyone with the course id; a co-teacher could add lectures but not edit them; course search built regular expressions from input; students could turn a course into a paid listing; deleting a sold course erased sales; lecture comments had no access check; streaks and the activity chart were always empty; teachers received students' private notes; classmates saw each other's emails; the activity log recorded failed requests and unfiltered bodies; any user's identity could be looked up through the activity endpoint.

**Step 4, quizzes.** `data/quizzes.js`, `quizController` and the quiz router port quiz management, learner attempts and teacher analytics. Migration 007 saves each attempt's question set and deadline. It backfills earlier attempts from the quiz version available at migration time. Review in `QuizTake.jsx` loads the completed attempt so grading and review use the same question set the learner saw.

Step 4 regression tests cover inaccessible and hidden quizzes, answer keys in open attempts and audit logs, cross-quiz and cross-user submissions, duplicate and mistyped answers, concurrent starts and submits, strict deadlines, attempt limits, and edits during an open attempt. Staff with content permission can author quizzes and see answer keys. Student managers can read individual results and student emails. Quiz notifications are sent for visible new quizzes when enabled.

## What is left

| Step | Files still on Mongoose (lines) | Notes |
| --- | --- | --- |
| **5** reviews, marketplace, coupons, purchases | `reviewController.js` (236), `marketplaceController.js` (208), `couponController.js` (216), `purchaseController.js` (391), `instructorController.js` (386), `services/invoiceService.js` (145), `config/stripe.js` | The Stripe webhook must be idempotent through `classly.stripe_events`. Invoice numbers come from `classly.next_invoice_number()`. Invoices are public by number in the original: make them private to the buyer, the instructor and admins. Coupon use must be counted atomically and respect `max_uses`. Ratings and enrolment counts come from the `classly.course_stats` view. Payouts and bank details (account numbers are plain text; encrypt them with a key held outside the database). A purchase enrols the buyer. |
| **6** notifications, broadcasts, admin | `notificationController.js` (187), `broadcastController.js` (228), `adminController.js` (462) | Notification triggers already write to `classly.notifications` through `data/notifications.js`. Admin: user listing, blocking and warnings, role changes, course blocking, and impersonation (security-sensitive; log it and review whether it should exist). The broadcast permission check is in `middleware/ownershipMiddleware.js`. |
| **7** finish | `aiController.js` (180), `studentAiController.js` (318), `services/aiService.js` (276), `utils/encryption.js`, `middleware/ownershipMiddleware.js` (437), `models/` (19 files), `config/db.js`, `index.js` | Replace the AI chat with the local tutor from `ml/` (no hosted LLM calls and no instructor API keys; the schema deliberately has no table for them). `getLectureTelegram` hands the Telegram bot session to anyone who can view a lecture: replace it with a proxy or remove it. Then delete `models/`, `config/db.js`, `ownershipMiddleware.js` and the `mongoose` dependency; rewire `index.js` (pool, `activityLogger`, `trust proxy`, a startup check, routes), update `.env.example` and the README, and run the client against the whole API (it has never been run against the PostgreSQL server). |

## Decided

- There is no data in MongoDB, so the schema starts fresh and there is no import.
- Hosted AI keys are not carried over (the handoff's rule: no hosted LLM calls).
- Counts and ratings are computed, not stored. A review's "helpful" is one vote per person.
- Sessions are bearer tokens in the client's `localStorage`, as before. Moving to httpOnly cookies is a later hardening step that needs client changes.
- The role model is the original's: a global role (student, instructor, admin) plus per-course ownership and co-teacher permissions. Instructors sell courses and run coupons and payouts. Anyone may run a private course.

## Open questions for the owner

- Product name: the code says Skill Path and an upstream branch (`feature/rebrand-classlyai`) renames it. Decide before UI work.
- When to drop the earlier experiment's tables and demo accounts from the Neon database.
- Real email (confirmation, password reset) needs a mail provider; there is none in this codebase yet.
- The 23 unmerged upstream feature branches (`git branch -r`): review them after step 7 and decide which to bring in.

## Rules that carry over

- Runpod budget: about $0.31 of a $1 cumulative cap remains. Check the balance before renting anything (see `ml/TRAINING-LOG.md`). Use low or medium reasoning effort for delegated agents.
- All labels behind the models are synthetic. Marks are advisory until instructors review real answers.
- Secrets stay in ignored environment files.
