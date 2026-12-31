import { useState } from 'preact/hooks';
import { S, actions, go } from '../model/store';
import { nextAfter, type DayVM, type PanelVM } from '../model/vm';
import { fmtDur, fmtT, nowTs } from '../model/time';
import { bodyFat } from '../model/learn';
import { describeUnits, nextLabels } from '../model/tasks';
import { fromHM, toHM } from './bits';

/** A task's buttons: start, tick off, done, log it late, skip. */
export function TaskActions({ p, day }: { p: PanelVM; day: DayVM }) {
  const s = S(), run = s.running;
  const [flash, setFlash] = useState(false);
  const mine = !!run && run.missionId === p.missionId && run.step === p.step && !p.done;
  const mission = s.missions.find((m) => m.id === p.missionId);
  const success = (p.done || flash) && !mine;
  const add = p.step === undefined && p.date >= day.today ? s.missions.find((m) => m.addOnTo?.includes(p.missionId!) && !m.archived && run?.missionId !== m.id && !s.logs.some((l) => l.missionId === m.id && l.date === p.date && l.done)) : undefined;
  const added = !!add && !!s.days[p.date]?.addOns?.includes(add.id) && !s.days[p.date]?.skipped?.includes(add.id);
  const nextUp = day.isToday ? nextAfter(day.items, p.key) : null;
  return (
    <>
      {add && <button type="button" class={`small${added ? ' on' : ''}`} aria-pressed={added} onClick={() => actions.toggleAddOn(p.date, add.id)}>{added ? `${add.title} added (${add.minutes} min)` : `Add ${add.title} (${add.minutes} min)`}</button>}
      {mission?.form === 'measure' && !p.done && !flash && <Measure />}
      {mission?.form !== 'measure' && !success && !mine && (
        <>
          {mission?.kind === 'chore' && mission.steps?.length && p.step !== mission.steps.length - 1 ? (
            // a chore step is a quick tap: no timer running through the wait between steps
            <button type="button" class="big fin" disabled={!!run} onClick={() => { const t = new Date(nowTs()), nm = t.getHours() * 60 + t.getMinutes(), len = p.min || 5; actions.doneEarlier(p.missionId!, 1, len, nm - len, nm, p.step, p.key); setFlash(true); }}>
              <span>DONE!</span>
            </button>
          ) : (
          <button type="button" class="big go" disabled={!!run} onClick={() => { actions.start(p.missionId!, p.units || 1, p.baseMin || mission?.minutes || 10, p.step, p.key); if (p.step === undefined) go({ open: `r:${p.missionId}` }); }}>
            <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15l12-7.5z" /></svg>
            <span>START!</span>
          </button>
          )}
          {run && <span class="soft" style="font-size:14px;text-align:center">Another mission is in progress. Finish or stop it first.</span>}
          {p.date === day.today && !p.done && <Earlier p={p} />}
          {p.date === day.today && !p.done && <button type="button" class="plain" onClick={() => { actions.skip(p.missionId!, p.start); go({ open: '' }); }}>Skip</button>}
        </>
      )}
      {mine && run && (
        <>
          <span class="caption" style="align-self:flex-start;font-size:17px;transform:rotate(-1.5deg)">MISSION IN PROGRESS... {fmtDur(Math.max(0, (nowTs() - run.startedAt) / 60000))}</span>
          {mission?.kind === 'work' && mission.labels?.length ? <Steps labels={nextLabels(mission, run.units)} ticked={run.ticked || 0} /> : null}
          <button type="button" class="big fin" onClick={() => { const id = actions.finish(true); if (p.step === undefined) go({ open: `l:${id}` }); else setFlash(true); }}>
            <svg aria-hidden="true" width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            <span>DONE!</span>
          </button>
          {!mission?.errand && <button type="button" class="plain" onClick={() => actions.finish(false)}>Continue later (pause for a break)</button>}
        </>
      )}
      {success && (
        <>
          <div class="burst"><div>MISSION<br />SUCCESS!</div></div>
          {(() => {
            // the real times can be fixed after the fact
            const l = p.logId ? s.logs.find((x) => x.id === p.logId) : [...s.logs].reverse().find((x) => x.missionId === p.missionId && x.done && (p.step === undefined || x.step === p.step));
            if (!l || l.end <= 0) return null;
            const hm = (ts: number) => { const d0 = new Date(ts); return d0.getHours() * 60 + d0.getMinutes(); };
            return (
              <div class="row span">
                <span style="font-size:15px">From</span>
                <input type="time" aria-label="Started at" value={toHM(hm(l.start))} class="timebox" onChange={(e) => { const v = (e.target as HTMLInputElement).value; if (v) actions.editLog(l.id, fromHM(v), hm(l.end)); }} />
                <span style="font-size:15px">to</span>
                <input type="time" aria-label="Finished at" value={toHM(hm(l.end))} class="timebox" onChange={(e) => { const v = (e.target as HTMLInputElement).value; if (v) actions.editLog(l.id, hm(l.start), fromHM(v)); }} />
              </div>
            );
          })()}
          {nextUp && p.date === day.today && (
            <button type="button" class="small" style="align-self:center" onClick={() => { setFlash(false); go({ open: nextUp.key }); }}>
              Next: {nextUp.title} · {fmtT(nextUp.start)}
            </button>
          )}
        </>
      )}
    </>
  );
}

function Measure() {
  const last = S().measures[S().measures.length - 1];
  const [w, setW] = useState(String(last?.weight ?? ''));
  const [n, setN] = useState(String(last?.neck ?? ''));
  const [v, setV] = useState(String(last?.navel ?? ''));
  const ok = +w > 0 && +n > 0 && +v > +n;
  return (
    <>
      <div class="row" style="width:100%">
        <label class="field">Weight (lb)<input inputMode="decimal" value={w} onInput={(e) => setW((e.target as HTMLInputElement).value)} /></label>
        <label class="field">Neck (in)<input inputMode="decimal" value={n} onInput={(e) => setN((e.target as HTMLInputElement).value)} /></label>
        <label class="field">Navel (in)<input inputMode="decimal" value={v} onInput={(e) => setV((e.target as HTMLInputElement).value)} /></label>
      </div>
      {ok && <span class="soft" style="font-size:15px">About {bodyFat(+n, +v, S().settings.heightIn).toFixed(1)}% body fat (Navy tape)</span>}
      <button type="button" class="big fin sm" disabled={!ok} onClick={() => go({ open: `l:${actions.addMeasure(+w, +n, +v)}` })}>SAVE</button>
    </>
  );
}

/** The running block's steps, ticked off in order. Stopping early still counts what's ticked. */
function Steps({ labels, ticked }: { labels: string[]; ticked: number }) {
  const items: { t: string; n: number; upTo: number }[] = [];
  let upTo = 0;
  for (const l of labels) {
    const last = items[items.length - 1];
    if (last && labels[upTo - 1] === l) { last.n++; last.upTo = ++upTo; continue; }
    upTo++;
    items.push({ t: describeUnits([l]), n: 1, upTo });
  }
  return (
    <ul class="steps" style="list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px;width:100%">
      {items.map((it, i) => {
        const on = ticked >= it.upTo, before = i === 0 ? 0 : items[i - 1].upTo;
        const can = on ? ticked === it.upTo : ticked === before;
        return (
          <li><label class="check" style={on ? 'text-decoration:line-through;color:var(--soft)' : ''}>
            <input type="checkbox" checked={on} disabled={!can} onChange={() => actions.tick(on ? before : it.upTo)} /><span>{it.t}</span>
          </label></li>
        );
      })}
    </ul>
  );
}

/** Logging something after the fact, with the real times, so the app learns real lengths. */
function Earlier({ p }: { p: PanelVM }) {
  const [open, setOpen] = useState(false);
  const now = new Date(nowTs()), nm = now.getHours() * 60 + now.getMinutes();
  const len = p.min || p.baseMin || 10;
  const [from, setFrom] = useState(Math.max(0, nm - len)), [to, setTo] = useState(nm);
  if (!open) return <button type="button" class="plain" onClick={() => setOpen(true)}>I did this earlier</button>;
  return (
    <>
      <div class="row span">
        <span style="font-size:15px">From</span>
        <input type="time" aria-label="Started at" value={toHM(from)} class="timebox" onChange={(e) => { const v = (e.target as HTMLInputElement).value; if (v) setFrom(fromHM(v)); }} />
        <span style="font-size:15px">to</span>
        <input type="time" aria-label="Finished at" value={toHM(to)} class="timebox" onChange={(e) => { const v = (e.target as HTMLInputElement).value; if (v) setTo(fromHM(v)); }} />
      </div>
      <button type="button" class="big fin sm" disabled={to <= from} onClick={() => { const id = actions.doneEarlier(p.missionId!, p.units || 1, p.baseMin || len, from, to, p.step, p.key); if (p.step === undefined) go({ open: `l:${id}` }); }}>SAVE</button>
    </>
  );
}
