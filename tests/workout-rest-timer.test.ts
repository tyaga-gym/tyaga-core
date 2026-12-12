import assert from "node:assert/strict";
import test from "node:test";
import { WorkoutRestTimer as Rest } from "../src/domain/WorkoutRestTimer";
import { newDraft, parseDraft } from "../src/lib/draft";

const now = Date.parse("2026-11-10T12:00:00Z");
const focus = { exerciseId: "bench", setId: "next" };

function running(seconds: number) {
  return Rest.start(newDraft(undefined, false, now), seconds, now, focus);
}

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
});

test("shortening either kind of timer to zero cancels it and leaves workout data alone", () => {
  const draft = running(15);
  for (const active of [draft, Rest.togglePause(draft, now)]) {
    const stopped = Rest.shift(active, -15, now);
    assert.equal(stopped.restUntil, null);
    assert.equal(stopped.pausedRest, null);
    assert.equal(stopped.workout, draft.workout);
    assert.equal(Rest.shift(stopped, 30, now), stopped);
  }
  assert.equal(Rest.shift(draft, -15, now + 500).restUntil, null);
  const extended = Rest.shift(draft, 30, now + 500);
  assert.equal(extended.restUntil, now + 45_000);
});

test("a last-second +30 click starts from now if the visible timer has just expired", () => {
  const draft = running(15);
  const clickAt = now + 15_100;
  assert.equal(Rest.remaining(draft, clickAt - 200), 1);
  assert.equal(Rest.shift(draft, 30, clickAt).restUntil, clickAt + 30_000);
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
  const next = Rest.ensureMinimum(paused, 30, now, { ...focus, setId: "new" });
  assert.equal(next.restUntil, now + 30_000);
  assert.equal(next.pausedRest, null);
  assert.equal(next.restFocus?.setId, "new");
});
