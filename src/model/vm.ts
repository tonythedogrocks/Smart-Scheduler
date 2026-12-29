import type { State } from './types';
import { addDays, fmtT, minsOf } from './time';
import { forecast, type Forecast, type Must } from './forecast';
import { GRACE, layoutDay, type DayPlan, type PlanItem } from './layout';
import { eatingNow, eventsOn } from './schedule';
import { nice } from './seed';

/** One row on the timeline, and what tapping it can do. */
export interface PanelVM {
  key: string; start: number; time: string; h: string; t: string; m?: string; d?: string; kick?: string; color?: string;
  fixed?: boolean; past?: boolean; now?: boolean; done?: boolean; running?: boolean; must?: Must;
  missionId?: string; units?: number; baseMin?: number; min?: number; step?: number; logId?: string;
  act: 'mission' | 'meal' | 'cook' | 'dishes' | 'bed' | 'morning' | 'choice' | 'event' | 'info';
  evtId?: string; date: string; meal?: 'lunch' | 'dinner';
  /** a meal at home that can still be moved (not one eaten at an event, or skipped) */
  movable?: boolean;
}
export interface DayVM { date: string; today: string; isToday: boolean; panels: PanelVM[]; items: DayPlan; fc: Forecast }
/** How far ahead the day picker goes. */
export const AHEAD = 14;

/** The evening a bedtime routine block belongs to: the day before, for what's left of it after midnight. */
export const bedDate = (key: string, date: string) => (key.startsWith('f:y:') ? addDays(date, -1) : date);

function panelOf(s: State, it: PlanItem, date: string, isToday: boolean): PanelVM {
  const b = it.block;
  const time = it.end > it.start ? `${fmtT(it.start)}–${fmtT(it.end)}` : fmtT(it.start);
  const base = { key: it.key, start: it.start, time, t: it.title, m: it.sub, now: it.now, date };
  if (it.kind === 'mission') {
    const mi = s.missions.find((m) => m.id === it.missionId), ob = s.objectives.find((o) => o.id === mi?.objectiveId), sk = s.skills.find((k) => k.id === ob?.skillId);
    return { ...base, kick: sk ? nice(sk.title) : mi?.kind === 'chore' ? 'Chore' : mi?.errand ? 'Errand' : undefined, color: sk?.bg, h: it.now && !it.running ? 'NOW' : fmtT(it.start), d: it.detail, done: it.done, running: it.running, must: it.must, missionId: it.missionId, logId: it.logId, units: it.units, baseMin: it.baseMin, min: it.min, step: it.step, act: 'mission' };
  }
  const day = s.days[date] || {}, isBed = !!s.settings.nights && /^f:(y:)?bed$/.test(b!.key);
  // trips and time out only belong to an event: tapping one can't remove the event itself
  return {
    ...base, fixed: true, past: it.past && isToday, evtId: b!.evtId, meal: b!.meal,
    movable: !!b!.meal && !day.ate?.[b!.meal] && !day.skipMeals?.includes(b!.meal) && !eventsOn(s, date).some((e) => e.meals?.includes(b!.meal!)),
    h: b!.kind === 'note' ? (b!.meal === 'lunch' ? 'LUNCH' : 'DINNER') : it.now && isToday ? 'NOW' : fmtT(it.start),
    done: b!.key === 'f:morning' ? !!day.morningEnd : b!.key.startsWith('f:dishes') ? day.dishes?.[b!.key === 'f:dishes1' ? 'lunch' : 'dinner']?.end !== undefined : b!.key === 'f:cook' ? !!day.cookEnd : isBed ? s.days[bedDate(b!.key, date)]?.bedtime?.end !== undefined : !!b!.ate,
    act: b!.key === 'f:cook' ? 'cook' : isBed ? 'bed' : b!.key.startsWith('f:dishes') ? 'dishes' : b!.key === 'f:morning' ? 'morning' : b!.kind === 'meal' || b!.kind === 'note' ? 'meal' : b!.evtId && b!.kind !== 'travel' ? (s.events.find((e) => e.id === b!.evtId)?.choices && b!.kind === 'event' ? 'choice' : 'event') : 'info',
    d: b!.kind === 'offduty' ? 'Rest counts. It feeds tomorrow.' : b!.detail,
  };
}

export function dayView(s: State, now: number, date?: string): DayVM {
  const fc = forecast(s, now), today = fc.today;
  const d = date && date >= today && date <= addDays(today, AHEAD) ? date : today;
  const items = layoutDay(s, fc, d, now);
  return { date: d, today, isToday: d === today, items, fc, panels: items.filter((it) => !it.key.startsWith('f:y:') || (d === today && !it.past)).map((it) => panelOf(s, it, d, d === today)) };
}

/** A planned block still unstarted 5 minutes after its time (none while a timer runs or he's eating). */
export const lateItem = (s: State, v: DayVM, now: number): PlanItem | undefined => (!v.isToday || s.running || eatingNow(s, v.today, minsOf(now)) ? undefined
  : v.items.find((i) => i.kind === 'mission' && !i.done && !i.running && i.missionId && i.start + GRACE <= minsOf(now)));

/** What the screen shows: a block whose time has passed is already moved, even before that can be saved (offline, or still syncing). */
export function shownDay(s: State, now: number, date?: string): DayVM {
  const v = dayView(s, now, date), late = lateItem(s, v, now);
  if (!late) return v;
  const d = s.days[v.today] || {};
  return dayView({ ...s, days: { ...s.days, [v.today]: { ...d, plan: undefined, misses: [...(d.misses || []), { m: late.missionId!, at: late.start }] } } }, now, date);
}

/** What comes after the current item today. */
export function nextAfter(items: PlanItem[], key: string): PlanItem | null {
  const i = items.findIndex((x) => x.key === key);
  return items.find((x, j) => j > i && !x.done && !x.past && x.kind === 'mission') || null;
}
