# Session handoff

Read [AGENTS.md](../AGENTS.md) for workspace rules and [README.md](../README.md) for PostgreSQL setup.

| Item | State |
| --- | --- |
| Product | Classly, the React and Express learning platform. |
| Phase | PostgreSQL migration steps 1–7 are implemented and live on Render. Both services are on release `fb63f9f`. |
| Database | Migrations 007–009 were applied to the confirmed Classly database in Neon. The earlier `classlyai` schema and demo accounts were outside the migration. |
| Client | The production build passed. The browser rehearsal exercised registration, free checkout, the private invoice, and a cited tutor answer from the bundled reranker. |
| Verification | The consolidated suite passed 68 of 70 tests on its first run. Both failing cases passed after correcting the announcement read marker and the review fixture, with no second full run. Local reranker inference also passed. |
| Git | The user runs all Git commands. Remote `classlyai`, branch `main`. |

## PostgreSQL application

- Steps 1–4 cover users, revocable sessions, courses, curriculum, enrollments, co-teachers, progress, analytics, resources, activity and quizzes. Migration 007 saves quiz-attempt question sets and deadlines. The prior full suite passed 59 tests.
- Step 5 moves reviews, marketplace, coupons, checkout, invoices, instructor profiles, bank details and earnings to PostgreSQL. Public listings require publication and exclude blocked courses. Reviews count one helpful vote per account. Checkout reserves limited coupon uses, verifies signed payment events, and commits the order, invoice and enrollment together. Bank details use encryption with `BANK_DETAILS_KEY`. Payout records represent transfers made outside Classly.
- Step 6 moves notifications, announcements and administration. Course permissions govern sending and posting, recipients are restricted to enrollments, and warnings and blocks revoke existing sessions. Migration 008 deduplicates due reminders and keeps long invoice counters unique. Account impersonation is retired.
- Step 7 removes the MongoDB models, hosted AI configuration and browser-side Telegram credentials. `server/index.js` mounts the full PostgreSQL API and checks the schema on startup. The local tutor uses published course text, exact quotes, citations saved by migration 009, and private conversations. Telegram videos open through Telegram under the learner’s access.

## Deployment and next work

- The owner confirmed Yash’s workspace is on Render Hobby with no payment method. The new [Classly static site](https://classly-yash.onrender.com) and [Free API](https://classly-yash-api.onrender.com/api/health) use GitHub `main` and the existing Neon database. The old workspace still hosts the older release at its existing URLs. The [README](../README.md#deploy-to-existing-render-services) records the API and static-site settings.
- The pooled Neon URL is configured in the API’s Render environment. The direct Neon URL stays in the migration environment. Live checks passed for API health, CORS, marketplace data, the SPA rewrite, and the frontend’s configured API URL. The deployed tutor answered a question from an unlisted test course, returned an exact lesson citation, and saved it in Neon. The temporary records were removed.
- Classly uses its own email-and-password authentication and server-side sessions. Google sign-in and paid Stripe configuration are deferred until the owner supplies provider credentials. The frontend shows the Google option when `VITE_GOOGLE_CLIENT_ID` is configured. Verify the deployed bank-details encryption key before collecting payment details.
- Both Render services deployed the branding update. The live browser title and sign-in page show Classly. API health, CORS, marketplace data, and the SPA rewrite also passed after the rollout.
- The local tutor covers text questions about published lecture descriptions. Hosted quiz and notes generation, image/PDF chat attachments, instructor access to chat history, and account impersonation were retired. The roadmap tracks future improvements such as versioned lesson content and local quiz drafting.
- **Attendance (server done, not yet deployed).** Migration 010 adds guardian email and phone to enrolments, class sessions and per-student marks. A course is the batch. Teachers with the manage-students permission mark present, absent or late through `/api/attendance`. Marking absent schedules an email one hour later; correcting the mark first cancels it. `server/index.js` runs the alert pass every minute, claims rows so nothing is sent twice, retries after 10 minutes and gives up after 3 attempts. SMTP comes from `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM`; without them alerts stay pending. Tests: `server/test/attendance.test.js` (7) passed, with the schema, courses and full-app suites. **Next:** run `npm run db:migrate --prefix server` before deploying (startup checks the new schema), set the SMTP variables on Render, then build the client pages (class sessions, marking register, student attendance, guardian fields on enrol) and the Excel import. SMS is not built: it needs DLT registration. Alerts go to the guardian email, or the student's account email when none was given.
- The trained artifacts and their verification instructions remain in `ml/`. The older ClasslyAI experiment is available at tag `classlyai-snapshot`.
- The earlier experiment’s tables and demo accounts remain an owner decision. Real email delivery and review of the unmerged upstream feature branches are follow-up work.
- The recorded Runpod balance under the cumulative $1 training cap was about $0.31. See `ml/TRAINING-LOG.md` before any future training. Existing labels are synthetic, and instructors should review marks on real answers.
