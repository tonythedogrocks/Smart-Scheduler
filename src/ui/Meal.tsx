import { S, actions } from '../model/store';
import type { PanelVM } from '../model/vm';
import { fmtDur } from '../model/time';
import { fromHM, toHM } from './bits';

/** A meal's buttons: eating now, when it was, cooking, moving it. */
export function MealActions({ p, today }: { p: PanelVM; today: string }) {
  const s = S(), dayRec = s.days[p.date] || {};
  const nudge = (d: number) => actions.setDay(p.date, p.meal === 'lunch' ? { lunchAt: p.start + d } : { dinnerAt: p.start + d }); // from where it is on the timeline
  return (
    <>
      {p.meal && p.date === today && (() => {
        const got = dayRec.ate?.[p.meal!];
        return got ? (
          <>
            <div class="row">
              <span style="font-size:15px">Ate at</span>
              <input type="time" aria-label="Time you ate" value={toHM(got.at)} class="timebox" onChange={(e) => { const v = (e.target as HTMLInputElement).value; if (v) actions.ate(p.meal!, fromHM(v)); }} />
              <button type="button" class={`small ${got.big ? 'on' : ''}`} onClick={() => actions.ate(p.meal!, got.at, !got.big)}>Large meal</button>
            </div>
            {got.end === undefined ? (
              <button type="button" class="big fin sm" onClick={() => actions.doneEating(p.meal!)}>DONE EATING</button>
            ) : (
              <div class="row">
                <span style="font-size:15px">Done at</span>
                <input type="time" aria-label="Time you finished eating" value={toHM(got.end)} class="timebox" onChange={(e) => { const v = (e.target as HTMLInputElement).value; if (v) actions.doneEating(p.meal!, fromHM(v)); }} />
              </div>
            )}
            <span class="soft" style="font-size:14px">Workouts wait {fmtDur(got.big ? Math.max(s.settings.mealGap, s.settings.bigMealGap) : s.settings.mealGap)} after it.</span>
            <button type="button" class="plain" onClick={() => actions.ate(p.meal!, null)}>Haven't eaten yet after all</button>
          </>
        ) : (
          <>
            <button type="button" class="big go sm" onClick={() => (p.meal === 'dinner' ? actions.dinnerNow() : actions.ate('lunch'))}>EATING NOW</button>
            <div class="row">
              <span style="font-size:15px">Or I already ate at</span>
              <input type="time" aria-label="Time you ate" class="timebox" onChange={(e) => { const v = (e.target as HTMLInputElement).value; if (v) actions.ate(p.meal!, fromHM(v)); }} />
            </div>
          </>
        );
      })()}
      {p.meal === 'dinner' && p.date && p.date >= today && p.movable && !dayRec.cook && (
        <div class="row">
          <button type="button" class="small on" onClick={() => actions.setDay(p.date!, { cook: true })}>I'm cooking for myself</button>
          <button type="button" class="small on" onClick={() => actions.setDay(p.date!, { cook: 'family' })}>I'm cooking for the family</button>
        </div>
      )}
      {p.date && p.date >= today && p.movable && (
        <div class="row">
          <span style="font-size:15px">Move it:</span>
          {[-30, -15, 15, 30].map((d) => <button type="button" class="small" onClick={() => nudge(d)}>{d > 0 ? '+' : '−'}{Math.abs(d)} min</button>)}
        </div>
      )}
    </>
  );
}
