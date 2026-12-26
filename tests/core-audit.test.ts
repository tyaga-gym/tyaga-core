import assert from "node:assert/strict";
import test from "node:test";
import { PendingWorkouts } from "../src/domain/PendingWorkouts";
import { SessionComparison } from "../src/domain/SessionComparison";
import { StrengthTotal } from "../src/domain/StrengthTotal";
import { makeWorkout, type SetEntry } from "../src/lib/model";

function workout(id: string, date = "2026-01-01", ...sets: SetEntry[]) {
  const w = makeWorkout(["bench"], [], "UTC");
  w.id = id;
  w.date = date;
  w.exercises[0].sets = sets.length ? sets : [press("s", 80)];
  return w;
}

function press(id: string, weight: number, reps = 5): SetEntry {
  return { id, weight, reps, done: true, warmup: false, rir: 2 };
}

function queuePair() {
  const data = new Map<string, string>();
  const store = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
  return [new PendingWorkouts(() => store, "test"), new PendingWorkouts(() => store, "test")];
}

test("sync skips a deleted, edited or conflicted workout after awaiting an earlier PUT", async () => {
  const [sender, editor] = queuePair();
  const now = new Date("2026-01-01T10:00:00Z");
  for (const id of ["first", "deleted", "edited", "conflict", "last"]) sender.add(workout(id), now);
  const puts: string[] = [];
  const result = await sender.send(async (w) => {
    puts.push(w.id);
    if (w.id === "first") {
      editor.remove("deleted");
      editor.add({ ...workout("edited"), notes: "newer" }, now);
      editor.fail("conflict", "another tab", undefined, null);
    }
    return w;
  }, () => {});
  assert.deepEqual(puts, ["first", "last"]);
  assert.deepEqual(result, { sent: 2, storageError: false });
  assert.equal(sender.list().find((i) => i.workout.id === "edited")?.workout.notes, "newer");
  assert.equal(sender.list().find((i) => i.workout.id === "conflict")?.conflict?.current, null);
});

for (const outcome of ["success", "failure"]) {
  test(`late ${outcome} leaves a different workout requeued with the same id and timestamp intact`, async () => {
    const [sender, editor] = queuePair();
    const now = new Date("2026-01-01T10:00:00Z");
    const original = workout("same");
    const replacement = { ...original, notes: "newer" };
    sender.add(original, now);
    const before = sender.list()[0];
    const result = await sender.send(async (w) => {
      editor.remove(w.id);
      editor.add(replacement, now);
      if (outcome === "failure") throw Object.assign(new Error("invalid"), { status: 400 });
      return w;
    }, () => assert.fail("stale callback"));
    assert.deepEqual(result, { sent: 0, storageError: false });
    assert.equal(sender.remove(original.id, before), "stale");
    const [after] = sender.list();
    assert.equal(after.queuedAt, before.queuedAt);
    assert.deepEqual(after.workout, replacement);
    assert.equal(after.error, undefined);
    assert.equal(sender.remove(original.id, after), "saved");
  });
}

test("session comparison isolates grip overrides, including within a single exercise", () => {
  const prior = workout("prior");
  const narrow = { ...press("narrow", 110), execution: { grip: "узкий" } };
  const current = workout("current", "2026-01-02", narrow);
  const first = SessionComparison.compare(current, [prior], "UTC");
  assert.equal(first?.exercises.length, 0);
  assert.equal(first?.baselines[0].currentLabel, "110 × 5");
  assert.equal(first?.previousId, undefined);
  current.exercises[0].sets.push(press("normal", 85));
  const compared = SessionComparison.compare(current, [prior], "UTC");
  assert.equal(compared?.exercises.length, 1);
  assert.equal(compared?.exercises[0].currentLabel, "85 × 5");
});

test("session comparison never ranks kilogram-repetitions above an eligible e1RM", () => {
  const prior = workout("prior");
  const current = workout("current", "2026-01-02", press("backoff", 30, 20), press("work", 85));
  const compared = SessionComparison.compare(current, [prior], "UTC");
  assert.equal(compared?.exercises[0].currentLabel, "85 × 5");
  assert.ok((compared?.exercises[0].e1rmDeltaKg ?? 0) > 0);
});

test("strength milestones keep enclosing the total above the last predefined target", () => {
  assert.deepEqual(StrengthTotal.milestoneFor(1075), { prevKg: 1000, nextKg: 1100, remainingKg: 25, ratio: 0.75 });
  assert.deepEqual(StrengthTotal.milestoneFor(1100), { prevKg: 1100, nextKg: 1200, remainingKg: 100, ratio: 0 });
});
