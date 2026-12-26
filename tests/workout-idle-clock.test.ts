import { strict as assert } from "node:assert";
import test from "node:test";
import { WorkoutIdleClock } from "../src/domain/WorkoutIdleClock";
import { checkpointDraft, elapsedMs, newDraft, parseDraft } from "../src/lib/draft";
import { makeWorkout } from "../src/lib/model";

const M = 60_000;
const start = Date.UTC(2026, 11, 9, 15);
const at = (m: number) => start + m * M;
const newSession = () => newDraft({ ...makeWorkout(["bench"]), date: "2026-12-09", timeZone: "UTC" }, false, start);
const record = (d: ReturnType<typeof newSession>, m: number) => WorkoutIdleClock.edited(d, {
  ...d, workout: { ...d.workout, notes: `Отметка ${m}` },
}, at(m));

test("idle clock: day-long open tab counts up to the last real edit, not periodic checkpoints", () => {
  let d = record(newSession(), 25);
  d = record(checkpointDraft(d, at(49)), 50);
  for (let m = 50; m < 80; m += .25) d = checkpointDraft(d, at(m));
  assert.equal(elapsedMs(d, at(79.9)), 79.9 * M);
  d = checkpointDraft(d, at(80));
  assert.equal(d.idleReview, true);
  assert.deepEqual(d.clock, { elapsedMs: 50 * M, runningSince: null });
  assert.equal(checkpointDraft(d, at(500)), d);
  assert.equal(d.workout.notes, "Отметка 50");
});

test("idle clock: closed app, handoff and delayed input preserve edits and the same cutoff", () => {
  const d = record(newSession(), 20);
  const closed = parseDraft(JSON.stringify(d), "restore", at(240))!;
  assert.equal(closed.idleReview, true);
  assert.equal(closed.restored, false);
  assert.equal(closed.clock.elapsedMs, 20 * M);
  const handoff = parseDraft(JSON.stringify(d), "handoff", at(240))!;
  const late = record(handoff, 241);
  assert.equal(late.idleReview, true);
  assert.equal(late.workout.notes, "Отметка 241");
  assert.equal(late.clock.elapsedMs, closed.clock.elapsedMs);
});

test("idle clock: correction, explicit pause, resume and invalid input", () => {
  const d = checkpointDraft(record(newSession(), 20), at(90));
  for (const bad of [0, -1, 23.5, 1441, NaN]) assert.equal(WorkoutIdleClock.resolve(d, bad, true, at(91)), d);
  const paused = WorkoutIdleClock.resolve(d, 40, false, at(91));
  assert.equal(elapsedMs(paused, at(800)), 40 * M);
  assert.equal(paused.manualDuration, true);
  assert.equal(paused.workout.duration, 40);
  const again = parseDraft(JSON.stringify(paused), "restore", at(800))!;
  assert.equal(again.idleReview, false);
  assert.equal(again.restored, false);
  assert.equal(again.manualDuration, true);
  const running = WorkoutIdleClock.resolve(d, 40, true, at(91));
  assert.equal(elapsedMs(running, at(94)), 43 * M);
  assert.equal(running.manualDuration, false);
  assert.equal(checkpointDraft(running, at(121)).clock.elapsedMs, 40 * M);
});

test("idle clock: editing history, manual pause and a backdated entry do not prompt", () => {
  const d = newSession();
  for (const excluded of [{...d, editing:true}, {...d, manualDuration:true}, {...d, retro:true},
    {...d, workout: {...d.workout, date: "2026-12-08"}}, checkpointDraft(d, at(2), true)]) {
    assert.equal(WorkoutIdleClock.due(excluded, at(180)), false);
  }
});
