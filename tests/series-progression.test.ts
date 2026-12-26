import test from "node:test";
import assert from "node:assert/strict";
import { exerciseResults } from "../src/domain/ExerciseResults";
import { buildGoal } from "../src/domain/SeriesGoals";
import { seriesGuidance } from "../src/domain/ExerciseProgress";
import { toProgressionInventory } from "../src/domain/ProgressionEngine";
import type { GymInventory } from "../src/domain/GymInventory";
import { SmartCoach } from "../src/domain/SmartCoach";
import { EXERCISES, makeSets, makeWorkout, type Routine, type Workout } from "../src/lib/model";

const today = "2026-11-10";
const options = { timeZone: "UTC", now: new Date(`${today}T12:00Z`) };
function visit(reps = [8, 8, 8], rir: number | null = 2, date = "2026-11-09", id = "bench", kg = 80) {
  const workout = makeWorkout([id], [], "UTC");
  workout.date = date;
  workout.createdAt = `${date}T12:00:00Z`;
  workout.exercises[0].sets = makeSets(reps.length, kg, 8, rir).map((s, i) => ({ ...s, reps: reps[i], done: true }));
  return workout;
}
function advice(history: Workout[], load = 80, props: {
  equipment?: Partial<GymInventory>; pause?: string; routines?: Routine[]; count?: number;
} = {}) {
  const [series] = exerciseResults(history, options);
  const goal = buildGoal(series, { load: String(load), reps: "8", count: String(props.count ?? 3) });
  const { step, proposal } = seriesGuidance(series, { today, goal, inventory: toProgressionInventory(props.equipment),
    routines: props.routines ?? [], pause: props.pause ?? null });
  return { step, proposal, goal, series };
}

test("Двойная прогрессия: один повтор в отстающий подход, запас и вся серия важнее суммы", () => {
  const logs = [visit([10, 8, 6, 12])];
  const copy = structuredClone(logs);
  const { step, proposal } = advice(logs);
  assert.deepEqual(step, { kind: "reps", set: 3, reps: 7, largeStep: false });
  assert.equal(proposal, undefined);
  assert.deepEqual(logs, copy);
  for (const rir of [1, 0, null]) {
    logs[0].exercises[0].sets[2].rir = rir;
    assert.equal(advice(logs).step.kind, "hold");
  }
  assert.equal(advice([visit([8, 8])]).step.kind, "hold");
  assert.equal(advice([visit([10, 10, 10])], 80, { pause: "Боль" }).step.kind, "hold");
});

test("Штанга: уверенный результат сразу или подтверждение в два дня, без скачков и повторного увеличения", () => {
  const a = visit(undefined, 1, "2026-11-02");
  const b = visit(undefined, 1);
  assert.equal(advice([b]).step.kind, "hold");
  assert.equal(advice([b, { ...a, date: b.date }]).step.kind, "hold");
  assert.equal(advice([b, { ...a, date: "2026-10-10" }]).step.kind, "hold");
  assert.equal(advice([a, visit([8, 8, 7], 1, "2026-11-06"), b]).step.kind, "hold");
  const { step, proposal, goal } = advice([a, b]);
  assert.deepEqual(step, { kind: "weight", load: 82.5, reps: 6 });
  assert.deepEqual(proposal, { ...goal, load: 82.5 });
  const accepted = advice([a, b], 82.5);
  assert.deepEqual(accepted.step, step);
  assert.equal(accepted.proposal, undefined);
  assert.equal(advice([a, b], 100).step.kind, "hold");
  assert.equal(advice([visit()], 80, { equipment: { minPlateKg: 0.625 } }).proposal?.load, 81.25);
  assert.equal(advice([visit()], 80, { equipment: { minPlateKg: 2.5 } }).proposal?.load, 85);
  assert.equal(advice([visit(undefined, 2, today, "bench", 81)], 81).step.kind, "hold");
  const warmup = visit();
  const sets = warmup.exercises[0].sets;
  sets.unshift({ ...sets[0], id: "warm", weight: 100, warmup: true });
  assert.deepEqual(advice([warmup]).step, step);
});

test("Заданная отметка может быть легче максимума; старую попытку не переносим на новое занятие", () => {
  const w = visit();
  const sets = w.exercises[0].sets;
  sets.unshift({ ...sets[0], id: "top", weight: 90, reps: 2 });
  assert.equal(advice([w]).proposal?.load, 82.5);
  assert.deepEqual(advice([w], 82.5).step, { kind: "weight", load: 82.5, reps: 6 });
  assert.equal(advice([w, visit([5, 5, 5], 2, today, "bench", 90)]).step.kind, "hold");
});

test("Доступные гантели, дополнительный груз, помощь, свой вес и предел повторов", () => {
  const db = visit(undefined, 2, today, "db-row", 20);
  const rack = (dumbbellStepsKg?: number[]) => advice([db], 20, { equipment: { dumbbellStepsKg } });
  assert.equal(rack().step.kind, "hold");
  assert.equal(rack([20]).step.kind, "hold");
  assert.equal(rack([20, 25]).step.kind, "hold");
  assert.equal(rack([12, 20, 21.25, 23]).proposal?.load, 21.25);
  const added = EXERCISES.find(ex => ex.recording.loadMode === "added_bodyweight")!;
  const belt = visit(undefined, 2, today, added.id, 0);
  assert.equal(advice([belt], 0, { equipment: { minPlateKg: 0.625 } }).proposal?.load, 0.625);
  const assist = EXERCISES.find(ex => ex.recording.loadMode === "assisted_bodyweight")!;
  const w = visit(undefined, 2, today, assist.id, 0);
  w.exercises[0].machineInstanceId = "station-1";
  w.exercises[0].sets.forEach(s => { s.assistanceKg = 20; });
  assert.equal(advice([w], 20, { equipment: { stackStepKg: 2.5 } }).proposal?.load, 17.5);
  const own = visit([10, 9, 8], 2, today, "body-squat", 0);
  assert.equal(advice([own], 0).proposal?.reps, 9);
  assert.equal(advice([visit([200, 200, 200], 2, today, "body-squat", 0)], 0).step.kind, "hold");
});

test("Двойная прогрессия не перекрывает план, смену варианта, плато или повторный спад", () => {
  const w = visit();
  const workout = { ...w, routineId: "program" };
  assert.equal(advice([workout]).step.kind, "hold");
  const routine: Routine = { id: "program", name: "Верх", exercises: [w.exercises[0]], progression: "double",
    repMin: 5, repMax: 8, incrementKg: 5, restSeconds: 120, days: [1], notes: "", revision: 1 };
  assert.deepEqual(advice([workout], 80, { routines: [routine] }).step, { kind: "weight", load: 85, reps: 5 });
  const odd = { ...visit([8, 8, 8], 2, today, "bench", 82.5), routineId: routine.id };
  assert.equal(advice([odd], 82.5, { routines: [{ ...routine, incrementKg: 2.5 }], equipment: { minPlateKg: 2.5 } }).step.kind, "hold");
  assert.equal(advice([workout], 80, { routines: [{ ...routine, progression: "repeat" }] }).step.kind, "hold");
  assert.equal(advice([workout], 80, { routines: [{ ...routine, repMax: 10 }] }).step.kind, "hold");
  const logs = ["2026-10-19", "2026-10-26", "2026-11-02", "2026-11-09"].map(date => visit(undefined, 1, date));
  assert.equal(advice(logs).step.kind, "hold");
  for (const old of logs.slice(0, 2)) old.exercises[0].sets[0].reps = 10;
  assert.equal(advice(logs).step.kind, "hold");
  w.exercises[0].sets[2].execution = { grip: "Узкий хват" };
  assert.equal(advice([w]).step.kind, "hold");
});

test("Совет тренера ведёт на тот же вариант, меняется вместе с целью и не выдаёт конкурирующую прибавку", () => {
  const w = visit();
  const { goal, series } = advice([w]);
  const routine: Routine = { id: "another", name: "Свободная", exercises: [w.exercises[0]], progression: "double",
    repMin: 6, repMax: 8, incrementKg: 5, restSeconds: 120, days: [1], notes: "", revision: 1 };
  const coach = () => SmartCoach.analyze([w], [routine], today, "UTC", options.now, undefined, null, { seriesGoals: [goal] }).v2;
  assert.equal(coach().weightIncreaseRecommendations.length, 0);
  const suggestion = () => coach().actions.find(a => a.exerciseKey === series.key);
  assert.match(suggestion()!.detail, /82,5 кг · 3 × 6/);
  w.exercises[0].sets[2].reps = 6;
  assert.match(suggestion()!.detail, /№3.*7 повт/);
  w.exercises[0].sets[2].rir = null;
  assert.equal(suggestion(), undefined);
});
