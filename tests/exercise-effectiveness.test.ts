import test from "node:test";
import assert from "node:assert/strict";
import { addCalendarDays } from "../src/lib/calendar";
import { exerciseById, EXERCISES, makeWorkout, progressKey, type Workout } from "../src/lib/model";
import { exerciseEffectiveness, compareTechnique } from "../src/domain/ExerciseEffectiveness";

const options = { today: "2026-11-10", timeZone: "Europe/Saratov", now: new Date("2026-11-10T12:00Z") };
const report = (workouts: Workout[]) => exerciseEffectiveness(workouts, options);
const first = (workouts: Workout[]) => report(workouts).rows[0];
function log(reps = [8, 8, 9, 9, 10, 10], id = "bench", shift = 0, interval = 7) {
  return reps.map((n, i) => {
    const w = makeWorkout([id], [], options.timeZone);
    w.date = addCalendarDays("2026-11-09", shift - (reps.length - i - 1) * interval);
    w.createdAt = `${w.date}T10:00Z`;
    const e = w.exercises[0];
    e.sets = [8, n].map((r, j) => ({ id: `${w.id}-${j}`, weight: 60, reps: r, rir: 1, done: true, warmup: false }));
    return w;
  });
}
const flat = (n = 7) => log(Array(n).fill(8));

test("Эффективность: шесть свежих дат и пять переходов, бережём выбор техники, полные источники и порядок журнала", () => {
  const history = log();
  for (const w of history) {
    const e = w.exercises[0];
    e.execution = { gripWidthCm: 70, benchAngle: 0 };
    for (const s of e.sets) s.execution = { gripWidthCm: 50 };
    e.sets.unshift({ ...e.sets[0], id: "warm", warmup: true, weight: 90, rir: null });
  }
  const copy = structuredClone(history);
  const { rows, comparable, from, through } = report([...history, history[0]].reverse());
  assert.deepEqual([from, through, comparable, rows.length], ["2026-08-19", options.today, 1, 1]);
  assert.equal(rows[0].kind, "gain");
  assert.deepEqual(rows[0].steps, ["same", "gain", "same", "gain", "same"]);
  assert.equal(rows[0].series.entry.execution?.gripWidthCm, 50);
  const last = history.at(-1)!;
  const v = rows[0].visits.at(-1)!;
  assert.equal(v.workout, last);
  assert.equal(v.sets[1].id, last.exercises[0].sets[2].id);
  assert.equal(rows[0].series.key, progressKey(last.exercises[0], v.sets[1]));
  assert.deepEqual(history, copy);
});

test("Два упражнения с ростом: чаще прибавлявший вариант выше, а не самый большой вес", () => {
  const squat = log([8,8,8,8,9,9], "squat");
  for (const w of squat) for (const s of w.exercises[0].sets) s.weight = 120;
  const result = report([...squat, ...log([8,9,10,11,12,13], "rdl")]);
  assert.deepEqual(result.rows.map(r => [r.kind, r.series.entry.exerciseId]), [["gain", "rdl"], ["gain", "squat"]]);
});

test("Не объявляем рост по одной удачной дате, обмену RIR на повторы, компенсации между подходами или чередованию", () => {
  for (const reps of [[8,8,8,8,8,10], [8,10,8,10,8,10], [8,8,10,9,10,10], [8,8,8,8,9,8]]) {
    assert.equal(first(log(reps)).kind, "mixed");
  }
  const sessions = log();
  sessions[2].exercises[0].sets[0].reps--;
  assert.equal(first(sessions).kind, "mixed");
  sessions[2].exercises[0].sets[0].reps++;
  for (const w of sessions.slice(2)) w.exercises[0].sets[1].rir = 0;
  assert.equal(first(sessions).kind, "mixed");
  assert.equal(first(log([10,10,9,9,8,8])).kind, "loss");
  const reserve = flat(6);
  for (const w of reserve.slice(-2)) w.exercises[0].sets[1].rir = 2;
  assert.equal(first(reserve).kind, "reserve");
});

test("Устойчивое плато — минимум 42 дня без разрыва, вес, повторы и малый RIR совпадают по каждой позиции", () => {
  const history = flat();
  assert.equal(first(history).kind, "plateau");
  assert.equal(first(history).visits.length, 7);
  assert.equal(first(history.slice(1)).kind, "steady");
  history[0].exercises[0].sets[0].rir = null;
  assert.equal(first(history).kind, "steady");
  for (const w of history) w.exercises[0].sets[0].rir = 2;
  assert.equal(first(history).kind, "steady");
  const stronger = flat();
  for (const w of stronger.slice(-3)) for (const s of w.exercises[0].sets) s.weight = 62.5;
  assert.equal(first(stronger).kind, "gain");
  for (const w of stronger.slice(-3)) w.exercises[0].sets[0].reps--;
  assert.equal(first(stronger).kind, "mixed");
});

test("Разрывы не исчезают при фильтрации графика и не заменяются седьмой датой", () => {
  const checks: [string, (w: Workout) => void][] = [
    ["rir", w => { w.exercises[0].sets[1].rir = null; }],
    ["rir", w => { w.exercises[0].sets[1].laidV2 = {}; }],
    ["incomplete", w => { w.exercises[0].sets[0].weight = 50; }],
    ["incomplete", w => { w.exercises[0].sets.forEach(s => { s.done = false; }); }],
    ["incomplete", w => { w.exercises[0].sets[1].droppedBy = "stop_set"; }],
    ["special", w => { w.exercises[0].supersetId = "pair"; }],
    ["count", w => { w.exercises[0].sets.pop(); }],
    ["routine", w => { w.routineId = "other"; }],
    ["deload", w => { w.notes = "Активная разгрузка DUP v2"; }],
  ];
  for (const [expected, mutate] of checks) {
    const history = flat(8);
    mutate(history[5]);
    assert.equal(first(history).issue, expected);
    assert.equal(report(history).comparable, 0);
  }
  const history = log();
  const sameDay = { ...history[4], id: "again" };
  assert.equal(first([...history, sameDay]).issue, "duplicate");
  history.forEach((w, i) => { w.exercises[0].sets[1].laidV2 = { rirSource: "explicit", rest: { source: "manual", category: i < 3 ? "long" : "short" } }; });
  assert.equal(first(history).issue, "rest");
  const uncertain = log();
  uncertain[2].exercises[0].sets[1].timing = {
    startedAtMs: null, completedAtMs: options.now.getTime(), estimatedWorkSec: 30, plannedRestSec: 120, localRestSec: null,
    systemicRestSec: null, effectiveRestSec: null, overtimeSec: 0, restRatio: null, restClass: "unknown",
    reliability: "invalid_batch", restConfidence: 0.25, idleGapTrimmedSec: 0, userOverrodeIdleAsRest: false,
  };
  assert.equal(first(uncertain).issue, "unreliableRest");
});

test("Свежесть, граница суток, разрыв, короткая история, редакции и чужие карточки с тем же кодом", () => {
  assert.equal(first(log(undefined, "bench", -13)).issue, "stale");
  assert.equal(first(log(undefined, "bench", -12)).kind, "gain");
  assert.equal(first(log(undefined, "bench", 0, 14)).issue, "interval");
  assert.equal(first(log(undefined, "bench", 0, 2)).issue, "history");
  const history = log();
  assert.equal(first([...history, { ...history[2], revision: 3, date: "2026-11-11" }]).issue, "interval");
  const outside = log()[0];
  outside.exercises[0].externalDefinition = exerciseById("bench");
  assert.equal(first([...history, outside]).kind, "gain");
  history[5].date = options.today;
  history[5].createdAt = "2026-11-10T13:00Z";
  assert.equal(first(history).issue, "history");
  history[5].createdAt = "2026-11-10T11:00Z";
  assert.equal(first(history).kind, "gain");
  const later = { ...options, today: "2026-11-12", now: new Date("2026-11-10T20:01Z") };
  assert.equal(exerciseEffectiveness(history, later).through, "2026-11-11");
  const partial = log();
  partial.forEach(w => { w.exercises[0].execution = { rom: "lengthened_partial" }; });
  assert.equal(first(partial).issue, "rom");
  assert.deepEqual(report([]).rows, []);
});

test("Гравитрон: снижение помощи — рост только при неизменной массе тела и станции", () => {
  const history = log(Array(6).fill(8), EXERCISES.find(e => e.recording.loadMode === "assisted_bodyweight")!.id);
  history.forEach((w, i) => {
    for (const s of w.exercises[0].sets) { s.weight = 0; s.assistanceKg = i < 3 ? 15 : 10; }
  });
  assert.equal(first(history).issue, "station");
  for (const w of history) w.exercises[0].machineInstanceId = "machine";
  assert.equal(first(history).issue, "mass");
  for (const w of history) w.exercises[0].bodyMassKg = 80;
  assert.equal(first(history).kind, "gain");
  history[0].exercises[0].bodyMassKg = 79;
  assert.equal(first(history).issue, "mass");
  history[0].exercises[0].bodyMassKg = 80;
  history[0].exercises[0].sets.forEach(s => { s.assistanceKg = 80; });
  assert.equal(first(history).issue, "assistance");
});

function grips() {
  const x = log(), y = log([8,9,8,10,8,10], "bench", -2);
  for (const w of x) w.exercises[0].execution = { gripWidthCm: 50, benchAngle: 0 };
  for (const w of y) w.exercises[0].execution = { gripWidthCm: 60, benchAngle: 0 };
  return { x, y };
}
test("Два хвата: пять переходов без потери повторов против трёх, сравнение симметрично и не награждает один удачный подход", () => {
  const { x, y } = grips();
  const [a, b] = report([...x, ...y]).rows;
  assert.equal(a.kind, "gain");
  assert.equal(b.kind, "mixed");
  const pair = compareTechnique(a, b);
  assert.ok("field" in pair);
  assert.equal(pair.field, "Ширина хвата");
  assert.deepEqual(pair.left, [true, true, true, true, true]);
  assert.deepEqual(pair.right, [true, false, true, false, true]);
  assert.deepEqual(compareTechnique(b, a), { ...pair, left: pair.right, right: pair.left });
});

test("Длительность плато — вся непрерывная серия, а не только минимальные 42 дня", () => {
  const history = flat(11);
  assert.equal(first(history).visits.length, 11);
  history[2].exercises[0].sets[0].reps++;
  assert.equal(first(history).visits.length, 8);
});

test("Смена калибровки внутри шести дат не превращается в улучшение", () => {
  const history = log(undefined, "triceps-push");
  for (const [i, w] of history.entries()) {
    const e = w.exercises[0];
    e.machineInstanceId = "A";
    e.machineSnapshot = { id: "A", nickname: "Блок", gym: "Зал", revision: 1, aliases: [],
      model: { id: "one", manufacturer: "test", model: "1", mechanism: "cable", loadSemantics: "stack_marking" },
      calibration: { pulleyRatio: i === 3 ? 0.5 : 1 } };
  }
  assert.equal(first(history).issue, "calibration");
  assert.equal(first(history).stoppedOn, history[3].date);
});

test("Нельзя сопоставить первые подходы с последними, даже при одинаковых повторениях и RIR", () => {
  const history = log();
  for (const w of history) {
    const e = w.exercises[0];
    e.execution = { gripWidthCm: 50 };
    e.sets.push(...e.sets.map(s => ({ ...s, id: `${s.id}-later`, execution: { gripWidthCm: 65 } })));
  }
  const [a, b] = report(history).rows;
  assert.deepEqual([a.kind, b.kind], ["gain", "gain"]);
  assert.ok("issue" in compareTechnique(a, b));
  history[3].exercises[0].sets.reverse();
  assert.equal(report(history).comparable, 0);
});

test("Сравнение техники не ранжирует разные условия, неизвестные поля, несколько изменений или разное время", () => {
  const { x, y } = grips();
  const a = first(x);
  const invalid = (mutate: (w: Workout) => void) => {
    const other = structuredClone(y);
    other.forEach(mutate);
    assert.ok("issue" in compareTechnique(a, first(other)));
  };
  invalid(w => { w.exercises[0].execution!.benchAngle = 30; });
  invalid(w => { delete w.exercises[0].execution!.gripWidthCm; });
  invalid(w => { w.exercises[0].sets[0].rir = 2; });
  invalid(w => { w.exercises[0].sets[0].reps = 7; });
  invalid(w => { w.exercises[0].sets.forEach(s => { s.weight = 65; }); });
  invalid(w => { w.exercises[0].equipmentNote = "Другая станция"; });
  invalid(w => { w.routineId = "B"; });
  invalid(w => { w.date = addCalendarDays(w.date, -3); });
  assert.ok("issue" in compareTechnique(a, first(y.slice(1))));
});
