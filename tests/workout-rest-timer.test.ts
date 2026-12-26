import assert from "node:assert/strict";
import test from "node:test";
import { LaidV2Log } from "../src/domain/LaidV2Log";
import { WorkoutInput } from "../src/domain/WorkoutInput";
import { WorkoutRestTimer as Rest } from "../src/domain/WorkoutRestTimer";
import { WorkoutUndo } from "../src/domain/WorkoutUndo";
import { makeWorkout } from "../src/lib/model";
import { newDraft, parseDraft } from "../src/lib/draft";

const now = Date.parse("2026-11-10T12:00:00Z");
const focus = { exerciseId: "bench", setId: "next" };
const source = "recorded";

function running(seconds: number) {
  const workout = makeWorkout(["bench"]);
  const [recorded, next] = workout.exercises[0].sets;
  Object.assign(recorded, { id: source, weight: 60, done: true });
  next.id = focus.setId;
  return Rest.start(newDraft(workout, false, now), seconds, now, focus, source);
}

const recommendation = { seconds: 120, label: "Жим · 2:00", reason: "Тяжёлый подход, RIR 1" };

test("rest keeps only the original recommendation through edits, pause, restore and resume", () => {
  const meta = { ...recommendation, tier: "compound", internal: { private: true } };
  const initial = running(120);
  // The editor starts the timer just before it writes the checkmark into the same draft.
  const recorded = initial.workout.exercises[0].sets[0];
  recorded.done = false;
  const draft = Rest.start(initial, 120, now, focus, source, meta);
  recorded.done = true;
  meta.reason = "changed";
  assert.deepEqual(draft.restRecommendation, recommendation);
  const shifted = Rest.shift(draft, 15, now);
  const paused = Rest.shift(Rest.togglePause(shifted, now + 30_000), -15, now);
  assert.equal(paused.pausedRest, 90);
  for (const active of [shifted, paused]) {
    assert.deepEqual(active.restRecommendation, recommendation);
    for (const mode of ["handoff", "restore"] as const) {
      const restored = parseDraft(JSON.stringify(active), mode, now + 40_000)!;
      assert.deepEqual(restored.restRecommendation, recommendation);
      assert.deepEqual(Rest.togglePause(restored, now + 40_000).restRecommendation, recommendation);
    }
  }
  const short = { seconds: 15, label: "Суперсет · 0:15" };
  const last = Rest.start(paused, 15, now, undefined, source, short);
  assert.deepEqual(parseDraft(JSON.stringify(last), "handoff", now)?.restRecommendation, short);
});

test("Свободный подход: отсчёт от галочки переживает продление, остановку и восстановление таймера", () => {
  const active = { ...running(120), lastSetEnd: { setId: source, at: now } };
  const paused = Rest.togglePause(Rest.shift(active, 15, now), now + 30_000);
  for (const draft of [paused, Rest.stop(paused)]) {
    const restored = parseDraft(JSON.stringify(draft), "restore", now + 82_000)!;
    assert.deepEqual(restored.lastSetEnd, active.lastSetEnd);
    assert.deepEqual(LaidV2Log.beginAfter(restored.lastSetEnd!.at, now + 86_000)?.rest,
      { source: "measured", sameSeconds: 86, globalSeconds: 86 });
  }
  for (const lastSetEnd of [{ setId: "next", at: now }, { setId: source, at: now - 1 }, { setId: source, at: now + 1 }]) {
    assert.equal(parseDraft(JSON.stringify({ ...active, lastSetEnd }), "restore", now)?.lastSetEnd, undefined);
  }
  assert.equal(LaidV2Log.beginAfter(now, now - 1), undefined);
  assert.equal(LaidV2Log.beginAfter(now, now + 3_600_001), undefined);
});

test("only a replaced or cancelled rest loses its recommendation", () => {
  const draft = Rest.start(running(120), 120, now, focus, source, recommendation);
  for (const active of [draft, Rest.togglePause(draft, now)]) {
    assert.equal(Rest.ensureMinimum(active, 120, now, focus), active);
    assert.deepEqual(WorkoutInput.uncheckRest(active, "unrelated"), {});
    assert.deepEqual(WorkoutUndo.set(active, 0, 2).restRecommendation, recommendation);
    for (const changed of [
      Rest.stop(active), Rest.shift(active, -120, now), Rest.start(active, 90, now),
      Rest.start(active, 90, now, focus, "new-source"), Rest.start(active, 90, now, focus, source),
      Rest.ensureMinimum(active, 150, now, focus), Rest.ensureMinimum(active, 30, now, { ...focus, setId: "new" }),
      { ...active, ...WorkoutInput.uncheckRest(active, source) }, WorkoutUndo.set(active, 0, 0),
    ]) assert.equal(changed.restRecommendation, undefined);
    assert.deepEqual(active.restRecommendation, recommendation);
  }
  assert.deepEqual(WorkoutInput.uncheckRest(running(60), source), {
    restUntil: null, pausedRest: null, restFocus: undefined, restSourceSetId: undefined,
  });
});

test("draft recovery discards malformed or orphaned hints without discarding the timer or workout", () => {
  const draft = running(120);
  const parse = (patch: object) => {
    const result = parseDraft(JSON.stringify({ ...draft, restRecommendation: recommendation, ...patch }), "restore", now);
    assert.ok(result);
    assert.equal(result.workout.id, draft.workout.id);
    return result;
  };
  for (const restRecommendation of [
    undefined, null, "invalid", {}, ...[0, 601, 1.5, "30"].map(seconds => ({ ...recommendation, seconds })),
    ...[false, " ", "x".repeat(81)].map(label => ({ ...recommendation, label })),
    ...[42, "x".repeat(241)].map(reason => ({ ...recommendation, reason })),
  ]) {
    const restored = parse({ restRecommendation });
    assert.equal(restored.restUntil, draft.restUntil);
    assert.equal("restRecommendation" in restored, false);
  }
  for (const patch of [{ restUntil: null }, { pausedRest: 0 }, { restSourceSetId: undefined },
    { restSourceSetId: "missing" }, { restSourceSetId: focus.setId }]) {
    assert.equal(parse(patch).restRecommendation, undefined);
  }
  for (const seconds of [1, 600]) {
    const valid = { ...recommendation, seconds };
    assert.deepEqual(parse({ restRecommendation: { ...valid, extra: true } }).restRecommendation, valid);
  }
});

test("pause and resume use the time of the interaction, not the last displayed tick", () => {
  const draft = running(90);
  const paused = Rest.togglePause(draft, now + 17_201);
  assert.equal(paused.restUntil, null);
  assert.equal(paused.pausedRest, 73);
  assert.equal(Rest.remaining(paused, now + 900_000), 73);
  const resumed = Rest.togglePause(Rest.shift(paused, 30, now), now + 900_000);
  assert.equal(resumed.restUntil, now + 1_003_000);
  assert.equal(resumed.pausedRest, null);
  assert.equal(resumed.workout, draft.workout);
  assert.equal(resumed.restFocus, focus);
  assert.equal(resumed.restSourceSetId, source);
});

test("shortening either kind of timer to zero cancels it and leaves workout data alone", () => {
  const draft = running(15);
  for (const active of [draft, Rest.togglePause(draft, now)]) {
    const stopped = Rest.shift(active, -15, now);
    assert.equal(stopped.restUntil, null);
    assert.equal(stopped.pausedRest, null);
    assert.equal(stopped.restFocus, undefined);
    assert.equal(stopped.restSourceSetId, undefined);
    assert.equal(stopped.workout, draft.workout);
    assert.equal(Rest.shift(stopped, 30, now), stopped);
  }
  assert.equal(Rest.shift(draft, -15, now + 500).restUntil, null);
  const extended = Rest.shift(draft, 30, now + 500);
  assert.equal(extended.restUntil, now + 45_000);
});

test("a last-second +15 tap or a +30 notification starts from now just after expiry", () => {
  const draft = running(15);
  const clickAt = now + 15_100;
  assert.equal(Rest.remaining(draft, clickAt - 200), 1);
  for (const seconds of [15, 30]) {
    const shifted = Rest.shift(draft, seconds, clickAt);
    assert.equal(shifted.restUntil, clickAt + seconds * 1000);
    assert.equal(shifted.restSourceSetId, source);
  }
  assert.equal(Rest.shift(draft, -15, clickAt), draft);
  const cancelled = Rest.stop(draft);
  assert.equal(Rest.shift(cancelled, 30, clickAt), cancelled);
});

test("old drafts cannot restore a stuck pause but still keep expired notification deadlines", () => {
  const draft = running(15);
  const stopped = parseDraft(JSON.stringify({ ...draft, pausedRest: 0 }), "restore", now);
  assert.ok(stopped);
  assert.equal(stopped.restUntil, null);
  assert.equal(stopped.pausedRest, null);
  const restored = parseDraft(JSON.stringify(draft), "restore", now + 16_000);
  assert.ok(restored);
  assert.equal(restored.restUntil, now + 15_000);
  assert.equal(restored.restSourceSetId, source);
  assert.deepEqual(restored.restFocus, focus);
  assert.equal(Rest.remaining(restored, now + 16_000), 0);
  assert.equal(Rest.togglePause(restored, now + 16_000), restored);
});

test("a full-rest suggestion respects the current timer for the same set only", () => {
  const draft = running(120);
  const paused = Rest.togglePause(draft, now + 30_000);
  assert.equal(Rest.ensureMinimum(draft, 90, now, focus), draft);
  assert.equal(Rest.ensureMinimum(paused, 60, now, focus), paused);
  const longer = Rest.ensureMinimum(paused, 180, now, focus);
  assert.equal(longer.restUntil, null);
  assert.equal(longer.pausedRest, 180);
  assert.equal(longer.restSourceSetId, source);
  assert.equal(Rest.ensureMinimum(draft, 180, now, focus).restSourceSetId, source);
  const next = Rest.ensureMinimum(paused, 30, now, { ...focus, setId: "new" });
  assert.equal(next.restUntil, now + 30_000);
  assert.equal(next.pausedRest, null);
  assert.equal(next.restFocus?.setId, "new");
  assert.equal(next.restSourceSetId, undefined);
});

test("deleting the source stops its rest; undo restores the set but not the timer", () => {
  const draft = running(120);
  for (const active of [draft, Rest.togglePause(draft, now + 30_000)]) {
    const unrelated = WorkoutUndo.set(active, 0, 2);
    assert.equal(unrelated.restUntil, active.restUntil);
    assert.equal(unrelated.pausedRest, active.pausedRest);
    assert.equal(unrelated.restFocus, focus);
    assert.equal(unrelated.restSourceSetId, source);
    for (const removed of [WorkoutUndo.set(active, 0, 0), WorkoutUndo.exercise(active, 0)]) {
      assert.equal(removed.restUntil, null);
      assert.equal(removed.pausedRest, null);
      assert.equal(removed.restFocus, undefined);
      assert.equal(removed.restSourceSetId, undefined);
      const restored = WorkoutUndo.restore(removed);
      assert.deepEqual(restored.workout, active.workout);
      assert.equal(restored.restUntil, null);
      assert.equal(restored.pausedRest, null);
    }
  }
});
