import type { State, Mission, Objective, Evt } from './types';
import { addDays, dateOf, diffDays, minsOf, weekStart, weekday } from './time';
import { eatingNow, eventsOn, fixedBlocks, freeSlots, holidayName, isRestDay, sunTimes, wakeFor, type Block } from './schedule';
import { choreDue, exerciseCeiling, exerciseMinWeek, expectedBusy, factor, isExercise, liveRun, realMisses, choreInterval } from './learn';

/**
 * How a day gets planned. No levels: the whole free day is filled, most important work first.
 *
 * What (the ranking):
 *   see R below: FINAL SHOT, due today, fitness, core floor, DANGER ZONE, deadline work, the rest of the floor,
 *   big goals up to their weekly targets, leisure, getting ahead, smaller goals, anything beyond targets.
 * How much he really gets done (learned from what he marks) paces the deadlines and drives the warnings.
 * When: each task goes where tasks like it most often get done (time of day x energy type), the most important first.
 */
export interface PlanItem {
  key: string; start: number; end: number; title: string; sub?: string; detail?: string;
  kind: 'mission' | 'fixed';
  missionId?: string; units?: number; baseMin?: number; min?: number; step?: number;
  done?: boolean; running?: boolean; now?: boolean; past?: boolean; logId?: string;
  /** FINAL SHOT: skipping it today loses a deadline even giving everything (Off Duty included);
   *  DANGER ZONE: its deadline is missed even at his best pace; CAUTION: missed at his usual pace. */
  must?: 'final' | 'danger' | 'caution';
  block?: Block;
}
/** One thing a day needs: a mission, how much of it, how important. */
export interface Need { missionId: string; units: number; min: number; baseMin: number; row: number }
export interface Warn { objectiveId: string; title: string; due: string; lands: string | null; kind: 'failure' | 'danger' | 'caution' }
export interface Forecast {
  today: string;
  /** deadline work per day, as the plan lays it out (dates from today) */
  days: { date: string; needs: Need[] }[];
  /** when each deadline lands at his usual pace */
  landing: Record<string, string | null>;
  warns: Warn[];
  /** today's tasks whose skipping costs a deadline: mission -> Objective title */
  must: Record<string, { kind: 'final' | 'danger' | 'caution'; title: string }>;
  /** deadlines that miss at his usual pace: their work on later days carries a warning */
  lateIds: string[];
  /** deadlines that miss even at his best pace: their work on later days shows as DANGER ZONE (the rest of lateIds: CAUTION) */
  dangerIds: string[];
  /** last day the forecast looks at: a deadline that doesn't land by then lands "after" it */
  horizon: string;
}

/** The ranking, most important first. */
const R = { final: 1, due: 2, fit: 3, core: 4, danger: 5, coreLow: 5.5, deadline: 6, floor: 7, big: 8, leisure: 9, ahead: 10, minor: 11, extra: 12 };
const WEIGHT = [0, 100, 95, 92, 90, 80, 60, 50, 30, 20, 15, 8, 2];
const wt = (row: number) => WEIGHT[row] ?? (WEIGHT[Math.floor(row)] + WEIGHT[Math.ceil(row)]) / 2;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round5 = (x: number) => Math.ceil(x / 5) * 5;
export const GRACE = 5;
const BUFFER = 7;
/** How much less a day is counted on for each day it's further off (until his own data says otherwise). */
const DAY_KEEP = 0.97;

export function describeUnits(labels: string[]): string {
  const groups: { g: string; items: string[] }[] = [];
  let prev = '';
  for (const l of labels) {
    if (l === prev) continue;
    prev = l;
    const [g, item = ''] = l.split('|');
    const last = groups[groups.length - 1];
    if (last && last.g === g) last.items.push(item); else groups.push({ g, items: item ? [item] : [] });
  }
  return groups.map(({ g, items }) => {
    const nums = items.map((i) => /^lesson (\d+)$/.exec(i)).filter(Boolean).map((x) => +x![1]);
    const other = items.filter((i) => !/^lesson \d+$/.test(i));
    const parts: string[] = [];
    if (nums.length) parts.push(nums.length === 1 ? `lesson ${nums[0]}` : `lessons ${nums[0]}–${nums[nums.length - 1]}`);
    parts.push(...other);
    return parts.length ? `${g}: ${parts.join(' + ')}` : g;
  }).join(' · ');
}
export function nextLabels(m: Mission, units: number, skip = 0): string[] {
  if (!m.labels?.length) return [];
  const at = m.labels.length - (m.unitsLeft ?? 0) + skip;
  return m.labels.slice(Math.max(0, at), Math.max(0, at) + units);
}
export function rotationAt(s: State, m: Mission, skip = 0) {
  const r = m.rotation!;
  return r[(s.logs.filter((l) => l.missionId === m.id && l.done).length + skip) % r.length];
}
const detailOf = (s: State, m: Mission, skip = 0) => (m.rotation?.length ? [rotationAt(s, m, skip).detail, m.note].filter(Boolean).join('\n\n') : m.note);

export function lastDone(s: State, id: string, before?: string): string | null {
  let d: string | null = null;
  for (const l of s.logs) if (l.missionId === id && l.done && (!before || l.date < before) && (!d || l.date > d)) d = l.date;
  return d;
}
/** The floor: daily routines (not the longer forms), every day. */
const isFloor = (m: Mission) => m.kind === 'habit' && !m.notFloor && m.minLevel <= 4;
/** Habits due on a date (cadence and weekdays), floor or not. */
export function habitsDue(s: State, date: string, last?: Map<string, string | null>, past = false): Mission[] {
  return s.missions.filter((m) => {
    // looking back: something dropped since then still took its time on that day
    if (m.archived && !(past && m.archivedAt && date < m.archivedAt)) return false;
    if (m.kind !== 'habit' || m.inMorning || m.atBedtime) return false;
    if (m.notBefore && date < m.notBefore) return false;
    if (m.untilDone && s.missions.some((x) => x.id === m.untilDone && x.kind === 'work' && (x.unitsLeft ?? 0) <= 0)) return false; // stops once that's done
    if (m.days && !m.days.includes(weekday(date))) return false;
    if (m.everyDays && m.everyDays > 1) { const ld = last ? last.get(m.id) ?? null : lastDone(s, m.id, date); if (ld && diffDays(ld, date) < m.everyDays) return false; }
    return true;
  });
}
const isBig = (m: Mission) => !!(m.guarantee?.length || m.pace || m.exShare);

/** Minutes a week the big goals get (guarantee, total-hours pace, share of the exercise ceiling). */
function weeklyTarget(s: State, m: Mission, date: string, exCap: number): number {
  const g0 = (m.guarantee || []).filter((x) => x.from <= date).sort((a, b) => b.from.localeCompare(a.from))[0];
  let g = g0 ? g0.min : m.pace || m.exShare ? Infinity : 0;
  if (m.pace) {
    const ws = weekStart(date), logged = s.logs.filter((l) => m.pace!.count.includes(l.missionId) && l.date >= m.pace!.since && l.date < ws && l.end > 0).reduce((a, l) => a + (l.end - l.start) / 60000, 0);
    g = Math.min(g, Math.max(0, Math.round((m.pace.totalMin - logged) / Math.max(1, diffDays(ws, m.pace.by) / 7) - (m.pace.routineMin || 0))));
  }
  if (m.exShare) g = Math.min(g, Math.round(exCap * m.exShare));
  return Number.isFinite(g) ? g : 0;
}
const logMin = (l: { start: number; end: number }) => (l.end > 0 ? Math.max(1, (l.end - l.start) / 60000) : 0);

/** What counts as getting work done: not routines, chores or errands. */
const workIds = (s: State) => new Set(s.missions.filter((m) => m.kind !== 'habit' && m.kind !== 'chore' && !m.errand).map((m) => m.id));
/** Usable free minutes in a day (gaps of 15 min or more, with breaks between blocks). */
const freeMinOn = (s: State, date: string, from = 0) => freeSlots(fixedBlocks(s, date), from).reduce((a, [x, y]) => a + (y - x >= 15 ? (y - x) * 60 / (60 + (s.settings.breakMin ?? 10)) : 0), 0);
/** Share of a day's free time used for routines (the floor and what's due). */
const floorMinOn = (s: State, date: string) => habitsDue(s, date, undefined, true).filter((m) => isFloor(m) || m.notFloor).reduce((a, m) => a + m.minutes * factor(s, m.id), 0);
const PRIOR_SHARE = 0.5;

/**
 * How much of his free time he really spends on work: recent days he used this version of the app (days from the
 * old, level-capped app don't count), newest counting most. Starts from a modest guess until there are 5 days.
 */
/** best = his best pace: the average of his three best days in the last four weeks. */
export function usualShare(s: State, today: string, best = false): number {
  const ids = workIds(s), xs: number[] = [];
  for (let i = 1; i <= 28 && xs.length < 14; i++) {
    const d = addDays(today, -i);
    if (isRestDay(s, d) || s.days[d]?.level) continue; // old-app days were capped by level
    const ls = s.logs.filter((l) => l.date === d);
    if (!ls.length && !s.days[d]?.misses?.length) continue; // a day he didn't use the app says nothing
    const free = freeMinOn(s, d) - floorMinOn(s, d);
    if (free < 60) continue;
    xs.push(clamp(ls.filter((l) => ids.has(l.missionId)).reduce((a, l) => a + logMin(l), 0) / free, 0, 1));
  }
  if (best) { const top = [...xs].sort((a, b) => b - a).slice(0, 3); return Math.max(top.length >= 3 ? top.reduce((a, b) => a + b, 0) / 3 : PRIOR_SHARE * 1.5, usualShare(s, today)); }
  if (!xs.length) return PRIOR_SHARE;
  let w = 0, t = 0;
  xs.forEach((x, i) => { const k = Math.pow(0.9, i); w += k; t += k * x; });
  const mean = t / w;
  return xs.length >= 5 ? mean : (mean * xs.length + PRIOR_SHARE * (5 - xs.length)) / 5;
}

let memo: { k: string; v: Forecast } | null = null;

export function forecast(s: State, now: number): Forecast {
  const today = dateOf(now);
  const k = `${s.updatedAt}|${Math.floor(now / 300000)}`;
  if (memo && memo.k === k) return memo.v;
  const live = s.missions.filter((m) => !m.archived);
  const byId = new Map(live.map((m) => [m.id, m]));
  const unit = (m: Mission) => m.minutes * factor(s, m.id);
  const objs = s.objectives.filter((o) => !o.done);
  const deadlineObjs = objs.filter((o) => o.due && live.some((m) => m.objectiveId === o.id && m.kind === 'work' && !m.errand && !isBig(m)));
  const dues = deadlineObjs.map((o) => diffDays(today, o.due!));
  const H = clamp(Math.max(14, ...dues.map((d) => d + 30)), 14, 150);
  const units0 = new Map(live.filter((m) => m.kind === 'work').map((m) => [m.id, m.unitsLeft ?? 0]));
  const run = liveRun(s, now);
  if (run && units0.has(run.missionId)) units0.set(run.missionId, Math.max(0, units0.get(run.missionId)! - run.units));
  const done0 = new Map<string, number>();
  for (const m of live) if (m.kind === 'work' && (units0.get(m.id) ?? 0) <= 0) done0.set(m.id, m.doneAt ? diffDays(today, m.doneAt) : -999);
  const tailMemo = new Map<string, number>();
  const tail = (m: Mission): number => {
    if (tailMemo.has(m.id)) return tailMemo.get(m.id)!;
    tailMemo.set(m.id, 0);
    const v = (m.clock ? m.waitDays || 0 : 0) + Math.max(0, ...live.filter((x) => (x.after || []).includes(m.id)).map(tail));
    tailMemo.set(m.id, v);
    return v;
  };
  const isDeadlineWork = (m: Mission) => m.kind === 'work' && !m.errand && !isBig(m) && deadlineObjs.some((o) => o.id === m.objectiveId);

  // ---- Each day: free minutes (whole plan), and what he usually gets done (realistic).
  const share = usualShare(s, today), bestShare = usualShare(s, today, true);
  const brk = s.settings.breakMin ?? 10;
  const exCap = exerciseCeiling(s, today).cap;
  const last = new Map(live.filter((m) => m.kind === 'habit').map((m) => [m.id, lastDone(s, m.id)]));
  const days: { date: string; sab: boolean; free: number; max: number; real: number; best: number; floor: number; big: number; sabFree: number; sabReal: number; sabBest: number }[] = [];
  for (let t = 0; t <= H; t++) {
    const date = addDays(today, t), sab = isRestDay(s, date);
    const fx = fixedBlocks(s, date), from = t === 0 ? round5(minsOf(now)) : 0;
    const slots = freeSlots(fx, from);
    const off = fx.find((b) => b.kind === 'offduty');
    const offMin = off ? Math.max(0, off.end - Math.max(off.start, from)) * 60 / (60 + brk) : 0;
    let free = slots.reduce((a, [x, y]) => a + (y - x >= 15 ? (y - x) * 60 / (60 + brk) : 0), 0);
    if (t === 0 && run) free -= Math.max(0, run.plannedMin * factor(s, run.missionId) - (now - run.startedAt) / 60000);
    let floor = 0;
    for (const m of habitsDue(s, date, last)) {
      if (t === 0 && s.logs.some((l) => l.missionId === m.id && l.date === date && l.done)) continue;
      // only what ranks above deadline work takes from its time: due today, fitness and the core floor (not leisure,
      // not the rest of the floor, and not anything skipped that day)
      if ((m.notFloor || m.fitness || (isFloor(m) && m.core)) && !m.leisure && !(m.skipOn || []).includes(date) && !s.days[date]?.skipped?.includes(m.id)) floor += unit(m);
      if (m.everyDays && !(m.skipOn || []).includes(date) && !s.days[date]?.skipped?.includes(m.id)) last.set(m.id, date);
    }
    // the big goals' share of a day (their weekly targets spread over the week)
    let big = 0;
    if (!sab) for (const m of live) if (isBig(m) && (!m.notBefore || date >= m.notBefore)) big += weeklyTarget(s, m, date, exCap) / 6;
    // later days: plans that usually come up that weekday, and holidays at half
    let hold = 0;
    if (t >= 1) {
      const known = eventsOn(s, date).filter((e) => e.date).reduce((a, e) => a + (e.end - e.start) + e.travel + (e.travelBack ?? e.travel), 0);
      hold = Math.max(0, expectedBusy(s, today, weekday(date)) - known);
      if (holidayName(date) && !eventsOn(s, date).some((e) => e.date)) hold = Math.max(hold, free / 2);
    }
    const workFree = Math.max(0, free - floor); // FINAL SHOT's every-free-hour count also leaves out the plans that usually come up (hold)
    const real = sab ? 0 : share * Math.max(0, workFree - hold); // today: what's left of today's free time
    const best = sab ? 0 : bestShare * Math.max(0, workFree - hold);
    days.push({ date, sab, free: sab ? 0 : workFree, max: Math.max(0, workFree + offMin - hold), real, best, floor, big: Math.min(big, workFree), sabFree: sab ? workFree : 0, sabReal: sab ? share * Math.max(0, workFree - hold) : 0, sabBest: sab ? bestShare * Math.max(0, workFree - hold) : 0 });
  }
  let sunCap = 0;
  const pushAll = new Set<string>(); // deadlines in DANGER ZONE or worse: the plan gives them every minute they can use // minutes a rest day gives deadlines, only when that's what saves one
  const realW = days.map((d) => d.real);
  const avgW = realW.reduce((a, b) => a + b, 0) / Math.max(1, realW.length);
  const safeOf = (o: Objective, extra: number) => {
    const maxTail = Math.max(0, ...live.filter((m) => m.objectiveId === o.id && m.kind === 'work' && (units0.get(m.id) || 0) > 0).map(tail));
    return Math.max(0, diffDays(today, o.due!) - extra - maxTail);
  };
  // soonest safe date first: a deadline with a long wait at the end (grading, a voucher) needs its work earlier
  // earliest due date first; among the same due date, the smallest job first (it gets done and locked in,
  // instead of waiting behind a big one), then the one that has to start soonest
  const workLeft = (o: Objective) => live.filter((m) => m.objectiveId === o.id && isDeadlineWork(m)).reduce((x, m) => x + (units0.get(m.id) || 0) * unit(m), 0);
  const order = [...deadlineObjs].sort((a, b) => a.due!.localeCompare(b.due!) || workLeft(a) - workLeft(b) || safeOf(a, 0) - safeOf(b, 0));

  /**
   * Walk forward day by day. mode 'real': each day gets what he usually does, in ranking order (deadline pace first,
   * then the big goals' share, then the buffer). 'plan': the whole free day. 'max': every free minute to deadlines.
   */
  type Sim = { units: Map<string, number>; doneIdx: Map<string, number>; alloc: Need[][] };
  const simulate = (mode: 'real' | 'best' | 'plan' | 'max', from = 0, startUnits = units0, startDone = done0): Sim => {
    const units = new Map(startUnits), doneIdx = new Map(startDone), owed = new Map<string, number>(), alloc: Need[][] = [];
    const available = (m: Mission, t: number) => (!m.notBefore || addDays(today, t) >= m.notBefore) && (!m.onDate || m.onDate === addDays(today, t))
      && (m.afterNoWait || []).every((a) => !byId.get(a) || (doneIdx.get(a) ?? 1e9) <= t)
      && (m.after || []).every((a) => { const p = byId.get(a); return !p || (doneIdx.get(a) ?? 1e9) + (p.clock ? p.waitDays || 0 : 0) <= t; });
    const remaining = (oid: string) => live.filter((m) => m.objectiveId === oid && isDeadlineWork(m)).reduce((a, m) => a + (units.get(m.id) || 0) * unit(m), 0);
    for (let t = 0; t < from; t++) alloc.push([]);
    for (let t = from; t <= H; t++) {
      const d = days[t], out: Need[] = [], usedBy = new Map<string, number>();
      let left = d.sab && mode !== 'max' ? Math.min(sunCap, mode === 'real' ? d.sabReal : mode === 'best' ? d.sabBest : d.sabFree) : mode === 'real' ? d.real : mode === 'best' ? d.best : mode === 'max' ? d.max : d.free;
      const give = (o: Objective, amount: number, row: number) => {
        let ow = Math.min(remaining(o.id), (owed.get(o.id + row) || 0) + amount);
        for (let progressed = true; progressed;) {
          progressed = false;
          const ready = live.filter((m) => m.objectiveId === o.id && isDeadlineWork(m) && (units.get(m.id) || 0) > 0 && available(m, t))
            .sort((a, b) => Number(!!b.clock) - Number(!!a.clock) || tail(b) - tail(a));
          for (const m of ready) {
            const u1 = unit(m);
            while ((units.get(m.id) || 0) > 0 && ow >= Math.min(u1 * 0.5, 15) && left >= Math.min(u1 * 0.5, 15) && available(m, t)) {
              const capLeft = (m.dailyCapMin || 1e9) - (usedBy.get(m.id) || 0);
              const u = Math.min(units.get(m.id)!, Math.max(1, Math.floor((Math.min(ow, left, capLeft) + u1 * 0.5) / u1)));
              if (capLeft < u1 * 0.5) break;
              const min = Math.round(u * u1);
              out.push({ missionId: m.id, units: u, min, baseMin: u * m.minutes, row });
              ow -= min; left -= min; usedBy.set(m.id, (usedBy.get(m.id) || 0) + min); progressed = true;
              units.set(m.id, units.get(m.id)! - u);
              if (!units.get(m.id)) doneIdx.set(m.id, t);
            }
          }
        }
        owed.set(o.id + row, Math.max(0, ow));
      };
      const paceShare = (o: Objective, extra: number) => {
        const safe = safeOf(o, extra), rem = remaining(o.id);
        if (rem <= 0) return 0;
        if (t >= safe) return rem;
        let denom = 0;
        // a day further off is less certain to happen as planned, so it's counted on a little less (and work comes earlier)
        for (let j = t; j <= Math.min(safe, H); j++) denom += realW[j] * Math.pow(DAY_KEEP, j - t);
        if (safe > H) denom += (safe - H) * avgW * Math.pow(DAY_KEEP, H - t);
        return denom > 0 ? (rem * realW[t]) / denom : rem;
      };
      if (left > 0) {
        if (mode === 'max') for (const o of order) give(o, 1e9, 3);
        else {
          // needed today: the pace share, or more when the days ahead (at his usual pace) can't cover what's left
          let ahead = 0;
          const sh = order.map((o) => {
            const rem = remaining(o.id), safe = Math.min(H, safeOf(o, 0));
            let fut = 0; for (let j = t + 1; j <= safe; j++) fut += realW[j] * Math.pow(DAY_KEEP, j - t);
            const catchUp = mode === 'plan' ? Math.max(0, rem - Math.max(0, fut - ahead)) : 0;
            ahead += rem;
            return [Math.max(paceShare(o, 0), catchUp), paceShare(o, BUFFER)];
          });
          // a deadline that misses even at his best pace takes all the time it can use (DANGER ZONE outranks what's below it)
          order.forEach((o, i) => give(o, mode === 'plan' && pushAll.has(o.id) ? 1e9 : sh[i][0], 3));
          if (mode === 'real' || mode === 'best') left -= Math.min(left, d.big); // the big goals take their share before getting ahead
          if (!d.sab) order.forEach((o, i) => give(o, Math.max(0, sh[i][1] - sh[i][0]), 5));
        }
      }
      alloc.push(out);
    }
    return { units, doneIdx, alloc };
  };
  const landOf = (x: Sim, o: Objective, seen = new Set<string>()): number | null => {
    if (seen.has(o.id)) return null; seen.add(o.id);
    let d = -1e9;
    // only the deadline work it plans counts (one-off errands and work it no longer tracks don't hold it back)
    for (const m of live) if (m.objectiveId === o.id && isDeadlineWork(m)) { const i = x.doneIdx.get(m.id); if (i === undefined) return null; d = Math.max(d, i); }
    for (const id of o.dependsOn || []) { const p = s.objectives.find((y) => y.id === id); if (p && !p.done) { const v = landOf(x, p, seen); if (v === null) return null; d = Math.max(d, v); } }
    return d === -1e9 ? 0 : d; // nothing left to plan for it: on track
  };
  const late = (x: Sim, o: Objective) => { const d = landOf(x, o), due = diffDays(today, o.due!); return d === null ? due <= H : d > due; };

  // Rest days: used for deadline work only when that's what makes a deadline at his usual pace, and only as much as it takes
  {
    const due = deadlineObjs.filter((o) => diffDays(today, o.due!) <= H);
    const setCap = (c: number) => { sunCap = c; days.forEach((d, i) => { if (d.sab) realW[i] = Math.min(c, d.sabReal); }); };
    // rest days: only to save a deadline that even his best pace misses without them (DANGER ZONE, never CAUTION)
    const lateAt = (c: number) => { setCap(c); const r = simulate('best'); return due.filter((o) => late(r, o)).map((o) => o.id); };
    const without = lateAt(0), top = Math.max(0, ...days.map((d) => d.sabBest));
    const saved = (c: number) => { const l = lateAt(c); return without.some((id) => !l.includes(id)) && l.every((id) => without.includes(id)); };
    if (without.length && top > 0 && saved(top)) {
      let lo = 0, hi = top;
      while (hi - lo > 15) { const mid = (lo + hi) / 2; if (saved(mid)) hi = mid; else lo = mid; }
      setCap(hi);
    } else setCap(0);
  }
  const real = simulate('real'), bestSim = simulate('best'), max = simulate('max');
  for (const o of deadlineObjs) if (diffDays(today, o.due!) <= H && late(bestSim, o)) pushAll.add(o.id);
  const plan = simulate('plan');
  const landing: Record<string, string | null> = {};
  const warns: Warn[] = [];
  for (const o of objs) {
    if (!o.due || (!live.some((m) => m.objectiveId === o.id && isDeadlineWork(m)) && !o.dependsOn?.length)) continue;
    const d = landOf(real, o);
    landing[o.id] = d === null ? null : addDays(today, Math.max(0, d));
    if (diffDays(today, o.due) > H) continue;
    const dm = landOf(max, o);
    if (late(max, o)) warns.push({ objectiveId: o.id, title: o.title, due: o.due, lands: dm === null ? null : addDays(today, dm), kind: 'failure' });
    else if (late(bestSim, o)) { const db = landOf(bestSim, o); warns.push({ objectiveId: o.id, title: o.title, due: o.due, lands: db === null ? null : addDays(today, db), kind: 'danger' }); }
    else if (late(real, o)) warns.push({ objectiveId: o.id, title: o.title, due: o.due, lands: landing[o.id], kind: 'caution' });
  }
  // Today's deadline work. FINAL SHOT: skipped, the deadline is lost even giving everything from tomorrow (Off Duty too).
  // DANGER ZONE: the same at his best pace. CAUTION: the same at his usual pace.
  const must: Forecast['must'] = {};
  const todayNeeds = plan.alloc[0] || [];
  if (todayNeeds.length) {
    const waits = (id: string, on: string, seen = new Set<string>()): boolean => { if (seen.has(id)) return false; seen.add(id); const m = byId.get(id); return [...(m?.after || []), ...(m?.afterNoWait || [])].some((a) => a === on || waits(a, on, seen)); };
    const after = (mode: 'real' | 'best' | 'max', drop?: string) => {
      const u = new Map(units0), dn = new Map(done0);
      for (const n of todayNeeds) {
        if (drop && (n.missionId === drop || waits(n.missionId, drop))) continue;
        u.set(n.missionId, Math.max(0, (u.get(n.missionId) || 0) - n.units)); if (!u.get(n.missionId)) dn.set(n.missionId, 0);
      }
      return simulate(mode, 1, u, dn);
    };
    const baseMax = after('max'), baseBest = after('best'), baseReal = after('real');
    for (const id of new Set(todayNeeds.map((n) => n.missionId))) {
      const o = deadlineObjs.find((x) => x.id === byId.get(id)?.objectiveId)!;
      const obs = [o, ...objs.filter((x) => x.dependsOn?.includes(o.id))].filter((x) => x.due && diffDays(today, x.due) <= H);
      const lostMax = after('max', id), lostBest = after('best', id), lostReal = after('real', id);
      const fin = obs.find((ob) => !late(baseMax, ob) && late(lostMax, ob));
      if (fin) { must[id] = { kind: 'final', title: fin.title }; continue; }
      const dz = obs.find((ob) => late(baseBest, ob) || late(lostBest, ob));
      if (dz) { must[id] = { kind: 'danger', title: dz.title }; continue; }
      const ca = obs.find((ob) => late(baseReal, ob) || late(lostReal, ob));
      if (ca) must[id] = { kind: 'caution', title: ca.title };
    }
  }
  const lateIds = objs.filter((o) => o.due && diffDays(today, o.due) <= H && late(real, o)).map((o) => o.id);
  const dangerIds = objs.filter((o) => o.due && diffDays(today, o.due) <= H && late(bestSim, o)).map((o) => o.id);
  const v: Forecast = { today, days: plan.alloc.map((needs, t) => ({ date: days[t].date, needs })), landing, warns, must, lateIds, dangerIds, horizon: days[H].date };
  memo = { k, v };
  return v;
}

// ---- When things get done: success by time of day x energy type, learned from what he marks.
const BUCKETS = [720, 1020, 1260, 1e9]; // morning, afternoon, evening, night
const bucketOf = (min: number) => BUCKETS.findIndex((b) => min < b);
export interface Odds {
  rate: (type: string, b: number) => number; n: (type: string, b: number) => number;
  /** how follow-through changes with minutes already done that day (1 = no change) */
  load: (doneMin: number) => number;
}
/** Minutes already done that day count in bands: fresh, warmed up, a lot done, a heavy day. */
const LOAD_BANDS = [60, 150, 270, 1e9];
const loadBand = (min: number) => LOAD_BANDS.findIndex((b) => min < b);
/** How much less likely something is to happen for each hour it's put off (until his own data says otherwise). */
const DELAY_KEEP = 0.97;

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
const hash = (str: string) => { let h = 2166136261; for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619); return h >>> 0; };

/** What today's plan depends on: when any of it changes, the day is re-planned (time passing alone doesn't). */
declare const __BUILD__: number;
/** This copy's app version: a plan made by a different version is rebuilt. */
const APP_BUILD = typeof __BUILD__ === 'number' ? __BUILD__ : 0;

export function planSig(s: State, date: string): string {
  const { plan, t, ft, misses, ...d } = s.days[date] || {};
  const ms = JSON.stringify(s.missions.filter((m) => !m.archived).map(({ unitsLeft, doneAt, t: _t, ...rest }) => rest));
  return String(hash(JSON.stringify([d, eventsOn(s, date).map((e) => [e.id, e.start, e.end, e.travel, e.travelBack]), realMisses(s, date).length, s.settingsT || 0, ms, APP_BUILD])));
}

/** Lay a day out on the clock: fixed blocks, then the day's needs in ranking order into their best times. */
/** Today's plan, plus (when it was needed) how much later tonight's bedtime moved and for what. */
export type DayPlan = PlanItem[] & { sleepShift?: number; sleepShiftFor?: string };

/**
 * Lay a day out. If something from the top of the ranking (FINAL SHOT, due today, fitness, core floor, DANGER ZONE)
 * doesn't fit, bedtime (and the next wake-up) may move up to an hour later to make room: never shorter sleep, only when
 * the next morning allows it, at most twice a week.
 */
export function layoutDay(s: State, fc: Forecast, date: string, now: number): DayPlan {
  const base = layoutCore(s, fc, date, now) as DayPlan;
  const missing = (base as any).missing as string[] | undefined;
  if (!missing?.length || s.days[date]?.sleepShift !== undefined || date < fc.today) return base;
  if (date === fc.today && (s.running || s.days[date]?.plan?.sig === planSig(s, date))) return base;
  const ws = weekStart(date);
  let used = 0; for (let d = ws; weekStart(d) === ws; d = addDays(d, 1)) if (d !== date && s.days[d]?.sleepShift) used++;
  if (used >= 2) return base;
  const next = addDays(date, 1), normalWake = wakeFor(s, next, false);
  const title = s.missions.find((m) => m.id === missing[0])?.title || '';
  for (let shift = 15; shift <= 60; shift += 15) {
    const s2: State = { ...s, days: { ...s.days, [date]: { ...(s.days[date] || {}), sleepShift: shift, sleepShiftFor: title } }, updatedAt: -1 };
    if (wakeFor(s2, next, false) !== normalWake + shift) break; // the next morning doesn't allow it
    const got = layoutCore(s2, fc, date, now) as DayPlan;
    if (!((got as any).missing as string[]).length) { got.sleepShift = shift; got.sleepShiftFor = title; return got; }
  }
  return base;
}

function layoutCore(s: State, fc: Forecast, date: string, now: number): PlanItem[] {
  const flex = eventsOn(s, date).find((e) => e.leaveWindow);
  if (flex) return flexDay(s, fc, date, now, flex);
  const today = fc.today, isToday = date === today, tIdx = diffDays(today, date);
  const fixed = fixedBlocks(s, date);
  const nowMin = isToday ? minsOf(now) : date < today ? 1e9 : -1;
  const mb0 = fixed.find((b) => b.key === 'f:morning');
  const leftHome = !!mb0 && fixed.some((b) => b.key !== 'f:morning' && b.blocking && (b.kind === 'travel' || b.kind === 'event') && b.start >= mb0.end && b.start <= nowMin);
  const run = isToday ? liveRun(s, now) : undefined;
  // no Done tapped, but he's clearly past it: he left, started or logged something (chore steps don't count), ate, or it's lunchtime
  const movedOn = leftHome || (!!run && run.step === undefined) || !!s.days[date]?.ate || fixed.some((b) => b.kind === 'meal' && b.start <= nowMin)
    || s.logs.some((l) => l.date === date && l.step === undefined && l.end > 0 && minsOf(l.start) >= (mb0?.start ?? 0));
  const morningOpen = isToday && !s.days[date]?.morningEnd && !movedOn;
  if (morningOpen && mb0 && mb0.end < round5(nowMin)) mb0.end = round5(nowMin);
  if (isToday) for (const meal of ['lunch', 'dinner'] as const) {
    const r = s.days[date]?.dishes?.[meal]; if (!r || r.end !== undefined) continue;
    const b = fixed.find((x) => x.key === (meal === 'lunch' ? 'f:dishes1' : 'f:dishes2'));
    if (b && b.end < round5(nowMin) && nowMin < b.start + 60) b.end = round5(nowMin);
  }
  const eating = isToday ? eatingNow(s, date, nowMin) : null;
  if (eating) { const mb = fixed.find((b) => b.kind === 'meal' && b.meal === eating); if (mb && mb.end < round5(nowMin)) { mb.end = round5(nowMin); for (const o of fixed) if (o.kind === 'offduty' && o.start >= mb.start && o.start < mb.end) o.start = Math.min(o.end, mb.end); } }
  const byId = new Map(s.missions.map((m) => [m.id, m]));
  const items: PlanItem[] = fixed.map((b) => ({ key: b.key, start: b.start, end: b.end, title: b.title, sub: b.sub, kind: 'fixed' as const, block: b, past: (b.kind === 'note' ? b.start + 60 : b.end) <= nowMin && !(morningOpen && b.key === 'f:morning') }));
  /** Work for a deadline that misses at his usual pace (or one that depends on it): DANGER ZONE, wherever it lands. */
  const lateTag = (id: string): PlanItem['must'] => {
    const m = byId.get(id); if (!m || m.kind !== 'work' || m.errand) return undefined;
    const ids = [m.objectiveId, ...s.objectives.filter((o) => o.dependsOn?.includes(m.objectiveId)).map((o) => o.id)];
    return ids.some((x) => fc.dangerIds.includes(x)) ? 'danger' : ids.some((x) => fc.lateIds.includes(x)) ? 'caution' : undefined;
  };
  const tagOf = (id: string, row?: number): PlanItem['must'] => fc.must[id]?.kind ?? lateTag(id) ?? (row === R.final || row === R.danger ? 'danger' : undefined);
  const occ = new Map<string, number>();
  const keyFor = (id: string) => { const n = occ.get(id) || 0; occ.set(id, n + 1); return `m:${id}:${n}`; };
  const label = (m: Mission, min: number, units: number, skip = 0) => {
    const bits: string[] = [];
    if (m.rotation?.length) bits.push(rotationAt(s, m, skip).title);
    const named = m.kind === 'work' ? nextLabels(m, units, skip) : [];
    if (named.length) bits.push(describeUnits(named));
    else if (m.kind === 'work' && m.unitName && m.unitsTotal) {
      const at = m.unitsTotal - (m.unitsLeft || 0) + 1 + skip;
      bits.push(units > 1 ? `${m.unitName}s ${at} to ${Math.min(m.unitsTotal, at + units - 1)} of ${m.unitsTotal}` : `${m.unitName} ${Math.min(at, m.unitsTotal)} of ${m.unitsTotal}`);
    }
    bits.push(m.kind === 'habit' ? `${min} min` : `about ${min} min`);
    if (m.energy !== 'none' && m.kind === 'habit') bits.push(m.energy[0].toUpperCase() + m.energy.slice(1));
    return bits.join(' · ');
  };
  for (const l of s.logs.filter((x) => x.date === date && x.done && x.end > 0).sort((a, b) => a.start - b.start)) {
    const m = byId.get(l.missionId); if (!m) continue;
    const stepT = l.step !== undefined ? m.steps?.[l.step]?.title : undefined;
    items.push({ key: l.step !== undefined ? `c:${m.id}:${l.step}` : `l:${l.id}`, start: minsOf(l.start), end: Math.max(minsOf(l.start) + 1, minsOf(l.end)), title: stepT || m.title, sub: `${Math.max(1, Math.round((l.end - l.start) / 60000))} min`, detail: m.note, kind: 'mission', missionId: m.id, done: true, logId: l.id });
  }
  if (date < today || tIdx > 14) return items.sort((a, b) => a.start - b.start);

  let slots = freeSlots(fixed, round5(nowMin));
  const carve = (a: number, len: number) => { slots = slots.flatMap(([x, y]) => (y <= a || x >= a + len ? [[x, y]] : [[x, a], [a + len, y]].filter(([p, q]) => q - p >= 5)) as [number, number][]); };
  const used = new Map<string, number>(); // units/blocks already on the clock today, for naming the next ones
  if (run) {
    const m = byId.get(run.missionId);
    if (m) {
      const st = minsOf(run.startedAt) - (dateOf(run.startedAt) < date ? 1440 : 0), min = Math.round(run.plannedMin * factor(s, m.id)), end = Math.max(round5(nowMin), st + min);
      slots = slots.flatMap(([a, b]) => (b <= end ? [] : [[Math.max(a, round5(end)), b] as [number, number]]));
      items.push({ key: run.step !== undefined ? `c:${m.id}:${run.step}` : `r:${m.id}`, start: Math.max(0, st), end, title: run.step !== undefined ? m.steps?.[run.step]?.title || m.title : m.title, sub: label(m, min, run.units), detail: detailOf(s, m), kind: 'mission', missionId: m.id, units: run.units, baseMin: run.plannedMin, min, step: run.step, running: true });
      used.set(m.id, m.rotation?.length ? 1 : run.units);
    }
  }
  /** Name each task's unfinished blocks in time order from where the task stands now (blocks land out of
   *  order, and what's done since a plan was made moves every later block's label on). */
  const rename = (pre0: Map<string, number>) => {
    for (const id of new Set(items.filter((x) => x.missionId && !x.done).map((x) => x.missionId!))) {
      const m = byId.get(id);
      if (!m || !((m.kind === 'work' && (m.labels?.length || m.unitName)) || m.rotation?.length)) continue;
      let skip = (run?.missionId === id ? (m.rotation?.length ? 1 : run.units) : 0) + (pre0.get(id) || 0);
      for (const it of items.filter((x) => x.missionId === id && !x.done && !x.running && x.units && x.step === undefined).sort((x, y) => x.start - y.start)) {
        it.sub = label(m, it.min || 0, it.units!, skip);
        if (m.rotation?.length) it.detail = detailOf(s, m, skip);
        skip += m.rotation?.length ? 1 : it.units!;
      }
    }
  };
  // the plan made earlier today stands until something it depends on changes
  const saved = isToday ? s.days[date]?.plan : undefined;
  // (a timer running well past the start of what's next: the rest is shown after it, not at times already gone)
  const overrun = !!run && !!saved?.items.some((p) => p.start + GRACE <= nowMin);
  if (saved && !overrun && saved.sig === planSig(s, date)) {
    const gone = (id: string) => { const m = byId.get(id); return !m || m.archived || (m.kind === 'work' && (m.unitsLeft ?? 0) <= 0); };
    for (const p of saved.items) if (!gone(p.missionId) && !items.some((i) => i.key === p.key && (i.done || i.running))) items.push({ ...p, kind: 'mission', ...(tagOf(p.missionId) ? { must: tagOf(p.missionId) } : {}) });
    rename(new Map());
    return finish(items, isToday, nowMin);
  }

  const sab = isRestDay(s, date);
  const doneToday = (id: string) => s.logs.filter((l) => l.missionId === id && l.date === date && l.done);
  const unit = (m: Mission) => m.minutes * factor(s, m.id);
  const exCap = exerciseCeiling(s, today).cap;
  const ws = weekStart(date);
  const weekDone = (ids: string[]) => s.logs.filter((l) => ids.includes(l.missionId) && l.date >= ws && l.date < addDays(ws, 7) && l.end > 0 && (l.date < today || isToday)).reduce((a, l) => a + logMin(l), 0);
  /** The days of a week a session goal's sessions fall on, spread evenly over the non-rest days. */
  const sessionDays = (m: Mission, target: number, w: string) => {
    const wd: string[] = []; for (let d = w; weekStart(d) === w; d = addDays(d, 1)) if (!isRestDay(s, d)) wd.push(d);
    const full = wd.length, S0 = Math.max(1, Math.round(target / m.minutes)); // sessions as planned (not as timed)
    // the week it starts in: only the days from its start on, with that share of the sessions
    const on = m.notBefore ? wd.filter((d) => d >= m.notBefore!) : wd;
    const n = on.length, S = n < full ? Math.max(1, Math.round((S0 * n) / full)) : S0;
    return on.filter((_, q) => Math.ceil(((q + 1) * S) / n - 1e-9) - Math.ceil((q * S) / n - 1e-9) > 0); // first session at the start of the week
  };
  const sessionDue = (m: Mission, target: number, w: string, d: string) => sessionDays(m, target, w).includes(d);
  // (a later day's share is counted from today, or its week's start: the days before it take theirs)
  const daysLeftInWeek = () => { let n = 0; for (let d = isToday || ws > today ? (isToday ? date : ws) : today; weekStart(d) === ws; d = addDays(d, 1)) if (!isRestDay(s, d)) n++; return Math.max(1, n); };
  // what earlier days of the plan already cover (for days after today)
  const pre = new Map<string, number>();
  for (const d of fc.days) { if (d.date >= date) break; for (const n of d.needs) pre.set(n.missionId, (pre.get(n.missionId) || 0) + n.units); }
  const unitsLeftNow = (m: Mission) => Math.max(0, (m.unitsLeft ?? 0) - (pre.get(m.id) || 0) - (run?.missionId === m.id ? run.units : 0));

  // ---- What the day needs, with its row.
  const needs: Need[] = [];
  // DANGER ZONE severity: the share of the remaining work that misses its due date even at the best pace (worst deadline)
  const severity = Math.max(0, ...fc.warns.map((w) => w.kind === 'failure' || (w.kind === 'danger' && !w.lands) ? 1
    : w.kind === 'danger' ? Math.max(0, diffDays(w.due, w.lands!)) / Math.max(1, diffDays(today, w.lands!)) : 0));
  /** A core habit with a fade curve stays above DANGER ZONE on a share of days that drops as severity rises: above today
   * when it was done on fewer days than that share over the last 2 weeks (a skipped day counts as a day below). */
  const coreAbove = (m: Mission) => {
    const c = m.coreFade; if (!c?.length) return true;
    let days = c[c.length - 1][1];
    if (severity <= c[0][0]) days = c[0][1];
    else for (let i = 1; i < c.length; i++) if (severity <= c[i][0]) { const [x0, y0] = c[i - 1], [x1, y1] = c[i]; days = y0 + (y1 - y0) * (severity - x0) / (x1 - x0); break; }
    const done = new Set(s.logs.filter((l) => l.missionId === m.id && l.done && l.date < date && l.date >= addDays(date, -13)).map((l) => l.date)).size;
    return done < (days / 7) * 14 - 0.5;
  };
  const add = (m: Mission, row: number, units: number, min: number) => { if (min >= 5 && units > 0 && !(m.skipOn || []).includes(date) && !s.days[date]?.skipped?.includes(m.id)) needs.push({ missionId: m.id, units, min: Math.round(min), baseMin: m.kind === 'work' ? units * m.minutes : m.minutes, row }); };
  const last = new Map<string, string | null>();
  if (!isToday) for (const m of s.missions) if (m.kind === 'habit' && m.everyDays) { let ld = lastDone(s, m.id); for (let d = today; d < date; d = addDays(d, 1)) if (!(m.skipOn || []).includes(d) && !s.days[d]?.skipped?.includes(m.id) && habitsDue(s, d, new Map([[m.id, ld]])).some((x) => x.id === m.id)) ld = d; last.set(m.id, ld); }
  for (const m of habitsDue(s, date, isToday ? undefined : last)) {
    if (doneToday(m.id).length || run?.missionId === m.id) continue;
    if (m.fitness) add(m, R.fit, 1, unit(m));
    else if (m.leisure) { if (!sab) add(m, R.leisure, 1, unit(m)); }
    else if (isFloor(m)) { if (m.core) add(m, coreAbove(m) ? R.core : R.coreLow, 1, unit(m)); else if (!sab) add(m, R.floor, 1, unit(m)); }
    else if (m.notFloor) add(m, R.due, 1, unit(m)); else if (!sab) add(m, R.minor, 1, unit(m));
  }
  // waits on a task that isn't finished, or whose waiting period (e.g. grading) hasn't run out by this date
  const waitsOnOpen = (m: Mission) => [...(m.after || []).map((a) => [a, 1] as const), ...(m.afterNoWait || []).map((a) => [a, 0] as const)].some(([a, w]) => {
    const p = byId.get(a); if (!p || p.archived || p.kind !== 'work') return false;
    if ((p.unitsLeft ?? 0) > 0) return true;
    return !!w && !!p.clock && !!p.doneAt && diffDays(p.doneAt, date) < (p.waitDays || 0);
  });
  for (const m of s.missions) if (m.errand && !m.archived && unitsLeftNow(m) > 0 && !waitsOnOpen(m) && (!m.onDate || m.onDate === date) && (!m.notBefore || date >= m.notBefore)) add(m, m.onDate ? R.due : R.minor, unitsLeftNow(m), unitsLeftNow(m) * unit(m) + 2 * (m.travel || 0));
  // deadline work, in blocks no longer than each task allows
  for (const n of fc.days.find((d) => d.date === date)?.needs || []) {
    const m = byId.get(n.missionId); if (!m) continue;
    const tag = isToday ? fc.must[m.id]?.kind : lateTag(m.id);
    // on a rest day, deadline work is only there because it's what saves a deadline even at his best pace: DANGER ZONE
    // (CAUTION work ranks with the rest of the deadline work)
    const row = n.row === 5 ? R.ahead : tag === 'final' ? R.final : tag === 'danger' || sab ? R.danger : R.deadline;
    if (sab && row > R.danger) continue;
    const per = n.min / n.units, max = Math.max(1, m.maxBlockUnits || n.units);
    for (let left = n.units; left > 0; left -= max) { const u = Math.min(max, left); add(m, row, u, u * per); }
  }
  // the big goals, up to their weekly targets; others up to theirs
  // deadline work has no daily ceiling (the ranking decides); practice keeps its own
  const capOf = (m: Mission) => m.kind === 'work' && !isBig(m) ? (m.dailyCapMin || 1e9) : Math.max(m.dailyCapMin || 0, ...Object.values(m.capByLevel || {})) || 120;
  const extra: Mission[] = [];
  if (!sab) for (const m of s.missions) {
    if (m.archived || m.kind === 'habit' || m.kind === 'chore' || m.errand || (m.notBefore && date < m.notBefore) || waitsOnOpen(m)) continue;
    if (m.kind === 'work' && unitsLeftNow(m) <= 0) continue;
    const isDl = m.kind === 'work' && !isBig(m) && !!s.objectives.find((o) => o.id === m.objectiveId)?.due;
    if (isDl) {
      // today, work for a DANGER ZONE deadline also stands by at its rank, to fill any time the planned work couldn't use
      // (e.g. a 90-min practice test with only an hour free); what doesn't fit goes on to fill the day like other extras
      if (isToday && (lateTag(m.id) === 'danger' || fc.must[m.id]?.kind === 'danger' || fc.must[m.id]?.kind === 'final')) {
        const planned = needs.filter((x) => x.missionId === m.id).reduce((x, n) => x + n.units, 0);
        const room = Math.min(unitsLeftNow(m) - planned, Math.floor((m.dailyCapMin || 1e9) / unit(m)) - planned);
        for (let left = room, max = Math.max(1, m.maxBlockUnits || 1); left > 0; left -= max) { const u = Math.min(max, left); add(m, R.danger, u, u * unit(m)); }
      }
      extra.push(m); continue;
    }
    const target = isBig(m) ? weeklyTarget(s, m, date, exCap) : m.weeklyMin || 0;
    const counted = isBig(m) && m.pace ? m.pace.count.filter((id) => byId.get(id)?.kind !== 'habit') : [m.id];
    const todayDone = s.logs.filter((l) => l.missionId === m.id && l.date === date && l.end > 0).reduce((a, l) => a + logMin(l), 0);
    let min = Math.min(capOf(m) - todayDone, Math.max(0, target - weekDone(counted.length ? counted : [m.id])) / daysLeftInWeek());
    if (isExercise(m)) min = Math.min(min, Math.max(0, exCap - exerciseMinWeek(s, ws)) / daysLeftInWeek());
    const u1 = unit(m);
    // a session-based goal whose daily share is less than one session (3 workouts a week): whole sessions, spread evenly
    // over the week's days; today also makes up any that fell behind
    if (isExercise(m) && m.kind !== 'work' && target > 0 && target < 7 * m.minutes) {
      const p = sessionDays(m, target, ws).indexOf(date);
      const left = Math.round(target / m.minutes) - s.logs.filter((l) => l.missionId === m.id && l.done && l.date >= ws && l.date < addDays(ws, 7)).length;
      const ahead = sessionDays(m, target, ws).filter((d) => d > date).length;
      // never three days in a row (counting sessions done before and the ones planned after)
      const lifted = (d: string) => d < date ? s.logs.some((l) => l.missionId === m.id && l.done && l.date === d) : sessionDue(m, target, weekStart(d), d);
      const [y2, y1, t1, t2] = [-2, -1, 1, 2].map((k) => lifted(addDays(date, k)));
      // restBetween: never on two days in a row (a session yesterday, done or planned, means none today)
      const third = m.restBetween ? y1 : (y2 && y1) || (y1 && t1) || (t1 && t2);
      min = !todayDone && !third && (p >= 0 && sessionDue(m, target, ws, date) || (isToday && left > ahead)) ? u1 : 0;
    }
    if (min >= Math.min(15, u1) * 0.6) {
      const units = m.kind === 'work' ? Math.max(1, Math.round(min / u1)) : 1;
      const len = m.kind === 'work' ? units * u1 : Math.max(Math.min(u1, capOf(m)), Math.round(min / 5) * 5);
      if (m.kind !== 'work' && m.sessionMax && len > m.sessionMax) { const n = Math.ceil(len / m.sessionMax); for (let i = 0; i < n; i++) add(m, m.fitness ? R.fit : isBig(m) ? R.big : R.minor, 1, len / n); }
      else add(m, m.fitness ? R.fit : isBig(m) ? R.big : R.minor, units, len + 2 * (m.travel || 0));
    }
    if (!isExercise(m)) extra.push(m);
  }

  // ---- When: success odds for its kind of work at each time of day; one or two untested times a day to learn.
  const odds = successOdds(s, today);
  const typeOf = (m: Mission) => m.energy;
  const openBuckets = [...new Set(slots.flatMap(([a, b]) => { const out: number[] = []; for (let x = a; x < b; x += 15) out.push(bucketOf(x)); return out; }))];
  const explore = new Map<string, number>();
  {
    const cands = needs.filter((n) => n.row >= R.big && !fc.must[n.missionId]).map((n) => byId.get(n.missionId)!).filter((m) => openBuckets.some((b) => odds.n(typeOf(m), b) < 6));
    const h = hash(date);
    for (let i = 0; i < Math.min(2, cands.length); i++) {
      const m = cands[(h + i * 7) % cands.length];
      if (explore.has(m.id)) continue;
      const b = openBuckets.filter((x) => odds.n(typeOf(m), x) < 6).sort((x, y) => odds.n(typeOf(m), x) - odds.n(typeOf(m), y))[0];
      explore.set(m.id, b);
    }
  }
  const sun = s.settings.sun ? sunTimes(date, s.settings.sun.lat, s.settings.sun.lon) : null;
  const deps = (id: string) => { const m = byId.get(id); return [...(m?.after || []), ...(m?.afterNoWait || [])].filter((x) => x !== id); };
  const allDeps = (id: string, seen = new Set<string>()): Set<string> => { for (const d of deps(id)) if (!seen.has(d)) { seen.add(d); allDeps(d, seen); } return seen; };
  const unplaced = new Set<string>();
  const gap = s.settings.mealGap;

  /** Limits a task can't break: meal waits, daylight, its window, an exam the same day, what it waits on. */
  const limits = (m: Mission) => {
    const ride = !!m.bike && !!m.travel;
    const gapM = m.mealGap ?? (ride && !m.workout ? 60 : gap);
    const waits = m.workout || ride || m.mealGap !== undefined;
    const bigGap = m.workout ? Math.max(gapM, s.settings.bigMealGap) : gapM * 2;
    const forbid: [number, number][] = waits ? fixed.filter((b) => b.kind === 'meal').map((b) => [b.start, b.end + (b.big ? bigGap : gapM)] as [number, number]) : [];
    if (waits && mb0) forbid.push([mb0.start, mb0.end + gapM]); // breakfast is the last part of the morning routine
    if (waits) for (const e of eventsOn(s, date)) if (e.eating) forbid.push([e.start, e.end + gapM]);
    let lo = 0, hi = 1e9;
    if (m.daylight && sun) { lo = Math.ceil(sun[0] / 5) * 5; hi = Math.floor(sun[1]); }
    if (m.window) { lo = Math.max(lo, m.window[0]); hi = Math.min(hi, m.window[1]); }
    lo = Math.max(lo, s.days[date]?.notBefore?.[m.id] ?? 0); // this day only: not before a set time
    const o = s.objectives.find((x) => x.id === m.objectiveId);
    if (o?.due === date) { const ex = eventsOn(s, date).filter((e) => e.kind === 'exam'); if (ex.length) hi = Math.min(hi, ...ex.map((e) => e.start - e.travel)); }
    for (const it of items) if (it.missionId && allDeps(m.id).has(it.missionId)) lo = Math.max(lo, it.end);
    return { forbid, lo, hi, outdoor: !!m.outdoor || ride };
  };
  const placeAt = (m: Mission, at: number, len: number, units: number, row: number) => {
    carve(at, len);
    if (len >= 45) slots = slots.map(([x, y]) => (x === at + len ? [x + (s.settings.breakMin ?? 10), y] : [x, y]) as [number, number]).filter(([x, y]) => y - x >= 5);
    const skip = used.get(m.id) || 0;
    used.set(m.id, skip + (m.rotation?.length ? 1 : units));
    items.push({ key: keyFor(m.id), start: at, end: at + len, title: m.title, sub: label(m, Math.round(len), units, skip), detail: detailOf(s, m, skip), kind: 'mission', missionId: m.id, units, baseMin: m.kind === 'work' ? units * m.minutes : m.minutes, min: Math.round(len), ...(tagOf(m.id, row) ? { must: tagOf(m.id, row) } : {}) });
  };
  /** Best start for a task, or null. Scored by how often this kind of work gets done then. */
  const startOfDay = isToday ? Math.max(round5(nowMin), mb0?.end ?? 0) : mb0?.end ?? 0;
  const best = (m: Mission, len: number, row: number, extraForbid: [number, number][] = []): { a: number; sc: number } | null => {
    // a task that has to come right after this one (strength after the back routine) and is on today's plan:
    // this one goes where that one fits straight after it, with that one's own limits met
    const next = needs.find((n) => byId.get(n.missionId)?.rightAfter === m.id && !items.some((i) => i.missionId === n.missionId));
    if (next && !extraForbid.length) {
      const nl = limits(byId.get(next.missionId)!);
      const fb: [number, number][] = [...nl.forbid.map(([f0, f1]) => [f0 - len, f1 - len] as [number, number]), [-1e9, nl.lo - len], [nl.hi - len - next.min, 1e9]];
      const got = best(m, len + next.min, row, fb);
      if (got) return got;
    }
    const L0 = limits(m), L = { ...L0, forbid: [...L0.forbid, ...extraForbid] };
    // right after the one it follows, or not at all
    const prev = m.rightAfter ? items.filter((i) => i.missionId === m.rightAfter).sort((x, y) => y.end - x.end)[0] : undefined;
    // (only on days it's on the plan: otherwise this one is placed on its own)
    if (m.rightAfter && !prev && needs.some((n) => n.missionId === m.rightAfter) && !unplaced.has(m.rightAfter)) return null;
    if (prev && !prev.done) {
      const a = prev.end;
      const ok = slots.some(([x, y]) => x <= a && a + len <= y) && !L.forbid.some(([f0, f1]) => a < f1 && f0 < a + len) && a >= L.lo && a + len <= L.hi;
      return ok ? { a, sc: 0 } : null;
    }
    const urgent = (row === R.final || row === R.danger || row === R.deadline) && (!!fc.must[m.id] || [...allDeps(m.id)].length === 0 && needs.some((n) => n.missionId !== m.id && allDeps(n.missionId).has(m.id)));
    const ex = explore.get(m.id);
    let top: { a: number; sc: number } | null = null;
    for (const [x, y] of slots) for (let a = round5(Math.max(x, L.lo)); a + len <= Math.min(y, L.hi); a += 5) {
      if (L.forbid.some(([f0, f1]) => a < f1 && f0 < a + len)) continue;
      const b = bucketOf(a);
      // the odds it actually happens: how this kind of work goes at this time of day, how much will already be done
      // by then, and how far off it is (the further off, the more can get in the way)
      const before = items.filter((i) => i.kind === 'mission' && i.end <= a).reduce((x, i) => x + (i.end - i.start), 0);
      const p = odds.rate(typeOf(m), b) * odds.load(before) * Math.pow(DELAY_KEEP, Math.max(0, a - startOfDay) / 60);
      let sc = urgent ? -a / 1440 : p + (ex === b ? 1 : 0) - a / 1e6;
      if (L.outdoor && sun && a >= sun[0] && a + len <= sun[1]) sc += 0.3;
      if (m.doneBy !== undefined && a + len > m.doneBy) sc -= 0.5;
      if (m.preferAfter?.some((p) => items.some((i) => i.missionId === p && i.end <= a))) sc += 0.05;
      if (!top || sc > top.sc + 1e-9) top = { a, sc };
    }
    return top;
  };
  // regret: how much a task loses if it can't have its best time of day
  const regret = (n: Need) => { const m = byId.get(n.missionId)!; const r = openBuckets.map((b) => odds.rate(typeOf(m), b)).sort((a, b) => b - a); return (r[0] || 0) - (r[1] ?? 0); };
  const queue = [...needs].sort((a, b) => wt(b.row) + (byId.get(b.missionId)?.priority || 0) - wt(a.row) - (byId.get(a.missionId)?.priority || 0) || regret(b) - regret(a));
  let chores = false; // chore steps are due-today work: on the clock right after FINAL SHOT work
  while (queue.length) {
    const i = Math.max(0, queue.findIndex((n) => [...allDeps(n.missionId), ...(byId.get(n.missionId)?.withTrip ? [byId.get(n.missionId)!.withTrip!] : []), ...(byId.get(n.missionId)?.rightAfter ? [byId.get(n.missionId)!.rightAfter!] : [])].every((d) => !queue.some((q) => q.missionId === d))));
    let n = queue.splice(i, 1)[0];
    if (!chores && n.row > R.final) { placeChores(); chores = true; }
    const m = byId.get(n.missionId)!;
    if ([...allDeps(m.id)].some((d) => unplaced.has(d))) { unplaced.add(m.id); continue; }
    // DANGER ZONE and FINAL SHOT work takes the earliest time it can, splitting across gaps (15 min or more),
    // so no gap ahead of it is left to lower-ranked tasks
    if ((n.row === R.final || n.row === R.danger) && m.kind === 'work' && n.units >= 2 && !m.travel) {
      let left = n.units;
      const per = n.min / n.units;
      while (left > 0) {
        let pick: { a: number; u: number } | null = null;
        for (let u = left; u >= 1 && u * per >= 15; u--) { const g = best(m, Math.round(u * per), n.row); if (g && (!pick || g.a < pick.a)) pick = { a: g.a, u }; }
        if (!pick) break;
        placeAt(m, pick.a, Math.round(pick.u * per), pick.u, n.row); left -= pick.u;
      }
      if (left === 0) continue;
      // what's left doesn't fit in a gap: it goes through the steps below (moving a task already on the clock included)
      if (left < n.units) n = { ...n, units: left, min: Math.round(left * per) };
    }
    // same trip as another task on today's plan (two done at the same place): straight after it, no ride of its own;
    // the ride home moves to after this one
    const mate = m.withTrip ? items.find((i) => i.missionId === m.withTrip && !i.done && !i.running) : undefined;
    if (mate) {
      const tr = byId.get(m.withTrip!)?.travel || 0, own = Math.max(5, n.min - 2 * (m.travel || 0)), a = mate.end;
      const L = limits(m);
      if (slots.some(([x, y]) => x <= a + (s.settings.breakMin ?? 10) && a + own <= y) && !L.forbid.some(([f0, f1]) => a < f1 && f0 < a + own) && a + own <= L.hi) {
        mate.end -= tr; mate.min = Math.round(mate.end - mate.start); if (mate.sub) mate.sub = mate.sub.replace(/about \d+ min/, `about ${mate.min} min`);
        placeAt(m, mate.end, own + tr, n.units, n.row);
        const it = items[items.length - 1]; it.sub = `${Math.round(own)} min, right after ${mate.title} · ride home after`;
        continue;
      }
    }
    let got = best(m, n.min, n.row);
    // FINAL SHOT work that doesn't fit anywhere else may take Off Duty time
    if (!got && n.row === R.final) {
      const off = fixed.find((b) => b.kind === 'offduty');
      if (off) { const keep = slots; slots = [...slots, [Math.max(off.start, round5(nowMin)), off.end] as [number, number]]; got = best(m, n.min, n.row); if (!got) slots = keep; }
    }
    // still no room: move one task already on the clock to another time, if that's what lets this one fit
    if (!got && n.row <= R.danger) {
      const movable = items.filter((i) => i.kind === 'mission' && !i.done && !i.running && i.missionId && !i.key.startsWith('c:') && i.missionId !== m.id);
      for (const it of movable) {
        const keep = { slots, items: [...items], used: new Map(used) };
        items.splice(items.indexOf(it), 1);
        slots = [...slots, [it.start, it.end] as [number, number]].sort((x, y) => x[0] - y[0]).reduce((acc, [x, y]) => { const l = acc[acc.length - 1]; if (l && x <= l[1]) l[1] = Math.max(l[1], y); else acc.push([x, y]); return acc; }, [] as [number, number][]);
        const g = best(m, n.min, n.row);
        if (g) {
          placeAt(m, g.a, n.min, n.units, n.row);
          const mo = byId.get(it.missionId!)!, len = it.end - it.start, g2 = best(mo, len, R.due);
          if (g2) { carve(g2.a, len); items.push({ ...it, start: g2.a, end: g2.a + len }); got = g; break; }
        }
        slots = keep.slots; items.length = 0; items.push(...keep.items); used.clear(); keep.used.forEach((v, k) => used.set(k, v));
      }
      if (got) continue;
    }
    if (got) { placeAt(m, got.a, n.min, n.units, n.row); continue; }
    // a task that can run shorter (down to its minimum) takes the longest stretch it fits in
    if (m.minMinutes && m.kind !== 'work') {
      let ok = false;
      for (let len = n.min - 5; len >= m.minMinutes && !ok; len -= 5) { const g = best(m, len, n.row); if (g) { placeAt(m, g.a, len, 1, n.row); ok = true; } }
      if (ok) continue;
    }
    // doesn't fit whole: work splits across the gaps that are left (15 min or more)
    if (m.kind !== 'work' || n.units < 2 || m.travel) { unplaced.add(m.id); continue; }
    let left = n.units;
    const per = n.min / n.units;
    while (left > 0) {
      let ok = false;
      for (let u = left; u >= 1 && u * per >= 15; u--) { const g = best(m, Math.round(u * per), n.row); if (g) { placeAt(m, g.a, Math.round(u * per), u, n.row); left -= u; ok = true; break; } }
      if (!ok) break;
    }
    if (left > 0) unplaced.add(m.id);
  }
  if (!chores) placeChores();
  // ---- Fill what's left of the day: more of the big goals, then smaller ones, then getting further ahead.
  if (!sab) {
    const order = extra.sort((a, b) => Number(isBig(b)) - Number(isBig(a)) || (b.priority || 0) - (a.priority || 0) || Number(!s.objectives.find((o) => o.id === a.objectiveId)?.due) - Number(!s.objectives.find((o) => o.id === b.objectiveId)?.due));
    for (let guard = 0; guard < 40; guard++) {
      let placed = false;
      for (const m of order) {
        if (unplaced.has(m.id) || (m.skipOn || []).includes(date) || s.days[date]?.skipped?.includes(m.id)) continue;
        // getting further ahead on a deadline only happens on the day itself (later days would repeat it)
        if (!isToday && m.kind === 'work' && !isBig(m)) continue;
        const have = items.filter((i) => i.missionId === m.id && !i.done).reduce((a, i) => a + (i.end - i.start), 0) + s.logs.filter((l) => l.missionId === m.id && l.date === date && l.end > 0).reduce((a, l) => a + logMin(l), 0);
        const room = capOf(m) - have;
        const u1 = unit(m);
        if (room < Math.min(15, u1)) continue;
        const piece = Math.min(room, m.sessionMax || Math.max(u1, 30));
        let units = 1, len = piece;
        if (m.kind === 'work') {
          const leftU = unitsLeftNow(m) - (used.get(m.id) || 0) + (run?.missionId === m.id ? run.units : 0);
          units = Math.min(leftU, m.maxBlockUnits || 2, Math.max(1, Math.floor(piece / u1)));
          if (units < 1 || units * u1 > room + 1) continue;
          len = units * u1;
        }
        len += 2 * (m.travel || 0);
        const g = best(m, Math.round(len), R.extra);
        if (g) { placeAt(m, g.a, Math.round(len), units, R.extra); placed = true; }
      }
      if (!placed) break;
    }
  }
  // later days: a rotation picks up after the sessions planned on the days before
  if (!isToday) for (const m of s.missions) if (m.rotation?.length && !m.archived && m.kind !== 'work') {
    let k = 0;
    for (let d = today; d < date; d = addDays(d, 1)) {
      const tgt = isBig(m) ? weeklyTarget(s, m, d, exCap) : m.weeklyMin || 0;
      if (isExercise(m) && tgt > 0 && tgt < 7 * m.minutes && sessionDue(m, tgt, weekStart(d), d) && !(d === today && s.logs.some((l) => l.missionId === m.id && l.date === d && l.done))) k++;
    }
    pre.set(m.id, k);
  }
  joinTouching(items);
  rename(pre);
  const out = finish(items, isToday, nowMin);
  (out as any).missing = [...new Set(needs.filter((n) => n.row <= R.danger && !items.some((i) => i.missionId === n.missionId)).map((n) => n.missionId))];
  return out;

  /** Does this chore come up on this (later) day? `rest`: the steps left of a load already going. */
  function comesUp(m: Mission, steps: { at: number; min: number }[], rest?: { at: number; min: number }[]): boolean {
    const fits = (d: string, st: { at: number; min: number }[]) => {
      if (s.days[d]?.skipped?.includes(m.id)) return false;
      const fx = fixedBlocks(s, d), from = d === today ? round5(minsOf(now)) : 0;
      const free = [...freeSlots(fx, from), ...fx.filter((b) => b.kind === 'offduty').map((b) => [Math.max(b.start, from), b.end] as [number, number])];
      for (let t = Math.max(from, 0); t < 1440; t += 5) if (st.every((x) => free.some(([a, b]) => a <= t + x.at - st[0].at && t + x.at - st[0].at + x.min <= b))) return true;
      return false;
    };
    const due = choreDue(s, m), gap = Math.max(1, choreInterval(s, m).days);
    let d = rest ? today : due && due > today ? due : today;
    if (!rest && !due) return false;
    for (let st = rest || steps; d <= date; d = addDays(d, gap), st = steps) { while (d < date && !fits(d, st)) d = addDays(d, 1); if (d === date) return true; }
    return false;
  }

  /** Chores with steps: each step needs him home; the time between steps is free. */
  function placeChores() {
    for (const m of s.missions) {
      if (m.kind !== 'chore' || m.archived || s.days[date]?.skipped?.includes(m.id)) continue;
      const steps = m.steps?.length ? [...m.steps] : [{ at: 0, min: Math.round(m.minutes * factor(s, m.id)), title: m.title }]; // a one-step chore is timed, and learns its length
      let ls = s.logs.filter((l) => l.missionId === m.id && l.date === date && l.step !== undefined);
      // a load started on an earlier day and not finished carries over: its remaining steps come first, from the start of today
      let carried = false;
      if (!ls.some((l) => l.step === 0)) {
        const start = s.logs.filter((l) => l.missionId === m.id && l.step === 0 && l.done && l.date < date && l.date >= addDays(date, -3)).sort((x, y) => y.start - x.start)[0];
        const cyc = start ? s.logs.filter((l) => l.missionId === m.id && l.step !== undefined && l.date >= start.date && l.date <= date && l.start >= start.start) : [];
        if (start && !cyc.some((l) => l.done && l.step === steps.length - 1)) { ls = cyc; carried = true; }
      }
      const doneAt = new Map<number, number>();
      for (const l of ls) if (l.done) doneAt.set(l.step!, l.date === date ? Math.max(doneAt.get(l.step!) ?? 0, minsOf(l.end)) : 0);
      if (doneAt.has(steps.length - 1)) continue;
      const first = ls.filter((l) => l.step === 0).sort((x, y) => x.start - y.start)[0];
      // a later day: only the day it comes up (the first with room from when it's due, then its usual gap apart), not every day after
      if (!isToday && !comesUp(m, steps, carried ? steps.filter((_, i) => !doneAt.has(i)) : undefined)) continue;
      if (!isToday && carried && date > addDays(today, 3)) continue;
      let anchor = carried ? 0 : first ? minsOf(first.start) : run?.missionId === m.id && run.step === 0 ? minsOf(run.startedAt) : -1;
      if (anchor < 0) {
        const due = choreDue(s, m);
        if (isToday && (!due || due > date)) continue;
        const offB = fixed.find((x) => x.kind === 'offduty')!;
        const free = [...slots, [offB.start, offB.end] as [number, number]];
        const wake = mb0?.start ?? 0, span = steps[steps.length - 1].at + steps[steps.length - 1].min;
        for (let t = Math.max(round5(nowMin), wake, s.days[date]?.notBefore?.[m.id] ?? 0); t + span <= offB.end; t += 5) if (steps.every((st) => free.some(([x, y]) => x <= t + st.at && t + st.at + st.min <= y))) { anchor = t; break; }
        if (anchor < 0) continue;
      }
      let prevEnd = anchor, prevAt = 0, full = false;
      // the last step is timed (folding and putting away varies): after 3 timed runs it takes their recent average
      if (m.steps?.length) {
        const li = steps.length - 1, runs = s.logs.filter((l) => l.missionId === m.id && l.done && l.step === li && l.end - l.start >= 60000).slice(-6).map((l) => (l.end - l.start) / 60000);
        if (runs.length >= 3) steps[li] = { ...steps[li], min: Math.max(5, Math.round(runs.reduce((x, y) => x + y, 0) / runs.length / 5) * 5) };
      }
      steps.forEach((st, i) => {
        if (doneAt.has(i)) { prevEnd = doneAt.get(i)!; prevAt = st.at + st.min; return; }
        if (run?.missionId === m.id && run.step === i) return;
        const want = i === 0 ? anchor : Math.max(prevEnd + (st.at - prevAt), round5(nowMin));
        // free time first, then Off Duty; no room left today: it carries over to tomorrow
        const slot = i === 0 ? [want] : [...slots, ...fixed.filter((x) => x.kind === 'offduty').map((x) => [x.start, x.end])].find(([x, y]) => y - Math.max(x, want) >= st.min);
        if (!slot || full) { full = true; return; }
        const at = Math.max(slot[0], want);
        prevEnd = at + st.min; prevAt = st.at + st.min;
        carve(at, st.min);
        items.push({ key: `c:${m.id}:${i}`, start: at, end: at + st.min, title: st.title, sub: `${st.min} min · step ${i + 1} of ${steps.length}`, detail: 'Be home for each step. The time between steps is free.', kind: 'mission', missionId: m.id, units: 1, baseMin: st.min, min: st.min, step: i });
      });
    }
  }
}

/** Pieces of the same task that ended up back to back are one block (nothing else in between). */
export function joinTouching(items: { key: string; kind?: string; missionId?: string; start: number; end: number; units?: number; min?: number; baseMin?: number; step?: number; done?: boolean; running?: boolean; must?: PlanItem['must'] }[]) {
  const open = (x: (typeof items)[number]) => !!x.missionId && !x.done && !x.running && x.step === undefined && x.kind !== 'fixed';
  for (const a of [...items].sort((x, y) => x.start - y.start)) {
    if (!items.includes(a) || !open(a)) continue;
    const next = () => items.find((y) => y !== a && open(y) && y.missionId === a.missionId && y.start >= a.end && y.start - a.end < 5 && !items.some((z) => z !== a && z !== y && z.start < y.start && z.end > a.end));
    for (let b = next(); b; b = next()) {
      a.end += b.end - b.start; a.units = (a.units || 0) + (b.units || 0); a.min = (a.min || 0) + (b.min || 0); a.baseMin = (a.baseMin || 0) + (b.baseMin || 0);
      if (b.must && (!a.must || b.must === 'final')) a.must = b.must;
      items.splice(items.indexOf(b), 1);
    }
  }
}

function finish(items: PlanItem[], isToday: boolean, nowMin: number): PlanItem[] {
  items.sort((a, b) => a.start - b.start || a.end - b.end);
  const cur = !isToday ? undefined : items.find((i) => i.running)
    || items.find((i) => !i.done && !i.past && i.block?.kind !== 'note' && i.start <= nowMin + 5 && i.end > nowMin)
    || items.find((i) => i.kind === 'mission' && !i.done && i.start <= nowMin && nowMin < i.start + GRACE);
  if (cur) cur.now = true;
  return items;
}

/** An event he lets the app time: the earliest start in its window that still fits the floor, FINAL STAND work and meals at home. */
function flexDay(s: State, fc: Forecast, date: string, now: number, flex: Evt): PlanItem[] {
  const [lo, hi] = flex.leaveWindow!, len = flex.end - flex.start;
  const at = (start: number): State => ({ ...s, events: s.events.map((e) => (e.id === flex.id ? { ...e, start, end: Math.max(start + 1, start + len), leaveWindow: undefined } : e)) });
  const floor = habitsDue(s, date).filter(isFloor).map((m) => m.id);
  const others = eventsOn(s, date).filter((e) => e.id !== flex.id);
  const clash = (t: number) => others.some((e) => t - flex.travel < e.end + (e.travelBack ?? e.travel) && e.start - e.travel < t + len);
  for (let t = lo; t <= hi; t += 15) {
    if (clash(t) && t + 15 <= hi) continue;
    const items = layoutDay(at(t), fc, date, now);
    const fl = items.find((i) => i.block?.evtId === flex.id && i.block.kind === 'event');
    const mealOut = items.some((i) => i.block?.kind === 'note' && i.block.meal && fl && i.start < fl.start && !flex.meals?.includes(i.block.meal));
    const ok = !mealOut && floor.every((id) => items.some((i) => i.missionId === id)) && Object.keys(fc.must).every((id) => items.some((i) => i.missionId === id));
    if (ok || t + 15 > hi) return items;
  }
  return layoutDay(at(hi), fc, date, now);
}

/** First start today at or after `fromMin` with `len` free minutes, around fixed blocks and today's planned blocks. */
export function nextGap(s: State, date: string, fromMin: number, len: number): number | null {
  let slots = freeSlots(fixedBlocks(s, date), round5(fromMin));
  for (const p of s.days[date]?.plan?.items || []) slots = slots.flatMap(([a, b]) => (p.end <= a || p.start >= b ? [[a, b]] : [[a, p.start], [p.end, b]]).filter(([x, y]) => y - x >= 5) as [number, number][]);
  const g = slots.find(([a, b]) => b - a >= len);
  return g ? g[0] : null;
}
