import test from "node:test";
import assert from "node:assert/strict";
import { DeloadEngine } from "../src/domain/DeloadEngine";
import { ExerciseSwap } from "../src/domain/ExerciseSwap";
import { FriendsService } from "../src/domain/FriendsService";
import { restoreDraft, sealArchive } from "../src/domain/JournalArchive";
import { LockScreenWorkout } from "../src/domain/LockScreenWorkout";
import { RestorePlan } from "../src/domain/RestorePlan";
import { SharedProgramBuilder } from "../src/domain/SharedProgram";
import { TrainingProgram } from "../src/domain/TrainingProgram";
import { WorkoutImport } from "../src/domain/WorkoutImport";
import { WorkoutInput } from "../src/domain/WorkoutInput";
import { WorkoutSession } from "../src/domain/WorkoutSession";
import { WorkoutSetRest } from "../src/domain/WorkoutSetRest";
import { WorkoutUndo } from "../src/domain/WorkoutUndo";
import { newDraft, parseDraft, persistDraft } from "../src/lib/draft";
import { DEFAULT_SETTINGS, exerciseById, makeWorkout, repeatWorkout, type SetEntry } from "../src/lib/model";

const now = Date.parse("2026-11-14T12:00:00Z");
function recorded() {
  const w = makeWorkout(["bench"], [], "UTC", false, new Date(now));
  const sets = w.exercises[0].sets;
  sets[0] = { ...sets[0], done: true, weight: 60, hardestPhase: "early" };
  return w;
}
const unmarked = (set: SetEntry) => assert.equal("hardestPhase" in set, false);

test("a phase belongs to one attempt, never to a prescription, historical prefill or other movement", () => {
  const w = recorded(), bench = w.exercises[0];
  const routine = TrainingProgram.fromWorkout(w);
  const oldPlan = { ...routine, exercises: w.exercises };
  for (const fresh of [routine, repeatWorkout(w, "UTC"), new TrainingProgram(oldPlan).start([w], "UTC", "2026-11-15"),
    makeWorkout(["bench"], [w], "UTC", false, new Date(now + 86_400_000)), DeloadEngine.transformWorkoutForDeload(w, "volume")]) {
    assert.ok(fresh.exercises[0].sets.length);
    fresh.exercises[0].sets.forEach(unmarked);
  }
  ExerciseSwap.rename(bench, exerciseById("ohp")!).sets.forEach(unmarked);
  const clone = { ...bench.sets[0], id: "added" };
  const updated = WorkoutInput.proposal({ ...w, exercises: [{ ...bench, sets: [...bench.sets, clone] }] }, w);
  assert.equal(updated.exercises[0].sets[0].hardestPhase, "early");
  unmarked(updated.exercises[0].sets.at(-1)!);
  WorkoutInput.proposal({ ...w, id: "another" }, w).exercises[0].sets.forEach(unmarked);
  assert.equal(bench.sets[0].hardestPhase, "early");
});

test("editing one result never propagates its phase, unchecking or changing kind clears it permanently", () => {
  for (const propagate of [true, false]) {
    const edit = (sets: SetEntry[], patch: Partial<SetEntry>) => WorkoutInput.edit(sets, 0, patch, propagate, true);
    const marked = edit(recorded().exercises[0].sets, { hardestPhase: "even" });
    assert.equal(edit(marked, { weight: 62.5, rir: 1 })[0].hardestPhase, "even");
    marked.slice(1).forEach(unmarked);
    unmarked(edit(marked, { hardestPhase: undefined })[0]);
    for (const patch of [{ done: false }, { warmup: true }, { kind: "warmup" }, { kind: "dropset" },
      { kind: "myorep" }, { kind: "reactivation" }, { droppedBy: "stop_set" }] as const) {
      const cleared = edit(marked, patch);
      unmarked(cleared[0]);
      unmarked(edit(cleared, { done: true, warmup: false, kind: "normal", droppedBy: undefined })[0]);
    }
    unmarked(edit(marked, { id: "copied" })[0]);
    const stale = { ...marked[0], done: false };
    unmarked(edit([stale], { done: true })[0]);
    unmarked(edit([stale], { ...stale, done: true })[0]);
    unmarked(WorkoutSetRest.completed(stale, now, 90));
  }
});

test("draft, undo, save and recovery retain the real result and discard malformed or ineligible observations", () => {
  const w = recorded(), sets = w.exercises[0].sets;
  sets[1].hardestPhase = "finish";
  sets[2] = { ...sets[2], done: true, warmup: true, hardestPhase: "start" };
  sets.push({ ...sets[0], id: "invalid", hardestPhase: "unknown" as SetEntry["hardestPhase"] });
  const draft = newDraft(w, true, now);
  let raw = "";
  assert.equal(persistDraft({ setItem: (_, value) => { raw = value; }, removeItem() {} }, WorkoutUndo.set(draft, 0, 0)), "saved");
  const restored = WorkoutUndo.restore(parseDraft(raw)!);
  restored.workout.exercises[0].sets.slice(1).forEach(unmarked);
  const saved = new WorkoutSession(w).withoutUnperformed().workout;
  saved.exercises[0].sets.slice(1).forEach(unmarked);
  for (const visit of [restored.workout, restoreDraft(draft).workout, saved, new WorkoutSession(saved).separateCopy()]) {
    assert.equal(visit.exercises[0].sets[0].hardestPhase, "early");
  }
});

test("private native backups retain observations and report phase-only conflicts; public projections omit them", async () => {
  const w = recorded();
  const importer = new WorkoutImport({ dateOrder: "dmy", weightUnit: "kg", distanceUnit: "km", timeZone: "UTC" });
  const file = await sealArchive({ version: 6, format: "tyaga-backup", exportedAt: new Date(now).toISOString(), workouts: [w] });
  const restored = await importer.read(file, "tyaga");
  assert.equal(restored.workouts[0].exercises[0].sets[0].hardestPhase, "early");
  assert.equal(RestorePlan.workouts(restored.workouts, [w]).same, 1);
  w.exercises[0].sets[0].hardestPhase = "middle";
  assert.equal(RestorePlan.workouts(restored.workouts, [w]).differs, 1);
  const social = FriendsService.workoutBreakdown(w, { id: w.id, athleteId: "user", displayName: "Test", kudosCount: 0, hasGivenKudos: false });
  assert.equal(social.movements[0].sets.length, 1);
  const shared = SharedProgramBuilder.fromRoutine({ ...TrainingProgram.empty(), exercises: w.exercises });
  assert.doesNotMatch(JSON.stringify({ social, shared }), /hardestPhase|middle/);
});

test("lock screen confirmations neither show nor restore a stale phase", () => {
  const w = recorded();
  w.exercises[0].sets[0].done = false;
  const draft = newDraft(w, false, now);
  const plan = LockScreenWorkout.plan(draft, "user", { settings: DEFAULT_SETTINGS }, now)!;
  assert.doesNotMatch(JSON.stringify(plan), /hardestPhase|early/);
  const event = { ...plan, id: "tap", step: plan.steps[0], completedAt: now + 30_000 };
  const checked = LockScreenWorkout.apply(draft, "user", [event], event.completedAt)!.workout.exercises[0].sets[0];
  assert.equal(checked.done, true);
  unmarked(checked);
});
