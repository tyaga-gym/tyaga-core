import { DeloadEngine } from "./DeloadEngine";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { TrainingVolume } from "./TrainingVolume";
import { entryName, exerciseForEntry, fmt, volumeSummary, workingSets, type Workout, type WorkoutExercise } from "../lib/model";

export interface SessionExerciseComparison {
  key: string;
  name: string;
  metricKind: "load" | "reps" | "duration" | "assistance";
  previousLabel: string;
  currentLabel: string;
  deltaLabel: string | null;
  improved: boolean;
  e1rmDeltaKg: number | null;
}

export interface SessionComparisonResult {
  previousId: string;
  previousDate: string;
  previousName: string;
  matchedByRoutine: boolean;
  setsDelta: number;
  volumeDeltaKg: number | null;
  volumeDeltaPct: number | null;
  exercises: SessionExerciseComparison[];
}

/** Match actual set variants, not just the exercise defaults. */
function comparableEntries(workout: Workout) {
  const entries = new Map<string, WorkoutExercise>();
  for (const entry of workout.exercises) {
    for (const set of entry.sets) {
      if (!set.done || set.warmup) continue;
      const key = ExecutionIdentity.key(entry, set);
      const group = entries.get(key);
      if (group) group.sets.push(set);
      else entries.set(key, ExecutionIdentity.forSet(entry, set));
    }
  }
  return entries;
}

function bestWorkingSet(entry: WorkoutExercise) {
  const spec = exerciseForEntry(entry)?.recording;
  const kind: SessionExerciseComparison["metricKind"] =
    spec?.type === "duration"
      ? "duration"
      : spec?.loadMode === "assisted_bodyweight"
        ? "assistance"
        : spec?.loadMode === "bodyweight"
          ? "reps"
          : "load";
  const working = entry.sets.filter(
    (s) => s.done && !s.warmup && (kind === "duration" ? (s.durationSeconds ?? 0) > 0 : s.reps > 0),
  );
  if (!working.length) return null;

  // e1RM and set volume have different units. Only fall back to volume when no estimate exists.
  if (kind === "load") {
    let strongest: { set: typeof working[number]; e1rm: number } | undefined;
    for (const set of working) {
      const e1rm = TrainingVolume.e1rm(set, entry);
      if (e1rm !== null && (!strongest || e1rm > strongest.e1rm)) strongest = { set, e1rm };
    }
    if (strongest) return { ...strongest, kind };
  }

  let best = working[0];
  let bestScore = -Infinity;
  for (const s of working) {
    let score: number;
    if (kind === "duration") {
      score = s.durationSeconds ?? 0;
    } else if (kind === "assistance") {
      score = -(s.assistanceKg ?? 0) * 1000 + s.reps;
    } else if (kind === "reps") {
      score = s.reps;
    } else {
      score = s.weight * s.reps;
    }
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }

  return { set: best, kind, e1rm: null };
}

function formatBestLabel(kind: SessionExerciseComparison["metricKind"], set: WorkoutExercise["sets"][number]): string {
  if (kind === "duration") return `${set.durationSeconds ?? 0} с`;
  if (kind === "reps") return `${set.reps} повт.`;
  if (kind === "assistance") return `${fmt(set.assistanceKg ?? 0)} × ${set.reps}`;
  return `${fmt(set.weight)} × ${set.reps}`;
}

/**
 * Compares a finished workout against the most recent matching prior session in history
 * (preferring the same routine when overlapping exercises exist, otherwise the highest exercise overlap).
 */
export class SessionComparison {
  static compare(
    workout: Workout,
    allWorkouts: readonly Workout[] = [],
    timeZone?: string,
  ): SessionComparisonResult | null {
    const curKeys = comparableEntries(workout);
    if (!curKeys.size) return null;

    const currentIsDeload = DeloadEngine.isDeloadName(workout.name);
    const candidates = allWorkouts
      .filter((w) => {
        if (w.id === workout.id) return false;
        if (w.date > workout.date) return false;
        if (w.date === workout.date && (w.createdAt ?? "") >= (workout.createdAt ?? "")) return false;
        if (!currentIsDeload && DeloadEngine.isDeloadName(w.name)) return false;
        return w.exercises.some((e) => e.sets.some((s) => s.done && !s.warmup));
      })
      .map((w) => {
        const prevMap = comparableEntries(w);
        let overlap = 0;
        for (const key of prevMap.keys()) if (curKeys.has(key)) overlap++;
        const sameRoutine = Boolean(workout.routineId && w.routineId === workout.routineId);
        return { workout: w, prevMap, overlap, sameRoutine };
      })
      .filter((c) => c.overlap > 0);

    if (!candidates.length) return null;
    candidates.sort(
      (a, b) =>
        Number(b.sameRoutine) - Number(a.sameRoutine) ||
        b.overlap - a.overlap ||
        b.workout.date.localeCompare(a.workout.date) ||
        (b.workout.createdAt ?? "").localeCompare(a.workout.createdAt ?? ""),
    );

    const best = candidates[0];
    const prior = best.workout;
    const exercises: SessionExerciseComparison[] = [];

    for (const [key, curEntry] of curKeys) {
      const prevEntry = best.prevMap.get(key);
      if (!prevEntry) continue;
      const curBest = bestWorkingSet(curEntry);
      const prevBest = bestWorkingSet(prevEntry);
      if (!curBest || !prevBest || curBest.kind !== prevBest.kind) continue;

      let deltaLabel: string | null = null;
      let improved = false;
      const e1rmDeltaKg =
        curBest.e1rm !== null && prevBest.e1rm !== null
          ? Math.round((curBest.e1rm - prevBest.e1rm) * 10) / 10
          : null;

      if (curBest.kind === "duration") {
        const diff = (curBest.set.durationSeconds ?? 0) - (prevBest.set.durationSeconds ?? 0);
        if (diff !== 0) deltaLabel = `${diff > 0 ? "+" : ""}${diff} с`;
        improved = diff > 0;
      } else if (curBest.kind === "reps") {
        const diff = curBest.set.reps - prevBest.set.reps;
        if (diff !== 0) deltaLabel = `${diff > 0 ? "+" : ""}${diff} повт.`;
        improved = diff > 0;
      } else if (curBest.kind === "assistance") {
        const assistDiff = Math.round(((curBest.set.assistanceKg ?? 0) - (prevBest.set.assistanceKg ?? 0)) * 10) / 10;
        const repDiff = curBest.set.reps - prevBest.set.reps;
        if (assistDiff !== 0) {
          deltaLabel = `${assistDiff > 0 ? "+" : ""}${fmt(assistDiff)} кг помощи`;
          improved = assistDiff < 0;
        } else if (repDiff !== 0) {
          deltaLabel = `${repDiff > 0 ? "+" : ""}${repDiff} повт.`;
          improved = repDiff > 0;
        }
      } else {
        const weightDiff = Math.round((curBest.set.weight - prevBest.set.weight) * 10) / 10;
        const repDiff = curBest.set.reps - prevBest.set.reps;
        if (weightDiff !== 0 && repDiff === 0) {
          deltaLabel = `${weightDiff > 0 ? "+" : ""}${fmt(weightDiff)} кг`;
          improved = weightDiff > 0;
        } else if (weightDiff === 0 && repDiff !== 0) {
          deltaLabel = `${repDiff > 0 ? "+" : ""}${repDiff} повт.`;
          improved = repDiff > 0;
        } else if (weightDiff !== 0 && repDiff !== 0) {
          if (e1rmDeltaKg !== null && e1rmDeltaKg !== 0) {
            deltaLabel = `e1RM ${e1rmDeltaKg > 0 ? "+" : ""}${fmt(e1rmDeltaKg)} кг`;
            improved = e1rmDeltaKg > 0;
          } else {
            deltaLabel = `${weightDiff > 0 ? "+" : ""}${fmt(weightDiff)} кг`;
            improved = weightDiff > 0;
          }
        }
      }

      exercises.push({
        key,
        name: entryName(curEntry),
        metricKind: curBest.kind,
        previousLabel: formatBestLabel(prevBest.kind, prevBest.set),
        currentLabel: formatBestLabel(curBest.kind, curBest.set),
        deltaLabel,
        improved,
        e1rmDeltaKg,
      });
    }

    if (!exercises.length) return null;

    const curVol = volumeSummary([workout], "working", { timeZone }).total;
    const prevVol = volumeSummary([prior], "working", { timeZone }).total;
    const volumeDeltaKg =
      curVol > 0 && prevVol > 0 ? Math.round((curVol - prevVol) * 10) / 10 : null;
    const volumeDeltaPct =
      curVol > 0 && prevVol > 0 ? Math.round(((curVol - prevVol) / prevVol) * 100) : null;
    const setsDelta = workingSets([workout], { timeZone }) - workingSets([prior], { timeZone });

    return {
      previousId: prior.id,
      previousDate: prior.date,
      previousName: prior.name,
      matchedByRoutine: best.sameRoutine,
      setsDelta,
      volumeDeltaKg,
      volumeDeltaPct,
      exercises,
    };
  }
}
