import type { State, Mission, Objective } from './types';
import { addDays, dateOf, diffDays, minsOf, weekday } from './time';
import { assumedWork, eventsOn, fixedBlocks, freeSlots, holidayName, isRestDay } from './schedule';
import { exerciseCeiling, expectedBusy, factor, liveRun } from './learn';
import { clamp, habitsDue, isBig, isFloor, lastDone, logMin, round5, weeklyTarget } from './tasks';

/** One thing a day needs: a mission, how much of it, how important. */
export interface Need { missionId: string; units: number; min: number; baseMin: number; row: number; ord?: number }
/** FINAL SHOT, DANGER ZONE or CAUTION. */
export type Must = 'final' | 'danger' | 'caution';
export interface Warn { objectiveId: string; title: string; due: string; lands: string | null; kind: 'failure' | 'danger' | 'caution' }
export interface Forecast {
  today: string;
  /** deadline work per day, as the plan lays it out (dates from today) */
  days: { date: string; needs: Need[] }[];
  /** when each deadline lands at his usual pace */
  landing: Record<string, string | null>;
  warns: Warn[];
  /** today's tasks whose skipping costs a deadline: mission -> Objective title */
  must: Record<string, { kind: Must; title: string }>;
  /** deadlines that miss at his usual pace: their work on later days carries a warning */
  lateIds: string[];
  /** deadlines that miss even at his best pace: their work on later days shows as DANGER ZONE (the rest of lateIds: CAUTION) */
  dangerIds: string[];
  /** last day the forecast looks at: a deadline that doesn't land by then lands "after" it */
  horizon: string;
  /** deadline work per day again, when the first days do exactly this much */
  replan: (placed: Need[][]) => Forecast['days'];
  /** what the first days' schedules really hold, once a later day is counted from them (task ids per day) */
  laid?: Set<string>[];
}

/** Getting ahead aims to finish this many days before the date. */
const BUFFER = 3;
/** How much less a day is counted on for each day it's further off (until his own data says otherwise). */
const DAY_KEEP = 0.97;

/** What counts as getting work done: not routines, chores or errands. */
const workIds = (s: State) => new Set(s.missions.filter((m) => m.kind !== 'habit' && m.kind !== 'chore' && !m.errand).map((m) => m.id));
/** Usable free minutes in a day (gaps of 15 min or more, with breaks between blocks). */
const freeMinOn = (s: State, date: string, from = 0) => freeSlots(fixedBlocks(s, date), from).reduce((a, [x, y]) => a + (y - x >= 15 ? (y - x) * 60 / (60 + (s.settings.breakMin ?? 10)) : 0), 0);
/** Share of a day's free time used for routines (the floor and what's due). */
const floorMinOn = (s: State, date: string) => habitsDue(s, date, undefined, true).filter((m) => isFloor(m) || m.notFloor).reduce((a, m) => a + (m.blocks ? s.logs.filter((l) => l.missionId === m.id && l.date === date).reduce((x, l) => x + logMin(l), 0) : m.minutes * factor(s, m.id)), 0);
const PRIOR_SHARE = 0.5;

/**
 * How much of his free time he really spends on work: recent days he used this version of the app (days from the
 * old, level-capped app don't count), newest counting most. Starts from a modest guess until there are 5 days.
 */
/** best = his best pace: the average of his three best days in the last four weeks. */
function usualShare(s: State, today: string, best = false): number {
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
  // a deadline whose work can't start for over a month isn't looked at yet
  const month = addDays(today, 31), ahead = new Set(live.filter((m) => m.kind === 'work' && (m.unitsLeft ?? 0) > 0 && (!m.notBefore || m.notBefore <= month)).map((m) => m.objectiveId));
  const later = new Set(live.filter((m) => m.kind === 'work' && (m.unitsLeft ?? 0) > 0 && !ahead.has(m.objectiveId)).map((m) => m.objectiveId));
  const objs = s.objectives.filter((o) => !o.done && !later.has(o.id));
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

  const workOf = new Map(deadlineObjs.map((o) => [o.id, live.filter((m) => m.objectiveId === o.id && isDeadlineWork(m)).map((m) => ({ m, u: unit(m) }))]));

  // ---- Each day: free minutes (whole plan), and what he usually gets done (realistic).
  const share = usualShare(s, today), bestShare = usualShare(s, today, true);
  const brk = s.settings.breakMin ?? 10;
  const exCap = exerciseCeiling(s, today);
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
    let floor = 0, goals = 0;
    for (const m of habitsDue(s, date, last)) {
      if (t === 0 && s.logs.some((l) => l.missionId === m.id && l.date === date && l.done)) continue;
      // only what ranks above deadline work takes from its time: due today, fitness and the core floor (not
      // the rest of the floor, and not anything skipped that day)
      if ((m.notFloor || m.fitness || (isFloor(m) && m.core)) && !(m.skipOn || []).includes(date) && !s.days[date]?.skipped?.includes(m.id)) floor += unit(m);
      if (m.bigGoal && !sab) goals += unit(m);
      if (m.everyDays && !(m.skipOn || []).includes(date) && !s.days[date]?.skipped?.includes(m.id)) last.set(m.id, date);
    }
    // the big goals' share of a day (their weekly targets spread over the week)
    let big = goals;
    if (!sab) for (const m of live) if (isBig(m) && (!m.notBefore || date >= m.notBefore)) big += weeklyTarget(s, m, date, exCap) / 6;
    // later days: plans that usually come up that weekday, and holidays at half
    let hold = 0;
    if (t >= 1) {
      const known = eventsOn(s, date).filter((e) => e.date).reduce((a, e) => a + (e.end - e.start) + e.travel + (e.travelBack ?? e.travel), 0) + assumedWork(s, date);
      hold = Math.max(0, expectedBusy(s, today, weekday(date)) - known);
      if (holidayName(date) && !eventsOn(s, date).some((e) => e.date)) hold = Math.max(hold, free / 2);
    }
    const workFree = Math.max(0, free - floor); // FINAL SHOT's every-free-hour count also leaves out the plans that usually come up (hold)
    const real = sab ? 0 : share * Math.max(0, workFree - hold); // today: what's left of today's free time
    const best = sab ? 0 : bestShare * Math.max(0, workFree - hold);
    days.push({ date, sab, free: sab ? 0 : workFree, max: Math.max(0, workFree + offMin - hold), real, best, floor, big: Math.min(big, workFree), sabFree: sab ? workFree : 0, sabReal: sab ? share * Math.max(0, workFree - hold) : 0, sabBest: sab ? bestShare * Math.max(0, workFree - hold) : 0 });
  }
  const keep = Array.from({ length: H + 1 }, (_, i) => Math.pow(DAY_KEEP, i));
  let sunCap = 0;
  const pushAll = new Set<string>(); // deadlines in DANGER ZONE or worse: the plan gives them every minute they can use // minutes a rest day gives deadlines, only when that's what saves one
  const realW = days.map((d) => d.real);
  const avgW = realW.reduce((a, b) => a + b, 0) / Math.max(1, realW.length);
  const tailOf = new Map<string, number>();
  const safeOf = (o: Objective, extra: number) => {
    let v = tailOf.get(o.id);
    if (v === undefined) tailOf.set(o.id, (v = diffDays(today, o.due!) - Math.max(0, ...live.filter((m) => m.objectiveId === o.id && m.kind === 'work' && (units0.get(m.id) || 0) > 0).map(tail))));
    return Math.max(0, v - extra);
  };
  // soonest safe date first: a deadline with a long wait at the end (grading, a voucher) needs its work earlier
  // earliest due date first; among the same due date, the smallest job first (it gets done and locked in,
  // instead of waiting behind a big one), then the one that has to start soonest
  const workLeft = (o: Objective) => live.filter((m) => m.objectiveId === o.id && isDeadlineWork(m)).reduce((x, m) => x + (units0.get(m.id) || 0) * unit(m), 0);
  const order = [...deadlineObjs].sort((a, b) => a.due!.localeCompare(b.due!) || workLeft(a) - workLeft(b) || safeOf(a, 0) - safeOf(b, 0));

  // what can only start once a steady deadline's work is done (directly or further down the line): it shares the time to its own due date
  const nextOf = new Map<string, string[]>(), sharesWith = new Map<string, Objective[]>();
  for (const o of deadlineObjs) nextOf.set(o.id, [...new Set(live.filter((m) => isDeadlineWork(m) && m.objectiveId !== o.id && [...(m.after || []), ...(m.afterNoWait || [])].some((a) => byId.get(a)?.objectiveId === o.id)).map((m) => m.objectiveId))]);
  for (const o of deadlineObjs) if (o.steady) {
    const all = new Set<string>(), add = (id: string) => { for (const x of nextOf.get(id) || []) if (x !== o.id && !all.has(x)) { all.add(x); add(x); } };
    add(o.id); sharesWith.set(o.id, deadlineObjs.filter((x) => all.has(x.id)));
  }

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
    const remaining = (oid: string) => (workOf.get(oid) || []).reduce((a, { m, u }) => a + (units.get(m.id) || 0) * u, 0);
    for (let t = 0; t < from; t++) alloc.push([]);
    for (let t = from; t <= H; t++) {
      const d = days[t], out: Need[] = [], usedBy = new Map<string, number>();
      let left = d.sab && mode !== 'max' ? Math.min(sunCap, mode === 'real' ? d.sabReal : mode === 'best' ? d.sabBest : d.sabFree) : mode === 'real' ? d.real : mode === 'best' ? d.best : mode === 'max' ? d.max : d.free;
      const give = (o: Objective, amount: number, row: number) => {
        if (o.steady && !(workOf.get(o.id) || []).some(({ m }) => (units.get(m.id) || 0) > 0 && available(m, t))) return; // can't start yet: nothing builds up
        let ow = Math.min(remaining(o.id), (owed.get(o.id + row) || 0) + amount);
        for (let progressed = true; progressed;) {
          progressed = false;
          const ready = (workOf.get(o.id) || []).map((x) => x.m).filter((m) => (units.get(m.id) || 0) > 0 && available(m, t))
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
      const paceShare = (o: Objective, extra: number): number => {
        const line = sharesWith.get(o.id); if (!line?.length) return shareBy(o, remaining(o.id), safeOf(o, extra));
        if (remaining(o.id) <= 0) return 0;
        // the whole line of work ahead has to fit: the pace is set by whichever due date asks the most
        return Math.max(...[o, ...line].map((x) => shareBy(o, remaining(o.id) + line.filter((y) => y.due! <= x.due!).reduce((a, y) => a + remaining(y.id), 0), safeOf(x, extra))));
      };
      const shareBy = (o: Objective, rem: number, safe: number) => {
        if (rem <= 0) return 0;
        if (t >= safe) return rem;
        let denom = 0;
        // a day further off is less certain to happen as planned, so it's counted on a little less (and work comes earlier)
        for (let j = t; j <= Math.min(safe, H); j++) denom += realW[j] * (o.steady ? 1 : keep[j - t]);
        if (safe > H) denom += (safe - H) * avgW * (o.steady ? 1 : keep[H - t]);
        return denom > 0 ? (rem * realW[t]) / denom : rem;
      };
      if (left > 0) {
        if (mode === 'max') for (const o of order) give(o, 1e9, 3);
        else {
          // needed today: the pace share, or more when the days ahead (at his usual pace) can't cover what's left
          let ahead = 0;
          const sh = order.map((o) => {
            const rem = remaining(o.id), safe = Math.min(H, safeOf(o, 0));
            let fut = 0; for (let j = t + 1; j <= safe; j++) fut += realW[j] * keep[j - t];
            const catchUp = mode === 'plan' && !o.steady ? Math.max(0, rem - Math.max(0, fut - ahead)) : 0;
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
  // deadlines lined up one after another to the same date are one job: late together, and under the same warning
  const lineOf = (o: Objective): Objective[] => {
    const seen = new Set([o.id]);
    for (let grew = true; grew;) { grew = false; for (const a of deadlineObjs) for (const b of nextOf.get(a.id) || []) if (seen.has(a.id) !== seen.has(b)) { const x = deadlineObjs.find((y) => y.id === (seen.has(a.id) ? b : a.id)); if (x && x.due === o.due) { seen.add(x.id); grew = true; } } }
    return deadlineObjs.filter((x) => seen.has(x.id));
  };
  const lines = new Map(objs.map((o) => [o.id, deadlineObjs.includes(o) ? lineOf(o) : [o]]));
  const lateLine = (x: Sim, o: Objective) => lines.get(o.id)!.some((y) => late(x, y));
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
  for (const o of deadlineObjs) if (!o.steady && diffDays(today, o.due!) <= H && late(bestSim, o)) pushAll.add(o.id); // (a steady one keeps its even pace, which already makes the date)
  let plan = simulate('plan');
  // today's plan leaves Off Duty alone; when a deadline can only still be made by using it today, the plan counts it too
  {
    const u = new Map(units0), dn = new Map(done0);
    for (const n of plan.alloc[0] || []) { u.set(n.missionId, Math.max(0, (u.get(n.missionId) || 0) - n.units)); if (!u.get(n.missionId)) dn.set(n.missionId, 0); }
    const missed = deadlineObjs.filter((o) => diffDays(today, o.due!) <= H && !late(max, o));
    if (missed.length && days[0].max > days[0].free) {
      const rest = simulate('max', 1, u, dn);
      if (missed.some((o) => late(rest, o))) { days[0].free = days[0].max; plan = simulate('plan'); }
    }
  }
  const landing: Record<string, string | null> = {};
  const warns: Warn[] = [];
  for (const o of objs) {
    if (!o.due || (!live.some((m) => m.objectiveId === o.id && isDeadlineWork(m)) && !o.dependsOn?.length)) continue;
    const d = landOf(real, o);
    landing[o.id] = d === null ? null : addDays(today, Math.max(0, d));
    if (diffDays(today, o.due) > H) continue;
    const dm = landOf(max, o);
    if (late(max, o)) warns.push({ objectiveId: o.id, title: o.title, due: o.due, lands: dm === null ? null : addDays(today, dm), kind: 'failure' });
    else if (late(bestSim, o) || (late(real, o) && lateLine(bestSim, o))) { const db = landOf(bestSim, o); warns.push({ objectiveId: o.id, title: o.title, due: o.due, lands: db === null ? null : addDays(today, db), kind: 'danger' }); }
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
      const obs = [...new Set([...lines.get(o.id)!, ...objs.filter((x) => x.dependsOn?.includes(o.id))])].filter((x) => x.due && diffDays(today, x.due) <= H);
      const lostMax = after('max', id), lostBest = after('best', id), lostReal = after('real', id);
      const fin = obs.find((ob) => !late(baseMax, ob) && late(lostMax, ob));
      if (fin) { must[id] = { kind: 'final', title: fin.title }; continue; }
      const dz = obs.find((ob) => late(baseBest, ob) || late(lostBest, ob));
      if (dz) { must[id] = { kind: 'danger', title: dz.title }; continue; }
      const ca = obs.find((ob) => late(baseReal, ob) || late(lostReal, ob));
      if (ca) must[id] = { kind: 'caution', title: ca.title };
    }
  }
  const lateIds = objs.filter((o) => o.due && diffDays(today, o.due) <= H && lateLine(real, o)).map((o) => o.id);
  const dangerIds = objs.filter((o) => o.due && diffDays(today, o.due) <= H && lateLine(bestSim, o)).map((o) => o.id);
  const replan: Forecast['replan'] = (placed) => {
    const u = new Map(units0), dn = new Map(done0);
    placed.forEach((ns, t) => { for (const n of ns) if ((u.get(n.missionId) || 0) > 0) { u.set(n.missionId, Math.max(0, u.get(n.missionId)! - n.units)); if (!u.get(n.missionId)) dn.set(n.missionId, t); } });
    return simulate('plan', placed.length, u, dn).alloc.map((needs, t) => ({ date: days[t].date, needs: placed[t] || needs }));
  };
  const v: Forecast = { today, replan, days: plan.alloc.map((needs, t) => ({ date: days[t].date, needs })), landing, warns, must, lateIds, dangerIds, horizon: days[H].date };
  memo = { k, v };
  return v;
}
