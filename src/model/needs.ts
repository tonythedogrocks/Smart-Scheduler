import type { State, Mission, Running } from './types';
import { addDays, diffDays, weekStart } from './time';
import { fixedBlocks, freeSlots, isRestDay } from './schedule';
import { exerciseCeiling, exerciseMinWeek, factor, isExercise } from './learn';
import type { Forecast, Must, Need } from './forecast';
import { blocksOn, habitsDue, isBig, isFloor, ladderDue, lastDone, logMin, perWeekDue, standsFor, weeklyTarget } from './tasks';

/** The ranking, most important first. */
export const R = { final: 1, due: 2, fit: 3, core: 4, danger: 5, coreLow: 5.5, deadline: 6, floor: 7, pace: 7.3, aimUp: 7.5, big: 8, list: 8.5, minor: 9, ahead: 10, extra: 11 };
const WEIGHT = [0, 100, 95, 92, 90, 80, 60, 50, 30, 20, 15, 2];
export const wt = (row: number) => WEIGHT[row] ?? WEIGHT[Math.floor(row)] + (WEIGHT[Math.ceil(row)] - WEIGHT[Math.floor(row)]) * (row % 1);

/** Whether a deadline that can only start after this work is done (directly or further down the line) misses at his usual pace. */
function holdsUpLate(s: State, fc: Forecast, m: Mission): boolean {
  const open = s.missions.filter((x) => !x.archived && x.kind === 'work' && !x.errand && (x.unitsLeft ?? 0) > 0), seen = new Set([m.objectiveId]);
  for (let grew = true; grew;) {
    grew = false;
    const ids = new Set(open.filter((x) => seen.has(x.objectiveId)).map((x) => x.id));
    for (const x of open) if (!seen.has(x.objectiveId) && [...(x.after || []), ...(x.afterNoWait || [])].some((a) => ids.has(a))) { seen.add(x.objectiveId); grew = true; }
  }
  return [...seen].some((id) => fc.lateIds.includes(id));
}

/** Work for a deadline that misses at his usual pace (or one that depends on it): DANGER ZONE, wherever it lands. */
export function lateTag(s: State, fc: Forecast, id: string): Must | undefined {
  const m = s.missions.find((x) => x.id === id); if (!m || m.kind !== 'work' || m.errand) return undefined;
  const ids = [m.objectiveId, ...s.objectives.filter((o) => o.dependsOn?.includes(m.objectiveId)).map((o) => o.id)];
  return ids.some((x) => fc.dangerIds.includes(x)) ? 'danger' : ids.some((x) => fc.lateIds.includes(x)) || holdsUpLate(s, fc, m) ? 'caution' : undefined;
}

/** What a day needs, each with its place in the ranking (R), and what can fill the time left over. */
export function dayNeeds(s: State, fc: Forecast, date: string, run?: Running) {
  const today = fc.today, isToday = date === today;
  const byId = new Map(s.missions.map((m) => [m.id, m]));
  const sab = isRestDay(s, date);
  const doneToday = (id: string) => s.logs.filter((l) => l.missionId === id && l.date === date && l.done);
  const unit = (m: Mission) => m.minutes * factor(s, m.id);
  const exCap = exerciseCeiling(s, today);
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
  /** Days this week for a goal done a set number of times a week (`sessions`): as far apart as they can be, last week's and
   * next week's counted, on days with room for one; closer together, or on a full day, rather than not at all. */
  const spreadDays = (m: Mission, w: string): string[] => {
    const start = m.notBefore && m.notBefore > w ? m.notBefore : w, all: string[] = [];
    for (let d = w; weekStart(d) === w; d = addDays(d, 1)) if (!isRestDay(s, d)) all.push(d);
    const on = all.filter((d) => d >= start), of = m.sessions!;
    const want = on.length < all.length ? Math.max(1, Math.round((of * on.length) / all.length)) : of;
    const done = [...new Set(s.logs.filter((l) => l.missionId === m.id && l.done).map((l) => l.date))].sort();
    const got = done.filter((d) => weekStart(d) === w), prev = done.filter((d) => d < w).pop();
    const open = on.filter((d) => d >= today && !got.includes(d) && !s.days[d]?.skipped?.includes(m.id) && !(m.skipOn || []).includes(d));
    const roomOn = new Map(open.map((d) => {
      const slots = freeSlots(fixedBlocks(s, d), 0).filter(([a, b]) => b - a >= m.minutes);
      const taken = habitsDue(s, d).reduce((a, h) => a + unit(h), 0) + s.missions.filter((x) => !x.archived && isExercise(x) && x.fitness && !(x.notBefore && d < x.notBefore))
        .reduce((a, x) => { const t = weeklyTarget(s, x, d, exCap); return a + (t > 0 && t < 7 * x.minutes && sessionDue(x, t, w, d) ? unit(x) + 2 * (x.travel || 0) : 0); }, 0);
      return [d, slots.length ? slots.reduce((a, [x, y]) => a + y - x, 0) - taken : -1];
    }));
    let top: { days: string[]; score: number[] } | null = null;
    const pick = (from: number, days: string[]) => {
      if (days.length === Math.min(open.length, Math.max(0, want - got.length))) {
        const xs = [...got, ...days].sort(), gaps = xs.map((d, i) => (i ? diffDays(xs[i - 1], d) : prev ? diffDays(prev, d) : 99));
        if (xs.length) gaps.push(diffDays(xs[xs.length - 1], addDays(xs[0], 7)));
        const score = [-days.filter((d) => roomOn.get(d)! < m.minutes).length, Math.min(...gaps), Math.min(...days.map((d) => roomOn.get(d)!))];
        const i = top ? score.findIndex((x, k) => x !== top!.score[k]) : 0;
        if (!top || (i >= 0 && score[i] > top.score[i])) top = { days, score };
        return;
      }
      for (let i = from; i < open.length; i++) pick(i + 1, [...days, open[i]]);
    };
    pick(0, []);
    return top ? (top as { days: string[] }).days : [];
  };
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
  // (one that found no room on its day is due again the next)
  if (!isToday) for (const m of s.missions) if (m.kind === 'habit' && m.everyDays) { let ld = lastDone(s, m.id); for (let d = today; d < date; d = addDays(d, 1)) if (!(m.skipOn || []).includes(d) && !s.days[d]?.skipped?.includes(m.id) && habitsDue(s, d, new Map([[m.id, ld]])).some((x) => x.id === m.id) && (!fc.laid?.[diffDays(today, d)] || fc.laid[diffDays(today, d)].has(m.id))) ld = d; last.set(m.id, ld); }
  for (const m of habitsDue(s, date, isToday ? undefined : last)) {
    if (m.perWeek && !perWeekDue(s, m, date, today, fc.laid)) continue;
    if (m.blocks) { // several blocks a day: what's left of them (none once its stand-in is done)
      const { began, ways: [[left, len]] } = blocksOn(s, m, date, run), other = s.missions.some((x) => standsFor(x).includes(m.id) && (doneToday(x.id).length || run?.missionId === x.id));
      if (left && !(other && !began) && (!sab || m.perWeek)) add(m, m.bigGoal ? R.big : m.core ? R.core : R.floor, 1, left * len);
      continue;
    }
    if (doneToday(m.id).length || run?.missionId === m.id) continue;
    if (m.fitness) add(m, R.fit, 1, unit(m));
    else if (m.bigGoal) { if (!sab) add(m, R.big, 1, unit(m)); }
    else if (isFloor(m)) { if (m.core) add(m, coreAbove(m) ? R.core : R.coreLow, 1, unit(m)); else if (!sab) add(m, R.floor, 1, unit(m)); }
    else if (m.notFloor) add(m, R.due, 1, unit(m)); else if (!sab) add(m, R.minor, 1, unit(m));
  }
  // weekly lists: as many blocks as the day has room for, in their order
  for (const o of s.objectives) if (o.ladder) ladderDue(s, o.ladder, date, today, fc.laid, run?.missionId).forEach(({ id, up }, i) => {
    const m = byId.get(id); if (!m || m.archived) return;
    const had = needs.length; add(m, up ? R.aimUp : R.list, 1, unit(m)); if (needs.length > had) needs[had].ord = i + 1;
  });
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
    const tag = isToday ? fc.must[m.id]?.kind ?? (lateTag(s, fc, m.id) && 'caution') : lateTag(s, fc, m.id);
    // on a rest day, deadline work is only there because it's what saves a deadline even at his best pace: DANGER ZONE
    // (CAUTION work ranks above the floor; work that's on pace right below it)
    const row = n.row === 5 ? R.ahead : tag === 'final' ? R.final : tag === 'danger' || sab ? R.danger : tag === 'caution' ? R.deadline : R.pace;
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
      if (isToday && (lateTag(s, fc, m.id) === 'danger' || fc.must[m.id]?.kind === 'danger' || fc.must[m.id]?.kind === 'final')) {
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
    if (m.sessions) min = !todayDone && run?.missionId !== m.id && spreadDays(m, ws).includes(date) ? u1 : 0;
    if (min >= Math.min(15, u1) * 0.6) {
      const units = m.kind === 'work' ? Math.max(1, Math.round(min / u1)) : 1;
      const len = m.kind === 'work' ? units * u1 : Math.max(Math.min(u1, capOf(m)), Math.round(min / 5) * 5);
      if (m.kind !== 'work' && m.sessionMax && len > m.sessionMax) { const n = Math.ceil(len / m.sessionMax); for (let i = 0; i < n; i++) add(m, m.rank ?? (m.fitness ? R.fit : isBig(m) ? R.big : R.minor), 1, len / n); }
      else add(m, m.rank ?? (m.fitness ? R.fit : isBig(m) ? R.big : R.minor), units, len + 2 * (m.travel || 0));
    }
    if (!isExercise(m) && !m.sessions && !m.rank) extra.push(m);
  }

  return { needs, extra, pre, exCap, unit, unitsLeftNow, capOf, sessionDue };
}
