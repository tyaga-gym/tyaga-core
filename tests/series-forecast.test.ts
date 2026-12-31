import assert from "node:assert/strict";
import test from "node:test";
import { addCalendarDays } from "../src/lib/calendar";
import { makeSets, makeWorkout, type Workout } from "../src/lib/model";
import { buildGoal, goalProgress } from "../src/domain/SeriesGoals";
import { forecastJournal } from "../src/domain/SeriesForecast";

const today = "2026-11-10";
const date = (d: number) => addCalendarDays(today, d);
const clock = (d: number) => new Date(`${date(d)}T12:00Z`);
const opts = { now: clock(0), timeZone: "Europe/Saratov" };
function session(d: number, reps: number[], load = 60, id = "bench") {
  const w = makeWorkout([id], [], opts.timeZone);
  w.date = date(d); w.createdAt = `${w.date}T10:00Z`; w.revision = 1; w.routineId = "A";
  w.name = "Приватный день"; w.notes = "Секрет";
  w.exercises[0].sets = makeSets(reps.length, load, 5, 2).map((s, i) => ({ ...s, reps: reps[i], done: true }));
  return w;
}
const reps = (ns = [4, 5, 6, 7, 8, 9], step = 7) => ns.map((n, i) => session((i + 1 - ns.length) * step, [12, 12, n]));
const weights = (kg = [50, 52.5, 55, 57.5, 60, 62.5]) => kg.map((v, i) => session((i + 1 - kg.length) * 7, [8, 8, 8], v));
function aim(workouts: Workout[], load = 60, n = 12) {
  return buildGoal(forecastJournal(workouts, opts).rows[0], { load: String(load), count: "3", reps: String(n) });
}
function predict(workouts: Workout[], goal = aim(workouts), options = {}) {
  return forecastJournal(workouts, { ...opts, ...options }).predict(goal);
}

test("Срок определяет последний незакрытый подход, а не лучший или сумма. Интервал привязан к факту", () => {
  const w = reps();
  const snapshot = structuredClone(w);
  const goal = aim(w);
  const r = predict(w, goal)!;
  assert.equal(r.kind, "range");
  assert.equal(r.mode, "reps");
  assert.deepEqual([r.few, r.many, r.set, r.typical, r.interval], [3, 4, 3, 1, 7]);
  assert.deepEqual([r.early, r.late], [date(21), date(28)]);
  assert.deepEqual(predict([...w].reverse(), goal, { now: clock(3) }), r);
  assert.deepEqual(w, snapshot);
  assert.doesNotMatch(JSON.stringify(r), /Приватный|Секрет|context|routine|bodyMass|machine|workoutId|userId/);
  const faster = predict(reps(undefined, 4))!;
  assert.equal(faster.kind, "range");
  assert.deepEqual([faster.early, faster.late], [date(12), date(16)]);
  assert.equal(predict(w, goal, { now: clock(14) })?.kind, "stale");
  assert.equal(predict(w, goal, { from: date(-20) })?.kind, "history");
  assert.equal(forecastJournal(w, opts).predict(goal, true)?.kind, "paused");
});

test("Прогноз рабочего веса при 3 × 8 не создаёт попытку на новой отметке и не считается максимумом", () => {
  const w = weights();
  const goal = aim(w, 70, 8);
  const book = forecastJournal(w, opts);
  const r = book.predict(goal)!;
  assert.equal(r.kind, "range");
  assert.deepEqual([r.mode, r.few, r.many, r.typical, r.set], ["weight", 3, 4, 2.5, undefined]);
  assert.equal(goalProgress(book.rows[0], goal).attempts.length, 0);
  assert.equal(predict(w, aim(w, 70, 9))?.kind, "twoFactors");
  assert.equal(predict(w, aim(w, 100, 8))?.kind, "distant");
  assert.equal(predict(w, aim(w, 62.5, 8)), undefined);
  assert.equal(predict(w, aim(w, 62.5, 9))?.kind, "history");
  assert.equal(predict(w, { ...goal, context: "unknown" }), undefined);
  assert.equal(predict(w, { ...goal, unit: "кг помощи" }), undefined);
});

test("Несколько отстающих подходов: срок по самому медленному, даже если на нём меньше недостающих повторов", () => {
  const two = reps([7, 8, 9, 10, 11, 12]);
  two.forEach((v, i) => {
    v.exercises[0].sets[0].reps = 2 * i + 1;
    v.exercises[0].sets[1].reps = 16;
  });
  const combined = predict(two, aim(two, 60, 16))!;
  assert.equal(combined.kind, "range");
  assert.equal(combined.set, 3);
  assert.deepEqual([combined.few, combined.many], [4, 5]);
});

test("Срок не обещаем для отсутствующего веса, но реальная попытка важнее настроек зала", () => {
  const w = weights(), inventory = { barWeightKg: 20, minPlateKg: 1.25 };
  assert.equal(predict(w, aim(w, 66, 8), { inventory })?.kind, "equipment");
  assert.equal(predict(w, aim(w, 66, 8), { inventory: { ...inventory, minPlateKg: .5 } })?.kind, "range");
  const db = [12, 14, 16, 18].map((kg, i) => session((i - 3) * 7, [8, 8, 8], kg, "db-row"));
  const rack = { ...inventory, dumbbellStepsKg: [12, 14, 16, 18, 22] };
  assert.equal(predict(db, aim(db, 20, 8), { inventory: rack })?.kind, "equipment");
  assert.equal(predict(db, aim(db, 22, 8), { inventory: rack })?.kind, "range");
  assert.equal(predict(reps(), aim(reps()), { inventory: { ...inventory, barWeightKg: 15 } })?.kind, "range");
});

test("Надёжные замеры отдыха из таймера и ручная отметка важнее видимого темпа", () => {
  const w = reps([6, 7, 8, 9, 8, 8]);
  w.forEach((v, i) => {
    const s = v.exercises[0].sets[2];
    s.timing = { startedAtMs: null, completedAtMs: Date.parse(v.createdAt!), estimatedWorkSec: 30, plannedRestSec: 135,
      localRestSec: null, systemicRestSec: null, effectiveRestSec: i < 4 ? 180 : 45, overtimeSec: 0,
      restRatio: null, restClass: "normal", reliability: "passive_reliable", restConfidence: 1, idleGapTrimmedSec: 0, userOverrodeIdleAsRest: false };
  });
  assert.equal(predict(w)?.kind, "conditions");
  w.forEach((v, i) => {
    const s = v.exercises[0].sets[2];
    delete s.timing;
    s.laidV2 = { rirSource: "explicit", rest: { source: "manual", category: i < 4 ? "long" : "short" } };
  });
  assert.equal(predict(w)?.kind, "conditions");
});

test("Для отставания нужны две попытки ниже старого коридора: их не подмешиваем в исходный темп", () => {
  const r = predict(reps([5, 6, 7, 8, 8, 8]))!;
  assert.equal(r.kind, "behind");
  assert.equal(r.set, 3);
  assert.equal(r.typical, 1);
  assert.deepEqual(r.checks, [{ date: date(-7), expected: 8.8, actual: 8 }, { date: today, expected: 9.6, actual: 8 }]);
  assert.ok(!("early" in r));
  const one = predict(reps([5, 6, 7, 8, 9, 8]))!;
  assert.equal(one.kind, "unstable");
  assert.notEqual(predict(reps([5, 6, 7, 8, 8, 10]))?.kind, "behind");
  const kg = weights([50, 52.5, 55, 57.5, 57.5, 57.5]);
  const slower = predict(kg, aim(kg, 65, 8))!;
  assert.equal(slower.kind, "behind");
  assert.deepEqual(slower.checks.map(p => p.expected), [59.5, 61.5]);
  kg.at(-1)!.exercises[0].sets[0].rir = 3;
  assert.equal(predict(kg, aim(kg, 65, 8))?.kind, "conditions");
});

test("Зачёт по позициям: рост в первом подходе не прячет застой в другом или одновременную потерю запаса", () => {
  const w = reps([6, 6, 6, 6, 6, 6]);
  w.forEach((v, i) => { v.exercises[0].sets[0].reps = 7 + i; });
  const r = predict(w)!;
  assert.equal(r.kind, "stalled");
  assert.equal(r.set, 3);
  const growing = reps();
  growing.at(-1)!.exercises[0].sets[2].rir = 1;
  assert.equal(predict(growing)?.kind, "conditions");
  growing.at(-1)!.exercises[0].sets[2].rir = 0;
  assert.equal(predict(growing)?.kind, "reserve");
});

test("Короткая история, нерегулярный ритм, выбросы, рваная динамика и единственная прибавка не дают даты", () => {
  assert.equal(predict(reps([7, 8, 9]))?.kind, "history");
  assert.equal(predict(reps([4, 5, 6, 7], 3))?.kind, "history");
  const uneven = [-30, -28, -16, -14, -2, 0].map((d, i) => session(d, [12, 12, 4 + i]));
  assert.equal(predict(uneven)?.kind, "irregular");
  for (const log of [[4, 4, 4, 4, 4, 10], [3, 4, 5, 6, 11], [8, 5, 8, 4, 9], [4, 4, 4, 5, 5, 5]]) {
    const r = predict(reps(log))!;
    assert.ok(!("early" in r) && r.kind !== "behind", JSON.stringify(log));
  }
});

test("Условия серии должны совпадать без выборочного пропуска плохих дней", () => {
  for (const issue of ["deload", "side", "load", "set", "partial", "rir", "dropped", "unchecked", "special", "extra", "duplicate", "gap", "machine", "superset"]) {
    const w = reps();
    const goal = aim(w);
    const bad = w[3], e = bad.exercises[0], s = e.sets[1];
    if (issue === "deload") bad.name = "[Разгрузка]";
    if (issue === "side") e.performedSides = "left";
    if (issue === "load") e.sets.forEach(x => { x.weight = 55; });
    if (issue === "set") s.weight = 55;
    if (issue === "partial") s.execution = { rom: "shortened_partial" };
    if (issue === "rir") s.rir = null;
    if (issue === "dropped") s.droppedBy = "stop_set";
    if (issue === "unchecked") s.done = false;
    if (issue === "special") s.kind = "dropset";
    if (issue === "extra") e.sets.push({ ...s, id: "extra" });
    if (issue === "duplicate") w.push(session(-14, [12, 12, 11]));
    if (issue === "gap") w.splice(3, 1);
    if (issue === "machine") e.machineInstanceId = "другая";
    if (issue === "superset") e.supersetId = "pair";
    const result = predict(w, goal)!;
    assert.ok(!("early" in result) && result.kind !== "behind", issue);
  }
});

test("Правки и удаления пересчитывают прежний темп. Новая версия в будущем не возвращает прошлую", () => {
  const w = reps([5, 6, 7, 8, 8, 8]);
  const goal = aim(w);
  assert.equal(predict(w, goal)?.kind, "behind");
  const corrected = { ...session(0, [12, 12, 10]), id: w[5].id, revision: 2 };
  assert.equal(predict([corrected, ...w], goal)?.kind, "range");
  corrected.createdAt = `${today}T13:00Z`;
  const r = predict([...w, corrected], goal)!;
  assert.equal(r.samples.length, 5);
  assert.notEqual(r.kind, "behind");
  corrected.date = date(3);
  assert.deepEqual(predict([...w, corrected], goal), r);
  assert.deepEqual(predict(w.slice(0, -1), goal), r);
  assert.deepEqual(predict(w, goal, { through: date(-7) }), predict(w.slice(0, -1), goal, { now: clock(-7) }));
  w[2].exercises[0].sets[2].reps = 12;
  assert.equal(predict(w, goal)?.kind, "past");
  w[5].exercises[0].sets[2].reps = 12;
  assert.equal(predict(w, goal), undefined);
});

test("Разовый рекорд перед проверкой не завышает старый темп. Сокращение отдыха — не отставание", () => {
  const spike = predict(reps([5, 6, 7, 8, 11, 10, 11]))!;
  assert.notEqual(spike.kind, "behind");
  const w = reps([6, 7, 8, 9, 8, 8]);
  for (const [i, v] of w.entries()) {
    const seconds = i < 4 ? 180 : 45;
    v.exercises[0].sets[2].laidV2 = { startedAt: Date.parse(v.createdAt!) + 300000,
      rest: { source: "measured", sameSeconds: seconds, globalSeconds: seconds } };
  }
  assert.equal(predict(w)?.kind, "conditions");
});

test("Последняя прибавка веса ценой повтора и запаса не экстраполируется", () => {
  const w = weights([60, 62.5, 65, 67.5]);
  w.forEach((v, i) => v.exercises[0].sets.forEach(s => { s.reps = [8, 9, 9, 8][i]; s.rir = [1, 2, 2, 1][i]; }));
  assert.equal(predict(w, aim(w, 70, 8))?.kind, "conditions");
});

test("Дни программы не смешиваются. Разминка, лишние повторы и повторы сверх серии не ускоряют дату", () => {
  const w = reps();
  const baseline = predict(w)!;
  for (const [i, v] of w.entries()) {
    const sets = v.exercises[0].sets;
    sets.push({ ...sets[0], id: "bonus", reps: 12 + i });
    sets.unshift({ ...sets[0], id: "warm", warmup: true, weight: 20 });
  }
  const other = { ...session(-2, [6, 6, 6], 100), routineId: "B" };
  assert.deepEqual(predict([...w, other]), baseline);
  assert.deepEqual(predict([...w, w[0]]), baseline);
});

test("Гравитрон: меньше помощи при одной массе и станции. Ноль помощи — настоящая цель", () => {
  function log(values: number[]) {
    return values.map((n, i) => {
      const w = session(7 * (i + 1 - values.length), [8, 8, 8], 0, "pullup-assisted");
      const e = w.exercises[0]; e.machineInstanceId = "station-1"; e.bodyMassKg = 82;
      e.sets.forEach(s => { s.assistanceKg = n; });
      return w;
    });
  }
  const w = log([20, 17.5, 15, 12.5, 10, 7.5]);
  const goal = aim(w, 0, 8);
  const r = predict(w, goal)!;
  assert.equal(r.kind, "range");
  assert.deepEqual([r.mode, r.few, r.many], ["assistance", 3, 4]);
  assert.equal(predict(w, goal, { bodyMassKg: 80 })?.kind, "mass");
  const slower = predict(log([20, 17.5, 15, 12.5, 12.5, 12.5]), goal)!;
  assert.equal(slower.kind, "behind");
  assert.deepEqual(slower.checks.map(p => p.expected), [10.5, 8.5]);
  const fixed = log([10, 10, 10, 10, 10, 10]);
  fixed.forEach((v, i) => { v.exercises[0].sets[1].reps = [3, 4, 5, 6, 6, 6][i]; });
  const lag = predict(fixed, aim(fixed, 10, 8))!;
  assert.equal(lag.kind, "behind");
  assert.deepEqual(lag.checks.map(p => p.actual), [6, 6]);
  w[3].exercises[0].bodyMassKg = 80;
  assert.notEqual(predict(w, goal)?.kind, "range");
  w[5].exercises[0].machineInstanceId = "station-2";
  assert.notEqual(predict(w, goal)?.kind, "range");
});

test("Своя масса, високосный день и часовой пояс профиля: не выдаём завтра за сегодня", () => {
  const w = [4, 5, 6, 7, 8, 9].map((n, i) => session(7 * (i - 5), [12, 12, n], 0, "body-squat"));
  const goal = aim(w, 0, 12);
  assert.equal(predict(w, goal)?.kind, "mass");
  w.forEach((v, i) => {
    v.exercises[0].bodyMassKg = 72;
    v.date = addCalendarDays("2028-02-29", 7 * (i - 5));
    v.createdAt = `${v.date}T00:01:00+04:00`;
  });
  const now = new Date("2028-02-28T20:03:00Z");
  const actual = predict(w, goal, { now })!;
  assert.equal(actual.kind, "range");
  assert.equal(actual.early, "2028-03-21");
  assert.equal(actual.samples.length, 6);
  assert.equal(predict(w, goal, { now, timeZone: "UTC" })?.samples.length, 5);
});
