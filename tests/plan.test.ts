import { describe, it, expect } from 'vitest';
import { sample } from './fixture';
import { forecast } from '../src/model/forecast';
import { dayNeeds, R } from '../src/model/needs';
import { joinTouching, layoutDay, planSig, type PlanItem } from '../src/model/layout';
import { assumedWork, fixedBlocks, wakeFor, bedPrepFor } from '../src/model/schedule';
import { addDays, dateOf, fmtT, nowTs } from '../src/model/time';
import { ladderDue } from '../src/model/tasks';
import type { State } from '../src/model/types';

const at = (iso: string) => new Date(iso).getTime();
const MON = '2026-11-09', NOW = at('2026-11-09T07:00:00');
let n = 0;
const fresh = (): State => { const s = sample(); s.updatedAt = ++n; return s; };
const plan = (s: State, date = MON, now = NOW) => layoutDay(s, forecast(s, now), date, now);
const tasks = (xs: PlanItem[]) => xs.filter((i) => i.kind === 'mission' && !i.done);
const overlaps = (xs: PlanItem[]) => {
  const busy = xs.filter((i) => i.end > i.start && (i.kind === 'mission' || i.block?.blocking) && i.block?.kind !== 'sleep').sort((a, b) => a.start - b.start);
  return busy.some((a, i) => busy.slice(i + 1).some((b) => b.start < a.end && !(a.block?.evtId && a.block.evtId === b.block?.evtId)));
};

describe('schedule', () => {
  it('default day: wake 8:00, Off Duty before bed, asleep after', () => {
    const b = fixedBlocks(fresh(), MON);
    expect(fmtT(b.find((x) => x.key === 'f:morning')!.start)).toBe('8:00');
    expect(b.find((x) => x.kind === 'offduty')!.end).toBeLessThan(b.find((x) => x.kind === 'sleep')!.start);
  });
  it('an early commitment moves the wake-up and the night before', () => {
    const s = fresh();
    s.events.push({ id: 'x', title: 'Shift', kind: 'shift', date: '2026-11-13', start: 420, end: 780, travel: 20 });
    expect(wakeFor(s, '2026-11-13')).toBe(340);
    expect(bedPrepFor(s, '2026-11-12')).toBe(1390 - 140);
  });
});

describe('a day', () => {
  it('has the floor, deadline work and goals, with nothing overlapping and Off Duty left alone', () => {
    const xs = plan(fresh());
    const ids = new Set(tasks(xs).map((i) => i.missionId));
    for (const id of ['cards', 'stretch', 'strength', 'breathe']) expect(ids.has(id)).toBe(true);
    expect(ids.has('exam-steps')).toBe(true);
    expect(overlaps(xs)).toBe(false);
    const off = xs.find((i) => i.block?.kind === 'offduty')!;
    expect(tasks(xs).some((i) => i.start < off.end && off.start < i.end)).toBe(false);
  });
  it('fills the day: little free time is left', () => {
    const xs = plan(fresh());
    const fixedMin = xs.filter((i) => i.kind === 'fixed' && i.block?.blocking && i.block.kind !== 'sleep').reduce((a, i) => a + i.end - i.start, 0);
    const taskMin = tasks(xs).reduce((a, i) => a + i.end - i.start, 0);
    expect(taskMin).toBeGreaterThan(0.6 * (21 * 60 - 8 * 60 - fixedMin));
  });
  it('workouts wait after a meal', () => {
    const xs = plan(fresh());
    const lunch = xs.find((i) => i.block?.meal === 'lunch' && i.block.kind === 'meal')!;
    for (const w of tasks(xs).filter((i) => i.missionId === 'court')) expect(w.start >= lunch.end + 90 || w.end <= lunch.start).toBe(true);
  });
  it('a skipped task leaves today; a date it can\'t happen on leaves that day', () => {
    const s = fresh();
    s.days[MON] = { misses: [{ m: 'sketch', at: 600, skip: true }] };
    expect(tasks(plan(s)).some((i) => i.missionId === 'sketch')).toBe(false);
    const s2 = fresh();
    s2.missions.find((m) => m.id === 'court')!.skipOn = [MON];
    expect(tasks(plan(s2)).some((i) => i.missionId === 'court')).toBe(false);
  });
  it('the weekly rest day has the core floor and nothing more', () => {
    const s = fresh(); for (const o of s.objectives) if (o.due) o.due = '2027-06-01';
    const sun = '2026-11-15', xs = tasks(plan(s, sun));
    expect(xs.length).toBeGreaterThan(0);
    expect(xs.every((i) => ['cards', 'stretch', 'strength', 'breathe'].includes(i.missionId!))).toBe(true);
  });
  it('steps of a chain stay in order', () => {
    const s = fresh();
    s.missions.find((m) => m.id === 'exam-steps')!.unitsLeft = 1;
    const xs = tasks(plan(s, MON, at('2026-11-09T07:00:00')));
    const a = xs.find((i) => i.missionId === 'exam-steps'), b = xs.find((i) => i.missionId === 'exam-tests');
    if (a && b) expect(b.start).toBeGreaterThanOrEqual(a.end);
  });
  it('the same data always gives the same day', () => {
    const s = fresh();
    expect(JSON.stringify(plan(s))).toBe(JSON.stringify(plan(s)));
  });
  it('a saved plan stands until something it depends on changes', () => {
    const s = fresh(), now = at('2026-11-09T10:00:00');
    s.days[MON] = { morningEnd: at('2026-11-09T08:50:00') };
    const sig = planSig(s, MON);
    s.days[MON].plan = { sig, items: [{ key: 'm:sketch:0', missionId: 'sketch', start: 700, end: 730, title: 'sketch' }] };
    s.updatedAt = ++n;
    expect(tasks(plan(s, MON, now)).map((i) => i.key)).toEqual(['m:sketch:0']);
    s.events.push({ id: 'y', title: 'Thing', kind: 'event', date: MON, start: 900, end: 960, travel: 0 });
    s.updatedAt = ++n;
    expect(tasks(plan(s, MON, now)).length).toBeGreaterThan(1);
  });
  it('tomorrow and later days are planned too', () => {
    const s = fresh();
    expect(tasks(plan(s, addDays(MON, 1))).length).toBeGreaterThan(3);
    expect(tasks(plan(s, addDays(MON, 10))).length).toBeGreaterThan(3);
  });
});

describe('deadlines', () => {
  it('lands on time with room to spare: no warning', () => {
    const fc = forecast(fresh(), NOW);
    expect(fc.warns.filter((w) => w.objectiveId === 'course')).toEqual([]);
    expect(fc.landing.course! <= '2026-12-05').toBe(true);
  });
  it('MISSION FAILURE when even every free hour is not enough', () => {
    const s = fresh();
    s.missions.find((m) => m.id === 'course-lessons')!.unitsLeft = 2000;
    expect(forecast(s, NOW).warns.some((w) => w.objectiveId === 'course' && w.kind === 'failure')).toBe(true);
  });
  it('DANGER ZONE when his usual pace is not enough, and its tasks today are marked', () => {
    const s = fresh();
    s.missions.find((m) => m.id === 'course-lessons')!.unitsLeft = 150;
    const fc = forecast(s, NOW);
    expect(fc.warns.some((w) => w.kind === 'caution' || w.kind === 'danger')).toBe(true);
    expect(tasks(layoutDay(s, fc, MON, NOW)).some((i) => i.missionId === 'course-lessons' && i.must === 'danger')).toBe(true);
  });
  it('waits for a grading period before the next step', () => {
    const s = fresh();
    Object.assign(s.missions.find((m) => m.id === 'cert-course')!, { unitsLeft: 0, doneAt: MON });
    const fc = forecast(s, NOW);
    for (let t = 0; t < 14; t++) expect(fc.days[t].needs.some((x) => x.missionId === 'cert-exam')).toBe(false);
  });
});

describe('a missed task', () => {
  it('stays in today\'s plan later on; something less important gives way', () => {
    const s = fresh(), now = at('2026-11-09T13:00:00');
    s.days[MON] = { morningEnd: at('2026-11-09T08:50:00'), misses: [{ m: 'exam-steps', at: 600 }] };
    expect(tasks(plan(s, MON, now)).some((i) => i.missionId === 'exam-steps' && i.start >= 780)).toBe(true);
  });
});

describe('FINAL SHOT', () => {
  it('marks work that, skipped today, loses a deadline even giving everything, and lets it use Off Duty', () => {
    const s = fresh();
    s.objectives.find((o) => o.id === 'exam')!.due = '2026-11-11';
    s.missions.find((m) => m.id === 'exam-steps')!.unitsLeft = 14;
    const fc = forecast(s, NOW);
    expect(fc.must['exam-steps']?.kind).toBe('final');
    expect(tasks(layoutDay(s, fc, MON, NOW)).some((i) => i.missionId === 'exam-steps' && i.must === 'final')).toBe(true);
  });
});


describe('rest day', () => {
  const SUN = '2026-11-15';
  it('stays free of deadline work when the deadlines are on time anyway', () => {
    const s = fresh(); for (const o of s.objectives) if (o.due) o.due = '2027-06-01';
    expect(tasks(plan(s, SUN)).some((i) => s.missions.find((m) => m.id === i.missionId)?.kind === 'work')).toBe(false);
  });
  it('takes the least deadline work that saves a deadline, marked DANGER ZONE', () => {
    let used = false;
    for (const u of [60, 80, 100, 120, 140, 160, 180, 200, 220, 240, 260, 280, 300]) {
      const s = fresh();
      s.missions.find((m) => m.id === 'course-lessons')!.unitsLeft = u;
      const xs = tasks(plan(s, SUN)).filter((i) => s.missions.find((m) => m.id === i.missionId)?.kind === 'work');
      if (xs.length) { used = true; expect(xs.every((i) => i.must)).toBe(true); }
    }
    expect(used).toBe(true);
  });
});

describe('later days', () => {
  it('show CAUTION or DANGER ZONE on work for a deadline that misses at the usual pace', () => {
    const s = fresh();
    s.missions.find((m) => m.id === 'course-lessons')!.unitsLeft = 200;
    const fc = forecast(s, NOW);
    expect(fc.lateIds.length).toBeGreaterThan(0);
    expect(tasks(layoutDay(s, fc, addDays(MON, 1), NOW)).some((i) => i.must === 'danger' || i.must === 'caution')).toBe(true);
  });
});

describe('labels', () => {
  it('a saved plan\'s blocks are named from where the task stands now', () => {
    const s = fresh(), now = at('2026-11-09T10:00:00');
    s.missions.find((m) => m.id === 'exam-steps')!.labels = Array.from({ length: 23 }, (_, i) => `Part ${Math.floor(i / 2) + 1}|half ${(i % 2) + 1}`);
    s.days[MON] = { morningEnd: at('2026-11-09T08:50:00') };
    s.days[MON].plan = { sig: planSig(s, MON), items: [{ key: 'm:exam-steps:1', missionId: 'exam-steps', start: 900, end: 930, title: 'exam-steps', sub: 'stale', units: 1 }] };
    s.updatedAt = ++n;
    const it = tasks(plan(s, MON, now)).find((i) => i.missionId === 'exam-steps')!;
    expect(it.sub).toContain('Part 6');
  });
});

describe('learning how long things take', () => {
  it('counts runs stopped partway by what got done, and newer runs count more', async () => {
    const { factor } = await import('../src/model/learn');
    const s = fresh(), log = (i: number, min: number, units: number, done: boolean) => ({ id: 'l' + i, missionId: 'course-lessons', date: MON, start: i * 1e7, end: i * 1e7 + min * 60000, plannedMin: 60, units, done });
    s.logs = [log(1, 30, 1, true), log(2, 30, 1, true), log(3, 60, 1, false)];
    expect(factor(s, 'course-lessons')).toBeGreaterThan(1.3);
    s.logs.push(log(4, 30, 1, true), log(5, 30, 1, true), log(6, 30, 1, true));
    expect(factor(s, 'course-lessons')).toBeLessThan(1.2);
  });
});

describe('session goals that start midweek', () => {
  it('get a first session that same week, on or after the start', () => {
    const s = fresh(), m = s.missions.find((x) => x.id === 'court')!;
    m.guarantee = [{ from: '2026-11-14', min: 135 }]; m.notBefore = '2026-11-14'; delete m.weeklyMin; m.restBetween = true;
    s.objectives = s.objectives.filter((o) => !o.due); s.missions = s.missions.filter((x) => s.objectives.some((o) => o.id === x.objectiveId));
    const fc = forecast(s, NOW), on = [0, 1, 2, 3, 4, 5].map((i) => addDays(MON, i)).filter((d) => tasks(layoutDay(s, fc, d, NOW)).some((i) => i.missionId === 'court'));
    expect(on).toEqual(['2026-11-14']);
  });
});

describe('what tapping a block can do', () => {
  it("trips and the time out before an event can't remove the event; the event itself can", async () => {
    const { dayView } = await import('../src/model/vm');
    const s = fresh();
    s.events.push({ id: 'one', title: 'First', kind: 'event', date: MON, start: 600, end: 660, travel: 20, travelBack: 0 }, { id: 'two', title: 'Second', kind: 'event', date: MON, start: 780, end: 840, travel: 30 });
    const ps = dayView(s, NOW).panels, act = (k: string) => ps.find((p) => p.key === k)?.act;
    expect([act('f:out:one'), act('f:to:two'), act('f:from:two'), act('f:ev:two')]).toEqual(['info', 'info', 'info', 'event']);
  });
});

describe('living through a day', () => {
  const on = (date: string, min: number) => new Date(`${date}T00:00:00`).getTime() + min * 60000;
  const wash = { id: 'wash', objectiveId: '', title: 'Wash', kind: 'chore' as const, energy: 'none' as const, minutes: 5, minLevel: 1 as const, everyDays: 5, lastAt: addDays(MON, -5), steps: [{ at: 0, min: 5, title: 'one' }, { at: 60, min: 5, title: 'two' }] };
  it('a chore that is due shows on the day it comes up, not on every day after', () => {
    const s = fresh(); s.missions.push(wash);
    const shown = Array.from({ length: 8 }, (_, i) => addDays(MON, i)).filter((d) => layoutDay(s, forecast(s, NOW), d, NOW).some((i) => i.key === 'c:wash:0'));
    expect(shown).toEqual([MON, addDays(MON, 5)]);
  });
  it('a chore step with no room left today waits for tomorrow instead of landing on the bedtime routine', () => {
    const s = fresh(), late = on(MON, 1420); s.missions.push(wash);
    s.logs.push({ id: 'w', missionId: 'wash', date: MON, start: on(MON, 1200), end: on(MON, 1205), plannedMin: 5, units: 1, done: true, step: 0 });
    expect(layoutDay(s, forecast(s, late), MON, late).some((i) => i.key === 'c:wash:1')).toBe(false);
    expect(layoutDay(s, forecast(s, late), addDays(MON, 1), late).some((i) => i.key === 'c:wash:1')).toBe(true);
  });
  it('a meal past its window changes nothing (so the app never re-plans in circles)', async () => {
    const { S, actions, adopt } = await import('../src/model/store'); const { setNowOverride } = await import('../src/model/time');
    setNowOverride(new Date(on(MON, 890)).toISOString()); adopt(fresh());
    const before = S(); actions.mealLate('lunch'); expect(S()).toBe(before); setNowOverride(null);
  });
  it('starting one block of a task leaves its other blocks on the plan', async () => {
    const { S, actions, adopt } = await import('../src/model/store'); const { setNowOverride } = await import('../src/model/time'); const { planSig } = await import('../src/model/layout');
    setNowOverride(new Date(on(MON, 600)).toISOString()); const s = fresh(); const b = (key: string, start: number) => ({ key, missionId: 'exam-steps', start, end: start + 30, title: 'x', units: 1, baseMin: 30, min: 30 });
    s.days[MON] = { morningEnd: on(MON, 540) }; adopt(s); actions.savePlan(planSig(S(), MON), [b('m:exam-steps:1', 600), b('m:exam-steps:0', 900)]);
    actions.start('exam-steps', 1, 30, undefined, 'm:exam-steps:1');
    const got = layoutDay(S(), forecast(S(), on(MON, 600)), MON, on(MON, 600)).filter((i) => i.missionId === 'exam-steps');
    expect(got.map((i) => [i.start, !!i.running])).toEqual([[600, true], [900, false]]); setNowOverride(null);
  });
  it('a task that must be one block gets its time even on a day cut up by short ones', () => {
    const s = sample(), d = '2026-11-12', now = new Date(d + 'T07:00').getTime();
    s.missions = [{ id: 'long', objectiveId: '', title: 'Long block', kind: 'habit', energy: 'mental', minutes: 120, minLevel: 1, whole: true }] as any;
    for (let k = 0; k < 6; k++) s.missions.push({ id: 'short' + k, objectiveId: '', title: 'Short ' + k, kind: 'habit', energy: 'none', minutes: 60, minLevel: 1, core: true } as any);
    s.events = [{ id: 'e', title: 'Out', kind: 'event', date: d, start: 600, end: 720, travel: 0 }] as any; s.logs = [];
    const items = layoutDay(s, forecast(s, now), d, now), long = items.filter((x) => x.missionId === 'long');
    expect(long.length).toBe(1);
    expect(long[0].end - long[0].start).toBe(120);
    const plain = structuredClone(s); delete plain.missions[0].whole; plain.updatedAt++;
    const count = (xs: PlanItem[]) => xs.filter((x) => x.missionId?.startsWith('short')).length;
    expect(count(items)).toBe(count(layoutDay(plain, forecast(plain, now), d, now))); // nothing above it is dropped for it
  });
  it('a short stand-in shows only on days the full task is not on the plan', () => {
    const d = '2026-11-12', now = new Date(d + 'T07:00').getTime();
    const mk = (busy: boolean, skipped: string[] = []) => {
      const s = sample(); s.logs = []; s.days = skipped.length ? { [d]: { skipped } } : {};
      s.missions = [
        { id: 'full', objectiveId: '', title: 'Full', kind: 'habit', energy: 'mental', minutes: 120, minLevel: 1, whole: true, days: [4] },
        { id: 'short', objectiveId: '', title: 'Short', kind: 'habit', energy: 'mental', minutes: 10, minLevel: 1, core: true, timeBox: true, insteadOf: 'full' },
      ] as any;
      s.events = busy ? [{ id: 'e', title: 'Out', kind: 'event', date: d, start: 600, end: 1200, travel: 0 }] as any : [];
      return s;
    };
    const ids = (s: any, date = d) => layoutDay(s, forecast(s, now), date, now).filter((x) => x.missionId).map((x) => x.missionId);
    expect(ids(mk(false))).toEqual(['full']);
    expect(ids(mk(true))).toEqual(['short']);
    expect(ids(mk(false, ['full']))).toEqual(['short']);
    expect(ids(mk(false, ['full', 'short']))).toEqual([]);
    expect(ids(mk(false), '2026-11-13')).toEqual(['short']); // a day the full task isn't due
  });
  it('sessions a week go as far apart as they can, and a missed one moves instead of being dropped', () => {
    const week = ['09', '10', '11', '12', '13', '14'].map((d) => `2026-11-${d}`); // Monday to Saturday
    const on = (today: string, logs: string[] = [], busy: string[] = []) => {
      const s = sample(), now = new Date(today + 'T07:00').getTime(), at = (d: string) => new Date(d + 'T10:00').getTime();
      s.days = {}; s.missions = [{ id: 'les', objectiveId: '', title: 'Lesson', kind: 'practice', energy: 'mental', minutes: 75, minLevel: 1, dailyCapMin: 75, sessions: 2, whole: true, guarantee: [{ from: '2026-01-01', min: 150 }] }] as any;
      s.events = busy.map((d) => ({ id: d, title: 'Out', kind: 'event', date: d, start: 545, end: 1300, travel: 0 })) as any;
      s.logs = logs.map((d) => ({ id: d, missionId: 'les', date: d, start: at(d), end: at(d) + 75 * 60000, plannedMin: 75, units: 1, done: true })) as any;
      const fc = forecast(s, now);
      return week.filter((d) => d >= today && layoutDay(s, fc, d, now).some((x) => x.missionId === 'les' && !x.done));
    };
    const [mon, tue, wed, thu, fri, sat] = week;
    const gap = (xs: string[]) => (new Date(xs[1]).getTime() - new Date(xs[0]).getTime()) / 86400000;
    expect(on(mon)).toHaveLength(2); expect(gap(on(mon))).toBeGreaterThanOrEqual(3);
    expect(on(wed, [mon])).toEqual([thu]);
    expect(on(thu, [mon], [thu])).toEqual([fri]);
    expect(on(fri)).toEqual([fri, sat]);            // none yet: closer together rather than dropped
    expect(on(mon, [], [mon, wed, thu, sat])).toEqual([tue, fri]);
  });
  it('finishing early re-plans only when the expected time changed, and leaves the time won open', async () => {
    const { S, actions, adopt } = await import('../src/model/store'); const { setNowOverride } = await import('../src/model/time'); const { planSig } = await import('../src/model/layout');
    const go = (past: number) => {
      const s = fresh(), m = s.missions.find((x) => x.id === 'exam-steps')!; s.missions = [m]; m.unitsLeft = 20; delete m.after; s.events = []; s.logs = [];
      for (let k = 0; k < past; k++) s.logs.push({ id: 'p' + k, missionId: m.id, date: '2026-11-0' + (k + 1), start: new Date(`2026-11-0${k + 1}T10:00`).getTime(), end: new Date(`2026-11-0${k + 1}T10:00`).getTime() + 4 * m.minutes * 60000, plannedMin: 4 * m.minutes, units: 4, done: true });
      const len = 4 * m.minutes; // the block he starts at 10:00
      const b = (key: string, start: number) => ({ key, missionId: m.id, start, end: start + len, title: 'x', units: 4, baseMin: len, min: len });
      s.days[MON] = { morningEnd: on(MON, 540) }; setNowOverride(new Date(on(MON, 600)).toISOString()); adopt(s);
      actions.savePlan(planSig(S(), MON), [b('m:exam-steps:0', 600), b('m:exam-steps:1', 900)]);
      actions.start(m.id, 4, len, undefined, 'm:exam-steps:0');
      const end = 600 + Math.ceil(len / 2 / 5) * 5; setNowOverride(new Date(on(MON, end)).toISOString()); actions.finish(true);
      const left = layoutDay(S(), forecast(S(), on(MON, end)), MON, on(MON, end)).filter((x) => x.missionId && !x.done);
      setNowOverride(null);
      return { left, end, due: 600 + len, kept: !!S().days[MON].plan };
    };
    const same = go(0); // too few times to have learned anything: everything stays where it is
    expect(same.kept).toBe(true); expect(same.left.map((x) => x.start)).toEqual([900]);
    const learned = go(4);
    expect(learned.kept).toBe(false); expect(learned.left.length).toBeGreaterThan(0);
    for (const x of learned.left) expect(x.start).toBeGreaterThanOrEqual(learned.due);
    const x = learned.left[0]; expect(x.end - x.start).toBeLessThan(x.baseMin!); // planned with the new, shorter length
  });
  it('on-pace deadline work ranks below the floor and stops at its share; late work, and everything lined up with it, ranks above it', () => {
    const go = (units: number, next = 0) => {
      const s = fresh(); s.logs = []; s.days = {}; s.events = [];
      const o = (id: string) => ({ id, skillId: '', title: id, sub: '', status: '', target: '', due: addDays(MON, 60), steady: true }), m = (id: string, left: number, more: object = {}) => ({ id, objectiveId: id, title: id, kind: 'work', energy: 'mental', minutes: 10, minLevel: 1, unitsLeft: left, unitsTotal: left, ...more }) as any;
      s.objectives = [o('a'), ...(next ? [o('b')] : [])]; s.missions = [m('a', units), ...(next ? [m('b', next, { afterNoWait: ['a'] })] : [])];
      const fc = forecast(s, NOW), rows = new Set(dayNeeds(s, fc, addDays(MON, 1)).needs.filter((n) => n.missionId === 'a' && n.row !== R.ahead).map((n) => n.row));
      return { late: fc.lateIds, rows: [...rows], today: plan(s).filter((i) => i.missionId === 'a').reduce((x, i) => x + i.end - i.start, 0) };
    };
    const ok = go(60), behind = go(4000), line = go(60, 4000);
    expect(ok.late).toEqual([]); expect(ok.rows).toEqual([R.pace]); expect(R.pace).toBeGreaterThan(R.floor);
    expect(ok.today).toBeLessThan(120); // the rest of the day stays free
    expect(behind.late).toEqual(['a']); expect(Math.max(...behind.rows)).toBeLessThan(R.floor);
    expect(line.late).toEqual(['a', 'b']); expect(line.rows).toEqual(behind.rows); // one line, one tag
  });
  it('time won by finishing early stays free even when it is the only free time left', () => {
    const at = (open?: [number, number]) => {
      const s = fresh(), m = s.missions.find((x) => x.id === 'exam-steps')!; s.missions = [m]; m.unitsLeft = 200; delete m.after; s.logs = [];
      s.events = [{ id: 'a', title: 'Out', kind: 'event', date: MON, start: 700, end: 1300, travel: 0 }] as any;
      s.days[MON] = { morningEnd: on(MON, 540), ...(open ? { open } : {}) };
      return layoutDay(s, forecast(s, on(MON, 600)), MON, on(MON, 600)).filter((x) => x.missionId && !x.done && x.start < 700);
    };
    expect(at().length).toBeGreaterThan(0);   // without it, work goes there
    expect(at([600, 700])).toEqual([]);
  });
  it('meals are planned at the length they usually take, ignoring mis-taps', async () => {
    const { mealLen } = await import('../src/model/schedule');
    const go = (took: number[], own?: number) => {
      const s = fresh(); s.days = own ? { [MON]: { lunchMin: own } } : {};
      took.forEach((x, i) => { s.days[`2026-10-${10 + i}`] = { ate: { lunch: { at: 750, end: 750 + x } } }; });
      return mealLen(s, 'lunch', MON);
    };
    const set = fresh().settings.lunchMin;
    expect(go([12, 12])).toBe(set);               // too few to tell
    expect(go([12, 14, 11, 1, 1, 1, 300])).toBe(15); // 1-minute taps and forgotten ones don't count
    expect(go([44, 41, 43])).toBe(45);
    expect(go([12, 14, 11], 60)).toBe(60);        // a length set for the day wins
    const s = fresh(); s.days = {}; [44, 41, 43].forEach((x, i) => { s.days[`2026-10-${10 + i}`] = { ate: { lunch: { at: 750, end: 750 + x } } }; });
    const b = layoutDay(s, forecast(s, on(MON, 480)), MON, on(MON, 480)).find((x) => x.block?.key === 'f:lunch')!;
    expect(b.end - b.start).toBe(45);
  });
  it('finishing a meal early re-plans the rest of the day, using the time it freed', async () => {
    const { S, actions, adopt } = await import('../src/model/store'); const { setNowOverride } = await import('../src/model/time'); const { planSig } = await import('../src/model/layout');
    const s = fresh(), m = s.missions.find((x) => x.id === 'exam-steps')!; s.missions = [m]; m.unitsLeft = 40; delete m.after; s.logs = []; s.events = [];
    s.days = { [MON]: { morningEnd: on(MON, 540), ate: { lunch: { at: 750 } }, lunchMin: 60 } };
    const at = (n: number) => { setNowOverride(new Date(on(MON, n)).toISOString()); return layoutDay(S(), forecast(S(), on(MON, n)), MON, on(MON, n)).filter((x) => x.missionId && !x.done); };
    setNowOverride(new Date(on(MON, 751)).toISOString()); adopt(s);
    const first = at(751)[0]; expect(first.start).toBeGreaterThanOrEqual(810);
    actions.savePlan(planSig(S(), MON), at(751).map((x) => ({ key: x.key, missionId: x.missionId!, start: x.start, end: x.end, title: x.title, units: x.units, baseMin: x.baseMin, min: x.min })) as any);
    expect(at(765)[0].start).toBe(first.start);   // still eating: nothing moves
    actions.doneEating('lunch');
    expect(at(765)[0].start).toBeLessThan(810);   // done: the rest starts sooner
    setNowOverride(null);
  });
  describe('planned nights', () => {
    const D = (n: number) => `2026-11-${String(n).padStart(2, '0')}`;
    const go = (ev: [number, number, number][], extra: any = {}) => {
      const s = fresh(); s.days = {}; s.logs = []; s.missions = []; s.settings = { ...s.settings, morningMin: 60, bedPrepMin: 45, nights: { from: D(3), need: 490, awake: 20, fall: 10, settle: 20, cap: 600, earlier: 60, later: 120, workoutGap: 240, ...extra } };
      s.events = ev.map(([d, a, b]) => ({ id: `${d}-${a}`, title: 'Out', kind: 'event', date: D(d), start: a, end: b, travel: 20 })) as any;
      return s;
    };
    const up = (s: any, a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => wakeFor(s, D(a + i)));
    it('free days: the latest alarm, in bed 9 hours before', () => {
      const s = go([]); expect(wakeFor(s, D(12))).toBe(600);
      const b = fixedBlocks(s, D(12));
      expect(b.find((x) => x.key === 'f:sleep')).toMatchObject({ start: 1500, end: 2040, title: 'In bed', sub: 'Alarm 10:00' });
      const din = b.find((x) => x.key === 'f:dinner')!, dish = b.find((x) => x.key === 'f:dishes2');
      expect(b.find((x) => x.key === 'f:bed')!.start).toBe(dish?.end ?? din.end); // right after dinner, not right before bed
      expect(b.filter((x) => x.key.startsWith('f:y:')).map((x) => [x.start, x.end])).toEqual([[0, 60], [60, 600]]); // last night, past midnight
    });
    it('eases an hour a day toward an early start, and up to two hours a day after it', () => {
      expect(up(go([[14, 420, 780]]), 9, 17)).toEqual([600, 580, 520, 460, 400, 340, 460, 580, 600]);
    });
    it('home late: sleeps in when the day allows it, else makes the lost sleep up over 4 nights', () => {
      const free = go([[12, 1200, 1430]]); // home 12:10 AM + 45 min routine: in time for the usual night
      expect(wakeFor(free, D(13))).toBe(600);
      const s = go([[12, 1200, 1430], [13, 540, 600]]); // up by 7:40 the next day
      const n = fixedBlocks(s, D(12)).find((x) => x.key === 'f:sleep')!;
      expect([n.start, n.end]).toEqual([1495, 1440 + 460]); // 6 h 45 in bed: 2 h 15 short
      const len = (d: number) => { const x = fixedBlocks(s, D(d)).find((y) => y.key === 'f:sleep')!; return x.end - x.start; };
      expect([13, 14, 15, 16, 17].map(len)).toEqual([575, 575, 575, 575, 540]);
    });
    it('the first planned night starts from the usual wake-up, and days before it are untouched', () => {
      const s = go([], { from: D(12) }); expect(wakeFor(s, D(11))).toBe(s.settings.wake); expect(wakeFor(s, D(12))).toBe(Math.min(600, s.settings.wake + 120));
    });
    it('an alarm set by hand for one morning wins, and the nights before ease toward it', () => {
      const s = go([[14, 420, 780]]); s.days[D(13)] = { alarm: 460 };
      expect(up(s, 11, 15)).toEqual([580, 520, 460, 340, 460]);
      expect(fixedBlocks(s, D(12)).find((x) => x.key === 'f:sleep')!.start).toBe(1440 + 460 - 540);
    });
    it('a night he really slept short is made up over the next 4, even one before the system started', () => {
      const len = (s: any, d: number) => { const x = fixedBlocks(s, D(d)).find((y) => y.key === 'f:sleep')!; return x.end - x.start; };
      const s = go([], { from: D(13) }); s.days[D(12)] = { slept: 370 }; // 2 h short
      expect([12, 13, 14, 15, 16].map((d) => len(s, d))).toEqual([570, 570, 570, 570, 540]);
      const r = go([]); r.days[D(20)] = { slept: 430 }; // 1 h short, in the middle
      expect([18, 19, 20, 21, 22, 23, 24].map((d) => len(r, d))).toEqual([540, 540, 555, 555, 555, 555, 540]);
    });
    it('extra sleep comes off what is still owed and shortens the nights left; owing nothing, it changes nothing', () => {
      const len = (s: any, d: number) => { const x = fixedBlocks(s, D(d)).find((y) => y.key === 'f:sleep')!; return x.end - x.start; };
      const mk = (days: Record<number, object>) => { const s = go([]); for (const [d, v] of Object.entries(days)) s.days[D(Number(d))] = v; return [20, 21, 22, 23, 24].map((d) => len(s, d)); };
      expect(mk({ 20: { slept: 370 } })).toEqual([570, 570, 570, 570, 540]); // 2 h short
      expect(mk({ 20: { slept: 370, nap: 60 } })).toEqual([555, 555, 555, 555, 540]); // half of it napped back that day
      expect(mk({ 20: { slept: 370 }, 21: { slept: 490 + 30 + 45 } })).toEqual([570, 555, 555, 555, 540]); // 45 min past a night that already made up 30
      expect(mk({ 20: { slept: 370 }, 21: { nap: 200 } })).toEqual([570, 540, 540, 540, 540]); // all paid back
      expect(mk({ 20: { slept: 620, nap: 90 } })).toEqual([540, 540, 540, 540, 540]); // nothing owed
      const s = go([]), u = up(s, 20, 24); s.days[D(20)] = { slept: 620 }; s.updatedAt += 1; expect(up(s, 20, 24)).toEqual(u); // the alarms don't move
    });
    it('the evening: the routine right after dinner and dishes, once home for good', () => {
      const x = { routine: 15 };
      const at = (s: any, d: number) => { const b = fixedBlocks(s, D(d)), f = (k: string) => b.find((y) => y.key === k); return { din: f('f:dinner')!, dish: f('f:dishes2'), bed: f('f:bed')!, sleep: f('f:sleep')!, off: b.filter((y) => y.kind === 'offduty') }; };
      const home = at(go([], x), 12), fed = home.dish?.end ?? home.din.end;
      expect([home.bed.start, home.bed.end]).toEqual([fed, fed + 15]);
      expect(home.off.reduce((a, o) => a + o.end - o.start, 0)).toBe(120);
      const out = at(go([[12, 1230, 1290]], x), 12); // out 8:30 to 9:30 PM, 20 min each way
      expect(out.bed.start).toBe(1310);
      const s = go([[12, 1080, 1200]], x); s.events[0].meals = ['dinner']; // dinner eaten out
      const ate = at(s, 12); expect(ate.bed.start).toBe(1220);
      const early = at(go([[13, 420, 780]], x), 12); // in bed 8:40 PM: Off Duty keeps its 2 hours around it
      expect(early.sleep.start).toBe(1240); expect(early.bed.end).toBeLessThanOrEqual(1240);
    });
    it('dinner does not count as Off Duty, and cooking for himself moves dinner so Off Duty is one block', () => {
      const x = { routine: 15 };
      const look = (day: any) => { const s = go([[13, 440, 780]], x); s.settings.dishDays = []; s.days[D(12)] = day; const b = fixedBlocks(s, D(12)); const off = b.filter((y) => y.kind === 'offduty' && y.end > y.start);
        for (const o of off) for (const y of b) if (y !== o && y.blocking && y.end > y.start) expect(y.start < o.end && o.start < y.end, `${y.title} over Off Duty`).toBe(false);
        return { off, total: off.reduce((n, o) => n + o.end - o.start, 0), din: b.find((y) => y.key === 'f:dinner')!, lunch: b.find((y) => y.key === 'f:lunch')!, bed: b.find((y) => y.key === 'f:sleep')!.start }; };
      const set = look({}); // dinner at its usual time
      expect(set.bed).toBe(1260); expect(set.total).toBe(120); expect(set.off.length).toBe(2);
      const own = look({ cook: true });
      expect(own.total).toBe(120); expect(own.off.length).toBe(1); expect(own.off[0].end).toBe(own.bed); expect(own.din.start).toBeLessThan(set.din.start); expect(own.din.start - own.lunch.end).toBeGreaterThanOrEqual(180);
      const fam = look({ cook: 'family' }); expect(fam.din.start).toBe(set.din.start); expect(fam.total).toBe(120); // the family's time stays
    });
    it('the bedtime routine can be timed, and each combination of extras learns its own length', () => {
      const s = go([[13, 440, 780]], { routine: 20 }), extra = (id: string, d: number, more = {}) => s.missions.push({ id, objectiveId: '', title: 'extra (some nights)', kind: 'habit', energy: 'none', minutes: 20, minLevel: 1, atBedtime: true, notFloor: true, notBefore: D(d), everyDays: 100, ...more } as any);
      extra('x', 12); extra('y', 10); extra('x-moved', 9, { sameAs: 'x' });
      const bed = (d: string) => fixedBlocks(s, d).find((x) => x.key === 'f:bed')!, len = (d: string) => bed(d).end - bed(d).start;
      const time = (d: number, from: number, took: number, w?: string[]) => { s.days[D(d)] = { ...(s.days[D(d)] || {}), bedtime: { start: on(D(d), from), end: on(D(d), from) + took * 60000, ...(w ? { with: w } : {}) } }; };
      expect([len(D(11)), len(D(12)), len(D(10))]).toEqual([20, 40, 40]);
      time(5, 1200, 29, []); expect([len(D(11)), len(D(12)), len(D(10))]).toEqual([30, 40, 40]); // only plain nights learn from a plain one
      time(6, 1200, 1, []); expect(len(D(11))).toBe(30); // a mis-tap doesn't count
      time(9, 1200, 54); expect([len(D(11)), len(D(12)), len(D(10))]).toEqual([30, 55, 40]); // x, moved to another day, is still x
      time(8, 1200, 25, ['x']); time(7, 1200, 60, ['x']); expect(len(D(12))).toBe(55); // the middle one
      // timed that evening: it sits where it really was, past midnight too
      s.days[D(12)] = { bedtime: { start: on(D(12), 1220) } }; expect(bed(D(12)).start).toBe(1220); expect(len(D(12))).toBe(55);
      time(12, 1220, 35); expect([bed(D(12)).start, bed(D(12)).end]).toEqual([1220, 1255]);
      time(12, 1430, 35); expect([bed(D(12)).start, bed(D(12)).end]).toEqual([1430, 1465]);
      expect(fixedBlocks(s, D(13)).find((x) => x.key === 'f:y:bed')).toMatchObject({ start: 0, end: 25 });
    });
    it('a bedtime routine still waiting for its start moves along with the clock, and what is planned goes around it', () => {
      const s = go([[13, 440, 780]], { routine: 30 }), d = D(12); s.updatedAt = ++n;
      const at = (m: number) => layoutDay(s, forecast(s, on(d, m)), d, on(d, m)), bed = (m: number) => at(m).find((x) => x.key === 'f:bed')!;
      s.days[d] = { morningEnd: on(d, 600), ate: { dinner: { at: 1080, end: 1100 } } }; const start = bed(1090).start, night = at(1090).find((x) => x.key === 'f:sleep')!.start;
      s.days[d].plan = { sig: planSig(s, d), items: at(1090).filter((i) => i.kind === 'mission' && !i.done).map((i) => ({ key: i.key, missionId: i.missionId!, start: i.start, end: i.end, title: i.title, units: i.units, baseMin: i.baseMin, min: i.min })) };
      expect(bed(start + 4).start).toBe(start);
      for (const m of [start + 7, start + 31, start + 60]) { expect(bed(m).start - m, `at ${m}`).toBeGreaterThanOrEqual(0); expect(bed(m).start - m).toBeLessThan(5); expect(overlaps(at(m).filter((x) => x.end > m))).toBe(false); expect(at(m).find((x) => x.key === 'f:sleep')!.start).toBe(night); }
      expect(bed(night - 5).end).toBe(night); // never past bedtime
      s.days[d].bedtime = { start: on(d, start + 20) }; expect(bed(start + 40).start).toBe(start + 20);
    });
    it('a task away from home goes before the routine, or the routine waits for him', () => {
      const m = { id: 'w', objectiveId: '', title: 'W', kind: 'practice', energy: 'physical', minutes: 60, minLevel: 1, workout: true, fitness: true, dailyCapMin: 60, travel: 20, guarantee: [{ from: D(1), min: 420 }] };
      const run = (ev: any) => { const s = go(ev, { routine: 15, workoutGap: 60 }); s.missions = [m] as any; const now = on(D(12), 400), l = layoutDay(s, forecast(s, now), D(12), now); return { w: l.find((x) => x.missionId === 'w')!, bed: l.find((x) => x.key === 'f:bed')!, sleep: l.find((x) => x.key === 'f:sleep')! }; };
      const a = run([]); expect(a.w.end).toBeLessThanOrEqual(a.bed.start);
      const b = run([[12, 640, 1070]]); // away until dinner: only the evening is left
      expect(b.w).toBeTruthy(); expect(b.bed.start).toBeGreaterThanOrEqual(b.w.end); expect(b.w.end - 20).toBeLessThanOrEqual(b.sleep.start - 60);
    });
    it('workouts end 4 hours before getting in bed', () => {
      const s = go([[13, 420, 780]]); const m = { id: 'w', objectiveId: '', title: 'W', kind: 'practice', energy: 'physical', minutes: 60, minLevel: 1, workout: true, fitness: true, dailyCapMin: 60, travel: 0, guarantee: [{ from: D(1), min: 420 }] };
      s.missions = [m] as any; const now = on(D(12), 400);
      const w = layoutDay(s, forecast(s, now), D(12), now).find((x) => x.missionId === 'w');
      const bed = fixedBlocks(s, D(12)).find((x) => x.key === 'f:sleep')!.start;
      expect(bed).toBe(1240); if (w) expect(w.end).toBeLessThanOrEqual(bed - 240);
      expect(w).toBeTruthy();
    });
  });
  it('a small habit does not sit between the piece of deadline work he is on and the rest of it', () => {
    for (const kind of ['danger', 'caution']) {
      const s = fresh(), m = s.missions.find((x) => x.id === 'exam-steps')!; m.minutes = 30; m.unitsLeft = 8; m.unitsTotal = 8; delete m.after; delete m.labels; s.logs = []; s.days = { [MON]: { skipMeals: ['lunch', 'dinner'] } };
      s.missions = [m, { id: 'small', objectiveId: '', title: 'Small', kind: 'habit', energy: 'mental', minutes: 15, minLevel: 1, core: true } as any];
      s.events = [[545, 600], [800, 900], [920, 1300]].map(([a, b]) => ({ id: `e${a}`, title: 'Out', kind: 'event', date: MON, start: a, end: b, travel: 0 })) as any; // free 600-800 and 900-920
      s.running = { missionId: m.id, units: 4, plannedMin: 120, startedAt: on(MON, 600) } as any;
      const fc = forecast(s, on(MON, 610)); fc.must[m.id] = { kind, title: 'x' } as any;
      const l = layoutDay(s, fc, MON, on(MON, 610)), rest = l.filter((x) => x.missionId === m.id && !x.running), h = l.find((x) => x.missionId === 'small')!;
      expect(rest.length, kind).toBe(1); expect(rest[0].start).toBeLessThanOrEqual(725); expect(h.start).toBeGreaterThanOrEqual(rest[0].end);
    }
  });
  it('pausing, or a re-plan while the timer runs, keeps the rest of the same work in one block', async () => {
    const { S, actions, adopt } = await import('../src/model/store'), { setNowOverride } = await import('../src/model/time');
    const b = (key: string, id: string, start: number, units: number) => ({ key, missionId: id, start, end: start + units * 20, title: id, units, baseMin: units * 20, min: units * 20 });
    const setUp = (other = false) => {
      const s = fresh(), m = s.missions.find((x) => x.id === 'exam-steps')!; m.minutes = 20; m.unitsLeft = 9; m.unitsTotal = 9; m.labels = Array.from({ length: 9 }, (_, i) => `Step ${i + 1}`); delete m.after; s.logs = []; s.events = [];
      s.days = { [MON]: { morningEnd: on(MON, 540), skipMeals: ['lunch', 'dinner'] } }; setNowOverride(new Date(on(MON, 600)).toISOString()); adopt(s);
      actions.savePlan(planSig(S(), MON), [b('m:exam-steps:0', 'exam-steps', 600, 6), ...(other ? [b('m:small:0', 'small', 725, 1)] : []), b('m:exam-steps:1', 'exam-steps', other ? 750 : 740, 2)] as any);
    };
    const left = () => S().days[MON].plan!.items.filter((x) => x.missionId === 'exam-steps');
    setUp(); actions.start('exam-steps', 6, 120, undefined, 'm:exam-steps:0');
    expect(S().running!.units).toBe(8); expect(left()).toHaveLength(0); // the timer covers the rest too
    actions.tick(1); setNowOverride(new Date(on(MON, 610)).toISOString()); actions.finish(false);
    expect(left()).toHaveLength(1); expect(left()[0]).toMatchObject({ start: 610, end: 750, units: 7 });
    // the rest still in the plan when he pauses: it comes straight after what's left
    setUp(); actions.start('exam-steps', 6, 120, undefined, 'm:exam-steps:0'); { const s = structuredClone(S()); s.running!.units = 6; s.running!.plannedMin = 120; s.days[MON].plan!.items = [b('m:exam-steps:1', 'exam-steps', 740, 2)] as any; adopt(s); }
    actions.tick(2); setNowOverride(new Date(on(MON, 610)).toISOString()); actions.finish(false);
    expect(left()).toHaveLength(1); expect(left()[0]).toMatchObject({ start: 610, end: 730, units: 6 });
    // something else in between stays in between
    setUp(true); actions.start('exam-steps', 6, 120, undefined, 'm:exam-steps:0'); expect(S().running!.units).toBe(6); expect(left()).toHaveLength(1);
    actions.cancelRun(); setNowOverride(null);
  });
  it('pausing with more left than fits in one piece keeps it on the day', async () => {
    const { S, actions, adopt } = await import('../src/model/store'), { setNowOverride } = await import('../src/model/time');
    const s = fresh(), m = s.missions.find((x) => x.id === 'exam-steps')!; m.minutes = 30; m.unitsLeft = 20; m.unitsTotal = 20; m.labels = Array.from({ length: 20 }, (_, i) => `Step ${i + 1}`); delete m.after; s.logs = [];
    s.objectives.find((o) => o.id === m.objectiveId)!.due = addDays(MON, 1);
    s.events = [{ id: 'e', title: 'Out', kind: 'event', date: MON, start: 780, end: 900, travel: 0 }] as any; s.days = { [MON]: { morningEnd: on(MON, 540), skipMeals: ['lunch', 'dinner'] } };
    setNowOverride(new Date(on(MON, 600)).toISOString()); adopt(s);
    actions.savePlan(planSig(S(), MON), [{ key: 'm:exam-steps:0', missionId: m.id, start: 600, end: 780, title: 'x', units: 16, baseMin: 480, min: 480 }] as any);
    actions.start(m.id, 16, 480, undefined, 'm:exam-steps:0'); { const c = structuredClone(S()); c.days[MON].plan = { sig: planSig(c, MON), items: [] }; adopt(c); }
    actions.tick(1); setNowOverride(new Date(on(MON, 660)).toISOString()); actions.finish(false);
    expect(plan(S(), MON, on(MON, 660)).some((x) => x.missionId === m.id && !x.done && x.start < 780)).toBe(true);
    setNowOverride(null);
  });
  it('what is left after a pause moves on when he does not come back to it, and the screen never shows a time already gone', async () => {
    const { S, actions, adopt } = await import('../src/model/store'), { setNowOverride } = await import('../src/model/time'), { dayView, lateItem, shownDay } = await import('../src/model/vm');
    const go = (min: number) => { const t = on(MON, min); setNowOverride(new Date(t).toISOString()); return t; };
    const save = (t: number) => { const sig = planSig(S(), MON); if (S().days[MON].plan?.sig !== sig) actions.savePlan(sig, dayView(S(), t, MON).items.filter((i) => i.kind === 'mission' && !i.done && !i.running).map((i) => ({ key: i.key, missionId: i.missionId!, start: i.start, end: i.end, title: i.title, units: i.units, baseMin: i.baseMin, min: i.min })) as any); };
    const s = fresh(); s.logs = []; s.events = []; s.days = { [MON]: { morningEnd: on(MON, 540), skipMeals: ['lunch', 'dinner'] } };
    let t = go(600); adopt(s); save(t);
    const first = dayView(S(), t, MON).panels.find((p) => p.missionId && !p.done && p.units && S().missions.find((m) => m.id === p.missionId)!.kind === 'work')!;
    actions.start(first.missionId!, first.units!, first.baseMin!, undefined, first.key); save(t);
    t = go(613); actions.finish(false); save(t); // the rest is planned from 610
    expect(S().days[MON].plan!.items.some((x) => x.start === 610)).toBe(true);
    t = go(670);
    for (const p of shownDay(S(), t, MON).panels) if (p.missionId && !p.done) expect(p.start).toBeGreaterThanOrEqual(665);
    const late = lateItem(S(), dayView(S(), t, MON), t)!; expect(late.start).toBe(610);
    actions.recordMiss(late.missionId!, late.start); save(t);
    expect(lateItem(S(), dayView(S(), t, MON), t)).toBeUndefined();
    setNowOverride(null);
  });
  it('a steady deadline is spread evenly even when the usual pace falls short; one that starts months from now changes nothing', () => {
    const run = (steady: boolean, extra = false) => {
      const s = fresh(); s.logs = []; s.days = {}; s.events = [];
      const o = (id: string, due: string) => ({ id, skillId: '', title: id, sub: '', status: '', target: '', due, steady }), m = (id: string, unitsLeft: number, notBefore?: string) => ({ id, objectiveId: id, title: id, kind: 'work', energy: 'mental', minutes: 30, minLevel: 1, unitsLeft, unitsTotal: unitsLeft, notBefore }) as any;
      s.objectives = [o('big', addDays(MON, 40)), ...(extra ? [o('later', addDays(MON, 300))] : [])]; s.missions = [m('big', 400), ...(extra ? [m('later', 100, addDays(MON, 200))] : [])];
      return forecast(s, NOW);
    };
    const first = (f: ReturnType<typeof forecast>, row: number) => f.days[1].needs.filter((n) => n.row === row).reduce((a, n) => a + n.min, 0);
    const even = first(run(true), 3), early = first(run(false), 3);
    expect(even).toBeGreaterThan(0);
    expect(even).toBeLessThan(early);
    expect(run(true, true).days).toEqual(run(true).days);
  });
  it('the last evening before a deadline may use Off Duty for it, and only for it', () => {
    const s = fresh(); s.logs = []; s.days = {}; const w = (id: string, minutes: number, more: object) => ({ id, objectiveId: 'x', title: id, kind: 'work', energy: 'mental', minutes, minLevel: 1, unitsLeft: 1, unitsTotal: 1, maxBlockUnits: 4, ...more }) as any;
    s.updatedAt = 2; s.objectives = [{ id: 'x', skillId: '', title: 'X', sub: '', status: '', target: '', due: MON }];
    s.missions = [w('study', 30, { unitsLeft: 2, unitsTotal: 2 }), w('send', 15, { after: ['study'] }), { id: 'habit', objectiveId: '', title: 'habit', kind: 'habit', energy: 'none', minutes: 15, minLevel: 1, core: true } as any];
    const now = +new Date(`${MON}T20:50`), plan = layoutDay(s, forecast(s, now), MON, now), ids = plan.filter((i) => i.missionId && !i.done), off = plan.find((i) => i.block?.kind === 'offduty')!;
    expect(ids.find((i) => i.missionId === 'send')!.start).toBeGreaterThanOrEqual(off.start);
    expect(ids.filter((i) => i.missionId === 'habit' && i.end > off.start && i.start < off.end)).toEqual([]);
  });
  it('a daily goal has a short stand-in in the floor; its weekly swap has none, and moves to the next day it fits', () => {
    const h = (id: string, minutes: number, more: object) => ({ id, objectiveId: '', title: id, kind: 'habit', energy: 'none', minutes, minLevel: 1, timeBox: true, days: [1, 2, 3, 4, 5, 6], ...more }) as any;
    const free: Record<number, number> = { 1: 60, 2: 20, 3: 32, 4: 12, 5: 45 }; // minutes free on each day from tomorrow
    const s = fresh(); s.logs = []; s.days = {}; s.settings.offDutyMin = 120;
    s.missions = [h('daily', 40, { bigGoal: true, insteadOf: 'swap' }), h('swap', 30, { bigGoal: true, everyDays: 7, notBefore: addDays(MON, 2) }), h('short', 10, { insteadOf: ['daily', 'swap'] })];
    s.events = Object.entries(free).map(([d, f]) => ({ id: `e${d}`, title: 'Out', kind: 'event', date: addDays(MON, +d), start: 545 + f, end: 1300, travel: 0, meals: ['lunch', 'dinner'] })) as any;
    for (const d of Object.keys(free)) s.days[addDays(MON, +d)] = { skipMeals: ['lunch', 'dinner'] };
    const fc = forecast(s, NOW), got = [1, 2, 3, 4, 5].map((d) => layoutDay(s, fc, addDays(MON, d), NOW).filter((x) => x.missionId).map((x) => x.missionId).join());
    expect(got).toEqual(['daily', 'short', 'swap', 'short', 'daily']);
  });
  it('a routine in stages, swapped for another one once a week and never on Sunday', () => {
    const s = fresh(), h = (id: string, minutes: number, more: object) => ({ id, objectiveId: '', title: id, kind: 'habit', energy: 'none', minutes, minLevel: 1, timeBox: true, days: [1, 2, 3, 4, 5, 6], ...more }) as any;
    s.logs = []; s.events = []; s.days = {}; s.missions = [h('one', 15, { notAfter: addDays(MON, 6), insteadOf: 'swap' }), h('two', 25, { notBefore: addDays(MON, 7), insteadOf: 'swap' }), h('swap', 30, { everyDays: 7, notBefore: addDays(MON, 3) })];
    const fc = forecast(s, NOW), got = Array.from({ length: 13 }, (_, i) => layoutDay(s, fc, addDays(MON, i), NOW).filter((x) => x.missionId).map((x) => `${x.missionId} ${x.end - x.start}`).join());
    expect(got).toEqual(['one 15', 'one 15', 'one 15', 'swap 30', 'one 15', 'one 15', '', 'two 25', 'two 25', 'two 25', 'swap 30', 'two 25', 'two 25']);
  });
  it('three or more pieces in a row join into one block, however many small gaps they close', () => {
    const items = [780, 915, 1050, 1185].map((start, i) => ({ key: `m:${i}`, missionId: 'm', start, end: start + 132, units: 6, min: 132 }));
    joinTouching(items);
    expect(items).toHaveLength(1); expect(items[0]).toMatchObject({ start: 780, end: 780 + 4 * 132, units: 24 });
  });
  it('later days count from what the schedules before them really hold: no step missing, none planned twice', () => {
    for (const at of [600, 780, 900, 1020, 1200]) {
      const s = fresh(), m = s.missions.find((x) => x.id === 'exam-steps')!; m.minutes = 40; m.unitsLeft = 20; m.unitsTotal = 20; delete m.after; delete m.labels; s.logs = []; s.missions = [m];
      s.objectives.find((o) => o.id === m.objectiveId)!.due = addDays(MON, 2);
      s.events = [0, 1, 2, 3].flatMap((d) => [[640, 675], [735, 770], [830, 865]].map(([a, b]) => ({ id: `g${d}${a}`, title: 'Out', kind: 'event', date: addDays(MON, d), start: a, end: b, travel: 0 }))) as any; // gaps that don't fit whole steps
      const now = on(MON, at), fc = forecast(s, now); let total = 0;
      for (let d = 0; d < 6; d++) total += layoutDay(s, fc, addDays(MON, d), now).filter((x) => x.missionId === m.id).reduce((a, x) => a + x.units!, 0);
      expect(total, `at ${fmtT(at)}`).toBe(20);
    }
  });
  it('a small habit moves into a gap urgent work cannot use, when that makes room for more of it', () => {
    const s = fresh(), m = s.missions.find((x) => x.id === 'exam-steps')!; m.minutes = 40; m.unitsLeft = 200; delete m.after; delete m.labels; s.logs = []; s.days = { [MON]: { skipMeals: ['lunch', 'dinner'] } };
    const small = { id: 'small', objectiveId: '', title: 'Small', kind: 'habit', energy: 'mental', minutes: 15, minLevel: 1, core: true } as any;
    s.missions = [m, small];
    // free time: two stretches, one with 15 minutes to spare for the habit and one with none
    s.events = [[545, 600], [680, 700], [755, 1300]].map(([a, b]) => ({ id: `e${a}`, title: 'Out', kind: 'event', date: MON, start: a, end: b, travel: 0 })) as any; // free 600-680 and 700-755
    const fc = forecast(s, on(MON, 480)); fc.must['exam-steps'] = { kind: 'danger', title: 'x' } as any;
    const l = layoutDay(s, fc, MON, on(MON, 480)), h = l.find((x) => x.missionId === 'small')!, work = l.filter((x) => x.missionId === 'exam-steps').reduce((a, x) => a + x.units!, 0);
    expect(work).toBe(3); expect(h.start).toBeGreaterThanOrEqual(740);
  });
  it('the bedtime routine can be held until a set time for one day', () => {
    const s = fresh(); s.settings.nights = { from: MON, need: 490, awake: 20, fall: 10, settle: 20, cap: 810, earlier: 60, later: 120, workoutGap: 240, routine: 15 } as any;
    const bed = (x: State) => fixedBlocks(x, MON).find((b) => b.key === 'f:bed')!.start, was = bed(s), sleep = (x: State) => fixedBlocks(x, MON).find((b) => b.key === 'f:sleep')!.start, night = sleep(s);
    s.days[MON] = { ...s.days[MON], bedFrom: was + 60 };
    expect(bed(s)).toBe(was + 60); expect(sleep(s)).toBe(night);
  });
  it('several blocks a day go far apart, or the short stand-in on its days; an added session comes after the first block', () => {
    const mk = (busy: [number, number][] = [], patch: any = {}, date = MON) => {
      const s = fresh(), h = (id: string, minutes: number, x: any) => ({ id, objectiveId: '', title: id, kind: 'habit', energy: 'mental', minutes, minLevel: 1, timeBox: true, ...x });
      s.logs = []; s.days = { [date]: patch };
      s.missions = [h('full', 180, { blocks: [[4, 45], [5, 36]], perWeek: 6 }), h('short', 15, { core: true, insteadOf: 'full', perWeek: 4 }), h('learn', 30, { addOnTo: ['full', 'short'] })] as any;
      s.events = busy.map(([a, b]) => ({ id: `e${a}`, title: 'Out', kind: 'event', date, start: a, end: b, travel: 0 })) as any;
      return s;
    };
    const all = tasks(plan(mk())), gaps = all.slice(1).map((x, i) => x.start - all[i].end);
    expect(all.map((x) => x.end - x.start)).toEqual([45, 45, 45, 45]); expect(Math.min(...gaps)).toBeGreaterThan(60);
    expect(all.every((x) => x.baseMin === 45)).toBe(true);
    const added = plan(mk([], { addOns: ['learn'] })), t = tasks(added);
    expect(t.filter((x) => x.missionId === 'full').length).toBe(4); expect(t.findIndex((x) => x.missionId === 'learn')).toBeGreaterThan(0); expect(overlaps(added)).toBe(false);
    const out: [number, number][] = [[600, 1400]];
    expect(tasks(plan(mk(out))).map((x) => x.missionId)).toEqual(['short']);
    expect(tasks(plan(mk(out, { addOns: ['learn'], skipMeals: ['lunch', 'dinner'] }))).map((x) => x.missionId)).toEqual(['short', 'learn']);
    // on a short day it keeps the short one's place, above deadline work
    const dl = mk([[600, 1300]], { addOns: ['learn'], skipMeals: ['lunch', 'dinner'] }); dl.missions.push({ ...fresh().missions.find((x) => x.id === 'exam-steps')!, after: undefined, labels: undefined, unitsLeft: 200 } as any);
    expect(tasks(plan(dl)).map((x) => x.missionId)).toEqual(expect.arrayContaining(['short', 'learn', 'exam-steps']));
    // one done: the other three are left, and stay even when only some of them still fit
    const s = mk(); s.logs = [{ id: 'l', missionId: 'full', date: MON, start: at(MON + 'T09:00'), end: at(MON + 'T09:45'), plannedMin: 45, units: 1, done: true }];
    expect(tasks(plan(s, MON, at(MON + 'T09:50'))).length).toBe(3);
    // the week: six full days, the rest day off; short ones on four days, spread out
    const week = Array.from({ length: 7 }, (_, i) => addDays(MON, i)), ids = (st: State) => week.map((d) => tasks(plan(st, d))[0]?.missionId || '');
    expect(ids(mk())).toEqual(['full', 'full', 'full', 'full', 'full', 'full', '']);
    const low = mk(); low.settings.dishDays = []; low.events = week.map((d) => ({ id: d, title: 'Out', kind: 'event', date: d, start: 600, end: 1400, travel: 0 })) as any;
    expect(ids(low)).toEqual(['short', 'short', '', 'short', '', 'short', '']);
    const miss = mk(); miss.events = [{ id: 'w', title: 'Out', kind: 'event', date: week[2], start: 600, end: 1400, travel: 0 }] as any;
    expect(ids(miss)[6]).toBe('full');
  });
  it('a weekly list goes from the top down as far as the time allows, spread over the week', () => {
    const mk = (busy?: [number, number]) => {
      const s = fresh(), h = (id: string, minutes: number) => ({ id, objectiveId: 'o', title: id, kind: 'habit', energy: 'mental', minutes, minLevel: 1, timeBox: true, onLadder: true }) as any;
      const st = (m: string, after?: number) => ({ m, ...(after ? { after } : {}) });
      s.logs = []; s.days = {}; s.events = busy ? Array.from({ length: 7 }, (_, i) => ({ id: `e${i}`, title: 'Out', kind: 'event', date: addDays(MON, i), start: busy[0], end: busy[1], travel: 0 })) as any : [];
      s.missions = [h('A', 60), h('B', 30), h('C', 45), h('X', 60)]; s.settings.dishDays = [];
      s.objectives = [{ id: 'o', skillId: '', title: 'o', sub: '', status: '', target: '', ladder: { from: MON, lead: 'A', min: 3, aim: 7, target: 11, steps: [st('A'), st('B', 1), st('B', 1), st('A'), st('C'), st('B', 2), st('A'), st('C'), st('B', 3), st('C'), st('C'), st('X'), st('A')] } }];
      return s;
    };
    const week = Array.from({ length: 7 }, (_, i) => addDays(MON, i)), ids = (s: State) => week.map((d) => tasks(plan(s, d)).map((x) => x.missionId!).sort().join(''));
    const full = ids(mk()), all = full.join('');
    expect(full.every((d) => new Set(d).size === d.length)).toBe(true); expect(full[6]).toBe('');
    expect([...all].filter((x) => x === 'B').length).toBe(4); expect([...all].filter((x) => x === 'C').length).toBe(4);
    expect(full.map((d) => d.includes('A')).slice(0, 5)).toEqual([true, false, true, false, true]); expect(full[0]).not.toContain('B'); expect(full[1]).toContain('B');
    // one short gap a day: the follow-ups still come on later days than what they follow
    const logs = (s: State, xs: [string, number][]) => { s.logs = xs.map(([m, i], k) => ({ id: `l${k}`, missionId: m, date: addDays(MON, i), start: at(addDays(MON, i) + 'T10:00'), end: at(addDays(MON, i) + 'T10:30'), plannedMin: 30, units: 1, done: true })); return s; };
    const up = (xs: [string, number][]) => ladderDue(logs(mk(), xs), mk().objectives[0].ladder!, addDays(MON, 14), addDays(MON, 14)).some((x) => x.up);
    const low: [string, number][] = [['A', 0], ['B', 1], ['B', 2]], next = low.map(([m, i]) => [m, i + 7] as [string, number]);
    expect(up([...low, ...next])).toBe(true); expect(up([...low, ...next, ['A', 10]])).toBe(false);
  });
  it('a once-a-week task aims for its weekday, moves on when that day is full, and returns to it', () => {
    const SAT = '2026-11-14', s = fresh(); s.logs = []; s.days = {}; s.settings.dishDays = []; s.objectives = [];
    s.missions = [{ id: 'wk', objectiveId: '', title: 'Weekly', kind: 'habit', energy: 'none', minutes: 60, minLevel: 1, timeBox: true, notFloor: true, everyDays: 7, weekFrom: 6, notBefore: SAT }] as any;
    const on = (st: State, n = 11) => Array.from({ length: n }, (_, i) => addDays(SAT, i)).filter((d) => tasks(plan(st, d, at(SAT + 'T07:00'))).some((x) => x.missionId === 'wk'));
    s.events = []; expect(on(s)).toEqual([SAT, addDays(SAT, 7)]);
    const full = structuredClone(s); full.updatedAt++; full.events = [{ id: 'e', title: 'Out', kind: 'event', date: SAT, start: 540, end: 1400, travel: 0 }] as any;
    expect(on(full)).toEqual([addDays(SAT, 1), addDays(SAT, 7)]);
  });
  it('assumed weekly work fills what the entered shifts leave, on later days only, without moving the alarm', () => {
    const base = nowTs(), day = (i: number) => addDays(dateOf(base), i), s = fresh(); s.logs = []; s.days = {}; s.events = [];
    let mon = day(7); while (new Date(mon + 'T12:00').getDay() !== 1) mon = addDays(mon, 1);
    const week = Array.from({ length: 7 }, (_, i) => addDays(mon, i)), held = (x: State) => week.map((d) => assumedWork(x, d)), wake = week.map((d) => wakeFor(s, d));
    s.settings.work = { hours: 30, from: day(0), travel: 40 };
    expect(held(s)).toEqual([340, 340, 340, 340, 340, 340, 0]); expect(assumedWork(s, day(0))).toBe(0); expect(week.map((d) => wakeFor(s, d))).toEqual(wake);
    s.events = [{ id: 'a', title: 'Shift', kind: 'shift', date: week[1], start: 600, end: 720, travel: 0 }, { id: 'b', title: 'Shift', kind: 'shift', date: week[6], start: 600, end: 960, travel: 0 }] as any;
    expect(held(s).reduce((a, b) => a + Math.max(0, b - 40), 0)).toBe(22 * 60); expect(held(s)[1]).toBe(160);
    expect(fixedBlocks(s, week[0]).filter((b) => b.key.startsWith('f:work')).reduce((a, b) => a + b.end - b.start, 0)).toBe(held(s)[0]);
    s.settings.work.known = [mon]; expect(held(s).every((x) => !x)).toBe(true);
  });
  it('steady deadlines done one after another share the time to the same due date', () => {
    const min = (chain: boolean) => {
      const s = fresh(); s.logs = []; s.days = {}; s.events = [];
      const o = (id: string) => ({ id, skillId: '', title: id, sub: '', status: '', target: '', due: addDays(MON, 40), steady: true }), m = (id: string, more: object = {}) => ({ id, objectiveId: id, title: id, kind: 'work', energy: 'mental', minutes: 10, minLevel: 1, unitsLeft: 90, unitsTotal: 90, ...more }) as any;
      s.objectives = [o('a'), ...(chain ? [o('b')] : [])]; s.missions = [m('a'), ...(chain ? [m('b', { afterNoWait: ['a'] })] : [])];
      const f = forecast(s, NOW); return f.days.slice(1, 6).flatMap((d) => d.needs).filter((n) => n.row === 3).reduce((a, n) => a + n.min, 0);
    };
    expect(min(true) / min(false)).toBeGreaterThan(1.7); expect(min(true) / min(false)).toBeLessThan(2.3);
  });
});
