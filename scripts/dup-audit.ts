/** Offline diagnostics only. No account data, no training prescriptions or writes. */
import { pathToFileURL } from "node:url";
import { DeloadEngine } from "../src/domain/DeloadEngine";
import { LaidDupPlan } from "../src/domain/LaidDupPlan";
import { LaidV2Log } from "../src/domain/LaidV2Log";
import { OneRepMaxFormulas } from "../src/domain/OneRepMaxFormulas";
import { roundToEquipment, toProgressionInventory } from "../src/domain/ProgressionEngine";
import { TrainingProgram } from "../src/domain/TrainingProgram";
import { addCalendarDays, daysBetween } from "../src/lib/calendar";
import type { Routine, Workout } from "../src/lib/types";

const start = "2026-01-05";
const date = (offset: number) => addCalendarDays(start, offset);
const round = (n: number) => Math.round(n * 100) / 100;
const fresh = () => LaidDupPlan.routines({ startMonday: start, version: "v2", extras: true, light: true,
  maxes: { bench: 108, squat: 108, deadlift: 135, ohp: 45 } });

// The report's worked example, not the estimator used in the app.
export function researchControl() {
  const estimate = 80 * (1 + (6 + 4 - 1) / 29);
  const update = (prev: number) => prev + 0.35 * 0.4 * (estimate - prev);
  const first = update(100), second = update(first);
  return { estimate: round(estimate), first: round(first), second: round(second), reachesThreshold: second >= 102.2 };
}

type Point = { date: string; context: string; weight: number; reps: number; rir: number };
/** Experimental only. Solve w₁(k+n₁−1) = w₂(k+n₂−1) on disjoint pairs, assuming
 * similar strength within each pair. Abstain on conflicting or stale data. */
export function experimentalK(prior: readonly Point[], context: string, today: string): number | null {
  const byDay = new Map<string, Point>();
  for (const p of prior) {
    const age = daysBetween(p.date, today);
    if (p.context === context && age > 0 && age <= 56 && p.weight > 0 && p.reps >= 1 &&
      p.rir >= 1 && p.rir <= 3 && p.reps + p.rir <= 12) byDay.set(p.date, p);
  }
  const rows = [...byDay.values()].sort((a,b) => b.date.localeCompare(a.date));
  const values: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i-1], b = rows[i];
    const x = a.reps + a.rir - 1, y = b.reps + b.rir - 1;
    if (daysBetween(b.date, a.date) > 7 || Math.abs(x-y) < 3 || a.weight === b.weight) continue;
    const k = (a.weight*x - b.weight*y) / (b.weight - a.weight);
    if (k < 15 || k > 50) continue;
    values.push(k);
    i++;
  }
  if (values.length < 3) return null;
  values.sort((a,b) => a-b);
  const mid = Math.floor(values.length / 2);
  const median = (values[mid] + values[values.length - 1 - mid]) / 2;
  return values.at(-1)! - values[0] <= 0.3 * median ? median : null;
}

// One logged working set per synthetic session. The second non-bench exposure
// prevents a fictitious seven-day break between consecutive bench sessions.
function session(cycle: Routine[], history: Workout[], offset: number, slot: "push1" | "push2", grip?: string) {
  const r = cycle.find(d => d.periodization!.day === slot)!;
  const routine = grip ? { ...r, exercises: r.exercises.map(e => e.exerciseId === "bench" ? { ...e, execution: { grip } } : e) } : r;
  const today = date(offset);
  const w = new TrainingProgram(routine).start(history, "UTC", today, today, { cycle });
  const e = w.exercises[0], s = e.sets[0];
  const logged: Workout = { ...w, id: `audit-${offset}`, exercises: [{ ...e, sets: [{ ...s, done: true, rir: null,
    laidV2: { ...s.laidV2, rirSource: "explicit", rest: { source: "measured", warmupSeconds: LaidV2Log.target(s)!.restSeconds } } }] }] };
  return logged;
}

export const scenarios = ["on-target", "easier", "flat", "growth", "alternating-error", "bias+1", "no-rir", "no-rest"] as const;
export function simulate(scenario: typeof scenarios[number], automatic = true) {
  let cycle = fresh();
  const logs: Workout[] = [], points: Point[] = [];
  const errors: number[] = [], fittedErrors: number[] = [];
  let up = 0, down = 0, calibrated = 0, exposures = 0;
  for (let week = 0; week < 10; week++) {
    const w = session(cycle, logs, 7*week+1, "push1");
    const s = w.exercises[0].sets[0], plan = s.laidV2!.plan!;
    const target = plan.target;
    const strength = 120 * Math.pow(scenario === "growth" ? 1.006 : 1, week);
    // Synthetic athlete: 1 + 32*(strength/load - 1) effective reps. 32 is a
    // simulation parameter, not a population constant or an input to the fit.
    const available = Math.max(1, Math.round(1 + 32*(strength/s.weight - 1)));
    const error = scenario === "alternating-error" ? (week % 2 ? -1 : 1) : scenario === "bias+1" ? 1 : 0;
    if (scenario === "on-target" || scenario === "easier") {
      s.rir = scenario === "easier" ? 4 : Math.round(target.rir);
    } else {
      s.reps = Math.min(s.reps, available);
      s.rir = scenario === "no-rir" ? null : Math.max(0, Math.min(10, available - s.reps + error));
      if (scenario === "no-rest") delete s.laidV2!.rest;
    }
    if (plan.mode === "normal") {
      exposures++;
      if (s.rir !== null && LaidV2Log.usableTopRest(s) && scenario !== "on-target" && scenario !== "easier") {
        const estimate = OneRepMaxFormulas.estimateV2({ weight: s.weight, reps: s.reps, rir: s.rir,
          loadMode: "total_external", isWarmup: false, e1rmEligible: true });
        if (!estimate.isExcludedFromTrend) {
          const k = experimentalK(points, plan.context, w.date);
          const prediction = k === null ? estimate.e1rm : s.weight * (1 + (s.reps + s.rir - 1) / k);
          if (k !== null) calibrated++;
          errors.push(Math.abs(estimate.e1rm - strength));
          fittedErrors.push(Math.abs(prediction - strength));
          points.push({ date: w.date, context: plan.context, weight: s.weight, reps: s.reps, rir: s.rir });
        }
      }
    }
    logs.push(w);
    const update = LaidDupPlan.autoMaxes(cycle[1].periodization!, logs, w.date, { automatic });
    if (update) {
      for (const step of update.applied) {
        if (step.lift === "bench" && step.to > step.from) up++;
        if (step.lift === "bench" && step.to < step.from) down++;
      }
      cycle = cycle.map(r => ({ ...r, periodization: LaidDupPlan.applyAutoMaxes(r.periodization!, update) }));
    }
    logs.push(session(cycle, logs, 7*week+5, "push2"));
  }
  const mae = (values: number[]) => values.length ? round(values.reduce((a,b) => a+b, 0) / values.length) : null;
  return { scenario, exposures, up, down, finalTM: LaidDupPlan.maxesFor(cycle[1].periodization!, 8).bench,
    samples: errors.length, mae: mae(errors), calibrated, fittedMae: mae(fittedErrors) };
}

export function edgeCases() {
  const cycle = fresh(), p = cycle[1].periodization!;
  const first = session(cycle, [], 1, "push1"), different = session(cycle, [], 8, "push1", "Узкий");
  for (const w of [first, different]) w.exercises[0].sets[0].rir = 4;
  const back = session(cycle, [first], 22, "push1");
  const s = back.exercises[0].sets[0];
  const deload = session(cycle, [first], 43, "push1").exercises[0].sets[0];
  const coarse = toProgressionInventory({ minPlateKg: 2.5 });
  return {
    noHistoryDeload: DeloadEngine.evaluateV2([], { today: start, timeZone: "UTC", now: new Date(`${start}T22:00:00Z`) }).recommendedMode,
    noHistoryReturn: LaidDupPlan.cycleReturnState(cycle, [], date(22)).plan.active,
    mixedGripsChange: !!LaidDupPlan.autoMaxes(p, [first, different], different.date),
    returnMode: s.laidV2!.plan!.mode, plannedKg: s.laidV2!.plan!.target.loadKg, returnKg: s.weight,
    deloadMode: deload.laidV2!.plan!.mode, doubleReduction: !!deload.laidV2!.plan!.effective,
    step5kg: [80, 81.25, 82.5].map(kg => roundToEquipment(kg, "total_external", coarse)),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log("Контроль EWMA:", researchControl());
  console.table(scenarios.map(scenario => ({ ...simulate(scenario), allAcceptedTM: simulate(scenario, false).finalTM })));
  console.log("Граничные случаи:", edgeCases());
}
