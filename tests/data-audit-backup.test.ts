import test from "node:test";
import assert from "node:assert/strict";
import { WorkoutImport } from "../src/domain/WorkoutImport";
import { makeWorkout } from "../src/lib/model";

const importer = new WorkoutImport({
  dateOrder: "dmy", weightUnit: "kg", distanceUnit: "km", timeZone: "UTC",
});
const preview = (workouts: unknown[], extra: Record<string, unknown> = {}) =>
  importer.parse(JSON.stringify({ version: 5, workouts, ...extra }), "tyaga");

test("native restore rejects missing and repeated session IDs before deduplication can discard history", () => {
  const workout = makeWorkout(["bench"], [], "UTC");
  assert.throws(() => preview([{ ...workout, id: undefined }]), /идентификатор/i);
  assert.throws(() => preview([workout, { ...workout, name: "Другая запись" }]), /повторяется идентификатор/i);
  assert.equal(preview([workout, { ...workout, id: "another" }]).workouts.length, 2);
});

test("broken backup fields are rejected before the restore preview reads them", () => {
  const workout = makeWorkout(["bench"], [], "UTC");
  for (const broken of [
    null, { ...workout, name: {} }, { ...workout, date: "2025-02-29" },
    { ...workout, exercises: [null] },
    { ...workout, exercises: [{ ...workout.exercises[0], sets: [null] }] },
  ]) assert.throws(() => preview([broken]), /тренировк/i);
  assert.throws(() => preview([workout], { routines: [null] }), /программ/i);
  assert.throws(() => preview([workout], { customExercises: {} }), /упражнени/i);
});
