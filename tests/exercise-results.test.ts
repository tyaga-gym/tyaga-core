import test from "node:test";
import assert from "node:assert/strict";
import { compareVisits, exerciseResults } from "../src/domain/ExerciseResults";
import { EXERCISES, makeWorkout, progressKey, type SetEntry, type Workout } from "../src/lib/model";

const options = { timeZone: "Europe/Saratov", now: new Date("2026-11-09T20:30:00Z") };
const set = (reps: number, patch: Partial<SetEntry> = {}): SetEntry => ({
  id: crypto.randomUUID(), weight: 80, reps, done: true, warmup: false, rir: 2, ...patch,
});
function visit(day: string, sets: SetEntry[], exercise = "bench"): Workout {
  const w = makeWorkout([exercise], [], options.timeZone);
  w.date = `2026-11-${day}`;
  w.exercises[0].sets = sets;
  return w;
}

test("Одинаковый лучший подход не скрывает рост повторов в остальных; источник — полная запись", () => {
  const a = visit("02", [set(12, { warmup: true }), set(8), set(7), set(6), set(12, { weight: 65 })]);
  const b = visit("10", [set(8), set(8), set(7), set(15, { weight: 65 })]);
  const snapshot = structuredClone([a, b]);
  const [series] = exerciseResults([b, a], options);
  assert.equal(series.top[0].workout, a);
  assert.equal(series.top[0].best.id, a.exercises[0].sets[1].id);
  assert.equal(series.top[1].best.id, b.exercises[0].sets[0].id);
  assert.deepEqual(series.top.map(x => x.total), [21, 23]);
  assert.deepEqual(compareVisits(series.top[0], series.top[1]), { load: 0, reps: 0, total: 2, rir: 0 });
  assert.deepEqual(series.byLoad.get(65)?.map(s => s.best.reps), [12, 15]);
  assert.deepEqual([a, b], snapshot);
});

test("Для первого графика берём недавний повторявшийся вес, а не давний максимум или разовую пробу", () => {
  const heavy = ["01", "02"].map(day => visit(day, [set(3, { weight: 110 })]));
  const current = ["07", "08"].map(day => visit(day, [set(8), set(10, { weight: 65 })]));
  const last = visit("10", [set(5, { weight: 85 })]);
  assert.equal(exerciseResults([last, ...heavy, ...current], options)[0].preferredLoad, 80);
  assert.equal(exerciseResults([last, ...heavy, ...current], { ...options, from: last.date })[0].preferredLoad, 85);
});

test("Смена веса и лишний подход не дают ложной прибавки в сумме, пропуск RIR не заменяется нулём", () => {
  const a = visit("01", [set(7), set(9)]);
  const b = visit("03", [set(10, { rir: null }), set(8), set(8)]);
  const c = visit("05", [set(6, { weight: 82.5 }), set(5, { weight: 82.5 }), set(5, { weight: 82.5 })]);
  const [series] = exerciseResults([a, c, b], options);
  assert.deepEqual(compareVisits(series.top[0], series.top[1]), { load: 0, reps: 1, total: null, rir: null });
  assert.deepEqual(compareVisits(series.top[1], series.top[2]), { load: 2.5, reps: -4, total: null, rir: null });
  assert.deepEqual(series.byLoad.get(80)?.map(v => v.sets.map(s => s.reps)), [[7, 9], [10, 8, 8]]);
});

test("Версия записи, часовой пояс, разгрузка, дубликаты и спецподходы фильтруются до выбора лучшего веса", () => {
  const done = set(9, { rir: 0 });
  const actual = visit("10", [done, done, set(1, { weight: 200, done: false }), set(12, { warmup: true }),
    set(11, { kind: "dropset" }), set(13, { kind: "myorep" }), set(18, { laidV2: { suppressed: true } }),
    set(0), set(9, { weight: 0 })]);
  const old = visit("08", [set(14)]);
  const rest = { ...visit("09", [set(8)]), name: "Верх [Разгрузка]" };
  const list = [actual, old, rest, { ...old, date: "2026-11-11", revision: 3 }, visit("01", [set(5)])];
  const [series] = exerciseResults(list, { ...options, from: "2026-11-02" });
  assert.deepEqual(series.top.map(s => s.sets), [[done]]);
  assert.equal(exerciseResults(list, { ...options, from: "2026-11-02", through: "2026-11-09" }).length, 0);
});

test("Варианты амплитуды, стороны и станция не смешиваются; ключ открывает тот же вариант на графике", () => {
  const a = visit("03", [set(6), set(10, { execution: { rom: "shortened_partial" } }), set(4, { performedSides: "left" })]);
  const b = visit("05", [set(7), set(12, { execution: { rom: "shortened_partial" } })]);
  const key = progressKey(a.exercises[0], a.exercises[0].sets[1]);
  assert.equal(exerciseResults([a, b], options).length, 3);
  const [series] = exerciseResults([a, b], options, key);
  assert.equal(series.key, progressKey(series.entry));
  assert.deepEqual(series.top.map(s => s.best.reps), [10, 12]);
  const machines = ["01", "02", "03"].map(day => visit(day, [set(8)], "triceps-push"));
  for (const [i, w] of machines.entries()) {
    const e = w.exercises[0];
    e.machineInstanceId = i === 0 ? "A" : "B";
    e.machineSnapshot = { id: e.machineInstanceId, nickname: "Блок", gym: "Зал", revision: 1, aliases: [],
      model: { id: "one", manufacturer: "test", model: "1", mechanism: "cable", loadSemantics: "stack_marking" },
      calibration: { pulleyRatio: i === 2 ? 0.5 : 1 } };
  }
  assert.deepEqual(exerciseResults(machines, options).map(s => s.top.length), [1, 1]);
});

test("Минимальная помощь — не максимум веса, а повторы со своим весом не складываются с внешней нагрузкой", () => {
  const assistance = EXERCISES.find(e => e.recording.loadMode === "assisted_bodyweight")!;
  const a = visit("01", [set(9, { assistanceKg: 30 }), set(7, { assistanceKg: 20 }), set(10)], assistance.id);
  const b = visit("02", [set(7, { assistanceKg: 0 })], assistance.id);
  const [series] = exerciseResults([a, b], options);
  assert.deepEqual(series.top.map(s => s.load), [20, 0]);
  assert.equal(compareVisits(series.top[0], series.top[1]).load, -20);
  const [body] = exerciseResults([visit("02", [set(8, { weight: 0 }), set(11, { weight: 0 })], "body-squat")], options);
  assert.equal(body.top[0].best.reps, 11);
  assert.equal(body.top[0].load, 0);
});
