# Roadmap: improving the original Classly

The goal is to improve and extend the original Classly (the Skill Path codebase), not to rebuild it. These are the improvements the earlier handoff and delivery plan asked for, applied to the original, in order. Each step is small, verified on its own, and ends with commit commands for the user.

## Phase 1 · Untangle the repository (done)

Original app restored to the root, the trained models moved to `ml/`, the separate ClasslyAI application and its Aurora UI removed (kept at git tag `classlyai-snapshot`), docs and `AGENTS.md` rewritten.

## Phase 2 · Move to PostgreSQL on Neon

- Design the schema from the original's 19 Mongoose models (users, courses and sections, lectures, progress, quizzes and attempts, resources, reviews, purchases, coupons, payouts, notifications, broadcasts, activity, AI configuration, co-teachers). Use constraints, foreign keys and numbered SQL migrations.
- Put data access behind small modules so controllers stop depending on Mongoose. Keep the REST routes and response shapes stable so the React client keeps working.
- Replace the JWT with revocable server-side sessions and one reusable authorization policy for roles and per-course permissions.
- Adapt the migration runner (it still uses the earlier app's tracking-table name), then migrate each model with tests.
- **Exit check.** A fresh database migrates; the same user flows work against PostgreSQL; two users with different memberships see different data; denied calls stay denied at the backend.

## Phase 3 · Learning improvements from the handoff

- Versioned lessons: drafts and published revisions, durable indexing jobs, deterministic splitting into passages with stable offsets.
- An evidence-backed tutor with no hosted LLM: course-scoped hybrid retrieval, the trained reranker from `ml/`, exact-quote citations, and abstention when the evidence is weak. This replaces the original's AI controllers that call hosted models with instructor keys.
- Resumable lesson progress, revision-specific quizzes with downloadable score PDFs, the trained short-answer grader.
- Instructor quiz builder, quiz and notes drafting, saved tutor chats, assignments with an auto-checker. Instructor edits and overrides are saved as labelled data for a gated, manual retrain (never a live self-modifying model).
- A labelled corpus and one command that compares retrieval methods, plus tests and CI.

## Phase 4 · Original features and hardening

- Course analytics, student analytics and the activity log, and the features on the 23 unmerged upstream branches (notifications, Google login, revision section, telegram stream and others), reviewed one at a time.
- Fix the original's Telegram session exposure and its public invoice access.
- Idempotent Stripe fulfilment with private invoices; rate limits, least-privilege access and request logging.
- If real MongoDB data must survive: map IDs, memberships, lessons, progress, quiz attempts and purchases, rehearse the import on a separate database and reconcile counts.

## Commit workflow

After each completed step the assistant reports the checks and gives ready-to-run `git add` (explicit paths), `git commit` and `git push classlyai main` commands. The user runs them.
