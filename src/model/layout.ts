import type { State, Mission, Evt, Running } from './types';
import { addDays, dateOf, diffDays, minsOf, weekday, weekStart } from './time';
import { bedPrepFor, eatingNow, eventsOn, fixedBlocks, freeSlots, isRestDay, isTrip, nightBefore, tripsHome, sunTimes, wakeFor, type Block } from './schedule';
import { bucketOf, DELAY_KEEP, factor, isExercise, liveRun, realMisses, successOdds } from './learn';
import { choreComesUp, choreDue } from './chores';
import type { Forecast, Must, Need } from './forecast';
import { dayNeeds, lateTag, R, wt } from './needs';
import { blocksOn, describeUnits, detailOf, habitsDue, isBig, isFloor, logMin, nextLabels, perWeekDue, rotationAt, round5, standsFor, weeklyTarget } from './tasks';

/**
 * How a day gets planned. No levels: the whole free day is filled, most important work first.
 *
 * What (the ranking):
 *   see R in needs.ts: FINAL SHOT, due today, fitness, core floor, DANGER ZONE, CAUTION, the rest of the floor, deadline work
 *   that's on pace, big goals up to their weekly targets, weekly lists, smaller goals, getting ahead, anything beyond targets.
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
  must?: Must;
  block?: Block;
}
export const GRACE = 5;

const hash = (str: string) => { let h = 2166136261; for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619); return h >>> 0; };

/** What today's plan depends on: when any of it changes, the day is re-planned (time passing alone doesn't). */
declare const __BUILD__: number;
/** This copy's app version: a plan made by a different version is rebuilt. */
const APP_BUILD = typeof __BUILD__ === 'number' ? __BUILD__ : 0;

export function planSig(s: State, date: string): string {
  const { plan, t, ft, misses, ...d } = s.days[date] || {};
  const ms = JSON.stringify(s.missions.filter((m) => !m.archived).map(({ unitsLeft, doneAt, t: _t, ...rest }) => rest));
  return String(hash(JSON.stringify([d, eventsOn(s, date).map((e) => [e.id, e.start, e.end, e.travel, e.travelBack]), realMisses(s, date).length, s.settingsT || 0, ms, APP_BUILD, ...(s.settings.nights ? [wakeFor(s, date), bedPrepFor(s, date)] : [])])));
}

/** Lay a day out on the clock: fixed blocks, then the day's needs in ranking order into their best times. */
/** Today's plan, plus (when it was needed) how much later tonight's bedtime moved and for what. */
export type DayPlan = PlanItem[] & { sleepShift?: number; sleepShiftFor?: string };

const COUNT_DAYS = 7; // how many days ahead are counted from the real schedule; past that, the forecast's guess does
const settledOf = new WeakMap<Forecast, { s: State; at: number; placed: Need[][]; laid: Set<string>[] }>();
/** The forecast for a later day, counted from what the schedules before it really hold (not from the guess of what fits). */
function settled(s: State, fc: Forecast, date: string, now: number): Forecast {
  const at = round5(minsOf(now)), kinds = new Map(s.missions.map((m) => [m.id, m.kind]));
  let had = settledOf.get(fc);
  if (!had || had.s !== s || had.at !== at) settledOf.set(fc, had = { s, at, placed: [], laid: [] });
  const upTo = Math.min(diffDays(fc.today, date), COUNT_DAYS), from = (n: number) => (n ? { ...fc, days: fc.replan(had!.placed.slice(0, n)), laid: had!.laid.slice(0, n) } : fc);
  for (let t = had.placed.length; t < upTo; t++) {
    const plan = layoutOn(s, from(t), addDays(fc.today, t), now);
    had.laid.push(new Set(plan.filter((i) => i.missionId).map((i) => i.missionId!)));
    had.placed.push(plan.filter((i) => i.missionId && kinds.get(i.missionId) === 'work' && !i.done && !i.running)
    .map((i) => ({ missionId: i.missionId!, units: i.units || 0, min: i.end - i.start, baseMin: i.baseMin || 0, row: R.danger })));
  }
  return from(upTo);
}

/** Lay a day out, a later one counting from the days before it. */
export function layoutDay(s: State, fc: Forecast, date: string, now: number): DayPlan {
  return layoutOn(s, date > fc.today ? settled(s, fc, date, now) : fc, date, now);
}

/**
 * Lay a day out. If something from the top of the ranking (FINAL SHOT, due today, fitness, core floor, DANGER ZONE)
 * doesn't fit, bedtime (and the next wake-up) may move up to an hour later to make room: never shorter sleep, only when
 * the next morning allows it, at most twice a week.
 */
/** Tonight's bedtime routine still waiting 5 minutes past its time: when it can start now (after a running timer; it never moves bedtime itself). */
function routineWaits(s: State, date: string, home: number, now: number): number {
  const nm = minsOf(now), fixed = fixedBlocks(s, date, home), bed = fixed.find((b) => b.key === 'f:bed'), sleep = fixed.find((b) => b.key === 'f:sleep'), run = liveRun(s, now);
  if (s.days[date]?.bedtime || !bed || !sleep || bed.start + GRACE > nm) return 0;
  const free = run ? Math.max(nm, minsOf(run.startedAt) + run.plannedMin * factor(s, run.missionId)) : nm;
  return Math.min(Math.ceil(free / 5) * 5, sleep.start - (bed.end - bed.start));
}

function layoutOn(s: State, fc: Forecast, date: string, now: number): DayPlan {
  if (s.settings.nights) { // (planned nights are already as late as they can be)
    // tasks away from home come before the bedtime routine; one that only fits later moves the routine to when he's back
    const kept = date === fc.today && s.days[date]?.plan?.sig === planSig(s, date), back = date < fc.today ? undefined : tripsHome(s, date, kept);
    const home = date === fc.today ? Math.max(back!, routineWaits(s, date, back!, now)) : back;
    const plan = layoutWhole(s, fc, date, now, home) as DayPlan;
    if (kept || date < fc.today) return plan;
    const lost = (p: PlanItem[]) => ((p as any).missing as string[] || []).filter((id) => isTrip(s.missions.find((m) => m.id === id))).length;
    if (!lost(plan)) return plan;
    const bed = plan.find((i) => i.key === 'f:bed'), sleep = plan.find((i) => i.key === 'f:sleep');
    if (bed && sleep) for (let t = Math.ceil((bed.start + 30) / 30) * 30; t <= sleep.start - (bed.end - bed.start); t += 30) {
      const got = layoutWhole(s, fc, date, now, t) as DayPlan;
      if (lost(got) < lost(plan)) return got;
    }
    return plan;
  }
  const base = layoutWhole(s, fc, date, now) as DayPlan;
  const missing = (base as any).missing as string[] | undefined;
  if (!missing?.length || s.days[date]?.sleepShift !== undefined || date < fc.today) return base;
  if (date === fc.today && (s.running || s.days[date]?.plan?.sig === planSig(s, date))) return base;
  const ws = weekStart(date);
  let used = 0; for (let d = ws; weekStart(d) === ws; d = addDays(d, 1)) if (d !== date && s.days[d]?.sleepShift) used++;
  if (used >= 2) return base;
  const next = addDays(date, 1), normalWake = wakeFor(s, next);
  const title = s.missions.find((m) => m.id === missing[0])?.title || '';
  for (let shift = 15; shift <= 60; shift += 15) {
    const s2: State = { ...s, days: { ...s.days, [date]: { ...(s.days[date] || {}), sleepShift: shift, sleepShiftFor: title } }, updatedAt: -1 };
    if (wakeFor(s2, next) !== normalWake + shift) break; // the next morning doesn't allow it
    const got = layoutWhole(s2, fc, date, now) as DayPlan;
    if (!((got as any).missing as string[]).length) { got.sleepShift = shift; got.sleepShiftFor = title; return got; }
  }
  return base;
}

let wholeMemo = new Map<string, PlanItem[]>(), wholeOf: State | null = null;
/** What a day needs, worked out once for all the arrangements tried on it (each gets its own copy). */
const needsMemo = new WeakMap<Forecast, { s: State; at: number; k: string; v: ReturnType<typeof dayNeeds> }>();
function needsOn(s: State, fc: Forecast, date: string, run?: Running): ReturnType<typeof dayNeeds> {
  const k = `${date}|${run ? `${run.missionId}|${run.startedAt}|${run.units}` : ''}`;
  let had = needsMemo.get(fc);
  if (!had || had.s !== s || had.at !== s.updatedAt || had.k !== k) needsMemo.set(fc, had = { s, at: s.updatedAt, k, v: dayNeeds(s, fc, date, run) });
  return { ...had.v, needs: [...had.v.needs], extra: [...had.v.extra], pre: new Map(had.v.pre) };
}

/** A copy of a plan, with what it noted about tasks that didn't fit. */
const clone = (p: PlanItem[]) => Object.assign(p.map((i) => ({ ...i })), { missing: (p as any).missing });

/**
 * A task that has to be one unbroken block can find the day cut up by shorter ones. Then its time is set first and the
 * rest is arranged around it: at the time that costs the other tasks least, and never one that ranks above it.
 * If it still can't fit, a task that stands in for it (`insteadOf`) goes in.
 */
function layoutWhole(s: State, fc: Forecast, date: string, now: number, home?: number): PlanItem[] {
  let plan = layoutCore(s, fc, date, now, [], [], home);
  if (date < fc.today || !(s.missions.some((m) => (m.whole || m.insteadOf) && !m.archived) || Object.keys(fc.must).length)) return plan;
  if (date === fc.today && s.days[date]?.plan?.sig === planSig(s, date)) return plan;
  if (s.updatedAt >= 0 && wholeOf !== s) { wholeOf = s; wholeMemo = new Map(); }
  const k = `${s.updatedAt}|${date}|${fc.today}|${date === fc.today ? round5(minsOf(now)) : ''}|${home ?? ''}`, known = s.updatedAt >= 0 ? wholeMemo.get(k) : undefined;
  if (known) return clone(known);
  const { needs } = needsOn(s, fc, date, date === fc.today ? liveRun(s, now) : undefined);
  const rowOf = (id: string) => Math.min(R.extra, ...needs.filter((n) => n.missionId === id).map((n) => n.row), ...(s.missions.some((m) => m.id === id && m.kind === 'chore') ? [R.due] : []));
  const mins = (items: PlanItem[]) => { const t = new Map<string, number>(); for (const i of items) if (i.missionId && !i.done) t.set(i.missionId, (t.get(i.missionId) || 0) + i.end - i.start); return t; };
  const holds: { id: string; at: number }[] = []; // times set first
  for (const n of needs) {
    if (!s.missions.find((m) => m.id === n.missionId)?.whole || plan.some((i) => i.missionId === n.missionId && !i.done)) continue;
    const had = mins(plan);
    let top: { items: PlanItem[]; cost: number; at: number } | null = null;
    // each stretch the fixed day leaves long enough: both ends of it, and every half hour between
    const ats = new Set(freeSlots(fixedBlocks(s, date, home), date === fc.today ? round5(minsOf(now)) : 0).filter(([x, y]) => y - x >= n.min)
      .flatMap(([x, y]) => [round5(x), Math.floor((y - n.min) / 5) * 5, ...Array.from({ length: 48 }, (_, i) => i * 30).filter((a) => a > x && a + n.min < y)]));
    for (const at of [...ats].sort((a, b) => a - b)) {
      const items = layoutCore(s, fc, date, now, [...holds, { id: n.missionId, at }], [], home);
      const got = mins(items);
      if (!got.has(n.missionId)) continue;
      let cost = 0;
      for (const [id, was] of had) { const lost = was - (got.get(id) || 0); if (lost > 0) cost += rowOf(id) < n.row ? 1e9 : lost * wt(rowOf(id)); }
      if (cost < 1e9 && (!top || cost < top.cost)) top = { items, cost, at };
    }
    if (top) { plan = top.items; holds.push({ id: n.missionId, at: top.at }); }
  }
  // what still isn't on the plan (no room, or skipped): its stand-in goes in, at its own rank; if that doesn't fit either, its own stand-in
  const has = (id: string) => plan.some((i) => i.missionId === id), also: Mission[] = [], due = new Set(needs.map((n) => n.missionId));
  for (const id of s.days[date]?.skipped || []) due.add(id);
  for (;;) {
    const open = s.missions.filter((m) => m.insteadOf && !m.archived && (!m.notBefore || date >= m.notBefore) && (!m.notAfter || date <= m.notAfter) && (!m.days || m.days.includes(weekday(date)))
      && (!m.perWeek || perWeekDue(s, m, date, fc.today, fc.laid)) && !also.includes(m) && !due.has(m.id) && !has(m.id) && !(m.skipOn || []).includes(date) && !s.days[date]?.skipped?.includes(m.id) && standsFor(m).some((id) => due.has(id)) && !standsFor(m).some(has));
    const next = open.filter((m) => !standsFor(m).some((id) => open.some((x) => x.id === id)));
    if (!next.length) break;
    also.push(...next);
    const got = layoutCore(s, fc, date, now, holds, also, home);
    plan = got.length ? got : layoutCore(s, fc, date, now, [], also, home);
  }
  // a small habit moves into a gap FINAL SHOT and DANGER ZONE work can't use, when that makes room for more of it,
  // or when it would sit between two pieces of the same deadline work (what's done or running counts as a piece)
  const urgent = new Set(needs.filter((n) => (n.row === R.final || n.row === R.danger) && s.missions.some((m) => m.id === n.missionId && m.kind === 'work')).map((n) => n.missionId));
  const rush = (t: Map<string, number>) => [...urgent].reduce((a, id) => a + (t.get(id) || 0), 0);
  const unitOf = (id: string) => (s.missions.find((m) => m.id === id)?.minutes || 0) * factor(s, id);
  const between = (p: PlanItem[], h: { id?: string; start: number; end: number }): string | undefined => {
    const rest = p.filter((i) => i.missionId !== h.id && i.end > i.start);
    const a = rest.filter((i) => i.end <= h.start + 1).sort((x, y) => y.end - x.end)[0], b = rest.filter((i) => i.start >= h.end - 1).sort((x, y) => x.start - y.start)[0];
    return a?.missionId && a.missionId === b?.missionId && h.start - a.end <= 20 && b.start - h.end <= 20 && (fc.must[a.missionId] || a.running) && s.missions.some((m) => m.id === a.missionId && m.kind === 'work') ? a.missionId : undefined;
  };
  if (urgent.size || Object.keys(fc.must).length) for (const small of plan.filter((i) => i.kind === 'mission' && !i.done && !i.running && i.end - i.start <= 30 && !holds.some((h) => h.id === i.missionId))) {
    const m = s.missions.find((x) => x.id === small.missionId)!, len = small.end - small.start;
    if (m.kind !== 'habit' || m.travel || m.rightAfter || m.steps?.length) continue;
    const had = mins(plan), open = freeSlots(fixedBlocks(s, date, home), date === fc.today ? round5(minsOf(now)) : 0);
    const gaps = plan.filter((i) => i.kind === 'mission').reduce((g, i) => g.flatMap(([a, b]) => (i.end <= a || i.start >= b ? [[a, b]] : [[a, i.start], [i.end, b]]) as [number, number][]), open);
    const split = between(plan, { id: m.id, start: small.start, end: small.end }), least = Math.min(...[...urgent, ...(split ? [split] : [])].map(unitOf));
    if (!split && !urgent.size) continue;
    const ats = [...new Set([...gaps.map(([a]) => round5(a)), ...open.map(([, b]) => Math.floor((b - len) / 5) * 5)])].filter((a) => open.some(([x, y]) => a >= x && a + len <= y));
    let top: { items: PlanItem[]; more: number; at: number; spare: boolean } | null = null;
    for (const at of ats) {
      const items = layoutCore(s, fc, date, now, [...holds, { id: m.id, at }], also, home), got = mins(items), more = rush(got) - rush(had);
      if (more < (split ? 0 : 5) || [...had].some(([id, was]) => !urgent.has(id) && (got.get(id) || 0) < was) || (split && between(items, { id: m.id, start: at, end: at + len }))) continue;
      const spare = open.some(([x, y]) => at >= x && at + len <= y && y - x < least); // a gap too short for even one step of that work
      if (!top || more > top.more || (more === top.more && (spare !== top.spare ? spare : Math.abs(at - small.start) < Math.abs(top.at - small.start)))) top = { items, more, at, spare };
    }
    if (top) { plan = top.items; holds.push({ id: m.id, at: top.at }); }
  }
  if (s.updatedAt >= 0) wholeMemo.set(k, clone(plan));
  return plan;
}

function layoutCore(s: State, fc: Forecast, date: string, now: number, holds: { id: string; at: number }[] = [], also: Mission[] = [], home?: number): PlanItem[] {
  const flex = eventsOn(s, date).find((e) => e.leaveWindow);
  if (flex) return flexDay(s, fc, date, now, flex);
  const today = fc.today, isToday = date === today, tIdx = diffDays(today, date);
  const fixed = fixedBlocks(s, date, home);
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
  // the bedtime routine is running past its time (last night's too, after midnight)
  if (isToday) for (const [key, d] of [['f:bed', date], ['f:y:bed', addDays(date, -1)]]) {
    const r = s.days[d]?.bedtime, b = fixed.find((x) => x.key === key); if (!r || r.end !== undefined || !b || now - r.start > 3 * 3600000) continue;
    if (b.end <= nowMin) { b.end = Math.floor(nowMin / 5) * 5 + 5; for (const o of fixed) if (o.kind === 'offduty' && o.start >= b.start && o.start < b.end) o.start = Math.min(o.end, b.end); }
  }
  const eating = isToday ? eatingNow(s, date, nowMin) : null;
  if (eating) { const mb = fixed.find((b) => b.kind === 'meal' && b.meal === eating); if (mb && mb.end < round5(nowMin)) { mb.end = round5(nowMin); for (const o of fixed) if (o.kind === 'offduty' && o.start >= mb.start && o.start < mb.end) o.start = Math.min(o.end, mb.end); } }
  const byId = new Map(s.missions.map((m) => [m.id, m]));
  const items: PlanItem[] = fixed.map((b) => ({ key: b.key, start: b.start, end: b.end, title: b.title, sub: b.sub, kind: 'fixed' as const, block: b, past: (b.kind === 'note' ? b.start + 60 : b.end) <= nowMin && !(morningOpen && b.key === 'f:morning') }));
  const tagOf = (id: string, row?: number): PlanItem['must'] => fc.must[id]?.kind ?? lateTag(s, fc, id) ?? (row === R.final || row === R.danger ? 'danger' : undefined);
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
  /** Try something with Off Duty's free time open too; what's left of it closes again right after (only FINAL SHOT work may use it). */
  const offB = fixed.find((b) => b.kind === 'offduty');
  let offFree: [number, number][] = offB && offB.end - Math.max(offB.start, round5(nowMin)) >= 5 ? [[Math.max(offB.start, round5(nowMin)), offB.end]] : [];
  const inOffDuty = <T,>(go: () => T): T => {
    slots = [...slots, ...offFree];
    const out = go(), inside = ([x, y]: [number, number]) => !!offB && x >= offB.start && y <= offB.end;
    offFree = slots.filter(inside); slots = slots.filter((x) => !inside(x));
    return out;
  };
  const open = isToday ? s.days[date]?.open : undefined;
  if (open) carve(open[0], open[1] - open[0]);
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
  // (the bedtime routine has moved onto something planned: the evening is planned around it)
  const bedNow = isToday ? fixed.find((b) => b.key === 'f:bed') : undefined, pushed = !!bedNow && !!s.settings.nights && !s.days[date]?.bedtime && !!saved?.items.some((p) => p.start < bedNow.end && bedNow.start < p.end);
  if (saved && !overrun && !pushed && saved.sig === planSig(s, date)) {
    const gone = (id: string) => { const m = byId.get(id); return !m || m.archived || (m.kind === 'work' && (m.unitsLeft ?? 0) <= 0); };
    for (const p of saved.items) if (!gone(p.missionId) && !items.some((i) => i.key === p.key && (i.done || i.running))) items.push({ ...p, kind: 'mission', ...(tagOf(p.missionId) ? { must: tagOf(p.missionId) } : {}) });
    rename(new Map());
    return finish(items, isToday, nowMin);
  }

  const sab = isRestDay(s, date);
  const { needs, extra, pre, exCap, unit, unitsLeftNow, capOf, sessionDue } = needsOn(s, fc, date, run);
  for (const m of also) needs.push({ missionId: m.id, units: 1, min: Math.round(unit(m)), baseMin: m.minutes, row: m.bigGoal ? R.big : m.core ? R.core : R.floor });

  // sessions he added to the day himself: they rank with the task they go with, and come after its first block
  const addOns = (s.days[date]?.addOns || []).map((id) => byId.get(id)!).filter((m) => m?.addOnTo && !m.archived && run?.missionId !== m.id && !s.days[date]?.skipped?.includes(m.id) && !items.some((i) => i.missionId === m.id && i.done));
  const hostIds = (m: Mission) => { const sub = also.filter((x) => m.addOnTo!.includes(x.id)).map((x) => x.id); return sub.length ? sub : m.addOnTo!; }; // (its stand-in, when that's what the day has)
  const hosts = (m: Mission) => items.filter((i) => m.addOnTo!.includes(i.missionId!)).sort((a, b) => a.end - b.end);
  for (const m of addOns) {
    needs.push({ missionId: m.id, units: 1, min: Math.round(unit(m)), baseMin: m.minutes, row: needs.find((n) => hostIds(m).includes(n.missionId))?.row ?? R.floor });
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
    const night = m.workout ? nightBefore(s, addDays(date, 1)) : null; // a hard workout is over well before bed (the trip home may come after)
    const bedR = s.settings.nights && isTrip(m) ? fixed.find((b) => b.key === 'f:bed') : undefined; // home for good before the bedtime routine
    let lo = 0, hi = night ? night.inBed - s.settings.nights!.workoutGap + (m.travel || 0) : 1e9;
    if (bedR) hi = Math.min(hi, bedR.start);
    if (m.daylight && sun) { lo = Math.ceil(sun[0] / 5) * 5; hi = Math.floor(sun[1]); }
    if (m.window) { lo = Math.max(lo, m.window[0]); hi = Math.min(hi, m.window[1]); }
    lo = Math.max(lo, s.days[date]?.notBefore?.[m.id] ?? 0); // this day only: not before a set time
    const o = s.objectives.find((x) => x.id === m.objectiveId);
    if (o?.due === date) { const ex = eventsOn(s, date).filter((e) => e.kind === 'exam'); if (ex.length) hi = Math.min(hi, ...ex.map((e) => e.start - e.travel)); }
    for (const it of items) if (it.missionId && allDeps(m.id).has(it.missionId)) lo = Math.max(lo, it.end);
    if (m.addOnTo) lo = Math.max(lo, hosts(m)[0]?.end ?? 1e9);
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
  /** A task done in several blocks: all of them, as far apart as the free time allows (they touch only when they have to),
   * with a session he added somewhere after the first. All or none, unless he already started today. */
  const placeBlocks = (m: Mission, n: Need): boolean => {
    const { began, ways } = blocksOn(s, m, date, run), L = limits(m), extra = addOns.find((x) => x.addOnTo!.includes(m.id) && !items.some((i) => i.missionId === x.id));
    const lastEnd = Math.max(-1, ...items.filter((i) => i.missionId === m.id).map((i) => i.end));
    const startsFor = (len: number) => slots.flatMap(([x, y]) => { const out: number[] = []; for (let a = round5(Math.max(x, L.lo)); a + len <= Math.min(y, L.hi); a += 5) if (!L.forbid.some(([f0, f1]) => a < f1 && f0 < a + len)) out.push(a); return out; });
    /** Starts for these lengths in this order, with the gaps as even and as long as they go (short gaps cost the most). */
    const spread = (lens: number[]): { at: number[]; cost: number } | null => {
      const starts = lens.map(startsFor), cost: number[][] = [], from: number[][] = [], price = (gap: number) => 1 / (gap + 10);
      for (let k = 0; k < lens.length; k++) {
        cost.push([]); from.push([]);
        starts[k].forEach((a, i) => {
          let c = Infinity, f = -1;
          if (!k) c = lastEnd >= 0 ? price(Math.max(0, a - lastEnd)) : 0;
          else for (let j = 0; j < starts[k - 1].length; j++) {
            const gap = a - starts[k - 1][j] - lens[k - 1]; if (gap < 0) break;
            const x = cost[k - 1][j] + price(gap); if (x < c) { c = x; f = j; }
          }
          cost[k].push(c); from[k].push(f);
        });
      }
      const last = cost[lens.length - 1]; let i = -1;
      last?.forEach((c, j) => { if (c < Infinity && (i < 0 || c < last[i] - 1e-12)) i = j; });
      if (i < 0) return null;
      const out = { at: [] as number[], cost: last[i] };
      for (let k = lens.length - 1; k >= 0; k--) { out.at.unshift(starts[k][i]); i = from[k][i]; }
      return out;
    };
    const el = extra ? Math.round(unit(extra)) : 0;
    const put = (count: number, len: number, withExtra: boolean): boolean => {
      let top: { at: number[]; cost: number; j: number } | null = null;
      for (let j = withExtra ? (began ? 0 : 1) : count; j <= count; j++) {
        const lens = Array<number>(count).fill(len); if (withExtra) lens.splice(j, 0, el);
        const got = spread(lens); if (got && (!top || got.cost < top.cost)) top = { ...got, j };
      }
      if (!top) return false;
      const { at, j } = top;
      at.forEach((a, k) => {
        const mine = !(withExtra && k === j), t = mine ? m : extra!, l = mine ? len : el;
        placeAt(t, a, l, 1, n.row); const it = items[items.length - 1]; if (mine) it.baseMin = len;
      });
      return true;
    };
    const go = (withExtra: boolean) => ways.some(([count, len]) => put(count, len, withExtra));
    if (extra && go(true)) return true;
    // no room for all of it with the added session: that takes the place of one block
    if (extra && ways.some(([count, len]) => count > 1 && put(count - 1, len, true))) return true;
    if (go(false)) return true;
    if (began) for (let count = ways[0][0] - 1; count > 0; count--) if (put(count, ways[0][1], !!extra) || put(count, ways[0][1], false)) return true;
    return false;
  };
  // regret: how much a task loses if it can't have its best time of day
  const regret = (n: Need) => { const m = byId.get(n.missionId)!; const r = openBuckets.map((b) => odds.rate(typeOf(m), b)).sort((a, b) => b - a); return (r[0] || 0) - (r[1] ?? 0); };
  const queue = [...needs].sort((a, b) => wt(b.row) + (byId.get(b.missionId)?.priority || 0) - wt(a.row) - (byId.get(a.missionId)?.priority || 0) || (a.ord || 0) - (b.ord || 0) || regret(b) - regret(a));
  for (const hold of holds) {
    const i = queue.findIndex((n) => n.missionId === hold.id), m = byId.get(hold.id)!, L = limits(m);
    const at = hold.at, end = at + (queue[i]?.min ?? 0);
    if (i >= 0 && at >= L.lo && end <= L.hi && slots.some(([x, y]) => x <= at && end <= y) && !L.forbid.some(([a, b]) => at < b && a < end)) { const [n] = queue.splice(i, 1); placeAt(m, at, n.min, n.units, n.row); }
    else return [];
  }
  let chores = false; // chore steps are due-today work: on the clock right after FINAL SHOT work
  while (queue.length) {
    const i = Math.max(0, queue.findIndex((n) => [...allDeps(n.missionId), ...(byId.get(n.missionId)?.withTrip ? [byId.get(n.missionId)!.withTrip!] : []), ...(byId.get(n.missionId)?.rightAfter ? [byId.get(n.missionId)!.rightAfter!] : []), ...(byId.get(n.missionId)?.addOnTo ? hostIds(byId.get(n.missionId)!) : [])].every((d) => !queue.some((q) => q.missionId === d))));
    let n = queue.splice(i, 1)[0];
    if (!chores && n.row > R.final) { placeChores(); chores = true; }
    const m = byId.get(n.missionId)!;
    if (m.blocks) { if (!placeBlocks(m, n)) unplaced.add(m.id); continue; }
    if (m.addOnTo && items.some((i) => i.missionId === m.id)) continue; // went in with the blocks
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
      got = inOffDuty(() => { const g = best(m, n.min, n.row); if (g) placeAt(m, g.a, n.min, n.units, n.row); return g; });
      if (got) continue;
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
      const piece = () => { for (let u = left; u >= 1 && u * per >= 15; u--) { const g = best(m, Math.round(u * per), n.row); if (g) { placeAt(m, g.a, Math.round(u * per), u, n.row); left -= u; return true; } } return false; };
      ok = piece() || (n.row === R.final && inOffDuty(piece));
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
        // and work that's on pace stops at its share (finishing a few days early): only a late deadline takes all the time left
        if (m.kind === 'work' && !isBig(m) && !m.errand && s.objectives.find((o) => o.id === m.objectiveId)?.due && !fc.must[m.id] && !lateTag(s, fc, m.id)) continue;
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
  joinTouching(items, (id) => byId.get(id)?.kind === 'work', (id) => !!byId.get(id)?.blocks); // pieces of the same work join across empty time under 20 min
  rename(pre);
  const out = finish(items, isToday, nowMin);
  (out as any).missing = [...new Set(needs.filter((n) => n.row <= R.danger && !items.some((i) => i.missionId === n.missionId)).map((n) => n.missionId))];
  return out;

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
      if (!isToday && !choreComesUp(s, m, date, now, steps, carried ? steps.filter((_, i) => !doneAt.has(i)) : undefined)) continue;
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
export function joinTouching(items: { key: string; kind?: string; missionId?: string; start: number; end: number; units?: number; min?: number; baseMin?: number; step?: number; done?: boolean; running?: boolean; must?: PlanItem['must'] }[], work?: (id: string) => boolean, apart?: (id: string) => boolean) {
  const open = (x: (typeof items)[number]) => !!x.missionId && !apart?.(x.missionId) && !x.done && !x.running && x.step === undefined && x.kind !== 'fixed';
  for (const a of [...items].sort((x, y) => x.start - y.start)) {
    if (!items.includes(a) || !open(a)) continue;
    let reach = a.end; // where its last piece really ended: joining closes the small gaps, so the joined block ends sooner
    const next = () => items.find((y) => y !== a && open(y) && y.missionId === a.missionId && y.start >= reach && y.start - reach < (a.units && y.units && a.key.startsWith('m:') && work?.(a.missionId!) ? 20 : 5) && !items.some((z) => z !== a && z !== y && z.start < y.start && z.end > reach));
    for (let b = next(); b; b = next()) {
      reach = b.end; a.end += b.end - b.start; a.units = (a.units || 0) + (b.units || 0); a.min = (a.min || 0) + (b.min || 0); a.baseMin = (a.baseMin || 0) + (b.baseMin || 0);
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
    const items = layoutOn(at(t), fc, date, now);
    const fl = items.find((i) => i.block?.evtId === flex.id && i.block.kind === 'event');
    const mealOut = items.some((i) => i.block?.kind === 'note' && i.block.meal && fl && i.start < fl.start && !flex.meals?.includes(i.block.meal));
    const ok = !mealOut && floor.every((id) => items.some((i) => i.missionId === id)) && Object.keys(fc.must).every((id) => items.some((i) => i.missionId === id));
    if (ok || t + 15 > hi) return items;
  }
  return layoutOn(at(hi), fc, date, now);
}

/** First start today at or after `fromMin` with `len` free minutes, around fixed blocks and today's planned blocks. */
export function nextGap(s: State, date: string, fromMin: number, len: number): number | null {
  let slots = freeSlots(fixedBlocks(s, date), round5(fromMin));
  for (const p of s.days[date]?.plan?.items || []) slots = slots.flatMap(([a, b]) => (p.end <= a || p.start >= b ? [[a, b]] : [[a, p.start], [p.end, b]]).filter(([x, y]) => y - x >= 5) as [number, number][]);
  const g = slots.find(([a, b]) => b - a >= len);
  return g ? g[0] : null;
}
