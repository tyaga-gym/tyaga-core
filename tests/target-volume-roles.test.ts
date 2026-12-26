import test from "node:test";
import assert from "node:assert/strict";
import { BiomechanicsEngine } from "../src/domain/BiomechanicsEngine";
import { LaidDupPlan } from "../src/domain/LaidDupPlan";
import { MuscleReadiness } from "../src/domain/MuscleReadiness";
import { sessionMuscleLoad } from "../src/domain/SessionMuscleLoad";
import { TrainingAnalytics } from "../src/domain/TrainingAnalytics";
import { TrainingProgram } from "../src/domain/TrainingProgram";
import { DEFAULT_SETTINGS, EXERCISES, buildBalancePlan, exerciseById, makeWorkout, muscleLoad } from "../src/lib/model";

const now = new Date("2026-11-10T12:00:00Z");
const options = { now, timeZone: "UTC" };
function session(id: string) {
  const w = makeWorkout([id], [], "UTC", false, now);
  for (const set of w.exercises[0].sets) Object.assign(set, { done: true, weight: 60, reps: 10 });
  return w;
}

test("Обычный жим: помощь в зачёте цели не отменяет разгибание локтя и не становится прямой после сохранения", () => {
  const bench = session("bench");
  const snapshot = structuredClone(bench);
  const history = new TrainingAnalytics([bench], options);
  const tri = history.zoneLoad().find(m => m.id === "triceps")!;
  assert.deepEqual([tri.direct, tri.indirect, tri.total, tri.ratio], [0, 3, 0, 0]);
  assert.equal(history.anatomicalLoad().find(m => m.id === "triceps-brachii")!.direct, 3);
  const push = session("triceps-push");
  push.exercises[0].sets[2].done = false;
  const live = sessionMuscleLoad(push, [bench, bench], DEFAULT_SETTINGS, now).zones.find(z => z.id === "triceps")!;
  assert.deepEqual([live.weeklyDirect, live.direct, live.directPlan], [2, 2, 3]);
  const arms = MuscleReadiness.fromWorkouts([bench], bench.date, "UTC").find(group => group.id === "arms")!;
  assert.deepEqual([arms.lastSets, arms.synergistSets], [0, 3]);
  assert.deepEqual(bench, snapshot);
});

test("Узкий и наклонный жим, разгибания и своя копия не наследуют исключение обычного жима", () => {
  for (const id of ["close-grip-bench", "incline-db", "triceps-push", "custom:bench-copy"]) {
    const w = session(id.startsWith("custom:") ? "bench" : id);
    if (id.startsWith("custom:")) {
      const base = exerciseById("bench")!;
      w.exercises[0] = { exerciseId: id, catalogRevision: 3, sets: w.exercises[0].sets,
        externalDefinition: { ...base, id, catalogRevision: 3, custom: { familyId: "my-press", basedOnExerciseId: "bench", declaredZones: [] },
          provenance: { ...base.provenance, reviewStatus: "user-declared" } } };
    }
    for (const mapping of ["recorded", "current"] as const) {
      const triceps = muscleLoad([w], DEFAULT_SETTINGS, { ...options, mapping }).find(z => z.id === "triceps")!;
      assert.deepEqual([triceps.direct, triceps.indirect], [3, 0], `${id} / ${mapping}`);
    }
  }
});

test("У каждого упражнения план DUP, запись и недельный отчёт одинаково засчитывают прямые и косвенные подходы", () => {
  const [template] = TrainingProgram.programV2();
  for (const exercise of EXERCISES) {
    const w = session(exercise.id);
    const [entry] = w.exercises;
    if (exercise.recording.loadMode === "assisted_bodyweight") for (const set of entry.sets) set.assistanceKg = 20;
    const plan = LaidDupPlan.cycleMuscleVolume([{ ...template, exercises: [entry] }]);
    const report = BiomechanicsEngine.analyzeWeek([w], w.date, options);
    assert.equal(report.workingSets, 3, exercise.id);
    for (const m of muscleLoad([w], DEFAULT_SETTINGS, options)) {
      const forecast = plan.muscles.find(r => r.id === m.id);
      const zone = report.zones.find(r => r.muscle === m.id)!;
      const label = `${exercise.id}: ${m.id}`;
      assert.deepEqual([m.direct, m.indirect], [zone.directSets, zone.indirectSets], label);
      assert.deepEqual([forecast?.direct ?? 0, forecast?.indirect ?? 0, forecast?.sets ?? 0],
        [m.direct, m.indirect, m.direct + 0.5 * m.indirect], label);
    }
  }
});

test("Планировщик прямой цели не обещает зачесть обычный жим как три подхода трицепса", () => {
  const loads = muscleLoad([]).map(m => ({ ...m, goal: m.id === "triceps" ? 3 : 0 }));
  const plan = buildBalancePlan(loads, 12, "gym");
  assert.equal(plan.picks.length, 1);
  const [pick] = plan.picks;
  assert.notEqual(pick.exercise.id, "bench");
  assert.equal(pick.gains.triceps, 3);
  const performed = muscleLoad([session(pick.exercise.id)], DEFAULT_SETTINGS, options);
  for (const row of performed) assert.equal(row.direct, pick.gains[row.id] ?? 0, row.id);
});
