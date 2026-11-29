# Working on Classly

- Start at [the session handoff](docs/handoff.md). Use [the roadmap](docs/roadmap.md) for scope and order of work.
- Check the current branch, working tree, and recent commits. Preserve any work already in progress and continue from the first unfinished step.
- Use the `classlyai` remote for push commands.
- The trained models live in `ml/`. Do not delete or retrain them without checking the Runpod balance first; the budget record is in `ml/TRAINING-LOG.md`.
- Store real secrets in ignored environment files or the deployment secret store, never in the repository.
- Work in small, self-contained steps. After each completed step, report the checks and give the user exact `git add`, `git commit`, and `git push` commands. The user runs those commands. Keep the handoff current when the next action, environment setup, or verification status changes.
