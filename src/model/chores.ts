import type { State, Mission } from './types';
import { addDays, dateOf, diffDays, minsOf } from './time';
import { fixedBlocks, freeSlots } from './schedule';
import { round5 } from './tasks';

/** Days between runs of a repeating chore: the mission's setting until there are 2 real gaps to learn from. */
function choreInterval(s: State, m: Mission): { days: number; learned: boolean } {
  const ends = [...new Set(s.logs.filter((l) => l.missionId === m.id && l.done && l.step === (m.steps?.length || 1) - 1).map((l) => l.date))].sort();
  if (m.lastAt && !ends.includes(m.lastAt)) ends.push(m.lastAt), ends.sort();
  const gaps = ends.slice(1).map((d, i) => diffDays(ends[i], d)).filter((g) => g > 0);
  if (gaps.length < 2) return { days: m.everyDays || 7, learned: false };
  const recent = gaps.slice(-6);
  return { days: Math.max(1, Math.round(recent.reduce((a, b) => a + b, 0) / recent.length)), learned: true };
}
function choreLast(s: State, m: Mission): string | null {
  let d = m.lastAt || null;
  for (const l of s.logs) if (l.missionId === m.id && l.done && l.step === (m.steps?.length || 1) - 1 && (!d || l.date > d)) d = l.date;
  return d;
}
/** Date the chore is next needed, or null if it has never been done or dated. */
export function choreDue(s: State, m: Mission): string | null {
  const last = choreLast(s, m);
  const due = last ? addDays(last, choreInterval(s, m).days) : null;
  // asked for sooner (and not done since)
  if (m.dueBy && (!last || last < m.dueBy) && (!due || m.dueBy < due)) return m.dueBy;
  return due;
}

/** Does this chore come up on this (later) day? `rest`: the steps left of a load already going. */
export function choreComesUp(s: State, m: Mission, date: string, now: number, steps: { at: number; min: number }[], rest?: { at: number; min: number }[]): boolean {
  const today = dateOf(now);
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
