# Limit Break (app repo)

This repo is **public**. It holds only the app code.

## Before any work

Read `CONTEXT.md` in the private data repo (the one the app syncs to) at the start of every session. Ask the owner for that repo's name if it isn't attached. It holds the product decisions, the reasoning behind them, and open work.

## Privacy rule

- Never commit anything personal here: no health, body, schedule, faith, school, money, names, places or goals. Not in code, comments, tests, commit messages, README or this file.
- Personal goals, missions, events, labels and achievements live in the private data repo and load through Sync.
- Tests use made-up data only (`tests/fixture.ts`).
- Before every commit, read the diff for personal details, and open any binary file: a diff doesn't show what's in a picture.
- Never save screenshots inside this repo. Put them in a scratch folder, and stage files by name (no `git add -A`).
- `scripts/privacy-check.mjs` runs before every push (the hook is set by `npm install`). Never bypass it (`--no-verify`); if it stops a harmless word, add that word to `allow` in the private repo's `privacy.json`.
- Commits carry a noreply address only.

## Working on the code

- `npm test`, `npx tsc`, `npm run build` must all pass before pushing to `main`; pushing deploys to GitHub Pages.
- Before pushing, also run the real-data check: `LB_DATA=<private repo>/state.json npx vitest run tests/real.test.ts`. It must pass, or the owner must have been told what fails.
- Keep it $0: no paid APIs.
- Sync merges record by record; any new data collection must be added to `COLS` in `src/model/merge.ts` and defaulted in `withDefaults` in `src/model/seed.ts`, and code must tolerate data written by older app versions.
- Ask the owner before changing any wording in the app.
