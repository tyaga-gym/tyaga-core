import test from "node:test";
import assert from "node:assert/strict";
import { exerciseResults } from "../src/domain/ExerciseResults";
import { exerciseTrend, nextStep, progressionPlan, repChange, type ProgressContext } from "../src/domain/ExerciseProgress";
import { toProgressionInventory } from "../src/domain/ProgressionEngine";
import { EXERCISES, type Routine } from "../src/lib/model";
import { SmartCoach } from "../src/domain/SmartCoach";
import { makeWorkout, type SetEntry, type Workout } from "../src/lib/model";

const today = "2026-11-26";
const options = { timeZone: "UTC", now: new Date(`${today}T12:00:00Z`) };
const set = (reps: number, patch: Partial<SetEntry> = {}): SetEntry => ({
  id: crypto.randomUUID(), weight: 80, reps, done: true, warmup: false, rir: 1, ...patch,
});
function history() {
  return ["03", "10", "17", "24"].map(day => {
    const w = makeWorkout(["bench"], [], "UTC");
    w.date = `2026-11-${day}`;
    w.exercises[0].sets = [set(8), set(7), set(6)];
    return w;
  });
}
const results = (logs: Workout[]) => exerciseResults(logs, options)[0];
const trend = (logs: Workout[]) => {
  const series = results(logs);
  return exerciseTrend(series, series.top, today).kind;
};

test("Плато требует четырёх разных дней за пять недель, не менее 14 дней наблюдений и записанного усилия", () => {
  const logs = history();
  assert.equal(trend(logs), "plateau");
  const subset = logs.slice(1);
  assert.equal(trend([...subset, { ...logs[0], date: subset[0].date }]), "insufficient");
  assert.equal(trend([ ...subset, { ...logs[0], date: "2026-10-22" }]), "insufficient");
  assert.equal(trend(logs.map((w, i) => ({ ...w, date: `2026-11-${20 + i}` }))), "insufficient");
  logs[1].exercises[0].sets[2].rir = null;
  assert.equal(trend(logs), "unknownEffort");
  logs[1].exercises[0].sets[2].rir = 1;
  logs[3].exercises[0].sets[2].reps = 5;
  assert.equal(trend(logs), "variable");
  logs[3].exercises[0].sets.push(set(5));
  assert.equal(trend(logs), "mixedCount");
  logs[3].exercises[0].sets.push(set(5, { weight: 85 }));
  assert.equal(trend(logs), "mixedLoad");
});

test("Растёт сумма или запас, но не лучший подход: ни прогресс, ни тренер не объявляют плато", () => {
  const logs = history();
  const coachPlateau = () => SmartCoach.analyze(logs, [], today, "UTC", options.now).v2.actions.some(a => a.kind === "plateau");
  assert.equal(coachPlateau(), true);
  const last = logs[3].exercises[0].sets[2];
  last.reps = 7;
  assert.equal(trend(logs), "moreReps");
  assert.equal(coachPlateau(), false);
  last.reps = 6;
  last.rir = 2;
  assert.equal(trend(logs), "moreReserve");
  for (const w of logs) w.exercises[0].sets.forEach(s => { s.rir = 2; });
  assert.equal(trend(logs), "reserve");
});

test("Падение считаем от первого, не от лучшего, без разминки и других весов", () => {
  const logs = history().slice(-1);
  const entry = logs[0].exercises[0];
  entry.sets = [set(20, { warmup: true }), set(8), set(12), set(6), set(14, { weight: 60 })];
  const series = results(logs);
  const delta = repChange(series.top[0])!;
  assert.deepEqual([delta.first.reps, delta.last.reps, delta.delta, delta.percent], [8, 6, -2, -25]);
  assert.equal(repChange(series.byLoad.get(60)![0]), null);
  entry.sets[3].reps = 10;
  assert.equal(repChange(results(logs).top[0])!.percent, 25);
});

const context: ProgressContext = { today, inventory: toProgressionInventory(), routines: [], pause: null };
const suggest = (logs: Workout[], patch: Partial<ProgressContext> = {}) => {
  const series = results(logs);
  const ctx = { ...context, ...patch };
  return nextStep(series, series.top.at(-1)!, ctx, progressionPlan(series, ctx.routines), { min: 6, max: 8 }, trend(logs) === "plateau");
};

test("Один дополнительный повтор или переход на следующий вес только после всей серии, без правок журнала", () => {
  const logs = history().slice(-2);
  const entry = logs[1].exercises[0];
  entry.sets = [set(8), set(8), set(7, { rir: 2 })];
  assert.deepEqual(suggest(logs), { kind: "reps", set: 3, reps: 8, largeStep: false });
  entry.sets[2].reps = 8;
  const copy = structuredClone(logs);
  assert.deepEqual(suggest(logs), { kind: "weight", load: 82.5, reps: 6 });
  assert.deepEqual(suggest(logs, { inventory: toProgressionInventory({ minPlateKg: 0.625 }) }), { kind: "weight", load: 81.25, reps: 6 });
  assert.deepEqual(suggest(logs, { pause: "Разгрузка" }), { kind: "hold", reason: "Разгрузка" });
  assert.equal(suggest(logs, { today: "2026-12-15" }).kind, "hold");
  assert.deepEqual(logs, copy);
  for (const rir of [0, null]) {
    entry.sets[2].rir = rir;
    assert.equal(suggest(logs).kind, "hold");
  }
  assert.equal(suggest(history()).kind, "hold");
});

test("Предписание конкретной программы имеет приоритет; незаконченная серия и режим повтора не повышают вес", () => {
  const logs = history().slice(-1);
  const entry = logs[0].exercises[0];
  logs[0].routineId = "mine";
  entry.sets = [set(10), set(10), set(10)];
  const routine: Routine = { id: "mine", name: "Верх", exercises: [{ ...structuredClone(entry), repMin: 8, repMax: 10 }],
    progression: "double", repMin: 10, repMax: 12, incrementKg: 5, restSeconds: 120, days: [1], notes: "", revision: 1 };
  const routines = [routine];
  assert.deepEqual(suggest(logs, { routines }), { kind: "weight", load: 85, reps: 8 });
  assert.equal(suggest(logs).kind, "hold");
  routine.progression = "repeat";
  assert.equal(suggest(logs, { routines }).kind, "hold");
  routine.progression = "double";
  entry.sets[2].done = false;
  assert.equal(suggest(logs, { routines }).kind, "hold");
});

test("Без отягощения добавляется повтор, в гравитроне уменьшается помощь, большой шаг гантелей не форсируется", () => {
  const logs = history().slice(-1);
  const entry = logs[0].exercises[0];
  entry.exerciseId = "body-squat";
  entry.sets = [set(8, { weight: 0, rir: 2 })];
  assert.deepEqual(suggest(logs), { kind: "reps", set: 1, reps: 9, largeStep: false });
  entry.exerciseId = EXERCISES.find(e => e.recording.loadMode === "assisted_bodyweight")!.id;
  entry.sets[0].assistanceKg = 20;
  assert.equal(suggest(logs).kind, "hold");
  entry.machineInstanceId = "stable";
  assert.deepEqual(suggest(logs), { kind: "weight", load: 15, reps: 6 });
  entry.exerciseId = "db-row";
  entry.sets = [set(8, { weight: 10, rir: 2 })];
  assert.deepEqual(suggest(logs, { inventory: toProgressionInventory({ dumbbellStepsKg: [10, 12.5] }) }),
    { kind: "reps", set: 1, reps: 9, largeStep: true });
});
