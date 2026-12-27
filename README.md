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
- `src/model/tasks.ts`: what a task is, how it's named, when it's due. `chores.ts`: chore gaps and steps.
- `src/model/forecast.ts`: when each goal lands, and the warnings.
- `src/model/needs.ts`: what a day needs, ranked. `layout.ts`: placing it on the clock.
- `src/model/learn.ts`: what's learned from real runs (durations, usual busy time, best times of day).
- `src/model/store.ts`: state on this device, and every change the app can make.
- `src/model/merge.ts`, `src/model/sync.ts`: record-level merge (with trimming of old days) and GitHub sync. `inbox.ts`: PDF text to the private repo.
- `src/model/vm.ts`: the day's timeline. `src/ui/App.tsx`: the pages. `Panel.tsx`: an opened item (`Task.tsx`, `Meal.tsx`: its buttons). `Settings.tsx`.
- `tests/fixture.ts`: made-up sample data. `tests/real.test.ts`: checks against the private data, only when `LB_DATA` is set.
