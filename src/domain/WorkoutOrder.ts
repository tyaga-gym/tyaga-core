import type { WorkoutExercise } from "../lib/types";

/** A superset is a single slot: never split it or change the order of its partners. */
export function exerciseBlock(entries: readonly WorkoutExercise[], index: number) {
  const id = entries[index]?.supersetId;
  let first = index;
  let last = index;
  if (id) {
    while (entries[first - 1]?.supersetId === id) first--;
    while (entries[last + 1]?.supersetId === id) last++;
  }
  return { first, last };
}

// Identity, not a snapshot of weights or done flags. A later structural edit
// invalidates the inverse; editing a set or ticking the rest timer does not.
export function exerciseOrderKey(entries: readonly WorkoutExercise[]) {
  return JSON.stringify(entries.map((entry) => [entry.exerciseId, entry.sets[0]?.id, entry.supersetId]));
}

export type ExerciseMoveUndo = { order: string; index: number; previous: number[] };

/** Drop on a row above = before its block, on a row below = after its block. */
export function moveExerciseBlock(entries: WorkoutExercise[], from: number, to: number) {
  if (!entries[from] || !entries[to]) return null;
  const source = exerciseBlock(entries, from);
  const target = exerciseBlock(entries, to);
  if (source.first === target.first) return null;
  const exercises = entries.slice();
  const moved = exercises.splice(source.first, source.last - source.first + 1);
  const at = to < from ? target.first : target.last + 1 - moved.length;
  exercises.splice(at, 0, ...moved);
  return {
    exercises,
    undo: {
      order: exerciseOrderKey(exercises),
      index: at + from - source.first,
      previous: entries.map((entry) => exercises.indexOf(entry)),
    },
  };
}

export function undoExerciseMove(entries: WorkoutExercise[], undo: ExerciseMoveUndo) {
  return undo.order === exerciseOrderKey(entries) ? undo.previous.map((index) => entries[index]) : null;
}
