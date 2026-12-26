import assert from "node:assert/strict";
import test from "node:test";
import { WorkoutFlow } from "../src/domain/WorkoutFlow";
import { exerciseBlock, moveExerciseBlock, undoExerciseMove } from "../src/domain/WorkoutOrder";
import type { WorkoutExercise } from "../src/lib/types";

function row(id: string, supersetId?: string): WorkoutExercise {
  return {
    exerciseId: id, supersetId, displayNameSnapshot: `Имя ${id}`, machineInstanceId: `machine-${id}`,
    sets: [1, 2].map((n) => ({ id: `${id}-${n}`, done: n === 1, warmup: false, weight: 20 + n, reps: 12, rir: 1 })),
  };
}
const ids = (entries: WorkoutExercise[]) => entries.map((entry) => entry.exerciseId).join("");

test("Перенос — вставка, а не обмен; подход, имена и отметки остаются при своём упражнении", () => {
  const original = [row("a"), row("b"), row("c"), row("d")];
  const moved = moveExerciseBlock(original, 0, 3)!;
  assert.equal(ids(original), "abcd");
  assert.equal(ids(moved.exercises), "bcda");
  assert.equal(moved.exercises[3], original[0]);
  const active = new WorkoutFlow(moved.exercises).current("a-2")!;
  assert.equal(active.exerciseIndex, 3);
  assert.equal(active.set, original[0].sets[1]);
  assert.deepEqual(moveExerciseBlock(moved.exercises, 3, 0)?.exercises, original);
  for (const [from, to] of [[1, 1], [-1, 0], [1, 4], [2, 1.5]]) assert.equal(moveExerciseBlock(original, from, to), null);
});

test("Обе стороны переноса сохраняют суперсеты: с любой ручки, в обоих направлениях и при отмене", () => {
  const entries = [row("a", "x"), row("b", "x"), row("c"), row("d", "y"), row("e", "y"), row("f", "y")];
  assert.deepEqual(exerciseBlock(entries, 4), { first: 3, last: 5 });
  assert.equal(moveExerciseBlock(entries, 3, 5), null);
  assert.equal(ids(moveExerciseBlock(entries, 1, 4)!.exercises), "cdefab");
  assert.equal(ids(moveExerciseBlock(entries, 5, 1)!.exercises), "defabc");
  assert.equal(ids(moveExerciseBlock(entries, 2, 3)!.exercises), "abdefc");
  for (let from = 0; from < entries.length; ++from) {
    for (let to = 0; to < entries.length; ++to) {
      const result = moveExerciseBlock(entries, from, to);
      if (!result) continue;
      assert.match(ids(result.exercises), /ab/);
      assert.match(ids(result.exercises), /def/);
      assert.equal(result.exercises[result.undo.index], entries[from]);
      assert.deepEqual(undoExerciseMove(result.exercises, result.undo), entries);
      const next = new WorkoutFlow(result.exercises).after("a-2");
      assert.equal(next?.position.set.id, "b-2");
      assert.equal(next?.shortTransition, true);
    }
  }
});

test("Отмена не откатывает последующие правки; не путает повторные названия и отклоняет устаревшие индексы", () => {
  const second = { ...row("b"), exerciseId: "a" };
  const { exercises, undo } = moveExerciseBlock([row("a"), second], 0, 1)!;
  const edited = { ...exercises[0], sets: exercises[0].sets.map((s) => ({ ...s, weight: 97.5, done: true })) };
  const restored = undoExerciseMove([edited, exercises[1]], undo)!;
  assert.equal(restored[1], edited);
  assert.equal(restored[0].sets[0].id, "a-1");
  assert.equal(undoExerciseMove([edited], undo), null);
  assert.equal(undoExerciseMove(restored, undo), null);
  assert.equal(undoExerciseMove([{ ...edited, supersetId: "new" }, exercises[1]], undo), null);
});
