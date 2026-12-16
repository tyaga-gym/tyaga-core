/** Stage 13: one history, three voluntary starting policies, identical progression thereafter. */
import { pathToFileURL } from "node:url";
import { LaidDupPlan as Plan, type LaidLift } from "../src/domain/LaidDupPlan";
import { addCalendarDays } from "../src/lib/calendar";
import { scenarios, setCounts } from "./dup-calibration-sample";
import { cycleStart, lifts, mapLifts, replay, type Exposure, type StressProfile, type Visit } from "./dup-replay";

export const indices = Array.from({length: 24}, (_, i) => i + 201);
export const policies = ["manual", "history", "limited"] as const;
export type Policy = typeof policies[number];
type Run = ReturnType<typeof replay>;
const cutoff = addCalendarDays(cycleStart, -1);
const fromEstimate = (kg: number) => Plan.v2TmFromAnchor({ mode: "estimated", kg });

/** Hypothesis only. Don't round past the limit for light lifts. */
export function limitedStart(manual: number, points: readonly {date: string; value: number}[], today: string) {
  const [a, b] = points;
  if (!b || a.date > today || b.date >= a.date || b.date < addCalendarDays(today,-42)) return manual;
  const x = fromEstimate(a.value), y = fromEstimate(b.value);
  const cap = Math.floor(manual * 0.05) / 2;
  if (Math.min(x,y) >= manual * 1.02) return Math.min(x,y,manual + cap);
  if (Math.max(x,y) <= manual * 0.98) return Math.max(x,y,manual - cap);
  return manual;
}

export function nextTwo(visits: readonly Visit[], lift: LaidLift, fromWeek = 1) {
  const result = { dates: [] as string[], missed: 0, short: 0, long: 0 };
  for (const visit of visits) {
    if (visit.lift !== lift || visit.week < fromWeek) continue;
    if (visit.status === "normal") result.dates.push(visit.date);
    else result[visit.status]++;
    if (result.dates.length === 2) break;
  }
  return result;
}

function summarize(run: Run, lift: LaidLift, selected: ReturnType<typeof nextTwo>) {
  const {change, error} = run.outcomes[lift];
  const from = change.firstWeek;
  const after = from === null ? [] : nextTwo(run.visits, lift, from).dates;
  const top = (dates: string[]) => run.observations.filter(s => s.lift === lift && s.top && dates.includes(s.date));
  const first = top(selected.dates), later = top(after);
  if (first.length !== selected.dates.length || later.length !== after.length) throw Error("Missing top set");
  const back = run.observations.filter(s => s.lift === lift && !s.top && selected.dates.includes(s.date));
  const count = (sets: Exposure[]) => ({ ...setCounts(sets), kg: sets.map(s => s.weight) });
  return { tm: run.startMaxes[lift], error: Math.abs(error), up: from !== null, down: change.down > 0,
    first: count(first.slice(0,1)), second: count(first.slice(1)), top: count(first), back: count(back), after: count(later) };
}

function historyBefore(profile: StressProfile) {
  const { history } = replay(profile, "v2", false, {previous: true});
  if (history.some(w => w.date > cutoff)) throw Error("History crosses the cut-off");
  return mapLifts(lift => Plan.v2StartHistory(history, Plan.liftExerciseId(lift, undefined, "v2"), cutoff));
}

export function compare(profile: StressProfile, prior = historyBefore(profile)) {
  const base = replay(profile, "v2");
  function arm(policy: Exclude<Policy,"manual">) {
    const maxes = mapLifts(lift => {
      const { estimate, points } = prior[lift];
      const manual = base.startMaxes[lift];
      if (estimate === null) return manual;
      return policy === "history" ? fromEstimate(estimate) : limitedStart(manual, points, cutoff);
    });
    if (lifts.every(lift => maxes[lift] === base.startMaxes[lift])) return base;
    const run = replay(profile, "v2", false, { maxes });
    if (JSON.stringify(run.visits) !== JSON.stringify(base.visits) || run.observations.length !== base.observations.length ||
      run.observations.some((s,i) => {
        const t = base.observations[i];
        return s.date !== t.date || s.lift !== t.lift || s.stimulus !== t.stimulus || s.top !== t.top || s.target !== t.target || s.rest !== t.rest;
      })) throw Error("Unpaired visits");
    return run;
  }
  const history = arm("history"), limited = arm("limited");
  return lifts.map(lift => {
    const selected = nextTwo(base.visits, lift);
    const row = { profile, lift, selected, eligible: prior[lift].estimate !== null,
      manual: summarize(base,lift,selected), history: summarize(history,lift,selected), limited: summarize(limited,lift,selected) };
    if (profile.error === "missing" && (row.eligible || row.manual.up || row.manual.down || base !== history || base !== limited)) {
      throw Error("Unexpected adjustment without RIR");
    }
    return row;
  });
}
export type Comparison = ReturnType<typeof compare>[number];

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = Number(process.argv[2]);
  if (!indices.includes(index)) throw Error("Expected a profile index from 201 to 224");
  // Offset affects only the manual entry in the NEW cycle, never the prior log.
  const cache = new Map<string, ReturnType<typeof historyBefore>>();
  for (const profile of scenarios(index)) {
    const key = JSON.stringify({...profile,offset: 0});
    const prior = cache.get(key) ?? historyBefore(profile);
    cache.set(key, prior);
    console.log(JSON.stringify(compare(profile,prior)));
  }
}
