import type { State, Mission } from './types';
import { addDays, dateOf, minsOf, weekStart, weekday } from './time';
import { clamp, logMin } from './tasks';
import { eventsOn, holidayName } from './schedule';


/** The timer that's going: started today, or before midnight and still going (after 4 hours: forgotten). */
export const liveRun = (s: State, now: number) => (s.running && (dateOf(s.running.startedAt) === dateOf(now) || now - s.running.startedAt < 4 * 3600000) ? s.running : undefined);

/** A record long enough to learn from (Start and Done tapped back to back teaches nothing). */
export const real = (l: { start: number; end: number }) => l.end > 0 && l.end - l.start >= 60000;

/**
 * Real duration vs. estimate for a mission, once there are 3 runs to learn from. A run counts when it was finished
 * with Done, or stopped partway with some of it credited (then it's judged by what got done: minutes per unit).
 * Newer runs count more (each older one about 20% less), so getting faster or slower shows up within a few runs.
 */
export function factor(s: State, missionId: string): number {
  const m = s.missions.find((x) => x.id === missionId);
  if (m?.timeBox) return 1; // the time is the goal itself: never scaled
  const runs: [number, number][] = []; // [minutes spent, minutes the estimate gave for what got done]
  for (const l of s.logs) {
    if (l.missionId !== missionId || !real(l)) continue;
    if (m?.kind === 'work' && m.minutes > 0) { if (l.units > 0) runs.push([logMin(l), l.units * m.minutes]); }
    else if (l.done && l.plannedMin > 0) runs.push([logMin(l), l.plannedMin]);
  }
  if (runs.length < 3) return 1;
  const recent = runs.slice(-10).reverse();
  let spent = 0, est = 0;
  recent.forEach(([a, b], i) => { const w = Math.pow(0.8, i); spent += w * a; est += w * b; });
  return clamp(spent / est, 0.5, 2.5);
}

/** Minutes it really takes to cook, for himself or for the family: his set number until 2 timed runs
 *  (from `cookSince` on, when set), then the recent average. */
export function cookMinutes(s: State, family = false): number {
  const runs = Object.entries(s.days).filter(([d, r]) => (!s.settings.cookSince || d >= s.settings.cookSince) && !!r.cook && (r.cook === 'family') === family && r.cookStart && r.cookEnd && r.cookEnd > r.cookStart)
    .sort(([a], [b]) => a.localeCompare(b)).map(([, r]) => (r.cookEnd! - r.cookStart!) / 60000).filter((m) => m >= 5 && m <= 240);
  if (runs.length < 2) return family ? s.settings.cookFamilyMin : s.settings.cookMin;
  const recent = runs.slice(-6);
  return Math.round(recent.reduce((a, b) => a + b, 0) / recent.length / 5) * 5;
}

/** Missions that count toward weekly exercise. Daily base routines (habits) never do. */
export const isExercise = (m?: Mission) => !!m && m.kind !== 'habit' && m.kind !== 'chore' && (!!m.workout || m.energy === 'physical');

export function exerciseMinWeek(s: State, weekStartDate: string): number {
  const ph = new Map<string, Mission>(s.missions.map((m) => [m.id, m]));
  const end = addDays(weekStartDate, 7);
  let t = s.logs.filter((l) => l.date >= weekStartDate && l.date < end && isExercise(ph.get(l.missionId))).reduce((a, l) => a + logMin(l), 0);
  for (const e of s.events) if (e.date && e.date >= weekStartDate && e.date < end && e.kind === 'workout') t += e.exerciseMin ?? e.end - e.start;
  // biking there and back counts: commitments (dated or weekly) and errands done by bike
  for (let i = 0; i < 7; i++) for (const e of eventsOn(s, addDays(weekStartDate, i))) if (e.bike || (e.kind === 'shift' && s.settings.shift.bike)) t += e.travel + (e.travelBack ?? e.travel);
  for (const l of s.logs) { const m = ph.get(l.missionId); if (m?.bike && m.travel && l.done && l.date >= weekStartDate && l.date < end) t += 2 * m.travel; }
  return t;
}

/**
 * Weekly exercise ceiling. Starts at the low end of the guideline and grows about 10% a week,
 * but only after a week where most of it was actually done. Never above the top.
 */
export function exerciseCeiling(s: State, today: string): number {
  const { exStart, exTop, exGrowth } = s.settings;
  const first = Object.keys(s.days).sort()[0] || today;
  let wk = weekStart(first <= today ? first : today), cap = exStart;
  const cur = weekStart(today);
  for (; wk < cur; wk = addDays(wk, 7)) if (exerciseMinWeek(s, wk) >= cap * 0.6) cap = Math.min(exTop, cap * (1 + exGrowth));
  return Math.round(cap / 5) * 5;
}

export function bodyFat(neck: number, navel: number, height: number) {
  return 86.01 * Math.log10(navel - neck) - 70.041 * Math.log10(height) + 36.76;
}

/**
 * Plans that come up during the week: on average, how many minutes of one-off events (not weekly ones,
 * travel included) each weekday has had, from the past 8 weeks. Needs 2 of that weekday to count.
 */
export function expectedBusy(s: State, today: string, wd: number): number {
  const xs: number[] = [];
  for (let i = 1; i <= 56; i++) {
    const d = addDays(today, -i);
    if (weekday(d) !== wd || !(s.days[d]?.level || s.logs.some((l) => l.date === d))) continue; // only days he actually used the app
    if (holidayName(d) || holidayName(addDays(d, 1))) continue; // a holiday (or its eve) says nothing about a normal week
    xs.push(s.events.filter((e) => e.date === d && e.kind !== 'exam').reduce((a, e) => a + (e.end - e.start) + e.travel + (e.travelBack ?? e.travel), 0));
  }
  return xs.length >= 2 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

/** Today's misses that really were misses (not ones where he was in fact doing that task then). Skips count too. */
export function realMisses(s: State, date: string): { m: string; at: number; skip?: boolean }[] {
  const logs = s.logs.filter((l) => l.date === date);
  return (s.days[date]?.misses || []).filter((x) => !logs.some((l) => l.missionId === x.m && minsOf(l.start) <= x.at + 5 && (l.end <= 0 || minsOf(l.end) >= x.at + (l.done ? 0 : 5))));
  // (what's left after a pause is planned from the pause, rounded down: the session that just ended doesn't cover it)
}

// ---- When things get done: success by time of day x energy type, learned from what he marks.
const BUCKETS = [720, 1020, 1260, 1e9]; // morning, afternoon, evening, night
export const bucketOf = (min: number) => BUCKETS.findIndex((b) => min < b);
export interface Odds {
  rate: (type: string, b: number) => number; n: (type: string, b: number) => number;
  /** how follow-through changes with minutes already done that day (1 = no change) */
  load: (doneMin: number) => number;
}
/** Minutes already done that day count in bands: fresh, warmed up, a lot done, a heavy day. */
const LOAD_BANDS = [60, 150, 270, 1e9];
const loadBand = (min: number) => LOAD_BANDS.findIndex((b) => min < b);
/** How much less likely something is to happen for each hour it's put off (until his own data says otherwise). */
export const DELAY_KEEP = 0.97;

export function successOdds(s: State, today: string): Odds {
  const en = new Map(s.missions.map((m) => [m.id, m.energy]));
  const c = new Map<string, { n: number; ok: number }>();
  const add = (k: string, ok: number) => { const x = c.get(k) || { n: 0, ok: 0 }; x.n++; x.ok += ok; c.set(k, x); };
  const from = addDays(today, -90);
  // minutes he had already logged that day before a given time
  const doneBefore = (d: string, at: number) => s.logs.filter((l) => l.date === d && l.end > 0 && minsOf(l.end) <= at).reduce((x, l) => x + logMin(l), 0);
  for (const l of s.logs) if (l.date >= from && l.date < today && l.end > 0) {
    const ok = l.done ? 1 : 0.5, at = minsOf(l.start);
    add(`${en.get(l.missionId) || 'none'}|${bucketOf(at)}`, ok); add(`load|${loadBand(doneBefore(l.date, at))}`, ok); add('load|all', ok);
  }
  for (const [d] of Object.entries(s.days)) if (d >= from && d < today) for (const x of realMisses(s, d)) {
    add(`${en.get(x.m) || 'none'}|${bucketOf(x.at)}`, 0); add(`load|${loadBand(doneBefore(d, x.at))}`, 0); add('load|all', 0);
  }
  const r = (k: string) => { const x = c.get(k); return ((x?.ok || 0) + 1.2) / ((x?.n || 0) + 2); };
  return {
    rate: (type, b) => r(`${type}|${b}`),
    n: (type, b) => c.get(`${type}|${b}`)?.n || 0,
    // a band with little data stays close to no change
    load: (min) => { const k = `load|${loadBand(min)}`, n = c.get(k)?.n || 0; return 1 + (r(k) / r('load|all') - 1) * (n / (n + 5)); },
  };
}
