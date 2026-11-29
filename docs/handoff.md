# Session handoff

Use this file as the current checkpoint.

## Status

| Item | State |
| --- | --- |
| Product | The original Classly (Skill Path): React client, Express API, currently on MongoDB. |
| Direction | Improve the original and move it to PostgreSQL on Neon; see [roadmap.md](roadmap.md). |
| Phase | Phase 1 (untangle) finished. Phase 2 (PostgreSQL) not started. |
| Models | `ml/` holds the fine-tuned grader and reranker. `npm run check --prefix ml` reproduces the recorded blind-set result (35 of 40 exact scores, 2 false full-credit cases). |
| Database | A Neon database exists and its URLs are in the ignored `server/.env`. It still contains the earlier experiment's `classlyai` schema, demo accounts and demo courses. They are unused and should be dropped once the new schema is in place, on the owner's say-so. |
| Git | Remote `classlyai` (`main` tracks `classlyai/main`). Tag `classlyai-snapshot` marks the full earlier ClasslyAI application. The user runs the commit and push commands. |

## What the repository was, and what changed

The tree held two applications side by side. The earlier experiment, ClasslyAI (PostgreSQL, accounts, announcements, tutor, assignments, the Aurora UI), was removed from the main tree by the owner's decision. It is complete at `git checkout classlyai-snapshot`. Its useful ideas are in the roadmap (Phase 3) and its trained models are in `ml/`.

`server/db/postgres.js` (connection pool) and `server/db/migrate.js` (migration runner) were kept. The runner still names its tracking table `public.classlyai_schema_migrations`; adapt it in Phase 2. `server/db/migrations/` is empty.

## Next action

1. Check the first environment problem before anything else: the original server has not been started since the untangling, and it needs a MongoDB connection (`MONGO_URI`) that may no longer exist. Phase 2 removes that dependency, so a running MongoDB is only needed if the original must be seen working before the move.
2. Start Phase 2: read the 19 models in `server/models/` and the controllers that use them, and write the PostgreSQL schema as the first numbered migration.

## Open questions for the owner

- Is there real data in MongoDB that must survive? If not, the schema starts fresh and the import step is skipped.
- Product name: the code and README say Skill Path; an upstream branch (`feature/rebrand-classlyai`) renames it. Pick one before UI work.
- When to drop the earlier experiment's tables and demo accounts from the Neon database.

## Rules that carry over

- Runpod budget: about $0.31 of a $1 cumulative cap remains. Check the balance before renting anything (see `ml/TRAINING-LOG.md`).
- All labels behind the models are synthetic. Marks are advisory until instructors review real answers.
- Secrets stay in ignored environment files.
