import { DeloadEngine } from "./DeloadEngine";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { HistoryInsights } from "./HistoryInsights";
import {
  exerciseForEntry,
  fmt,
  recordedLoad,
  recordingLabel,
  volumeSummary,
  type SetEntry,
  type SetKind,
  type Workout,
  type WorkoutExercise,
} from "../lib/model";

export type ExerciseHistorySession = {
  workoutId: string;
  date: string;
  workoutName: string;
  isDeload: boolean;
  machineLabel?: string;
  bestE1rm: number | null;
  tonnage: number;
  warmupCount: number;
  workingSets: Array<{
    set: SetEntry;
    label: string;
    rir: number | null;
    kind: SetKind;
  }>;
  workoutNotes: string;
};

function formatSetLabel(entry: WorkoutExercise, set: SetEntry): string {
  const spec = exerciseForEntry(entry)?.recording;
  if (spec?.type === "duration") {
    const base = `${set.durationSeconds ?? 0} с`;
    return set.distanceKm !== undefined ? `${base} · ${fmt(set.distanceKm)} км` : base;
  }
  if (spec?.loadMode === "bodyweight") {
    return `${set.reps} повт.`;
  }
  const unit = recordingLabel(entry);
  return `${fmt(recordedLoad(entry, set))} ${unit} × ${set.reps}`;
}

/**
 * Быстрая выборка последних тренировок по выбранному упражнению для просмотра прямо во время сессии.
 */
export class ExerciseHistoryLookup {
  static sessions(
    workouts: readonly Workout[],
    entry: WorkoutExercise,
    options: {
      excludeWorkoutId?: string;
      timeZone?: string;
      limit?: number;
    } = {},
  ): ExerciseHistorySession[] {
    const limit = options.limit ?? 5;
    const identityKey = ExecutionIdentity.key(entry);
    const out: ExerciseHistorySession[] = [];

    for (const workout of HistoryInsights.newestFirst([...workouts])) {
      if (options.excludeWorkoutId && workout.id === options.excludeWorkoutId) continue;

      const matched =
        workout.exercises.find((e) => ExecutionIdentity.key(e) === identityKey) ??
        workout.exercises.find((e) => e.exerciseId === entry.exerciseId);
      if (!matched) continue;

      const doneWorking = matched.sets.filter((s) => s.done && !s.warmup);
      const doneWarmup = matched.sets.filter((s) => s.done && s.warmup);
      if (!doneWorking.length && !doneWarmup.length) continue;

      const best = HistoryInsights.bestSet(matched);
      const singleWorkout: Workout = { ...workout, exercises: [matched] };
      const tonnage = volumeSummary([singleWorkout], "working", {
        timeZone: options.timeZone,
      }).total;
      const machineLabel = matched.machineSnapshot?.nickname || matched.equipmentNote || undefined;

      out.push({
        workoutId: workout.id,
        date: workout.date,
        workoutName: workout.name,
        isDeload: DeloadEngine.isDeloadName(workout.name),
        machineLabel,
        bestE1rm: best ? Math.round(best.e1rm * 2) / 2 : null,
        tonnage,
        warmupCount: doneWarmup.length,
        workingSets: doneWorking.map((s) => ({
          set: s,
          label: formatSetLabel(matched, s),
          rir: s.rir,
          kind: s.kind ?? "normal",
        })),
        workoutNotes: workout.notes,
      });

      if (out.length >= limit) break;
    }

    return out;
  }
}
