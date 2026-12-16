/** Seeded, paired replays of the four percentage lifts. No browser storage or real logs. */
import { LaidDupPlan } from "../src/domain/LaidDupPlan";
import { V2_LIFT_BY_SLOT } from "../src/domain/LaidV2Progression";
import { OneRepMaxFormulas } from "../src/domain/OneRepMaxFormulas";
import { TrainingProgram } from "../src/domain/TrainingProgram";
import type { LaidLift } from "../src/domain/laidDupData";
import { addCalendarDays } from "../src/lib/calendar";
import type { LaidMaxes, V2SetPlan, Workout } from "../src/lib/types";
import { classifyIncrease } from "./dup-calibration";
import { experimentalK } from "./dup-audit";
import { priorK, resolver, type Variant } from "./dup-matrices";

export const lifts = ["bench", "ohp", "squat", "deadlift"] as const;
export const errors = ["exact", "noise", "bias+1", "missing"] as const;
export const plates = { 1: 0.5, 1.25: 0.625, 2.5: 1.25, 5: 2.5 } as const;
export const steps = [1, 1.25, 2.5, 5] as const;
export type Profile = {
  seed: number; step: typeof steps[number]; growth: 0 | 0.006;
  error: typeof errors[number] | "bias-1"; curve: "linear" | "log";
};
export const cycleStart = "2026-01-05";
const base: LaidMaxes = { bench: 110, ohp: 60, squat: 150, deadlift: 180 };
export const mapLifts = <T>(fn: (lift: LaidLift) => T) => ({ bench: fn("bench"), ohp: fn("ohp"), squat: fn("squat"), deadlift: fn("deadlift") });
const tm = (kg: number) => LaidDupPlan.trainingMaxFrom1Rm(kg, LaidDupPlan.V2_TM_FACTOR);

// Cache v2's real calendar, main lift identities, roles, RIR and counts. Keep
// synthetic measurements separate from the templates. No made-up accessory data.
function schedule(start: string) {
  const cycle = LaidDupPlan.routines({ startMonday: start, version: "v2", light: true, extras: true,
    maxes: mapLifts(l => tm(base[l])) });
  const initial = { ...cycle[0].periodization!, autoEscalate: true };
  const days = [];
  for (let raw = 0; raw < LaidDupPlan.totalWeeks(initial); raw++) {
    for (const routine of cycle) {
      const slot = routine.periodization!.day;
      const lift = V2_LIFT_BY_SLOT[slot];
      if (!lift) continue;
      const date = addCalendarDays(start, 7 * raw + routine.days[0]);
      const w = new TrainingProgram(routine).start([], "UTC", date, date, { cycle });
      const entry = w.exercises.find(e => e.sets.some(s => s.laidV2?.plan?.role === "top"))!;
      const sets = entry.sets.filter(s => !s.warmup);
      const plan = sets[0].laidV2!.plan!;
      if (plan.mode !== "normal" && plan.mode !== "deload") throw Error(`Unexpected plan: ${plan.mode}`);
      days.push({ raw, date, slot, lift, entry, sets, plan, w });
    }
  }
  return { initial, days: days.sort((a,b) => a.date.localeCompare(b.date)) };
}
const calendars = new Map<string, ReturnType<typeof schedule>>();
export type Visit = { lift: LaidLift; date: string; week: number; status: "missed" | "short" | "long" | "normal" };
type ReplayStart = { previous: true } | { maxes: LaidMaxes };

export function capacity(strength: number, load: number, k: number, curve: Profile["curve"], fatigue: number) {
  const ratio = strength / load;
  if (ratio < 1) return 0;
  return Math.max(0, Math.round(1 + k * (curve === "linear" ? ratio - 1 : Math.log(ratio)) - fatigue));
}

export type Observation = Pick<V2SetPlan, "wave" | "stimulus"> & {
  lift: LaidLift; top: boolean; reserve: number; reps: number; target: number;
  estimate?: { error: number; priorError: number; fittedError: number | null };
};

export type StressProfile = Profile & {
  offset: -0.05 | 0 | 0.05;
  schedule: "full" | "missed" | "rest";
};
export type Exposure = Observation & { date: string; tmKg: number; weight: number; rest: number; rir: number | null };

export function replay(profile: Profile | StressProfile, variant: Variant, filter = false, start?: ReplayStart) {
  const previous = start && "previous" in start;
  const monday = previous ? addCalendarDays(cycleStart, -70) : cycleStart;
  if (!calendars.has(monday)) calendars.set(monday, schedule(monday));
  const { initial, days } = calendars.get(monday)!;
  // One fixed number of draws per encounter, independent of responses and variant.
  let state = profile.seed >>> 0;
  const rand = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2**32);
  const baseline = mapLifts(l => base[l] * (0.7 + 0.6 * rand()) / (previous ? (1 + profile.growth)**10 : 1));
  const k = mapLifts(() => 22 + 16 * rand());
  const fatigue = 0.25 + 0.5 * rand();
  // Same athlete, but no reuse of the coming cycle's state-of-the-day or attendance draws.
  if (previous) state = (state ^ 0x79db0391) >>> 0;
  const offset = !previous && "offset" in profile ? profile.offset : 0;
  const scheduleMode = "schedule" in profile ? profile.schedule : "full";
  const startMaxes = start && "maxes" in start ? start.maxes : mapLifts(l => tm(baseline[l] * (1 + offset)));
  let p = { ...initial, maxes: startMaxes };
  // Separate stream: skipping a visit cannot shift any subsequent strength or RIR draw.
  let attendance = (profile.seed ^ (previous ? 0xa153c669 : 0x64016f3b)) >>> 0;
  const reasons = new Map<string, ReturnType<typeof classifyIncrease>>();
  const resolveDay = resolver(variant, plates[profile.step], p);
  const history: Workout[] = [];
  const observations: Exposure[] = [];
  const visits: Visit[] = [];
  const points: Parameters<typeof experimentalK>[0][number][] = [];
  for (const { raw, date, slot, lift, entry, sets, plan, w } of days) {
    const day = resolveDay(slot, raw, LaidDupPlan.maxesFor(p, plan.week));
    if (day.work.sets + 1 !== sets.length || day.lift !== lift) throw Error(`Template mismatch: ${slot}`);
    const strength = baseline[lift] * (1 + profile.growth)**raw * (0.98 + 0.04 * rand());
    const noise = sets.map(() => rand() < 0.5 ? -1 : 1);
    const draw = (attendance = (Math.imul(attendance, 22695477) + 1) >>> 0) / 2**32;
    const missed = scheduleMode === "missed" && draw < 0.2;
    const rest = scheduleMode !== "rest" ? 1 : draw < 0.2 ? 0.6 : draw < 0.4 ? 1.6 : 1;
    if (!day.isDeload) visits.push({ lift, date, week: raw + 1,
      status: missed ? "missed" : rest < 1 ? "short" : rest > 1 ? "long" : "normal" });
    if (missed) continue;
    const performed = sets.map((set, index) => {
      const top = index === 0;
      const { reps: target, weightKg: weight } = top ? day.heavy : day.work;
      const penalty = top && rest < 1 ? 1 : 0;
      const available = Math.max(0, capacity(strength, weight, k[lift], profile.curve, fatigue * index) - penalty);
      const reps = Math.min(available, target), reserve = available - reps;
      const bias = profile.error === "bias+1" ? 1 : profile.error === "bias-1" ? -1 : profile.error === "noise" ? noise[index] : 0;
      const rir = profile.error === "missing" ? null : Math.max(0, Math.min(10, reserve + bias));
      const t = set.laidV2!.plan!;
      const restSeconds = LaidDupPlan.restSecondsForSet(slot, entry.exerciseId, day, { isTopSet: index <= 1, reps: index <= 1 ? day.heavy.reps : day.work.reps });
      const targetPlan = { ...t, tmKg: day.maxKg, target: { ...t.target, restSeconds, loadKg: weight, min: target, max: target, reps: target } };
      if (!day.isDeload) {
        const obs: Exposure = { wave: t.wave, stimulus: t.stimulus, lift, top, reps, target, reserve,
          date, tmKg: day.maxKg, weight, rest: top ? rest : 1, rir };
        if (top && reps > 0 && rir !== null && rir >= 1 && rir <= 3 && reps + rir <= 12) {
          // Fit only to earlier days; score on the next eligible observation, never the fit data.
          const fit = experimentalK(points, t.context, date);
          const estimate = OneRepMaxFormulas.estimateV2({ weight, reps, rir, loadMode: "total_external", isWarmup: false, e1rmEligible: true });
          const error = (kg: number) => Math.abs(kg / strength - 1);
          const withK = (value: number) => error(weight * (1 + (reps + rir - 1) / value));
          obs.estimate = { error: error(estimate.e1rm), priorError: withK(priorK[lift]), fittedError: fit === null ? null : withK(fit) };
          points.push({ date, context: t.context, weight, reps, rir });
        }
        observations.push(obs);
      }
      return { ...set, done: reps > 0, weight, reps, rir, laidV2: { plan: targetPlan,
        ...(rir !== null ? { rirSource: "explicit" as const } : {}),
        rest: { source: "measured" as const, ...(top ? { warmupSeconds: Math.round(restSeconds * rest) } : { sameSeconds: restSeconds }) } } };
    });
    history.push({ ...w, id: date, exercises: [{ ...entry, sets: performed.filter(s => s.done) }] });
    const changes = LaidDupPlan.v2TmChanges(p, history, date, { automatic: true, resolveDay });
    if (!changes.changed) continue;
    // The test policy can only reject a new increase. All fatigue, rest,
    // calibration, rounding, peak and pending-stage logic stays in the app.
    const blocked = new Set<LaidLift>();
    for (const update of changes.updates) {
      if (update.status !== "increased") continue;
      const reason = classifyIncrease(update.evidence, update.toMax);
      reasons.set(`${update.lift}:${changes.fromWeek}`, reason);
      if (filter && reason === "uncertain") blocked.add(update.lift);
    }
    const stages = changes.stages.filter(s => s.fromWeek !== changes.fromWeek || !blocked.has(s.lift));
    p = { ...p, v2TmStages: stages };
  }
  const last = days[days.length - 1];
  const finalMaxes = LaidDupPlan.maxesFor(p, last.plan.week);
  const outcomes = mapLifts(lift => {
    const ideal = LaidDupPlan.V2_TM_FACTOR * baseline[lift] * (1 + profile.growth)**last.raw;
    const error = finalMaxes[lift] / ideal - 1;
    // Count stages that survived subsequent recalculations, not transient offers.
    const stages = p.v2TmStages?.filter(s => s.lift === lift) ?? [];
    const up = stages.filter(s => s.kg > LaidDupPlan.maxesFor(p, s.fromWeek - 1)[lift]);
    const firstWeek = up.length ? LaidDupPlan.rawWeekStart(p, up[0].fromWeek) + 1 : null;
    const increases = up.map(s => {
      const reason = reasons.get(`${lift}:${s.fromWeek}`);
      if (!reason || (filter && reason === "uncertain")) throw Error("Missing or invalid stage provenance");
      return reason;
    });
    return { change: { up: up.length, down: stages.length - up.length, firstWeek }, error, increases };
  });
  return { observations, visits, history, startMaxes, changes: mapLifts(lift => outcomes[lift].change), outcomes };
}
