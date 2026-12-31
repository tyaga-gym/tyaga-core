import { exerciseForEntry, recordsLoadedPlates } from "../lib/catalog";
import type { Draft } from "../lib/draft";
import type { SetEntry, WorkoutExercise } from "../lib/types";
import { BackdatedWorkout } from "./BackdatedWorkout";
import { DeloadEngine } from "./DeloadEngine";
import { toProgressionInventory } from "./EquipmentStepPolicy";
import { regularSession, regularSet } from "./ExerciseResults";
import type { GymInventory } from "./GymInventory";
import { IntraSessionAutoregulator } from "./IntraSessionAutoregulator";
import { LaidV2Log } from "./LaidV2Log";
import { ManualSetEdits } from "./ManualSetEdits";
import { measuredPause } from "./SessionOutcome";
import { SessionTelemetry } from "./SessionTelemetry";
import { SetCompleteness } from "./SetCompleteness";
import { WorkoutFlow } from "./WorkoutFlow";

export type LiveContext = {
  now: number;
  timeZone?: string;
  inventory: GymInventory;
  protectedPlan?: boolean;
  blocked?: boolean;
  readOnly?: boolean;
};

type Pause = { actual: number; planned: number; kind: ReturnType<typeof SessionTelemetry.classifyRestClass> };
type Result = { reps: number; rir: number | null };
export type LiveSetAdvice = {
  source: string; next: string; at: number; load: number; number: number; execution: string;
  first: Result; last: Result; minimum?: number; pause?: Pause;
  decision:
    | { kind: "hold"; reason: "baseline" | "steady" | "unmeasured" | "missingRir" | "long" | "reserve" | "mass" }
    | { kind: "rest"; seconds: number; reason: "short" | "decline" }
    | { kind: "ease"; kg?: number; drop?: string; reason: "miss" | "repeat" | "decline" }
    | { kind: "finish"; drop: string[] };
};

// Only the gap before the measured set, never the elapsed time since it or the modelled passive pause.
function measured(draft: Draft, before: SetEntry, set: SetEntry): Pause | undefined {
  const actual = measuredPause(set);
  const start = set.laidV2?.startedAt;
  const timing = set.timing;
  const end = before.timing?.completedAtMs;
  const pair = draft.setPauses?.find(p => p.source === before.id && p.next === set.id && p.at === end);
  if (!pair || !Number.isInteger(pair.seconds) || pair.seconds < 1 || pair.seconds > 600 ||
      actual === null || !start || !Number.isSafeInteger(start) || !end || !timing ||
      start < end || start >= timing.completedAtMs || timing.completedAtMs - start > 600_000 ||
      set.laidV2?.endedAt !== timing.completedAtMs || timing.startedAtMs !== start ||
      actual !== Math.round((start - end) / 1000) || timing.reliability === "invalid_batch" ||
      timing.idleGapTrimmedSec > 0 || draft.manualPauses?.some(p =>
        p.startedAtMs < start && (p.endedAtMs ?? Infinity) > end)) return;
  return { actual, planned: pair.seconds, kind: SessionTelemetry.classifyRestClass(actual, pair.seconds) };
}

function usableReduction(entry: WorkoutExercise, inventory: GymInventory, load: number, kg: number) {
  const mode = exerciseForEntry(entry)!.recording.loadMode;
  if (!Number.isFinite(kg) || kg < 0 || kg > 1000) return;
  if (mode === "machine_stack" || mode === "assisted_bodyweight") {
    if (!inventory.stackStepKg || recordsLoadedPlates(entry.exerciseId) ||
        (!entry.machineInstanceId && !entry.equipmentNote?.trim())) return;
  }
  if (mode === "assisted_bodyweight") return kg > load && kg < (entry.bodyMassKg ?? 0) ? kg : undefined;
  if (mode === "per_implement" && !inventory.dumbbellStepsKg?.includes(kg)) return;
  if (mode === "total_external" && kg < inventory.barWeightKg) return;
  return kg > 0 && kg < load ? kg : undefined;
}

/** One uninterrupted block in the current draft. A different load, execution or side is not a decline. */
export function liveSetAdvice(draft: Draft, context: LiveContext): LiveSetAdvice | undefined {
  const { workout, lastSetEnd: end } = draft;
  const { now, inventory } = context;
  if (!end || draft.effortFloor || context.blocked || context.readOnly || context.protectedPlan || draft.editing || draft.idleReview ||
      BackdatedWorkout.manualDuration(draft, context.timeZone, new Date(now)) || !regularSession(workout) ||
      !Number.isSafeInteger(end.at) || end.at < draft.startedAt || end.at > now || now - end.at >= 900_000) return;
  const flow = new WorkoutFlow(workout.exercises);
  const latest = flow.positions.find(p => p.set.id === end.setId);
  if (!latest || !latest.set.done || latest.set.timing?.completedAtMs !== end.at || latest.entry.supersetId ||
      new Set(flow.positions.map(p => p.set.id)).size !== flow.positions.length || flow.positions.some(({ set }) =>
        set.laidV2?.plan || (!set.done && set.laidV2?.startedAt !== undefined) || (set.timing?.completedAtMs ?? 0) > end.at)) return;
  const { entry, set: last } = latest;
  const exercise = exerciseForEntry(entry);
  if (!exercise || exercise.recording.type === "duration" || exercise.recording.loadMode === "legacy_unspecified") return;
  const mode = exercise.recording.loadMode;
  const rows = entry.sets.filter(s => !s.droppedBy);
  const done = rows.filter(s => s.done && !s.warmup);
  const pending = rows.filter(s => !s.done && !s.warmup);
  const next = pending[0], first = done[0];
  if (!next || !first || done.at(-1) !== last || rows.indexOf(next) !== rows.indexOf(last) + 1 ||
      flow.after(last.id)?.position.set !== next || rows.slice(rows.indexOf(first)).some(s => s.warmup) ||
      rows.slice(0, rows.indexOf(last)).some(s => !s.warmup && !s.done)) return;
  const load = LaidV2Log.load(entry, last);
  const execution = LaidV2Log.context(entry, last);
  const comparable = (s: SetEntry) => regularSet(s) && !s.droppedBy && !s.durationSeconds && !s.distanceKm &&
    LaidV2Log.context(entry, s) === execution && LaidV2Log.load(entry, s) === load &&
    !SetCompleteness.missing(exercise, !s.done && s.reps === 0 ? { ...s, reps: 1 } : s);
  if (!comparable(next) || next.timing || done.some((s, i) => {
    const at = s.timing?.completedAtMs;
    return !comparable(s) || !at || !Number.isSafeInteger(at) || at < draft.startedAt ||
      (i > 0 && at <= done[i - 1].timing!.completedAtMs);
  })) return;
  const from = first.timing!.completedAtMs;
  if (done.length > 1 && flow.positions.some(({ set }) => set.done && !done.includes(set) &&
      (set.timing?.completedAtMs ?? 0) > from)) return;
  const edited = new Set(ManualSetEdits.unchecked(flow.positions, draft.manualSetEdits).map(p => p.set.id));
  if (edited.has(next.id)) return;
  const untouchedTail = pending.every(s => comparable(s) && !s.timing && !edited.has(s.id));
  const result = (s: SetEntry): Result => ({ reps: s.reps, rir: LaidV2Log.effectiveRir(s) });
  const minimum = entry.repMin && Number.isInteger(entry.repMin) && entry.repMin > 0 && entry.repMin <= 200 &&
    entry.repMin <= (entry.repMax ?? 200) ? entry.repMin : undefined;
  const index = done.length - 1;
  const pause = index ? measured(draft, done[index - 1], last) : undefined;
  const facts = { source: last.id, next: next.id, at: end.at, number: done.length, load, execution,
    first: result(first), last: result(last), minimum, pause };
  const advise = (decision: LiveSetAdvice["decision"]): LiveSetAdvice => ({ ...facts, decision });
  const baseline = facts.first.rir, rir = facts.last.rir;
  const nextRest = draft.setPauses?.find(p => p.source === last.id && p.next === next.id && p.at === end.at)?.seconds;
  const rest = (seconds: number, reason: "short" | "decline") => advise({ kind: "rest", reason,
    seconds: Math.min(600, Math.max(nextRest ?? 0, Math.ceil(seconds / 15) * 15)) });
  if (index && !pause) return advise({ kind: "hold", reason: "unmeasured" });
  if (pause && (pause.kind === "cold_gap" || pause.kind === "super_long")) return advise({ kind: "hold", reason: "long" });
  const priorRir = index ? result(done[index - 1]).rir : null;
  if (baseline === null || rir === null || (index > 1 && priorRir === null)) {
    if (pause?.kind === "short" && last.reps < first.reps) return rest(pause.planned + 30, "short");
    return advise({ kind: "hold", reason: "missingRir" });
  }
  // No invented target RIR: on the first attempt compare reps with the lower bound at the same reserve.
  if (!index && (!minimum || last.reps >= minimum || rir > 1)) {
    return advise({ kind: "hold", reason: rir <= 1 ? "reserve" : "baseline" });
  }
  const bodyMassKg = entry.bodyMassKg;
  const knownMass = bodyMassKg !== undefined && bodyMassKg >= 20 && bodyMassKg <= 500;
  const body = mode === "bodyweight" || mode === "added_bodyweight" || mode === "assisted_bodyweight";
  if (body && (!knownMass || (mode === "assisted_bodyweight" && load >= bodyMassKg))) {
    if (pause?.kind === "short" && last.reps + rir < first.reps + baseline) return rest(pause.planned + 30, "short");
    return advise({ kind: "hold", reason: "mass" });
  }
  // With identical loads the relative signal is independent of mass. Never feed an empty load to v3.
  const weight = mode === "bodyweight" ? bodyMassKg! : mode === "added_bodyweight" ? bodyMassKg! + load : load;
  const evaluate = (i: number, gap?: Pause, consecutiveFatigueDrops = 0) => IntraSessionAutoregulator.evaluateV3({
    exerciseId: entry.exerciseId, isCompoundAxial: DeloadEngine.axialLoadMultiplier(exercise) >= 1,
    tier: SessionTelemetry.classifyTier(exercise), loadMode: mode, bodyMassKg, inventory: toProgressionInventory(inventory),
    plannedWeight: weight, baseWeight: weight, targetReps: minimum ?? first.reps, targetRIR: baseline,
    baseReps: i ? first.reps : minimum, baseRIR: baseline, actualReps: done[i].reps, actualRIR: result(done[i]).rir,
    setNumber: i + 1, remainingSetsCount: pending.length, prevRIR: i ? result(done[i - 1]).rir : null,
    restClass: gap?.kind ?? "first_set", actualRestSec: gap?.actual, plannedRestSec: gap?.planned, consecutiveFatigueDrops,
  });
  const previous = index >= 2 ? measured(draft, done[index - 2], done[index - 1]) : undefined;
  const full = (p?: Pause) => p?.kind === "normal" && p.actual >= p.planned;
  const prior = full(previous) && result(done[index - 2]).rir !== null ? evaluate(index - 1, previous).status : null;
  const repeated = full(pause) && (prior === "fatigued" || prior === "severe_drop");
  const adj = evaluate(index, pause, repeated ? 1 : 0);
  if (adj.status === "short_rest") return rest(adj.recommendedRestSec!, "short");
  if (adj.status === "fatigued" && adj.recommendedRestSec) return rest(adj.recommendedRestSec, "decline");
  const severe = adj.status === "severe_drop";
  if (!severe && adj.status !== "fatigued") return advise({ kind: "hold", reason: rir <= 1 ? "reserve" : "steady" });
  if (repeated && prior === "severe_drop" && severe && rir <= 1 && priorRir !== null && priorRir <= 1 &&
      last.reps < first.reps && last.reps <= done[index - 1].reps && untouchedTail) {
    return advise({ kind: "finish", drop: pending.map(s => s.id) });
  }
  // Without a usable weight change the first miss may still match after restoring the draft. Never remove a second row.
  const drop = !index && severe && adj.dropLastSet && untouchedTail && rows.length === entry.sets.length
    ? pending.at(-1)?.id : undefined;
  const kg = mode === "bodyweight" || mode === "added_bodyweight" ? undefined : usableReduction(entry, inventory, load, adj.adjustedWeight);
  return advise({ kind: "ease", kg, drop, reason: !index ? "miss" : repeated ? "repeat" : "decline" });
}
