import type { Draft } from "../lib/draft";
import type { Routine, WorkoutExercise } from "../lib/types";

type Target = Draft | Routine;
const entries = (target: Target) => ("workout" in target ? target.workout : target).exercises;

// Include set UUIDs and the values actually proposed (which can come from history).
// A different row of the same exercise, even in a restored draft, isn't our addition.
function snapshot(target: Target, entry: WorkoutExercise) {
  return JSON.stringify("workout" in target
    ? [target.workout.id, target.startedAt, entry]
    : [target.id, entry]);
}

/** Ephemeral receipts for one open picker. Never persisted in the draft or its undo stack. */
export class PickerAdditions {
  constructor(private readonly snapshots = new Map<string, string>()) {}

  record(target: Target, entry: WorkoutExercise) {
    const rows = entries(target);
    if (rows.length >= 30 || rows.some((row) => row.exerciseId === entry.exerciseId)) return this;
    const next = new Map(this.snapshots);
    for (const id of next.keys()) {
      if (!rows.some((row) => row.exerciseId === id)) next.delete(id);
    }
    next.set(entry.exerciseId, snapshot(target, entry));
    return new PickerAdditions(next);
  }

  private untouched(target: Target, row: WorkoutExercise) {
    const original = this.snapshots.get(row.exerciseId);
    if (!original || row.sets.some((set) => set.done) || original !== snapshot(target, row)) return false;
    // Native actions and unfinished note edits can also reference a row outside its sets.
    return !("workout" in target) || !row.sets.some(({ id }) =>
      target.restSourceSetId === id || target.restFocus?.setId === id || target.resumeSet?.setId === id ||
      target.exerciseNote?.setId === id || (Array.isArray(target.manualSetEdits) && target.manualSetEdits.some((edit) => edit?.setId === id)));
  }

  undoableIds(target: Target) {
    return entries(target).filter((row) => this.untouched(target, row)).map((row) => row.exerciseId);
  }

  /** Recheck against the *latest* state; never restore a whole old workout. */
  undo<T extends Target>(target: T, id: string): T {
    const rows = entries(target);
    const index = rows.findIndex((row) => row.exerciseId === id && this.untouched(target, row));
    if (index < 0) return target;
    const exercises = rows.filter((_, i) => i !== index);
    return "workout" in target
      ? { ...target, workout: { ...target.workout, exercises } }
      : { ...target, exercises };
  }
}
