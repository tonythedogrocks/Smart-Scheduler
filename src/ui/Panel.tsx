import { S, actions, go } from '../model/store';
import { routineWith } from '../model/schedule';
import { bedDate, type DayVM, type PanelVM } from '../model/vm';
import { fmtDur, nowTs } from '../model/time';
import { fromHM, toHM, useTick } from './bits';
import { Choice } from './Choice';
import { MealActions } from './Meal';
import { TaskActions } from './Task';

/** One item, opened: what it is, and what can be done with it. */
export function Panel({ p, day }: { p: PanelVM; day: DayVM }) {
  useTick(15000);
  const s = S();
  const { today } = day;
  const dayRec = s.days[p.date] || {};
  return (
    <div class="full" style="animation:lbPop 420ms cubic-bezier(.2,.9,.25,1) both">
      <span class="cap">{p.h}</span>
      {p.must && !p.done && <span class={`must ${p.must}`} style="align-self:flex-start">{p.must === 'final' ? 'FINAL SHOT' : p.must === 'danger' ? 'DANGER ZONE' : 'CAUTION'}</span>}
      <h1>{p.t.toUpperCase()}</h1>
      {p.m && <span style="font-size:17px">{p.m}</span>}
      {p.d && <p class="bubble">{p.d}</p>}
      <div class="actions">
        {p.act === 'mission' && <TaskActions p={p} day={day} />}
        {p.act === 'meal' && p.meal && <MealActions p={p} today={today} />}
        {p.act === 'morning' && p.date === today && (
          dayRec.morningEnd ? (
            <>
              <span class="caption" style="align-self:flex-start;font-size:17px">READY FOR THE DAY!</span>
              <div class="row">
                <span style="font-size:15px">Finished at</span>
                <input type="time" aria-label="Time you finished your morning routine" value={toHM(new Date(dayRec.morningEnd).getHours() * 60 + new Date(dayRec.morningEnd).getMinutes())} class="timebox"
                  onChange={(e) => { const v = (e.target as HTMLInputElement).value; if (!v) return; const d0 = new Date(dayRec.morningEnd!); d0.setHours(0, 0, 0, 0); actions.setDay(p.date!, { morningEnd: d0.getTime() + fromHM(v) * 60000 }); }} />
              </div>
            </>
          )
          : <button type="button" class="big fin" onClick={() => actions.setDay(p.date!, { morningEnd: nowTs() })}>
              <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
              <span>DONE!</span>
            </button>
        )}
        {p.act === 'dishes' && p.date === today && (() => {
          const meal = p.key === 'f:dishes1' ? 'lunch' : 'dinner', r = dayRec.dishes?.[meal];
          const put = (v: { start: number; end?: number }) => actions.setDay(p.date!, { dishes: { ...(dayRec.dishes || {}), [meal]: v } });
          return r?.end !== undefined ? <span class="caption" style="align-self:flex-start;font-size:17px">DISHES DONE. {fmtDur((r.end - r.start) / 60000)}</span>
            : r ? (
              <>
                <span class="caption" style="align-self:flex-start;font-size:17px;transform:rotate(-1.5deg)">DISHES... {fmtDur(Math.max(0, (nowTs() - r.start) / 60000))}</span>
                <button type="button" class="big fin" onClick={() => put({ ...r, end: nowTs() })}>DONE!</button>
              </>
            ) : <button type="button" class="big go" onClick={() => put({ start: nowTs() })}>START!</button>;
        })()}
        {p.act === 'bed' && p.date === today && (() => {
          const d = bedDate(p.key, p.date), r = s.days[d]?.bedtime;
          return r?.end !== undefined ? <span class="caption" style="align-self:flex-start;font-size:17px">BEDTIME ROUTINE DONE. {fmtDur((r.end - r.start) / 60000)}</span>
            : r ? (
              <>
                <span class="caption" style="align-self:flex-start;font-size:17px;transform:rotate(-1.5deg)">BEDTIME ROUTINE... {fmtDur(Math.max(0, (nowTs() - r.start) / 60000))}</span>
                <button type="button" class="big fin" onClick={() => actions.setDay(d, { bedtime: { ...r, end: nowTs() } })}>DONE!</button>
              </>
            ) : <button type="button" class="big go" onClick={() => actions.setDay(d, { bedtime: { start: nowTs(), with: routineWith(s, d) } })}>START!</button>;
        })()}
        {p.act === 'cook' && p.date && (
          dayRec.cookEnd ? <span class="caption" style="align-self:flex-start;font-size:17px">COOKED. DINNER'S ON.</span>
          : dayRec.cookStart ? (
            <>
              <span class="caption" style="align-self:flex-start;font-size:17px;transform:rotate(-1.5deg)">COOKING... {fmtDur(Math.max(0, (nowTs() - dayRec.cookStart) / 60000))}</span>
              <button type="button" class="big fin" onClick={() => { const t = nowTs(); actions.setDay(p.date!, { cookEnd: t, dinnerAt: Math.round(new Date(t).getHours() * 60 + new Date(t).getMinutes()) }); }}>DONE!</button>
            </>
          ) : (
            <>
              {p.date === today && <button type="button" class="big go" onClick={() => actions.setDay(p.date!, { cookStart: nowTs() })}>START!</button>}
              <button type="button" class="plain" onClick={() => actions.setDay(p.date!, { cook: false })}>Not cooking after all</button>
            </>
          )
        )}
        {p.act === 'choice' && p.date && p.evtId && <Choice evtId={p.evtId} date={p.date} />}
        {p.act === 'event' && p.evtId && p.date === today && s.events.find((e) => e.id === p.evtId)?.untilBack && !dayRec.backAt && (
          <button type="button" class="big fin" onClick={() => actions.setDay(p.date!, { backAt: nowTs() })}>I'M BACK</button>
        )}
        {p.act === 'event' && p.evtId && p.date && p.date >= today && (
          <button type="button" class="small" onClick={() => { actions.removeEvent(p.evtId!, p.date); go({ open: '' }); }}>
            {s.events.find((e) => e.id === p.evtId)?.date ? 'Remove this event' : 'Skip it this week'}
          </button>
        )}
      </div>
    </div>
  );
}
