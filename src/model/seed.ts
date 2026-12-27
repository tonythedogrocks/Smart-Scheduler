import type { State, Settings } from './types';
import { COLS } from './merge';

let ACR = new Set<string>();
const setAcronyms = (words: string[]) => { ACR = new Set(words); };
/** Display case for stored ALL-CAPS titles. */
export const nice = (t: string) => t.split(' ').map((w, i) => (ACR.has(w) ? w : w.length <= 3 && i > 0 && !/\d/.test(w) ? w.toLowerCase() : w[0] + w.slice(1).toLowerCase())).join(' ');

/**
 * The public code ships no personal goals or schedule. A new device starts empty and
 * fills in from the private data repo the moment sync is connected.
 */
const DEFAULT_SETTINGS: Settings = {
  wake: 480, morningMin: 60, bedPrep: 1390, offDutyMin: 120,
  lunchAt: 750, lunchMin: 30, dinnerAt: 1110, dinnerMin: 30, dishesMin: 20,
  mealGap: 90, bigMealGap: 180, breakMin: 10,
  restDay: null, dishDays: [], dinnerNote: '', heightIn: 70, cookMin: 45, cookFamilyMin: 60,
  shift: { title: 'Shift', travel: 0, lengths: [240, 480] },
  exStart: 150, exTop: 450, exGrowth: 0.1,
  acronyms: [],
};

/** Parts of the data earlier versions kept that nothing uses any more. */
const RETIRED = ['prior', 'achDefs', 'achievements', 'claimed', 'flares', 'doing'];

/** Fill in settings added after a copy of the data was made. */
export function withDefaults(s: State): State {
  s.settings = { ...DEFAULT_SETTINGS, ...s.settings, shift: { ...DEFAULT_SETTINGS.shift, ...(s.settings?.shift || {}) } };
  for (const k of COLS) (s as any)[k] ||= [];
  s.days ||= {};
  for (const k of RETIRED) delete (s as any)[k];
  setAcronyms(s.settings.acronyms);
  return s;
}

export function seed(): State {
  return withDefaults({
    v: 1, settings: structuredClone(DEFAULT_SETTINGS),
    skills: [], objectives: [], missions: [], events: [],
    logs: [], days: {}, measures: [], updatedAt: 0,
  });
}
