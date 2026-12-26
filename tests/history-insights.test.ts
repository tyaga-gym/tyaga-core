import test from "node:test";
import assert from "node:assert/strict";
import { HistoryInsights } from "../src/domain/HistoryInsights";
import { HistoryFilter } from "../src/domain/HistoryFilter";
import { OneRepMaxFormulas } from "../src/domain/OneRepMaxFormulas";
import { entryName, makeWorkout } from "../src/lib/model";
import type { Workout } from "../src/lib/types";

function done(name: string, date: string, items: [id: string, weight: number, reps: number][], createdAt = `${date}T10:00:00.000Z`): Workout {
  const w = makeWorkout(items.map(([id]) => id), [], "UTC", true);
  w.name = name;
  w.date = date;
  w.createdAt = createdAt;
  w.duration = 50;
  w.exercises = w.exercises.map((e, i) => ({
    ...e,
    sets: [
      { id: `w-${date}-${i}`, weight: items[i][1] / 2, reps: 5, rir: null, warmup: true, done: true },
      { id: `s-${date}-${i}`, weight: items[i][1], reps: items[i][2], rir: 1, warmup: false, done: true },
    ],
  }));
  return w;
}

test("HistoryInsights: первое появление упражнения — не рекорд, рост расчётного 1ПМ — рекорд", () => {
  const a = done("Ноги", "2026-10-01", [["squat", 100, 5]]);
  const b = done("Ноги", "2026-10-08", [["squat", 100, 5]]);
  const c = done("Ноги", "2026-10-15", [["squat", 105, 5]]);
  const records = HistoryInsights.records([c, a, b]);
  assert.equal(records.has(a.id), false);
  assert.equal(records.has(b.id), false, "повтор того же веса — не рекорд");
  assert.deepEqual(records.get(c.id), ["Приседания со штангой"]);
});

test("HistoryInsights: хват из конкретного подхода не превращает первый результат в рекорд другого варианта", () => {
  const a = done("Жим", "2026-10-01", [["bench", 70, 5]]);
  const b = done("Жим", "2026-10-03", [["bench", 80, 5]]);
  const c = done("Жим", "2026-10-05", [["bench", 85, 5]]);
  for (const w of [b, c]) w.exercises[0].sets[1].execution = { grip: "Широкий хват" };
  const all = [c, a, b];
  const records = HistoryInsights.records(all);
  assert.equal(records.has(b.id), false);
  assert.equal(HistoryInsights.exercises(b, all)[0].previousBest, null);
  assert.equal(HistoryInsights.exercises(b, all)[0].record, false);
  assert.equal(HistoryInsights.exercises(c, all)[0].previousDate, b.date);
  assert.equal(HistoryInsights.exercises(c, all)[0].record, true);
  assert.deepEqual(records.get(c.id), ["Жим штанги лёжа"]);
});

test("HistoryInsights: лучший подход — рабочий, разминка не считается", () => {
  const w = done("Жим", "2026-10-01", [["bench", 100, 5]]);
  const best = HistoryInsights.bestSet(w.exercises[0]);
  assert.equal(best?.setId, "s-2026-10-01-0");
  assert.ok(Math.abs((best?.e1rm ?? 0) - OneRepMaxFormulas.anchoredE1rm(100, 5)) < 1e-9);
});

test("HistoryInsights: сравнение с прошлой тренировкой того же типа и по упражнениям", () => {
  const legsOld = done("Ноги", "2026-10-01", [["squat", 100, 5]]);
  const press = done("Жим", "2026-10-03", [["bench", 80, 5]]);
  const legsDeload = done("Ноги [Разгрузка]", "2026-10-05", [["squat", 90, 5]]);
  const legs = done("Ноги", "2026-10-08", [["squat", 102.5, 5]]);
  const all = [legs, press, legsOld, legsDeload];
  assert.equal(HistoryInsights.previous(legs, all)?.id, legsDeload.id, "разгрузка — тот же тип");
  assert.equal(HistoryInsights.previous(legsOld, all), null);
  const [squat] = HistoryInsights.exercises(legs, all);
  assert.equal(squat.previousDate, "2026-10-05");
  assert.ok(Math.abs((squat.previousBest ?? 0) - OneRepMaxFormulas.anchoredE1rm(90, 5)) < 1e-9);
  assert.equal(squat.record, true);
  const [first] = HistoryInsights.exercises(legsOld, all);
  assert.equal(first.previousBest, null);
  assert.equal(first.record, false);
});

test("HistoryInsights: две тренировки одного дня — порядок по моменту создания", () => {
  const morning = done("Утро", "2026-10-01", [["bench", 60, 5]], "2026-10-01T06:00:00.000Z");
  const evening = done("Вечер", "2026-10-01", [["bench", 60, 5]], "2026-10-01T18:00:00.000Z");
  assert.deepEqual(HistoryInsights.newestFirst([morning, evening]).map((w) => w.name), ["Вечер", "Утро"]);
  assert.deepEqual(HistoryInsights.newestFirst([evening, morning]).map((w) => w.name), ["Вечер", "Утро"]);
});

test("HistoryInsights: итоги, длительность и день недели", () => {
  const a = done("Жим", "2026-11-09", [["bench", 100, 5]]);
  const b = done("Жим", "2026-11-10", [["bench", 100, 5]]);
  const totals = HistoryInsights.totals([a, b]);
  assert.equal(totals.minutes, 100);
  assert.equal(totals.sets, 2);
  assert.ok(totals.tonnage > 0);
  assert.equal(HistoryInsights.duration(50), "50 мин");
  assert.equal(HistoryInsights.duration(100), "1 ч 40 мин");
  assert.equal(HistoryInsights.duration(725), "12 ч");
  assert.equal(HistoryInsights.weekday("2026-11-09"), "пн");
  assert.equal(HistoryInsights.weekday("2026-11-15"), "вс");
});

test("HistoryInsights: одновременные записи не упорядочиваем по ID, неизвестное время учитываем со следующего дня", () => {
  const old = done("Жим", "2026-10-01", [["bench", 70, 5]]);
  const a = done("Жим", "2026-10-02", [["bench", 90, 5]]);
  const b = done("Жим", a.date, [["bench", 80, 5]], `${a.date}T14:00:00+04:00`);
  const missing = done("Жим", a.date, [["bench", 110, 5]]);
  const later = done("Жим", a.date, [["bench", 95, 5]], `${a.date}T18:00:00Z`);
  const tomorrow = done("Жим", "2026-10-03", [["bench", 100, 5]]);
  a.id = "a"; b.id = "b";
  delete missing.createdAt;
  const all = [tomorrow, missing, b, old, a, later];
  for (const journal of [all, [...all].reverse()]) {
    const records = HistoryInsights.records(journal, "UTC");
    for (const w of [a, b, missing, later]) {
      assert.equal(records.has(w.id), true);
      assert.equal(HistoryInsights.exercises(w, journal)[0].record, true);
    }
    assert.equal(HistoryInsights.previous(b, journal), old);
    assert.equal(HistoryInsights.previous(later, journal), null, "из двух одновременных нельзя выбирать последнюю");
    assert.equal(records.has(tomorrow.id), false);
    assert.equal(HistoryInsights.exercises(tomorrow, journal)[0].record, false);
    assert.equal(HistoryInsights.exercises(tomorrow, journal)[0].previousBest, null);
  }
});

test("HistoryInsights: не учитываем старую редакцию после переноса, не прячем оригинал из редактора", () => {
  const old = done("Жим", "2026-10-01", [["bench", 70, 5]]);
  const current = done("Жим", "2026-11-02", [["bench", 90, 5]]);
  const moved = { ...old, date: "2099-12-01", revision: 1 };
  const all = [moved, current, old, current];
  assert.equal(HistoryInsights.previous(current, all), null);
  assert.equal(HistoryInsights.exercises(current, all)[0].previousBest, null);
  assert.equal(HistoryInsights.records(all).size, 0);
  assert.deepEqual(HistoryInsights.totals(all), HistoryInsights.totals([current]));
  const sorted = HistoryInsights.newestFirst(all);
  assert.equal(sorted.length, 2);
  assert.equal(sorted[0], moved);
  assert.equal(sorted[1], current);
});

test("HistoryInsights: строки для показа сохраняют исходные упражнения, проверяют помощь и показывают только фактический RIR", () => {
  const w = done("Верх", "2026-10-01", [["bench", 70, 5], ["pullup-assisted", 0, 5], ["bench", 80, 5]]);
  const [press, assisted, secondPress] = w.exercises;
  const set = press.sets[1];
  set.laidV2 = { plan: { cycleId: "dup", scheduledDate: w.date, slot: "push1", week: 1, wave: 1, stimulus: "H",
    role: "top", index: 0, context: "bench", mode: "normal", target: { loadKg: 70, reps: 5, min: 5, max: 8, rir: 1, restSeconds: 120 } } };
  secondPress.sets.push({ ...set, weight: 150 });
  secondPress.sets.push({ ...set, id: "unchecked", weight: 160, done: false });
  assisted.sets[1].assistanceKg = 0;
  const original = structuredClone(w);
  const rows = HistoryInsights.rows(w);
  assert.deepEqual(rows.get(press)?.map(s => s.rir), [null, null]);
  assert.deepEqual(rows.get(assisted)?.map(s => s.assistanceKg), [0]);
  assert.equal(rows.get(secondPress)?.length, 2);
  assert.equal(HistoryInsights.exercises(w, [w])[2].best?.setId, secondPress.sets[1].id);
  assert.deepEqual(w, original);
  set.rir = 0;
  set.laidV2.rirSource = "explicit";
  assert.equal(HistoryInsights.rows(w).get(press)?.[1].rir, 0);
});

test("HistoryFilter: поиск не различает «е» и «ё» и не ломает даты", () => {
  const w = done("Жим", "2026-01-20", [["bench", 100, 5]]);
  assert.match(entryName(w.exercises[0]), /лёжа/);
  const find = (text: string) => HistoryFilter.filter([w], { ...HistoryFilter.EMPTY, text }, entryName).length;
  assert.equal(find("лежа"), 1);
  assert.equal(find("ЛЁЖА"), 1);
  assert.equal(find("20.01.2026"), 1);
  assert.equal(find("20 янв"), 1);
  assert.equal(find("присед"), 0);
});
