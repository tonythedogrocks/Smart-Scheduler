import { describe, it, expect } from 'vitest';
import { seed } from '../src/model/seed';
import { sample } from './fixture';
import { compact, merge, same, stamp } from '../src/model/merge';
import type { State } from '../src/model/types';

const edit = (s: State, t: number, fn: (x: State) => void): State => { const n = structuredClone(s); fn(n); n.updatedAt = t; stamp(s, n, t); return n; };
const log = (id: string, xp: number) => ({ id, missionId: 'cards', date: '2026-11-12', start: 1000, end: 61000, plannedMin: 20, units: 1, done: true, xp });

describe('sync merge', () => {
  it('keeps work logged on both devices', () => {
    const base = seed();
    const mac = edit(base, 10, (s) => { s.logs.push(log('a', 20)); });
    const phone = edit(base, 11, (s) => { s.logs.push(log('b', 15)); s.measures.push({ id: 'f', date: '2026-11-12', weight: 1, neck: 1, navel: 2 }); });
    const m1 = merge(mac, phone), m2 = merge(phone, mac);
    expect(m1.logs.map((l) => l.id).sort()).toEqual(['a', 'b']);
    expect(m1.logs.length).toBe(2);
    expect(m2.logs.length).toBe(2);
    expect(m1.measures.length).toBe(1);
  });
  it('newest edit to the same record wins, either way round', () => {
    const base = sample();
    const mac = edit(base, 10, (s) => { s.missions.find((m) => m.id === 'exam-steps')!.unitsLeft = 9; });
    const phone = edit(base, 20, (s) => { s.missions.find((m) => m.id === 'exam-steps')!.unitsLeft = 7; s.days['2026-11-12'] = { level: 4 }; });
    for (const m of [merge(mac, phone), merge(phone, mac)]) {
      expect(m.missions.find((x) => x.id === 'exam-steps')!.unitsLeft).toBe(7);
      expect(m.days['2026-11-12'].level).toBe(4);
    }
  });
  it('a deleted event stays deleted', () => {
    const base = edit(seed(), 5, (s) => { s.events.push({ id: 'shift1', title: 'Shift', kind: 'shift', date: '2026-11-13', start: 600, end: 870, travel: 20 }); });
    const mac = edit(base, 10, (s) => { s.events = s.events.filter((e) => e.id !== 'shift1'); });
    expect(merge(mac, base).events.some((e) => e.id === 'shift1')).toBe(false);
    expect(merge(base, mac).events.some((e) => e.id === 'shift1')).toBe(false);
  });
  it('a new device picks up goals and skills from the data repo', () => {
    const got = merge(seed(), sample());
    expect(got.skills.length).toBe(3);
    expect(got.missions.length).toBe(15);
  });
  it('copes with a copy from an older app version that lacks a collection', () => {
    const old: any = structuredClone(sample()); delete old.events; delete old.skills;
    const cur = sample(); cur.events = [{ id: 'x', title: 'X', kind: 'event', date: '2026-11-12', start: 600, end: 660, travel: 0, t: 5 }];
    expect(merge(cur, old).events.length).toBe(1);
    expect(merge(old, cur).events.length).toBe(1);
    expect(merge(old, cur).skills.length).toBe(3);
  });
  it('trims old days, and an untrimmed copy does not bring it back', () => {
    const full = sample(), plan = { sig: 'x', items: [], know: 1 };
    full.deleted = {};
    full.days = {
      '2026-10-01': { t: 5, ft: { plan: 5, skipped: 5 }, plan, skipped: ['cards'] },
      '2026-11-08': { t: 5, ft: { plan: 5, skipped: 5 }, plan, skipped: ['cards'] },
      '2026-11-12': { t: 5, ft: { plan: 5 }, plan },
    };
    const small = compact(structuredClone(full), '2026-11-12');
    expect(small.days['2026-10-01']).toEqual({ t: 5, skipped: ['cards'] });
    expect(small.days['2026-11-08']).toEqual({ t: 5, ft: { skipped: 5 }, skipped: ['cards'] });
    expect(small.days['2026-11-12'].plan).toEqual(plan);
    for (const m of [merge(small, full), merge(full, small)]) expect(same(compact(m, '2026-11-12'), small)).toBe(true);
  });
  it('merging is stable', () => {
    const a = edit(seed(), 10, (s) => { s.logs.push(log('a', 5)); });
    const m = merge(a, seed());
    expect(JSON.stringify(merge(m, a))).toBe(JSON.stringify(merge(merge(m, a), a)));
  });
});

describe('days merge field by field', () => {
  it('a stale device re-reporting its level does not wipe fields it never changed', () => {
    const base = sample();
    base.days['2026-11-12'] = { level: 4 };
    const phone = edit(base, 100, (s) => { s.days['2026-11-12'].level = 4; (s.days['2026-11-12'] as any).setAt = 100; });   // stale copy, touched later
    const mac = edit(base, 50, (s) => { Object.assign(s.days['2026-11-12'], { morningEnd: 40, lunchMin: 60, cookAt: 1050 }); });
    for (const m of [merge(mac, phone), merge(phone, mac)]) {
      const d = m.days['2026-11-12'];
      expect(d.morningEnd).toBe(40); expect(d.lunchMin).toBe(60); expect(d.cookAt).toBe(1050);
      expect((d as any).setAt).toBe(100);
    }
  });
  it('the later change to the same field still wins', () => {
    const base = sample(); base.days['2026-11-12'] = { cookAt: 1110 };
    const a = edit(base, 10, (s) => { s.days['2026-11-12'].cookAt = 1050; });
    const b = edit(base, 20, (s) => { s.days['2026-11-12'].cookAt = 1080; });
    expect(merge(a, b).days['2026-11-12'].cookAt).toBe(1080);
    expect(merge(b, a).days['2026-11-12'].cookAt).toBe(1080);
  });
});

describe('misses from two devices', () => {
  it('are combined, not replaced', () => {
    const a = sample(), b = sample();
    a.days['2026-11-12'] = { misses: [{ m: 'x', at: 600 }], ft: { misses: 1 }, t: 1 };
    b.days['2026-11-12'] = { misses: [{ m: 'y', at: 700 }], ft: { misses: 2 }, t: 2 };
    expect(merge(a, b).days['2026-11-12'].misses).toEqual([{ m: 'x', at: 600 }, { m: 'y', at: 700 }]);
  });
});

describe('plans from two devices', () => {
  it('the plan made knowing more wins, even if the other was saved later', () => {
    const a = sample(), b = sample();
    a.days['2026-11-12'] = { plan: { sig: 'a', items: [], know: 500 }, ft: { plan: 10 }, t: 10 };
    b.days['2026-11-12'] = { plan: { sig: 'b', items: [], know: 100 }, ft: { plan: 99 }, t: 99 };
    expect(merge(a, b).days['2026-11-12'].plan!.sig).toBe('a');
    expect(merge(b, a).days['2026-11-12'].plan!.sig).toBe('a');
  });
});
