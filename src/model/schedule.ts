import type { State, Evt, Mission } from './types';
import { addDays, dateOf, fmtDur, fmtT, minsOf, parseD, weekday, nowTs } from './time';
import { cookMinutes } from './learn';

export interface Block {
  key: string; start: number; end: number; title: string; sub?: string; detail?: string;
  kind: 'routine' | 'meal' | 'event' | 'travel' | 'offduty' | 'sleep' | 'note';
  evtId?: string; meal?: 'lunch' | 'dinner'; blocking: boolean; ate?: boolean; big?: boolean;
}

/** Is this the week's rest day? A date can be made one, or not, whatever the usual weekday is. */
export const isRestDay = (s: State, date: string) => s.days[date]?.rest ?? (s.settings.restDay !== null && weekday(date) === s.settings.restDay);

/** Sunrise and sunset in local minutes (NOAA approximation). */
export function sunTimes(date: string, lat: number, lon: number): [number, number] {
  const d = parseD(date), start = new Date(d.getFullYear(), 0, 1, 12);
  const n = Math.round((d.getTime() - start.getTime()) / 86400000) + 1, g = (2 * Math.PI / 365) * (n - 1);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const r = Math.PI / 180, la = lat * r;
  const ha = Math.acos(Math.min(1, Math.max(-1, Math.cos(90.833 * r) / (Math.cos(la) * Math.cos(decl)) - Math.tan(la) * Math.tan(decl)))) / r;
  const tz = -d.getTimezoneOffset();
  return [720 - 4 * (lon + ha) - eq + tz, 720 - 4 * (lon - ha) - eq + tz];
}

/** Usual dinner time, learned from "Dinner now" taps: same weekday first, then any recent day. */
function learnedDinner(s: State, date: string): number | null {
  const taps = Object.entries(s.days).filter(([d, r]) => r.dinnerTap !== undefined && d < date).sort(([a], [b]) => b.localeCompare(a));
  const med = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
  const same = taps.filter(([d]) => weekday(d) === weekday(date)).slice(0, 8).map(([, r]) => r.dinnerTap!);
  const any = taps.slice(0, 14).map(([, r]) => r.dinnerTap!);
  const m = same.length >= 3 ? med(same) : any.length >= 3 ? med(any) : null;
  return m === null ? null : Math.min(1140, Math.max(1020, Math.round(m / 5) * 5));
}

/**
 * How long a meal takes on a date: that day's own length if set, else the median of his last 14 timed ones before it
 * (3 or more; under 5 min or over 90 is a mis-tap or a forgotten one), else the setting.
 */
export function mealLen(s: State, meal: 'lunch' | 'dinner', date: string): number {
  const k = meal === 'lunch' ? 'lunchMin' as const : 'dinnerMin' as const, own = s.days[date]?.[k];
  if (own !== undefined) return own;
  const took = Object.entries(s.days).filter(([d]) => d < date).sort(([a], [b]) => b.localeCompare(a))
    .map(([, r]) => r.ate?.[meal]).map((m) => (m?.end !== undefined ? m.end - m.at : 0)).filter((x) => x >= 5 && x <= 90).slice(0, 14).sort((a, b) => a - b);
  return took.length < 3 ? s.settings[k] : Math.ceil(took[Math.floor(took.length / 2)] / 5) * 5;
}

/** Which week of the month a date falls in (1-4), and whether it is the last one. */
function inWeeks(date: string, nth: number[]): boolean {
  const d = parseD(date), n = Math.ceil(d.getDate() / 7);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() < 7;
  return nth.includes(n) || (last && nth.includes(5));
}

export function eventsOn(s: State, date: string): Evt[] {
  const wd = weekday(date);
  return s.events
    .filter((e) => (e.date ? e.date === date : e.weekday === wd && (!e.nth || inWeeks(date, e.nth))) && !(e.skip || []).includes(date))
    .map((e) => {
      const st = e.choices ? s.days[date]?.starts?.[e.id] : undefined;
      return st === undefined ? e : { ...e, start: st, end: st + (e.end - e.start) };
    })
    .sort((a, b) => a.start - b.start);
}

/** The latest he can get up on a date and still leave on time (no limit when he isn't going out). */
function latestUp(s: State, date: string): number {
  // (an overnight event carried over from yesterday isn't an early start: only leaving after 4 AM counts)
  const leave = Math.min(...eventsOn(s, date).map((e) => e.start - e.travel).filter((x) => x >= 240));
  return leave - s.settings.morningMin - morningAddOns(s, date).reduce((x, m) => x + m.minutes, 0);
}

/** The night that ends on a date: the alarm that morning, and when to get in bed (minutes from the evening's own midnight). */
export interface Night { alarm: number; inBed: number }
let nightMemo = new WeakMap<State, { at: number; up: Map<string, number>; nights: Map<string, Night> }>();
/**
 * Nights planned with `settings.nights`: the alarm is as late as the day allows, eased toward early days before and after
 * them. Getting home late moves the alarm later when the day allows it; sleep still lost is made up over the next 4 nights
 * (15 minutes a night for each hour), less any extra sleep since. The next alarm follows the planned one, not when he got up.
 */
export function nightBefore(s: State, date: string): Night | null {
  const c = s.settings.nights; if (!c || date < c.from) return null;
  let memo = nightMemo.get(s);
  if (!memo || memo.at !== s.updatedAt) nightMemo.set(s, (memo = { at: s.updatedAt, up: new Map(), nights: new Map() }));
  const hit = memo.nights.get(date); if (hit) return hit;
  const up = (d: string) => { let v = memo!.up.get(d); if (v === undefined) memo!.up.set(d, (v = Math.min(c.cap, latestUp(s, d)))); return v; };
  const days: string[] = []; for (let i = -14; i <= 14; i++) { const d = addDays(date, i); if (d >= c.from) days.push(d); }
  const set = (d: string) => s.days[d]?.alarm, alarms = days.map((d) => set(d) ?? up(d));
  for (let i = days.length - 2; i >= 0; i--) if (set(days[i]) === undefined) alarms[i] = Math.min(alarms[i], alarms[i + 1] + c.earlier);
  const around = c.need + c.awake + c.fall + c.settle, owed = (d: string) => { const x = s.days[d]?.slept; return x === undefined ? undefined : Math.max(0, c.need - x); };
  const lost = [-4, -3, -2, -1].map((i) => owed(addDays(days[0], i)) ?? 0); // short nights before the first one planned here
  let prev = days[0] === c.from ? usualWake(s, addDays(c.from, -1)) : alarms[0], out: Night = { alarm: 0, inBed: 0 };
  for (let i = 0; days[i] <= date; i++) {
    const eve = addDays(days[i], -1), home = homeAt(s, eve);
    const more = Math.round(lost.slice(-4).reduce((x, y) => x + y / 4, 0) / 5) * 5; // 15 min a night for each hour
    const first = home ? home - 1440 + routineMin(s, eve) : -Infinity;
    let alarm = set(days[i]) ?? Math.min(alarms[i], prev + c.later);
    if (first > alarm - around - more) alarm = Math.max(alarm, Math.min(up(days[i]), first + around + more));
    const inBed = Math.min(alarm, Math.max(first, alarm - around - more));
    lost.push(owed(days[i]) ?? Math.max(0, inBed + around - alarm)); // what he really slept, when known
    // extra sleep (past the plan, or naps) comes off what's still owed, so the nights left to make it up get shorter; owing nothing, it changes nothing
    const rec = s.days[days[i]], extra = Math.max(0, (rec?.slept ?? 0) - c.need - more) + (rec?.nap ?? 0);
    if (extra) {
      const n = lost.length, still = [0, 1, 2, 3].reduce((x, k) => x + lost[n - 1 - k] * (1 - k / 4), 0), left = still > extra ? 1 - extra / still : 0;
      for (let k = 0; k < 4; k++) lost[n - 1 - k] *= left;
    }
    prev = alarm; out = { alarm, inBed: 1440 + inBed };
  }
  memo.nights.set(date, out);
  return out;
}

/** Getting up: the alarm of a planned night, else the usual time. */
export const wakeFor = (s: State, date: string): number => nightBefore(s, date)?.alarm ?? usualWake(s, date);

/** Wake time: 8:00, or earlier when the first commitment needs it. */
function usualWake(s: State, date: string): number {
  const wake = s.settings.wake + (s.days[addDays(date, -1)]?.sleepShift || 0); // last night's bedtime moved later: so does getting up
  return Math.min(wake, latestUp(s, date));
}

/** Start of getting ready for bed; moves earlier when tomorrow starts early. */
export function bedPrepFor(s: State, date: string): number {
  const night = nightBefore(s, addDays(date, 1));
  if (night) return night.inBed; // (what he does before bed is earlier in the evening: see fixedBlocks)
  const prep = s.settings.bedPrep - (s.settings.wake - wakeFor(s, addDays(date, 1))) - bedtimeExtras(s, date);
  // out late: Off Duty starts once he's home and bedtime moves later, but never so late that a full night no longer fits
  // before tomorrow's start: then Off Duty is shorter instead
  const st = s.settings, home = homeAt(s, date);
  const latest = 1440 + wakeFor(s, addDays(date, 1)) - (st.sleepMin ?? 480) - bedtimeExtras(s, date) - (st.bedPrepMin ?? 50);
  return Math.max(prep, Math.min(home + (s.days[date]?.offDutyMin ?? st.offDutyMin), Math.max(home, latest)));
}

/** When he's back home from the day's last outing (0 if he isn't out). */
const homeAt = (s: State, date: string) => Math.max(0, ...eventsOn(s, date).filter((e) => !e.untilBack && e.end <= 1440).map((e) => e.end + (e.travelBack ?? e.travel)));

/** The bedtime routine's set length that evening: the base plus its extras. */
export const routineSet = (s: State, date: string) => (s.settings.nights?.routine ?? s.settings.bedPrepMin ?? 50) + bedtimeExtras(s, date);
/** Which extras an evening's bedtime routine has (an extra moved to another day counts as the one it stands for). */
export const routineWith = (s: State, date: string) => [...new Set(bedAddOns(s, date).map((m) => m.sameAs ?? m.id))].sort();
/**
 * How long the bedtime routine takes that evening. Each combination of extras has its own memory: the median of the
 * last 14 timed evenings with exactly the same ones (one far off is a mis-tap or a forgotten one), else the set length.
 */
export function routineMin(s: State, date: string): number {
  const set = routineSet(s, date), combo = routineWith(s, date).join();
  const took = Object.entries(s.days).filter(([d, r]) => d < date && r.bedtime?.end !== undefined && (r.bedtime.with ?? routineWith(s, d)).join() === combo).sort(([a], [b]) => b.localeCompare(a))
    .map(([, r]) => (r.bedtime!.end! - r.bedtime!.start) / 60000).filter((m) => m >= 3 && m >= set / 4 && m <= set * 4).slice(0, 14).sort((a, b) => a - b);
  if (!took.length) return set;
  const k = took.length >> 1, mid = took.length % 2 ? took[k] : (took[k - 1] + took[k]) / 2;
  return Math.max(5, Math.ceil(Math.round(mid) / 5) * 5);
}

/** Something that takes him out of the house. */
export const isTrip = (m?: Mission) => !!m && (!!m.travel || !!m.outdoor);
/** When he's back from the day's last task away from home: done, running, or (with `planned`) in the day's saved plan. */
export function tripsHome(s: State, date: string, planned = true): number {
  const trip = (id: string) => isTrip(s.missions.find((m) => m.id === id));
  return Math.max(0, ...s.logs.filter((l) => l.date === date && l.end > 0 && trip(l.missionId)).map((l) => minsOf(l.end)),
    ...(planned ? (s.days[date]?.plan?.items || []).filter((p) => trip(p.missionId)).map((p) => p.end) : []));
}

const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;

/** What's fixed on a day. `home`: when he's back from the last task the app sends him out for. */
export function fixedBlocks(s: State, date: string, home?: number): Block[] {
  const out = dayBlocks(s, date, home), last = nightBefore(s, date);
  // last night went past midnight: what was left of it then opens this day
  const late = !!last && last.inBed > 1440;
  if (last && (late || s.days[addDays(date, -1)]?.bedtime)) for (const b of dayBlocks(s, addDays(date, -1)))
    if ((late ? /^f:(off2*|bed|sleep)$/ : /^f:bed$/).test(b.key) && b.end > 1440) out.push({ ...b, key: `f:y:${b.key.slice(2)}`, start: Math.max(0, b.start - 1440), end: b.end - 1440, kind: b.kind === 'sleep' ? 'sleep' : 'routine' });
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

function dayBlocks(s: State, date: string, home = tripsHome(s, date)): Block[] {
  const st = s.settings;
  const out: Block[] = [];
  // Planning assumes he starts on time.
  const wake = wakeFor(s, date);
  const prep = bedPrepFor(s, date);
  const night = nightBefore(s, addDays(date, 1)), offMin = s.days[date]?.offDutyMin ?? st.offDutyMin;
  let off = Math.max(Math.min(prep, homeAt(s, date)), prep - offMin);
  // Planned length; on the day it lasts until he taps Done (see layoutDay).
  const mEnd = s.days[date]?.morningEnd;
  // things done as part of the morning routine on their days (e.g. measuring before breakfast) make it longer
  const addOns = morningAddOns(s, date);
  const morningEnd = mEnd && dateOf(mEnd) === date ? Math.max(wake + 1, minsOf(mEnd)) : wake + st.morningMin + addOns.reduce((x, m) => x + m.minutes, 0);
  const busy: [number, number][] = [[wake, morningEnd]];
  out.push({ key: 'f:morning', start: wake, end: morningEnd, title: 'Awake, ready, breakfast', sub: addOns.length ? `Before breakfast: ${addOns.map((m) => m.title).join(', ')}` : undefined, kind: 'routine', blocking: true });
  for (const e0 of eventsOn(s, date)) {
    // open-ended: runs to bedtime until he taps I'm back; then it ended a trip home before that
    const ba = e0.untilBack ? s.days[date]?.backAt : undefined;
    const e = !e0.untilBack ? e0 : { ...e0, end: ba && dateOf(ba) === date ? Math.max(e0.start, minsOf(ba) - (e0.travelBack ?? e0.travel)) : night ? Math.max(e0.start, prep - routineMin(s, date) - (e0.travelBack ?? e0.travel)) : prep };
    if (e.travel) out.push({ key: `f:to:${e.id}`, start: e.start - e.travel, end: e.start, title: `Travel to ${e.title}`, sub: `${e.travel} min`, kind: 'travel', evtId: e.id, blocking: true });
    out.push({ key: `f:ev:${e.id}`, start: e.start, end: e.end, title: e.title, sub: e.note, kind: 'event', evtId: e.id, blocking: true });
    const back = e.travelBack ?? e.travel;
    if (back) out.push({ key: `f:from:${e.id}`, start: e.end, end: e.end + back, title: 'Travel home', sub: `${back} min`, kind: 'travel', evtId: e.id, blocking: true });
    busy.push([e.start - e.travel, e.end + back]);
  }
  // going straight from one place to the next (no trip home in between): the time between is spent out, not at home
  const evs = eventsOn(s, date);
  evs.forEach((e, i) => {
    const nx = evs[i + 1];
    if (!nx || !e.travel || e.travelBack !== 0 || e.untilBack) return; // only after going somewhere (not something at home)
    const from = e.end, to = nx.start - nx.travel;
    if (to > from) { out.push({ key: `f:out:${e.id}`, start: from, end: to, title: `Out, before ${nx.title}`, kind: 'travel', evtId: nx.id, blocking: true }); busy.push([from, to]); }
  });
  const free = (a: number, len: number) => !busy.some(([b0, b1]) => overlaps(a, a + len, b0, b1));
  const day = s.days[date] || {};
  const tailFits = new Set<string>();
  const dishLen = learnedDishes(s);
  const dishToday = st.dishDays.includes(weekday(date)) || !!day.dishDuty;
  const dish = dishToday ? dishLen : 0;
  // tail: time that must follow the meal right away (dishes), so the meal is placed where both fit
  const place = (meal: 'lunch' | 'dinner', want: number, len: number, lo: number, hi: number, tail = 0, early?: number) => {
    const title = meal === 'lunch' ? 'Lunch' : 'Dinner';
    // a confirmed meal sits exactly where it happened
    // eaten at an event that day: no meal at home, just a note on the timeline
    if (day.skipMeals?.includes(meal) && !day.ate?.[meal]) {
      out.push({ key: `f:${meal}`, start: meal === 'lunch' ? st.lunchAt : st.dinnerAt, end: meal === 'lunch' ? st.lunchAt : st.dinnerAt, title: `No ${meal} today`, kind: 'note', meal, blocking: false });
      return -1;
    }
    const evMeal = eventsOn(s, date).find((e) => e.meals?.includes(meal));
    if (evMeal && !day.ate?.[meal]) {
      out.push({ key: `f:${meal}`, start: evMeal.start, end: evMeal.start, title: `${title} at ${evMeal.title}`, sub: 'Eaten there', kind: 'note', meal, blocking: false });
      return -1;
    }
    const got = day.ate?.[meal];
    if (got) {
      const end = got.end !== undefined && got.end > got.at ? got.end : got.at + len;
      out.push({ key: `f:${meal}`, start: got.at, end, title, sub: `Ate at ${fmtT(got.at)}${got.end !== undefined ? ` to ${fmtT(got.end)}` : ''}${got.big ? ' · large meal' : ''}`, kind: 'meal', meal, blocking: true, ate: true, big: got.big });
      busy.push([got.at, end]);
      return end;
    }
    let at = -1;
    const need = len + tail;
    if (free(want, need)) at = want;
    else {
      const c = busy.filter(([b0, b1]) => overlaps(want, want + need, b0, b1));
      const after = Math.max(...c.map((b) => b[1])), before = Math.min(...c.map((b) => b[0])) - need;
      if (after <= hi && free(after, need)) at = after;
      else if (before >= lo && free(before, need)) at = before;
      else if (tail && free(want, len)) at = want; // no room for both: the meal still happens
      // still nothing: the nearest free time in the window (with the dishes after if they fit, else the meal alone)
      for (const n of tail ? [need, len] : [len]) {
        if (at >= 0) break;
        for (let d = 5; d <= 240 && at < 0; d += 5) {
          if (want + d + n <= hi + len && free(want + d, n)) at = want + d;
          else if (want - d >= lo && free(want - d, n)) at = want - d;
        }
      }
    }
    // rather than eating out, eat at home earlier than usual (the time comes out of work): the latest free time from `early` on
    if (at < 0 && early !== undefined) for (const n of tail ? [need, len] : [len]) {
      for (let t = Math.min(want, hi); at < 0 && t >= early; t -= 5) if (free(t, n)) at = t;
      if (at >= 0) break;
    }
    if (at < 0) {
      out.push({ key: `f:${meal}`, start: want, end: want, title: `${title} out`, sub: "About 1 h · can't be home in the window", kind: 'note', meal, blocking: false });
      return -1;
    }
    out.push({ key: `f:${meal}`, start: at, end: at + len, title, sub: meal === 'dinner' && s.settings.dinnerNote && !(day.cook && day.cook !== 'family') ? `${len} min · ${s.settings.dinnerNote}` : `${len} min`, kind: 'meal', meal, blocking: true });
    const tailOk = tail > 0 && free(at + len, tail);
    if (tailOk) tailFits.add(meal);
    busy.push([at, at + len + (tailOk ? tail : 0)]);
    return at + len;
  };
  // lunch at least 3 hours after breakfast: a late morning pushes it later (and stretches its window), unless it was set for this day
  const lunchPushed = day.lunchAt === undefined && morningEnd + 180 > st.lunchAt;
  const lunchWant = day.lunchAt ?? Math.max(st.lunchAt, morningEnd + 180);
  const lunchLen = mealLen(s, 'lunch', date);
  const lunchEnd = place('lunch', lunchWant, lunchLen, lunchPushed ? Math.max(660, lunchWant) : Math.min(660, lunchWant), 870 - lunchLen + 30, dish, Math.round(morningEnd / 5) * 5); // lunch is over by 3 PM: that wins over the gap after breakfast
  // Cooking: a block right before dinner that turns into dinner when it's done.
  let dinnerWant = day.dinnerAt ?? learnedDinner(s, date) ?? st.dinnerAt;
  const fam = day.cook === 'family';
  const cookLen = day.cookMin ?? cookMinutes(s, fam); // this day's own guess wins
  // cooking for himself: dinner isn't tied to the family's time, so it waits the full gap after lunch
  const own = day.cook && !fam;
  if (own && lunchEnd > 0) dinnerWant = Math.max(dinnerWant, lunchEnd + (st.bigMealGap ?? 180));
  // cooking for himself on a planned night: dinner moves earlier when that keeps Off Duty in one piece (never sooner after lunch than usual)
  if (own && night && day.dinnerAt === undefined && day.cookAt === undefined && day.cookStart === undefined && !day.ate?.dinner) {
    const t = Math.floor((prep - offMin - routineMin(s, date) - dish - mealLen(s, 'dinner', date)) / 5) * 5, from = t - cookLen;
    if (t < dinnerWant && t >= 1020 && from >= morningEnd && (lunchEnd <= 0 || t >= lunchEnd + (st.bigMealGap ?? 180)) && free(from, cookLen + mealLen(s, 'dinner', date) + dish)
      && !out.some((b) => (b.kind === 'event' || b.kind === 'travel') && b.end > from)) dinnerWant = t;
  }
  if (day.cook) {
    let cs = day.cookStart !== undefined ? minsOf(day.cookStart) : day.cookAt ?? dinnerWant - cookLen;
    // not while he's out: as soon as there's room after
    if (day.cookStart === undefined && day.cookAt === undefined && !free(cs, cookLen)) { let t = cs; while (t <= 1230 && !free(t, cookLen)) t += 5; if (t <= 1230) cs = t; }
    const ce = day.cookEnd !== undefined ? minsOf(day.cookEnd) : cs + cookLen;
    dinnerWant = ce;
    out.push({ key: 'f:cook', start: cs, end: ce, title: fam ? 'Cooking for the family' : 'Cooking dinner', sub: day.cookEnd ? `${Math.round(ce - cs)} min` : `about ${cookLen} min · dinner right after`, kind: 'routine', blocking: true });
    busy.push([cs, ce]);
  }
  const dinnerEnd = place('dinner', dinnerWant, mealLen(s, 'dinner', date), 1020, 1230, dish, Math.max(lunchEnd, morningEnd));
  const dishBlock = (key: string, meal: 'lunch' | 'dinner', after: number, label: string): Block => {
    const r = day.dishes?.[meal];
    const a = r ? minsOf(r.start) : after, e = r?.end !== undefined ? Math.max(a + 1, minsOf(r.end)) : a + dishLen;
    return { key, start: a, end: e, title: 'Dishes', sub: r?.end !== undefined ? `${Math.round(e - a)} min` : `${label} · about ${dishLen} min`, kind: 'routine', blocking: true };
  };
  // home from an open-ended outing where he ate: dishes first thing
  for (const e of eventsOn(s, date)) { const ba = e.untilBack ? day.backAt : undefined; if (dishToday && ba && dateOf(ba) === date && e.meals?.length) out.push({ key: 'f:dishes0', start: minsOf(ba), end: minsOf(ba) + dishLen, title: 'Dishes', sub: `About ${dishLen} min`, kind: 'routine', blocking: true }); }
  if (dishToday) {
    if (lunchEnd > 0 && (tailFits.has('lunch') || day.ate?.lunch)) out.push(dishBlock('f:dishes1', 'lunch', lunchEnd, 'After lunch'));
    if (dinnerEnd > 0 && (tailFits.has('dinner') || day.ate?.dinner)) out.push(dishBlock('f:dishes2', 'dinner', dinnerEnd, 'After dinner'));
  }
  let inBed = prep + (night ? 0 : bedtimeExtras(s, date) + (st.bedPrepMin ?? 50));
  const extras = bedAddOns(s, date), detail = extras.length ? `Tonight: ${extras.map((m) => `${m.title.match(/\((.*)\)/)?.[1] ?? m.title} +${m.minutes}`).join(', ')}` : 'Base routine only';
  if (night) {
    // as early as it can be: after the last meal and its dishes, once he's home for good
    const back = Math.max(0, ...out.filter((b) => b.kind === 'event' || b.kind === 'travel').map((b) => b.end));
    const fed = Math.max(dinnerEnd > 0 ? dinnerEnd : Math.max(lunchEnd, morningEnd, back), ...out.filter((b) => b.key.startsWith('f:dishes')).map((b) => b.end));
    const at = (from: number, len: number) => { let t = from; for (let b; (b = busy.find(([x, y]) => overlaps(t, t + len, x, y))); ) t = b[1]; return t; };
    const timed = day.bedtime, on = (t: number) => minsOf(t) + (dateOf(t) > date ? 1440 : 0); // (it can run past midnight)
    const plan = routineMin(s, date), r = timed ? on(timed.start) : at(Math.max(fed, back, home, day.bedFrom ?? 0), plan);
    const len = timed?.end !== undefined ? Math.max(1, on(timed.end) - r) : plan;
    out.push({ key: 'f:bed', start: r, end: r + len, title: 'Bedtime routine', sub: `${len} min`, detail, kind: 'routine', blocking: true });
    inBed = Math.max(prep, r + len);
    // Off Duty keeps its length: it starts earlier by what the routine and dinner (cooking and dishes too) take out of it
    const mine = [[r, r + len], ...out.filter((b) => b.key === 'f:cook' || b.key === 'f:dishes2' || (b.kind === 'meal' && b.meal === 'dinner')).map((b) => [b.start, b.end])];
    for (let i = 0; i < 8; i++) off = Math.max(Math.min(prep, back, r), prep - offMin - mine.reduce((x, [p, q]) => x + Math.max(0, Math.min(q, prep) - Math.max(p, off)), 0));
  }
  const shift = s.days[date]?.sleepShift;
  out.push({ key: 'f:off', start: off, end: prep, title: 'Off Duty', sub: shift ? `Protected · bedtime moved ${shift} min later${s.days[date]?.sleepShiftFor ? ` for ${s.days[date]!.sleepShiftFor}` : ''}` : `Protected · ${fmtDur(night ? Math.min(offMin, prep - off) : prep - off)} before bed`, kind: 'offduty', blocking: true });
  // a late dinner (or its dishes) inside Off Duty: Off Duty goes around it
  for (const b of out.filter((x) => (x.meal === 'dinner' && x.kind === 'meal') || x.key === 'f:dishes2' || (!!night && (x.key === 'f:cook' || x.key === 'f:bed'))).sort((x, y) => x.start - y.start)) {
    const o = out.find((x) => x.kind === 'offduty' && x.start < b.end && b.start < x.end); if (!o) continue;
    if (b.start - o.start < 5) { o.start = Math.min(o.end, b.end); continue; }
    if (o.end - b.end >= 5) out.push({ ...o, key: `${o.key}2`, start: b.end });
    o.end = b.start;
  }
  // home late before an early start: the night is shorter, getting up stays when tomorrow needs it
  const sleepLen = Math.max(0, Math.min(st.sleepMin ?? 480, 1440 + wakeFor(s, addDays(date, 1)) - inBed));
  if (!night) out.push({ key: 'f:bed', start: prep, end: inBed, title: 'Bedtime routine', detail, kind: 'routine', blocking: true });
  if (night) out.push({ key: 'f:sleep', start: inBed, end: 1440 + night.alarm, title: 'In bed', sub: `Alarm ${fmtT(night.alarm)}`, kind: 'sleep', blocking: true });
  else out.push({ key: 'f:sleep', start: inBed, end: inBed + sleepLen, title: 'Asleep', sub: `${Math.round(sleepLen / 6) / 10} h`, kind: 'sleep', blocking: true });
  holdWork(s, date, out);
  return out.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** Minutes of work to assume on a later day: the week's hours the entered shifts don't cover, spread so its working days come out even. */
export function assumedWork(s: State, date: string): number {
  if (!s.settings.work || date < s.settings.work.from) return 0;
  let had = workOf.get(s); if (!had || had.at !== s.updatedAt) workOf.set(s, had = { at: s.updatedAt, min: new Map() });
  const k = `${date}|${dateOf(nowTs())}|${JSON.stringify(s.settings.work)}|${s.events.length}`; let v = had.min.get(k);
  if (v === undefined) had.min.set(k, v = workToAssume(s, date));
  return v;
}
const workOf = new WeakMap<State, { at: number; min: Map<string, number> }>();
function workToAssume(s: State, date: string): number {
  const w = s.settings.work, mon = addDays(date, -((weekday(date) + 6) % 7));
  if (!w || date < w.from || date <= dateOf(nowTs()) || isRestDay(s, date) || w.known?.includes(mon)) return 0;
  const shifts = (d: string) => eventsOn(s, d).filter((e) => e.kind === 'shift').reduce((a, e) => a + e.end - e.start, 0);
  const week = Array.from({ length: 7 }, (_, i) => addDays(mon, i)), got = new Map(week.map((d) => [d, shifts(d)]));
  let left = w.hours * 60 - [...got.values()].reduce((a, b) => a + b, 0); if (left <= 0) return 0;
  const days = week.filter((d) => !isRestDay(s, d)).sort((a, b) => got.get(a)! - got.get(b)!);
  let level = 0;
  for (let n = 1; n <= days.length; n++) { // the level the emptiest n days are filled up to
    level = (left + days.slice(0, n).reduce((a, d) => a + got.get(d)!, 0)) / n;
    if (n === days.length || level <= got.get(days[n])!) break;
  }
  const min = Math.round((level - got.get(date)!) / 5) * 5;
  return min > 0 ? min + w.travel : 0;
}
/** That work on the clock: the day's first free time, around its meals and plans. */
function holdWork(s: State, date: string, out: Block[]) {
  let left = assumedWork(s, date), n = 0;
  if (left) for (const [a, b] of freeSlots([...out].sort((x, y) => x.start - y.start || x.end - y.end), 0)) {
    const len = Math.min(left, b - a); if (len < 15) continue;
    out.push({ key: `f:work:${n++}`, start: a, end: a + len, title: 'Work (assumed)', sub: 'Shifts not entered yet · travel included', kind: 'event', blocking: true });
    if ((left -= len) < 15) break;
  }
}

/** Tasks folded into the morning routine on their days: every `everyDays` days from their start date. */
function morningAddOns(s: State, date: string) { return addOns(s, date, 'morning'); }
/** The same for the bedtime routine. */
function bedAddOns(s: State, date: string) { return addOns(s, date, 'bed'); }
/** Extras folded into the bedtime routine on their days: it starts that much earlier, bedtime itself stays put. */
const bedtimeExtras = (s: State, date: string) => bedAddOns(s, date).reduce((x, m) => x + m.minutes, 0);
function addOns(s: State, date: string, where: 'morning' | 'bed') {
  return s.missions.filter((m) => (where === 'morning' ? m.inMorning : m.atBedtime) && !m.archived && !(m.skipOn || []).includes(date) && (!m.notBefore || date >= m.notBefore)
    && (!m.days || m.days.includes(weekday(date))) && (!m.nth || inWeeks(date, m.nth))
    && (!m.everyDays || !m.notBefore || Math.round((parseD(date).getTime() - parseD(m.notBefore).getTime()) / 86400000) % m.everyDays === 0));
}

/** Free intervals between the morning routine and Off Duty. */
export function freeSlots(blocks: Block[], from: number): [number, number][] {
  const off = blocks.find((b) => b.kind === 'offduty')!;
  const morning = blocks.find((b) => b.key === 'f:morning')!;
  let cur = Math.max(from, morning.end);
  const out: [number, number][] = [];
  for (const b of blocks.filter((x) => x.blocking && x.start < off.start && x.key !== 'f:morning')) {
    if (b.start > cur) out.push([cur, b.start]);
    cur = Math.max(cur, b.end);
  }
  if (off.start > cur) out.push([cur, off.start]);
  return out;
}

/** A meal he started today and hasn't tapped done on, still within twice its usual length (after that, assume he forgot). */
export function eatingNow(s: State, date: string, nowMin: number): 'lunch' | 'dinner' | null {
  const d = s.days[date];
  for (const meal of ['lunch', 'dinner'] as const) {
    const got = d?.ate?.[meal]; if (!got || got.end !== undefined || nowMin < got.at) continue;
    const len = Math.max(mealLen(s, meal, date), meal === 'lunch' ? s.settings.lunchMin : s.settings.dinnerMin);
    if (nowMin < got.at + 2 * len) return meal;
  }
  return null;
}

/** How long dishes really take: the median of the last ones he timed (3 or more), else the setting. */
function learnedDishes(s: State): number {
  const xs: number[] = [];
  for (const [, d] of Object.entries(s.days || {}).sort(([a], [b]) => a.localeCompare(b))) for (const r of Object.values(d.dishes || {})) if (r && r.end !== undefined && r.end - r.start >= 60000) xs.push((r.end - r.start) / 60000);
  const last = xs.slice(-10).sort((a, b) => a - b);
  return last.length >= 3 ? Math.max(5, Math.round(last[Math.floor(last.length / 2)] / 5) * 5) : s.settings.dishesMin;
}

/** US holidays he'll likely have plans on (until he says what they are). */
export function holidayName(date: string): string | null {
  const [y, mo, d] = date.split('-').map(Number), wd = weekday(date);
  const nth = (n: number) => Math.ceil(d / 7) === n, last = d + 7 > new Date(y, mo, 0).getDate();
  const easter = (() => { const a = y % 19, b = Math.floor(y / 100), c = y % 100, dd = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - dd - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451); return [Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1]; })();
  if (mo === 1 && d === 1) return "New Year's Day";
  if (mo === 12 && d === 31) return "New Year's Eve";
  if (mo === 12 && (d === 24 || d === 25)) return d === 24 ? 'Christmas Eve' : 'Christmas';
  if (mo === 7 && d === 4) return 'Independence Day';
  if (mo === 11 && wd === 4 && nth(4)) return 'Thanksgiving';
  if (mo === 11 && wd === 5 && d >= 23 && d <= 29) return 'Day after Thanksgiving';
  if (mo === 5 && wd === 1 && last) return 'Memorial Day';
  if (mo === 9 && wd === 1 && nth(1)) return 'Labor Day';
  if (mo === easter[0] && d === easter[1]) return 'Easter';
  return null;
}
