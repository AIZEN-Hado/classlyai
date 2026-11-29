# Deploying ClasslyAI

Nothing is deployed yet. This page records what the app needs, measured on the development machine, and the realistic ways to host it. Prices and free-tier limits change; the figures from outside this repository were checked in November 2026 and are marked with their source.

## Roles and accounts

There are no global roles. Anyone can sign up, join a course with its code (a student there) and create a course (its owner and instructor). A course owner can make a member a co-teacher. `CLASSLYAI_COURSE_CREATORS` is optional: leave it unset and anyone may teach; set it to a comma-separated list to limit course creation to those addresses.

Email confirmation and password reset apply only where email can be sent: with a mail provider configured, or outside production. A production server with no provider hides "Forgot your password?" and the confirmation banner, asks nobody to confirm an address, and answers 503 to reset and resend requests. `GET /api/config` tells the sign-in page which case it is in.

The demo accounts and demo courses come from `npm run db:seed`, which exists for development and for the evaluation fixtures. The public copy started by `scripts/public.sh` uses the same database as development (`server/.env`, or `CLASSLYAI_ENV_FILE`), so those accounts and the two demo courses are in it; the demo courses cannot be deleted from the app. Their passwords are the ones in your environment, so keep them long and unique. A separate empty database is cleaner if you want a public app with only real users; this repository's guidance is to keep the seeded demo apart from a production database, and using one database is a choice to revisit before real users depend on it.

## What the app needs

| Part | Detail |
| --- | --- |
| Processes | The API (`npm run classlyai:start --prefix server`) and an indexing worker (`npm run classlyai:worker --prefix server`). Set `CLASSLYAI_RUN_WORKER=1` and the API starts and supervises the worker itself, for hosts that run one process per service. |
| Database | PostgreSQL on Neon, as now. Run `npm run db:migrate --prefix server` once per release. Do not run `db:seed` on a public host unless you want the demo accounts; it creates three accounts whose passwords come from the environment. |
| Client | `npm run build --prefix client` writes `client/dist`; the API serves it when it exists. |
| HTTPS | Required in production: the app refuses to start without an `https://` `CLASSLYAI_ORIGIN`, and the session cookie is `__Host-` prefixed and `Secure`. The origin must equal the public URL exactly, because every write checks the `Origin` header. |
| Memory, measured | The API with the tutor's reranker and the grader loaded: about 215 MB resident for the models, plus Express and the database client. With the local drafting model loaded: about **4.8 GB**. |
| Disk | The repository's model artifacts are 46 MB. The drafting model is not in the repository: Qwen2.5-1.5B (q4) downloads from Hugging Face on first use into `server/.cache/models` (about 1.5 GB for the model; 2.5 GB in the development cache), so the host needs outbound internet and disk. |
| What needs the drafting model | Quiz drafting, notes drafting, and the assignment checker (it judges rubric points). The tutor, practice quizzes, the short-answer grader, progress, announcements and accounts do not. |
| Speed | On CPU, a quiz draft took about 75 to 115 seconds and an assignment mark about 30 seconds on the development machine (12 cores). A slower host is slower. |

## Settings for a public host

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` (binds `0.0.0.0`, enforces the HTTPS origin) |
| `CLASSLYAI_ORIGIN` | the exact public URL, for example `https://classly.example.com` |
| `PORT` or `CLASSLYAI_PORT` | the port the host gives you |
| `CLASSLYAI_HOST` | `127.0.0.1` when a tunnel or proxy on the same machine is the only way in; the production default is `0.0.0.0` |
| `DATABASE_URL`, `DATABASE_URL_DIRECT` | the Neon connection strings, from the host's secret store |
| `CLASSLYAI_TRUST_PROXY` | the number of reverse proxies in front of the app (1 for Caddy, nginx or a platform router). With 0 behind a proxy, every visitor shares one address and the rate limits become one limit for everyone. |
| `CLASSLYAI_RUN_WORKER` | `1` unless the worker runs as its own service |
| `CLASSLYAI_DRAFTING` | `off` on any host with less than about 6 GB of memory. Drafting, notes and the assignment checker then answer 503 with a plain message instead of loading a 5 GB model into a small machine. |
| `CLASSLYAI_COURSE_CREATORS` | optional: limit course creation to these addresses; unset means anyone may create a course |
| `CLASSLYAI_MAIL_*` | leave unset until a sender is verified (see Email) |

## Options

**1. Your own machine, published through a tunnel (best for showing it now).** Full features, because your machine has the memory, and no domain or hosting bill. It is only reachable while your machine and the tunnel are running.

- *Tailscale Funnel* gives a stable public `https://<machine>.<tailnet>.ts.net` address, so no domain. It listens on 443, 8443 or 10000, needs MagicDNS, HTTPS and a funnel setting in your tailnet policy, and has bandwidth limits Tailscale does not publish. The Personal plan is described as free for non-commercial use; confirm the current terms. Set `CLASSLYAI_ORIGIN` to that address. ([Tailscale Funnel docs](https://tailscale.com/docs/features/tailscale-funnel))

  `scripts/public.sh` does the setup on a Linux machine without root. `migrate` applies the schema to the database it uses; `login` starts tailscaled in userspace mode and prints a sign-in link; `start` turns Funnel on, builds the client and starts the API in production mode bound to `127.0.0.1` with the worker inside it and drafting off (set `CLASSLYAI_DRAFTING=on` to allow it, at about 5 GB of memory); `stop` takes the address down; `status` shows both. If tailscale is not on `PATH`, set `TAILSCALE_BIN_DIR`. The address and the app stop when the machine does, and `start` brings them back with the same address.
- *Cloudflare quick tunnel* needs no account or domain, but the `trycloudflare.com` address is random and changes every time the tunnel starts, so `CLASSLYAI_ORIGIN` and every shared link change with it. Cloudflare recommends it for demos only; a stable address needs a domain on Cloudflare. ([Cloudflare quick tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/))

**2. A free platform such as Render (always-on link, reduced features).** You get an `onrender.com` HTTPS address with no domain. A free web service has 512 MB of memory and 0.1 CPU, sleeps after 15 minutes without traffic (about a minute to wake), and its filesystem is ephemeral. That fits the tutor, practice quizzes, the grader, progress, announcements and accounts, with `CLASSLYAI_DRAFTING=off`; it cannot run the drafting model, so quiz and notes drafting and assignments are unavailable. The first request after a sleep is slow, and the 512 MB limit leaves little room for the 215 MB of models plus the server; it has not been tried here. ([Render free tier](https://render.com/docs/free))

**3. A virtual server with at least 8 GB of memory (full features, always on).** Run the API under systemd, put Caddy in front for automatic HTTPS, set `CLASSLYAI_TRUST_PROXY=1`. A shared-CPU server with 4 vCPU and 8 GB such as Hetzner's CX33 was listed at roughly 6.5 to 9 euros a month before VAT in 2026 sources that disagree, with reports of limited availability, so check the price and stock directly. The server needs a hostname: either your own domain, or a free wildcard-DNS name derived from its IP address (sslip.io style), which Caddy can obtain a certificate for. ([Hetzner CX plans](https://www.hetzner.com/pressroom/new-cx-plans), [2026 price report](https://northflank.com/blog/hetzner-cloud-server-price-increases))

**4. A small virtual server (1 to 2 GB) with drafting off.** The same setup as option 3 at a lower price, with the same feature limits as option 2 but always on and without cold starts.

Not suitable as they stand: serverless functions (the models take seconds to load and a draft runs longer than most function limits).

## Recommendation

Use option 1 now to show the app: Tailscale Funnel if you want one address that stays the same, otherwise a quick tunnel. For real use by a class, option 3 with a domain: it is the only route with every feature always on, and a domain also unlocks real email. A domain costs a few dollars a year.

## Email

Until a sender is verified there is no real email: confirmation and reset links are printed to the server log, so only the operator sees them. Students can join courses without confirming an address; confirming matters only for creating courses and being made a co-teacher. For an account that cannot confirm, `npm run user:reset-password --prefix server -- <email>` sets a password and marks the address confirmed. With a domain, Resend works (`CLASSLYAI_MAIL_PROVIDER=resend`); without one, a provider that verifies a single sender address, such as SendGrid, can send to anyone from that address, with weaker deliverability.

## Before opening it to other people

- Registration is open: anyone who finds the URL can create an account and join a course with a code. Only listed, confirmed addresses can create courses.
- The seeded demo accounts have the passwords you set in the environment; use long, unique ones on a public host or do not seed it.
- Marks from the grader and the checker are advisory and rest on synthetic labels until instructors review real answers.
- Registration still answers 409 for a taken address, which reveals which addresses have accounts.
- Run `npm run test:classlyai --prefix server` and, with `CLASSLYAI_TEST_DATABASE_URL` set to a server where the role can create databases, the integration suite.

## Examples (a virtual server with Caddy)

```
# /etc/caddy/Caddyfile
classly.example.com {
    reverse_proxy 127.0.0.1:5001
}
```

```
# /etc/systemd/system/classlyai.service
[Unit]
Description=ClasslyAI
After=network-online.target

[Service]
User=classlyai
WorkingDirectory=/opt/classlyai/server
EnvironmentFile=/opt/classlyai/server/.env
Environment=NODE_ENV=production CLASSLYAI_ORIGIN=https://classly.example.com CLASSLYAI_TRUST_PROXY=1 CLASSLYAI_RUN_WORKER=1
ExecStart=/usr/bin/node classlyai/index.js
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Keep port 5001 closed to the internet so that only Caddy can reach it. These two files were written from the app's own requirements and have not been run on a real server.
