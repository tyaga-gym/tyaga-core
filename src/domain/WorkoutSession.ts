import { entryName, exerciseForEntry, normalizeWorkoutEntry } from "../lib/catalog";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { SetCompleteness } from "./SetCompleteness";
import type { Workout, WorkoutExercise } from "../lib/types";
export class WorkoutSession {
  constructor(private workout: Workout) {}
  get completedWorkingSets() {
    return new AnalyticsFacts([this.workout]).sets().length;
  }
  add(exercise: WorkoutExercise): Workout {
    if (
      this.workout.exercises.length >= 30 ||
      this.workout.exercises.some((e) => e.exerciseId === exercise.exerciseId)
    )
      return this.workout;
    return {
      ...this.workout,
      exercises: [...this.workout.exercises, exercise],
    };
  }
  /**
   * Упражнения без единого выполненного подхода не сохраняются и не проверяются
   * (например, «укажи тренажёр» требуется только там, где подходы были).
   */
  withoutUnperformed(): { workout: Workout; removed: number } {
    const performed = this.workout.exercises.filter((e) => e.sets.some((s) => s.done));
    // Do not save empty placeholders or invent assistance/duration; keep DUP stop-set provenance.
    const exercises = performed.map((e) => {
      const definition = exerciseForEntry(e);
      const recording = definition?.recording;
      const kept = e.sets.filter((s) => s.done || s.droppedBy === "stop_set" || (
        (recording?.type === "duration" ? SetCompleteness.validDuration(s.durationSeconds) : s.reps >= 1) &&
        (recording?.loadMode !== "assisted_bodyweight" || s.assistanceKg !== undefined)
      ));
      const trimmed = kept.length === e.sets.length ? e : { ...e, sets: kept };
      return normalizeWorkoutEntry(trimmed, definition);
    });
    const unchanged =
      exercises.length === this.workout.exercises.length &&
      exercises.every((e, i) => e === this.workout.exercises[i]);
    return {
      workout: unchanged ? this.workout : { ...this.workout, exercises },
      removed: this.workout.exercises.length - exercises.length,
    };
  }
  completedWithDuration(minutes: number): Workout {
    for (const entry of this.workout.exercises) {
      if (exerciseForEntry(entry)?.recording.type !== "duration") continue;
      const invalid = entry.sets.findIndex(s => s.done && !SetCompleteness.validDuration(s.durationSeconds));
      if (invalid !== -1) throw new Error(`${entryName(entry)}, подход ${invalid + 1}: ${SetCompleteness.message("duration")}`);
    }
    if (!this.completedWorkingSets)
      throw new Error("Отметь хотя бы один выполненный рабочий подход.");
    if (!Number.isFinite(minutes))
      throw new Error("Проверь длительность тренировки.");
    return { ...this.workout, duration: Math.max(0, Math.min(1440, minutes)) };
  }
  separateCopy(): Workout {
    const { sessionTiming: _sessionTiming, ...baseWorkout } = this.workout;
    return {
      ...baseWorkout,
      id: crypto.randomUUID(),
      revision: 0,
      createdAt: new Date().toISOString(),
      name: `${this.workout.name} (копия)`.slice(0, 120),
      exercises: this.workout.exercises.map((e) => ({
        ...e,
        sets: e.sets.map(({ laidV2: _laidV2, timing: _timing, droppedBy: _droppedBy, ...s }) => ({ ...s, id: crypto.randomUUID() })),
      })),
    };
  }
}
