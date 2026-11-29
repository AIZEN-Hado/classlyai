# Classly

Classly is a React and Express learning platform with private courses, a course marketplace, lecture progress, quizzes, resources, reviews, announcements, and a local course tutor. The API stores its data in PostgreSQL on Neon.

## Run locally

Use Node.js 24. Install each workspace from the repository root.

```bash
npm ci --prefix server
npm ci --prefix client
npm ci --prefix ml
```

Configure `server/.env` using [server/.env.example](server/.env.example). Use connection strings for the same PostgreSQL database. `DATABASE_URL` is the application connection and `DATABASE_URL_DIRECT` is the direct endpoint for migrations and scratch database tests. The server checks for the required tables and columns at startup.

```bash
npm run db:migrate --prefix server
npm start --prefix server
```

In another terminal, run the client.

```bash
npm run dev --prefix client
```

The development defaults are port 5000 for the API and port 5173 for Vite. Set `VITE_API_URL` in `client/.env` if the API is hosted elsewhere. Set `CLIENT_URL` to the frontend origin and `TRUST_PROXY_HOPS` to the number of trusted reverse proxies in production.

## Accounts and services

- Sign-up creates a student. Users can choose to become instructors. Promote the first administrator with `npm run user:make-admin --prefix server -- admin@example.com`.
- Google sign-in uses the OAuth client configured in `server/.env` and the matching client ID in `client/.env`.
- Paid checkout requires `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. Configure Stripe to deliver Checkout completion, asynchronous payment success and failure, and expiration events to `/api/purchase/webhook`. Free orders can complete without Stripe. Invoice JSON and PDFs are available to the buyer, seller, and administrators. [Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment)
- Set `BANK_DETAILS_KEY` to a base64-encoded 32-byte key in the deployment secret store. Classly encrypts bank details before writing them to PostgreSQL. Keep the key available for backups and deployment. An older unencrypted bank record must be entered again. Payout entries record transfers already made outside Classly.
- Enable the local tutor from course management. It uses the published lecture descriptions for that course and the bundled model in `ml/` to select source quotes. It abstains when evidence is weak. Chat history belongs to the learner. Private Telegram links open in Telegram with the learner’s own access.

## Verify

```bash
npm run test:db --prefix server
npm run build --prefix client
```

Database tests create and drop separate `classly_test_…` databases under `TEST_DATABASE_URL` or `DATABASE_URL_DIRECT`. The supplied role needs permission to create scratch databases. The full app integration suite uses simulated Stripe Checkout and signed webhook fixtures.

## Repository layout

- `client/` holds the React app.
- `server/` holds the Express API, PostgreSQL data modules, migrations, and tests.
- `ml/` holds the local reranker and short-answer grader. See [ml/README.md](ml/README.md) for the model details.
- [docs/handoff.md](docs/handoff.md) records the current checkpoint and [docs/roadmap.md](docs/roadmap.md) outlines future learning improvements.
