export type Level = 1 | 2 | 3 | 4 | 5;
export type Energy = 'physical' | 'mental' | 'social' | 'none';

export interface Skill { id: string; title: string; sub: string; bg: string; fg: string }

/** A week's blocks (Monday to Sunday, none on the rest day), most important first: at most one of each task a day. */
export interface Ladder {
  from: string;            // first day it's planned
  steps: { m: string; after?: number }[]; // the task, and (a follow-up) which of the week's `lead` blocks has to be done on an earlier day
  lead: string;            // the task kept on days apart from each other, when the week allows
  min: number;             // steps in a minimum week
  aim: number;             // after two minimum weeks in a row, the steps up to here rank above the big goals for a week
  target: number;          // steps in a full week; the ones past it wait until these are done or planned
}

export interface Objective {
  t?: number; // last change, for sync
  id: string; skillId: string; title: string; sub: string; status: string; target: string;
  due?: string;            // real deadline (YYYY-MM-DD)
  steady?: boolean;        // spread evenly up to its due date, instead of catching up early when the usual pace falls short
  ladder?: Ladder;         // a weekly list of blocks, done from the top down as far as the week's free time goes
  dependsOn?: string[];    // lands when these objectives land
  done?: boolean; doneAt?: string;
}

export interface Mission {
  t?: number; // last change, for sync
  id: string; objectiveId: string; title: string;
  kind: 'habit' | 'work' | 'practice' | 'chore';
  energy: Energy;
  minutes: number;         // habit: session; work: minutes per unit; practice: block
  minLevel: Level;
  everyDays?: number;      // habit cadence
  weekFrom?: number;       // with everyDays 7: once a week, ideally on this weekday; a late one doesn't move the next
  unitsLeft?: number; unitsTotal?: number; unitName?: string;
  labels?: string[];       // work: what each unit is, in order, as "Group|item" (e.g. "Chapter 2|lesson 3")
  afterNoWait?: string[];  // unlocks when these are done, without waiting out their clocks
  notBefore?: string;      // not planned before this date
  notAfter?: string;       // habit: its last date (e.g. one stage of a routine that gets longer)
  skipOn?: string[];       // dates it can't happen (e.g. courts closed); left out of those days
  maxBlockUnits?: number;
  dailyCapMin?: number;
  weeklyMin?: number;
  after?: string[];        // unlocks when these missions are complete
  clock?: boolean; waitDays?: number; // finishing starts a waiting period
  workout?: boolean;       // respects meal gaps
  travel?: number;         // minutes each way (walk or bike) added around the block
  bike?: boolean;          // that travel is by bike: counts toward weekly exercise
  daylight?: boolean;      // only between sunrise and sunset
  outdoor?: boolean;       // outside: daylight preferred, night allowed
  onDate?: string;         // must happen on this date (e.g. a pinned errand)
  mealGap?: number;        // minutes to wait after a meal (workouts), overriding the setting
  window?: [number, number]; // earliest start and latest finish, travel included (minutes from midnight)
  errand?: boolean;        // one-off errand: planned on good days, then gone
  days?: number[];         // habit: only on these weekdays
  withTrip?: string;       // same trip as this task when both are on the day (done straight after it, no ride of its own)
  coreFade?: [number, number][]; // core habit: [DANGER ZONE severity, days a week above it] points, straight lines between
  restBetween?: boolean;   // session goal: never on two days in a row
  rotation?: { title: string; detail: string }[]; // practice: sessions done in turn (A, B, C...)
  notFloor?: boolean;      // habit that isn't part of the day's floor
  nth?: number[];          // with days: only these weeks of the month (1-5; 5 = last)
  atBedtime?: boolean;     // done inside the bedtime routine on its days (cadence like inMorning, or weekdays / weeks of the month), which starts earlier by its minutes
  sameAs?: string;         // a one-off copy of another extra (moved to another day): timed as that one
  inMorning?: boolean;     // done inside the morning routine on its days (every `everyDays` from `notBefore`), which runs longer by its minutes
  rightAfter?: string;     // starts the moment this other task ends (same day), or not that day
  sessions?: number;       // whole sessions a week, on the days that spread them furthest apart (a missed one moves to another day)
  whole?: boolean;         // one unbroken block: when short tasks leave no gap long enough, they're arranged around it
  bigGoal?: boolean;       // habit ranked with the big goals, not in the floor
  insteadOf?: string | string[]; // stands in for this other task (or any of these) on days it's due but isn't on the plan (no room, or skipped)
  blocks?: [number, number][]; // habit done in several separate blocks a day, as far apart as they go: [how many, minutes each], in order of preference
  perWeek?: number;        // days a week it's done (Monday to Sunday, the rest day only to make up for a missed one); a stand-in counts the full task's days too
  addOnTo?: string[];      // a session he adds to a day himself, by a button on these tasks: comes after the first block of one of them
  rank?: number;           // practice with its own place in the ranking (between the numbers of R), up to its weekly time and no more
  onLadder?: boolean;      // planned only from its objective's weekly list
  minMinutes?: number;     // can run shorter, down to this, when the full length doesn't fit
  timeBox?: boolean;       // its length is the goal itself: planned as set, never scaled from timers
  untilDone?: string;      // habit: only until this task is finished (e.g. review until the exam)
  fitness?: boolean;       // part of the fitness plan: its own row, right after what's due today
  core?: boolean;          // floor routine ranked above deadline work (and the whole floor on the rest day)
  form?: 'measure';
  steps?: { at: number; min: number; title: string }[]; // chore: hands-on moments, minutes from the start; must be home for each
  guarantee?: { from: string; min: number }[]; // minutes a week reserved for this, from each date on (latest applies); with pace, a cap
  priority?: number;       // guaranteed time: higher keeps its place when a day runs short (lower gives way first)
  capByLevel?: Record<number, number>; // most minutes a day by level (e.g. a practice ceiling)
  sessionMax?: number;     // split a day's time into sessions of at most this long
  exShare?: number;        // exercise: this share of the week's safe exercise ceiling is guaranteed (grows as the ceiling does)
  pace?: { totalMin: number; since: string; by: string; count: string[]; routineMin?: number }; // a total-hours goal: each week gets what's left / weeks left (time logged on `count` since `since`), less what routines cover
  doneBy?: number;         // ideally finished by this time of day (minutes); later only if there's no other time
  preferAfter?: string[];  // ideally after these on the same day (if it can't be, it still happens)
  dueBy?: string;          // chore: wanted by this date, sooner than its usual gap
  lastAt?: string;         // chore: last done before the app knew
  note?: string;
  doneAt?: string;
  archived?: boolean;
  archivedAt?: string;     // date it was dropped (days before it still count it, e.g. for his usual pace)
}

export interface Evt {
  t?: number; // last change, for sync
  id: string; title: string;
  kind: 'shift' | 'workout' | 'event' | 'chore' | 'exam';
  date?: string;           // one-off
  weekday?: number;        // weekly (0 = Sunday)
  nth?: number[];          // with weekday: only these weeks of the month (1-5; 5 = last)
  start: number; end: number; // minutes from midnight
  travel: number;          // each way (or just there, when travelBack is set)
  travelBack?: number;     // trip home, when it differs from the trip there
  note?: string;
  exerciseMin?: number;
  choices?: number[];      // start times to pick between, week by week
  bike?: boolean;          // travel is by bike: counts toward weekly exercise
  leaveWindow?: [number, number]; // the app picks the start between these (minutes from midnight)
  untilBack?: boolean;     // open-ended: lasts until he taps I'm back (DayRec.backAt)
  meals?: ('lunch' | 'dinner')[]; // meals he eats at the event (no meal planned at home)
  eating?: boolean;        // the event is a meal (e.g. a late breakfast): workouts wait after it
  skip?: string[];
}

export interface Log {
  t?: number; // last change, for sync
  id: string; missionId: string; date: string;
  start: number; end: number;          // timestamps (ms)
  plannedMin: number; units: number; done: boolean; level?: Level; step?: number;
}

export interface DayRec {
  mealMoved?: { lunch?: number; dinner?: number }; // where the app last moved an uneaten meal (it waits 30 min before moving it again)
  t?: number; ft?: Record<string, number>; level?: Level; lunchAt?: number; dinnerAt?: number; lunchMin?: number; dinnerMin?: number; starts?: Record<string, number>; cook?: boolean | 'family'; cookAt?: number; cookStart?: number; cookEnd?: number; morningEnd?: number; dinnerTap?: number;
  backAt?: number;         // when he got home from an open-ended event (timestamp)
  offDutyMin?: number;     // this day only: length of Off Duty (0 = none)
  alarm?: number;          // this morning's alarm, set by hand: the nights around it ease toward it (minutes from midnight)
  slept?: number;          // minutes actually asleep the night that ended this morning, when known
  nap?: number;            // minutes napped this day
  sleepShift?: number;     // tonight's bedtime (and tomorrow's wake-up) moved this many minutes later
  bedFrom?: number;        // this day only: the bedtime routine waits until this time (minutes from midnight)
  sleepShiftFor?: string;  // what it was moved for
  open?: [number, number]; // time won by finishing early: a re-plan today leaves it free (minutes from midnight)
  notBefore?: Record<string, number>; // this day only: a task can't start before this time (minutes from midnight)
  cookMin?: number;        // this day: how long cooking will take
  skipMeals?: ('lunch' | 'dinner')[]; // meals not happening this day
  rest?: boolean;          // this date is (true) or isn't (false) the rest day, overriding the usual one
  dishDuty?: boolean;      // dishes after lunch and dinner on this date, even if it's not a usual dish day
  dishes?: Partial<Record<'lunch' | 'dinner', { start: number; end?: number }>>; // dishes he timed (timestamps)
  bedtime?: { start: number; end?: number; with?: string[] }; // the bedtime routine he timed (timestamps), and which extras it had
  ate?: Partial<Record<'lunch' | 'dinner', { at: number; big?: boolean; end?: number }>>; // confirmed meals: start (minutes from midnight), whether it was large, and end: when he tapped done eating
  addOns?: string[];       // sessions he added to this day (see addOnTo)
  skipped?: string[];      // tasks he skipped for the day: off the plan until tomorrow
  misses?: { m: string; at: number; skip?: boolean }[]; // planned blocks that passed unstarted, or that he skipped
  plan?: { sig: string; items: PlanSnap[]; know?: number }; // today's plan once the day has started: kept until something real changes or a block is missed
}

/** How nights are planned: from the alarm back, as late as the days around them allow (minutes, all of them). */
export interface Nights {
  from: string;            // first morning planned this way
  need: number;            // sleep itself
  awake: number;           // time awake overnight
  fall: number;            // lights out to asleep
  settle: number;          // in bed to lights out
  cap: number;             // latest alarm (minutes from midnight)
  earlier: number;         // most the alarm moves earlier from one day to the next
  later: number;           // most it moves later
  routine?: number;        // the bedtime routine without its extras: as soon as he's home for good and done eating (default bedPrepMin)
  workoutGap: number;      // a workout ends at least this long before getting in bed
}

export interface Settings {
  work?: { hours: number; from: string; travel: number; known?: string[] }; // hours of work a week to assume from a date on (travel: minutes on each such day): what the entered shifts don't cover is held on later days; `known`: Mondays of weeks whose shifts are all in
  nights?: Nights;          // when set, it replaces wake, bedPrep and sleepMin
  wake: number; morningMin: number; bedPrep: number; offDutyMin: number;
  bedPrepMin?: number;      // getting ready for bed, before lights out (default 50)
  sleepMin?: number;        // time in bed (default 8 h)
  lunchAt: number; lunchMin: number; dinnerAt: number; dinnerMin: number;
  dishesMin: number; mealGap: number; breakMin: number;
  bigMealGap: number;       // minutes to wait before a workout after a large meal
  restDay: number | null;  // weekday kept for essentials only (0 = Sunday), or none
  dishDays: number[];       // weekdays with dishes after lunch and dinner
  dinnerNote: string;
  heightIn: number;         // for the tape-measure body fat estimate
  cookMin: number;          // first guess for cooking dinner for himself; learned from real runs
  cookFamilyMin: number;    // first guess for cooking for the family; learned separately
  cookSince?: string;       // only cooking timed from this date on teaches the cooking time
  shift: { title: string; travel: number; lengths: number[]; bike?: boolean };
  sun?: { lat: number; lon: number }; // for sunrise/sunset (daylight-only missions)
  acronyms: string[];       // words kept in capitals in titles
  exStart: number; exTop: number; exGrowth: number; // weekly exercise ceiling: start, top, growth per good week
}

/** A planned mission block, as laid out when today's plan was fixed. */
export interface PlanSnap { key: string; missionId: string; start: number; end: number; title: string; sub?: string; detail?: string; units?: number; baseMin?: number; min?: number; step?: number }

export interface Running { missionId: string; units: number; plannedMin: number; startedAt: number; step?: number; ticked?: number }

export interface State {
  v: 1;
  settings: Settings;
  skills: Skill[]; objectives: Objective[]; missions: Mission[]; events: Evt[];
  logs: Log[]; days: Record<string, DayRec>;
  measures: { id: string; date: string; weight: number; neck: number; navel: number; t?: number }[];
  running?: Running;
  deleted?: Record<string, number>; settingsT?: number; runningT?: number;
  updatedAt: number;
  build?: number;          // newest app version that has written this data: an older copy must update before it writes
}
