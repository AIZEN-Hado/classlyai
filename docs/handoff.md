# Session handoff

Read [AGENTS.md](../AGENTS.md) for workspace rules and [README.md](../README.md) for PostgreSQL setup.

| Item | State |
| --- | --- |
| Product | Classly, the React and Express learning platform. |
| Phase | PostgreSQL migration steps 1–7 are implemented and verified against scratch Neon databases. Deployment is the next action. |
| Database | The owner's last confirmed Neon schema had migrations 001–006. Migrations 007–009 execute in the scratch suite. The earlier `classlyai` schema and demo accounts have been left alone. |
| Client | The production build passed. The course tutor uses the bundled local reranker. |
| Verification | The consolidated suite passed 68 of 70 tests on its first run. Both failing cases passed after correcting the announcement read marker and the review fixture, with no second full run. Local reranker inference also passed. |
| Git | The user runs all Git commands. Remote `classlyai`, branch `main`. |

## PostgreSQL application

- Steps 1–4 cover users, revocable sessions, courses, curriculum, enrollments, co-teachers, progress, analytics, resources, activity and quizzes. Migration 007 saves quiz-attempt question sets and deadlines. The prior full suite passed 59 tests.
- Step 5 moves reviews, marketplace, coupons, checkout, invoices, instructor profiles, bank details and earnings to PostgreSQL. Public listings require publication and exclude blocked courses. Reviews count one helpful vote per account. Checkout reserves limited coupon uses, verifies signed payment events, and commits the order, invoice and enrollment together. Bank details use encryption with `BANK_DETAILS_KEY`. Payout records represent transfers made outside Classly.
- Step 6 moves notifications, announcements and administration. Course permissions govern sending and posting, recipients are restricted to enrollments, and warnings and blocks revoke existing sessions. Migration 008 deduplicates due reminders and keeps long invoice counters unique. Account impersonation is retired.
- Step 7 removes the MongoDB models, hosted AI configuration and browser-side Telegram credentials. `server/index.js` mounts the full PostgreSQL API and checks the schema on startup. The local tutor uses published course text, exact quotes, citations saved by migration 009, and private conversations. Telegram videos open through Telegram under the learner’s access.

## Deployment and next work

- Apply the pending migrations when preparing the target database for deployment. Configure the pooled connection, direct migration connection, frontend origin, proxy hop count, and optional Google and Stripe settings before starting the app. Set a persistent bank-details encryption key before collecting payment details.
- The local tutor covers text questions about published lecture descriptions. Hosted quiz and notes generation, image/PDF chat attachments, instructor access to chat history, and account impersonation were retired. The roadmap tracks future improvements such as versioned lesson content and local quiz drafting.
- The trained artifacts and their verification instructions remain in `ml/`. The older ClasslyAI experiment is available at tag `classlyai-snapshot`.
- The earlier experiment’s tables and demo accounts remain an owner decision. Real email delivery and review of the unmerged upstream feature branches are follow-up work.
- The recorded Runpod balance under the cumulative $1 training cap was about $0.31. See `ml/TRAINING-LOG.md` before any future training. Existing labels are synthetic, and instructors should review marks on real answers.
