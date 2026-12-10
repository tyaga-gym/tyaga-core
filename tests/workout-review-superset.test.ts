import test from "node:test";
import assert from "node:assert/strict";
import { ManualSetEdits } from "../src/domain/ManualSetEdits";
import { SetPropagation } from "../src/domain/SetPropagation";
import { WorkoutFlow } from "../src/domain/WorkoutFlow";
import { newDraft, parseDraft } from "../src/lib/draft";
import { makeWorkout } from "../src/lib/model";
import type { SetEntry, WorkoutExercise } from "../src/lib/types";

function row(id: string, patch: Partial<SetEntry> = {}): SetEntry {
  return { id, weight: 60, reps: 8, rir: null, done: false, warmup: false, ...patch };
}
function entry(exerciseId: string, sets: SetEntry[], supersetId?: string): WorkoutExercise {
  return { exerciseId, sets, supersetId };
}

test("review only includes a real direct result edit, not planned/propagated rows or ✓; it survives reload", () => {
  const w = makeWorkout(["bench"]);
  const sets = [row("first"), row("follower"), row("plan")];
  const edits = ManualSetEdits.record(undefined, "bench", sets[0], { weight: 62.5 });
  assert.equal(ManualSetEdits.record(edits, "bench", sets[2], { reps: 8, done: true }), edits);
  w.exercises[0].sets = SetPropagation.apply(sets, 0, { weight: 62.5 });
  const restored = parseDraft(JSON.stringify({ ...newDraft(w), manualSetEdits: edits }));
  assert.ok(restored);
  const pending = (positions: WorkoutFlow) => ManualSetEdits.unchecked(positions.positions, restored.manualSetEdits).map((p) => p.set.id);
  assert.deepEqual(pending(new WorkoutFlow(restored.workout.exercises)), ["first"]);
  const first = restored.workout.exercises[0].sets[0];
  assert.deepEqual(pending(new WorkoutFlow([entry("bench", [{ ...first, done: true }])])), []);
  assert.deepEqual(pending(new WorkoutFlow([entry("squat", [first])])), []);
  assert.deepEqual(pending(new WorkoutFlow([])), []);
  assert.deepEqual(ManualSetEdits.record(edits, "bench", first, { weight: 60 }), []);
});

test("edits distinguish an absent duration/distance and RIR 0, and restoring one value leaves other edits", () => {
  const set = row("s", { weight: 0 });
  const changes = { durationSeconds: 30, distanceKm: 0.1, rir: 0 };
  const edits = ManualSetEdits.record(undefined, "bench", set, changes);
  const updated = { ...set, ...changes };
  const partial = ManualSetEdits.record(edits, "bench", updated, { durationSeconds: undefined, distanceKm: undefined });
  assert.deepEqual(partial, [{ exerciseId: "bench", setId: "s", before: { rir: null } }]);
  assert.deepEqual(ManualSetEdits.record(partial, "bench", updated, { rir: null }), []);
});

test("rounds alternate unfinished working sets; short rest only on the way to a partner, not after a round", () => {
  const session = [entry("a", [row("a1"), row("a2"), row("a3")], "ss"), entry("b", [row("b1"), row("b2")], "ss"), entry("solo", [row("s")])];
  const nextSteps: [string, string | undefined, boolean][] = [
    ["a1", "b1", true], ["b1", "a2", false], ["a2", "b2", true], ["b2", "a3", false], ["a3", "s", false], ["s", undefined, false],
  ];
  for (const [current, next, short] of nextSteps) {
    const flow = new WorkoutFlow(session);
    const hop = flow.after(current);
    assert.equal(hop?.position.set.id, next);
    assert.equal(!!hop?.shortTransition, short);
    assert.notEqual(hop?.wrapped, true);
    flow.positions.find((p) => p.set.id === current)!.set.done = true;
  }
});

test("rotation skips completed members, never uses a warmup as a partner or grants short rest to a warmup", () => {
  const flow = new WorkoutFlow([
    entry("a", [row("aw", { warmup: true }), row("a1"), row("a2")], "ss"),
    entry("b", [row("bw", { warmup: true }), row("b1", { done: true })], "ss"),
    entry("c", [row("c1", { done: true }), row("c2")], "ss"),
  ]);
  assert.equal(flow.after("aw")?.shortTransition, undefined);
  assert.equal(flow.after("a1")?.position.set.id, "c2");
  assert.equal(flow.after("a1")?.shortTransition, true);
  assert.equal(flow.after("c2")?.position.set.id, "a1");
  assert.equal(flow.after("c2")?.shortTransition, undefined);
});
