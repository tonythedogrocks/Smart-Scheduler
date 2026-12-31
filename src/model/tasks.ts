import type { State, Mission } from './types';
import { addDays, diffDays, weekStart, weekday } from './time';
import { isRestDay } from './schedule';

/** What a task is, how it's named, and when it's due. */
export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
export const round5 = (x: number) => Math.ceil(x / 5) * 5;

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
export const detailOf = (s: State, m: Mission, skip = 0) => (m.rotation?.length ? [rotationAt(s, m, skip).detail, m.note].filter(Boolean).join('\n\n') : m.note);

export function lastDone(s: State, id: string, before?: string): string | null {
  let d: string | null = null;
  for (const l of s.logs) if (l.missionId === id && l.done && (!before || l.date < before) && (!d || l.date > d)) d = l.date;
  return d;
}
/** The floor: daily routines (not the longer forms), every day. */
export const isFloor = (m: Mission) => m.kind === 'habit' && !m.notFloor && !m.bigGoal && m.minLevel <= 4;
/** The tasks this one stands in for. */
export const standsFor = (m: Mission): string[] => (m.insteadOf ? [m.insteadOf].flat() : []);
/** Habits due on a date (cadence and weekdays), floor or not. */
export function habitsDue(s: State, date: string, last?: Map<string, string | null>, past = false): Mission[] {
  return s.missions.filter((m) => {
    // looking back: something dropped since then still took its time on that day
    if (m.archived && !(past && m.archivedAt && date < m.archivedAt)) return false;
    if (m.kind !== 'habit' || m.inMorning || m.atBedtime || m.addOnTo) return false;
    if ((m.notBefore && date < m.notBefore) || (m.notAfter && date > m.notAfter)) return false;
    // a stand-in is only due by itself when the task it stands in for isn't (the layout brings it in when that one doesn't fit)
    if (m.insteadOf && habitsDue({ ...s, missions: s.missions.filter((x) => x.id !== m.id && standsFor(m).includes(x.id)) }, date, last, past).length) return false;
    if (m.untilDone && s.missions.some((x) => x.id === m.untilDone && x.kind === 'work' && (x.unitsLeft ?? 0) <= 0)) return false; // stops once that's done
    if (m.days && !m.days.includes(weekday(date))) return false;
    if (m.everyDays && m.everyDays > 1) { const ld = last ? last.get(m.id) ?? null : lastDone(s, m.id, date); if (ld && diffDays(ld, date) < m.everyDays) return false; }
    return true;
  });
}
/** Whether a task done a set number of days a week (`perWeek`) is wanted on a date: weeks run Monday to Sunday, and the
 * rest day only makes up for a missed one. The full task takes every day until its count is reached; a stand-in spreads
 * its days out, and days the full task was done count too. `laid`: what the plan holds from `today` on. */
export function perWeekDue(s: State, m: Mission, date: string, today: string, laid?: Set<string>[]): boolean {
  const ids = [m.id, ...standsFor(m)], mon = addDays(date, -((weekday(date) + 6) % 7));
  const from = m.notBefore && m.notBefore > mon ? m.notBefore : mon, per = Math.max(1, Math.round((m.perWeek! * (7 - diffDays(mon, from))) / 7));
  let count = 0, before = s.logs.some((l) => ids.includes(l.missionId) && l.done && l.date === addDays(from, -1));
  const wants = (d: string) => {
    const left = per - count; if (left <= 0) return false;
    if (!m.insteadOf || isRestDay(s, d) || !before) return true;
    let after = 0; for (let x = addDays(d, 1); x < addDays(mon, 7); x = addDays(x, 1)) if (!isRestDay(s, x)) after++;
    return after < 2 * left - 1; // the day after one: only when the days left can't hold the rest spread out
  };
  for (let d = from; d < date; d = addDays(d, 1)) {
    const plan = d >= today ? laid?.[diffDays(today, d)] : undefined;
    before = s.logs.some((l) => ids.includes(l.missionId) && l.done && l.date === d) || (plan ? ids.some((id) => plan.has(id)) : d >= today && wants(d));
    if (before) count++;
  }
  return wants(date);
}
/** How a task done in blocks is split today: the way he started it, or its first choice; and how many blocks are done or running. */
export function blocksOn(s: State, m: Mission, date: string, running?: { missionId: string; plannedMin: number }): { began: number; ways: [number, number][] } {
  const got = [...s.logs.filter((l) => l.missionId === m.id && l.date === date && l.done), ...(running?.missionId === m.id ? [running] : [])];
  const way = got.length ? m.blocks!.find(([, len]) => len === got[0].plannedMin) || m.blocks![0] : undefined;
  return { began: got.length, ways: way ? [[Math.max(0, way[0] - got.length), way[1]]] : m.blocks! };
}
export const isBig = (m: Mission) => !!(m.guarantee?.length || m.pace || m.exShare);

/** Minutes a week the big goals get (guarantee, total-hours pace, share of the exercise ceiling). */
export function weeklyTarget(s: State, m: Mission, date: string, exCap: number): number {
  const g0 = (m.guarantee || []).filter((x) => x.from <= date).sort((a, b) => b.from.localeCompare(a.from))[0];
  let g = g0 ? g0.min : m.pace || m.exShare ? Infinity : 0;
  if (m.pace) {
    const ws = weekStart(date), logged = s.logs.filter((l) => m.pace!.count.includes(l.missionId) && l.date >= m.pace!.since && l.date < ws && l.end > 0).reduce((a, l) => a + (l.end - l.start) / 60000, 0);
    g = Math.min(g, Math.max(0, Math.round((m.pace.totalMin - logged) / Math.max(1, diffDays(ws, m.pace.by) / 7) - (m.pace.routineMin || 0))));
  }
  if (m.exShare) g = Math.min(g, Math.round(exCap * m.exShare));
  return Number.isFinite(g) ? g : 0;
}
export const logMin = (l: { start: number; end: number }) => (l.end > 0 ? Math.max(1, (l.end - l.start) / 60000) : 0);
