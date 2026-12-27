# Limit Break

A planner that fills each day's free time with what matters most, and learns your real pace. Installable web app (PWA) with a comic-book design.

This repo holds only the app. It has no personal goals or schedule: those live in a private data repo and load once Sync is connected in Settings.

## Run it

```bash
npm install
npm run dev      # local development
npm test         # planner, schedule and sync tests
npm run build    # production build in dist/
```

Append `?now=2026-11-17T09:00` to the URL to pretend it is another time.

## Hosting

Pushing to `main` runs `.github/workflows/deploy.yml`, which tests, builds and publishes to GitHub Pages (Settings > Pages > Source: GitHub Actions).

## Sync

Data is stored on each device and merged record by record into `state.json` in a private repo, through a fine-grained token limited to that repo (Contents: read and write). The token stays on the device and is only sent to api.github.com.

## Privacy check

`npm install` turns on a pre-push hook (`scripts/privacy-check.mjs`) that stops a push containing images other than the app icons, email addresses, or any phrase from the private data. `npm run privacy` runs it by hand.

## Where things live

- `src/model/types.ts`: the shape of the data. `seed.ts`: empty starting state and default settings.
- `src/model/schedule.ts`: the fixed day (wake, meals, commitments with travel, Off Duty, sleep).
- `src/model/planner.ts`: the deadline forecast and each day's layout.
- `src/model/learn.ts`: what's learned from real runs (durations, chore gaps, usual busy time).
- `src/model/store.ts`: state on this device, and every change the app can make.
- `src/model/merge.ts`, `src/model/sync.ts`: record-level merge and GitHub sync. `inbox.ts`: PDF text to the private repo.
- `src/model/vm.ts`, `src/ui/`: the day's timeline, an item's panel, Settings.
- `tests/fixture.ts`: made-up sample data. `tests/real.test.ts`: checks against the private data, only when `LB_DATA` is set.
