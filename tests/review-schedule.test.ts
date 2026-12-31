import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { addCalendarDays } from "../src/lib/calendar";
import { makeExerciseEntry, makeSets } from "../src/lib/model";
import type { Routine, Workout } from "../src/lib/types";
import { BiomechanicsProfileStore, DEFAULT_BIOMECHANICS_PROFILE } from "../src/domain/BiomechanicsProfile";
import { DEFAULT_GYM_INVENTORY, GymInventoryStore } from "../src/domain/GymInventory";
import { JointPainStore } from "../src/domain/JointGuardEngine";
import { LaidDupPlan } from "../src/domain/LaidDupPlan";
import { reviewSchedule } from "../src/domain/ReviewSchedule";
import { DELOAD_CYCLE, TrainingProgram } from "../src/domain/TrainingProgram";

const monday = "2026-11-09";
const laid = { startMonday: monday, extras: true, light: false, maxes: { squat: 100, bench: 80, deadlift: 140, ohp: 60 } };
const day = (offset: number) => addCalendarDays(monday, offset);
const counts = (plan: Pick<Routine, "exercises">) => plan.exercises.map(entry => entry.sets.filter(s => !s.warmup && !s.droppedBy).length);
function routine(id: string, days: number[]): Routine {
  return { ...TrainingProgram.empty(), id, days, exercises: [makeExerciseEntry("squat")] };
}
function done(r: Routine, date: string, programDate = date): Workout {
  return { id: `${r.id}:${date}`, routineId: r.id, name: r.name, date, programDate, notes: "", duration: 60,
    exercises: [{ ...makeExerciseEntry("squat"), sets: [{ ...makeSets(1, 50, 8)[0], done: true }] }] };
}

// Только построение синтетического DUP v2 и контрольный запуск читают настройки. В тесте это заглушки.
function isolate(t: TestContext) {
  const gym = t.mock.method(GymInventoryStore, "read", () => DEFAULT_GYM_INVENTORY);
  const pain = t.mock.method(JointPainStore, "read", () => []);
  const profile = t.mock.method(BiomechanicsProfileStore, "read", () => DEFAULT_BIOMECHANICS_PROFILE);
  return () => gym.mock.callCount() + pain.mock.callCount() + profile.mock.callCount();
}

test("Семь дат с произвольного дня, включая 29 февраля: пропуск, переносы в обе стороны и две разные тренировки в один день", () => {
  const weekly = routine("week", [0, 1, 2, 4]);
  weekly.occurrenceOverrides = [
    { from: "2028-02-21", to: "2028-02-23" }, { from: "2028-02-21", to: "2028-02-23" },
    { from: "2028-02-25", to: null }, { from: "2028-02-28", to: "2028-03-01" },
  ];
  const other = routine("other", [2]);
  const draft = routine("draft", []);
  const result = reviewSchedule([weekly, weekly, other, draft, draft], "2028-02-23", [done(weekly, "2028-02-23", "2028-02-21")]);
  assert.deepEqual(result.slots.map(s => [s.routine.id, s.date, s.originalDate]), [
    ["week", "2028-02-23", "2028-02-21"], ["week", "2028-02-23", "2028-02-23"],
    ["other", "2028-02-23", "2028-02-23"], ["week", "2028-02-29", "2028-02-29"],
  ]);
  assert.deepEqual(result.unscheduled, [draft]);
  assert.ok(result.slots.every(s => !s.protected && counts(s.routine)[0] === 3));
});

test("Нет искусственной недели без расписания; явная разовая дата остаётся, отменённый день не становится шаблоном", () => {
  const draft = routine("draft", []);
  const skipped = { ...routine("skip", [0]), occurrenceOverrides: [{ from: monday, to: null }] };
  const moved = { ...routine("one", []), occurrenceOverrides: [{ from: day(-1), to: day(2) }] };
  const stale = { ...skipped, revision: 1, occurrenceOverrides: undefined };
  const current = { ...skipped, revision: 2 };
  for (const list of [[stale, current], [current, stale]]) {
    const result = reviewSchedule([...list, draft, moved], monday);
    assert.deepEqual(result.unscheduled, [draft]);
    assert.deepEqual(result.slots.map(s => s.date), [day(2)]);
  }
  assert.deepEqual(reviewSchedule([draft], monday).slots, []);
});

test("Восьмидневка сдвигает день недели и не даёт 7/8 тренировки в пустом окне", () => {
  const r = { ...routine("8", []), eightDayCycle: { start: monday, day: 3 } };
  const result = reviewSchedule([r], day(3));
  assert.deepEqual(result.slots, []);
  assert.deepEqual(result.unscheduled, []);
  assert.deepEqual(reviewSchedule([r], day(-5)).slots, []);
  assert.deepEqual(reviewSchedule([r], day(4)).slots, [{ date: day(10), originalDate: day(10), routine: r, protected: true }]);
  assert.deepEqual(reviewSchedule([{ ...r, occurrenceOverrides: [{ from: day(10), to: day(5) }] }], day(3)).slots.map(s => s.originalDate), [day(10)]);
});

test("Ошибочная дата не нормализуется, повреждённый цикл не скрывает остальные занятия", () => {
  const r = routine("plain", [0]);
  const wrong = { ...routine("bad", []), eightDayCycle: { start: "no", day: 2 } };
  for (const date of ["", "2027-02-29", "9999-12-30"]) {
    const result = reviewSchedule([r], date);
    assert.equal(result.slots.length, 0);
    assert.match(result.warnings.join(" "), /дату/);
  }
  const broken = { ...routine("legacy", [2]), periodization: { ...LaidDupPlan.routines(laid)[0].periodization!, startMonday: day(1) } };
  const result = reviewSchedule([r, wrong, broken], monday);
  assert.deepEqual(result.slots.map(s => [s.routine.id, s.protected]), [["plain", false], ["legacy", true]]);
  assert.match(result.warnings.join(" "), /Периодизация повреждена/);
  assert.match(result.warnings.join(" "), /восьмидневного/);
});

test("Разгрузка — на пятой календарной неделе от programDate, не от новой даты; разминка сохранена, факты не добавляют подходов", () => {
  const r = { ...routine("block", [0]), cycle: DELOAD_CYCLE, occurrenceOverrides: [{ from: day(28), to: day(35) }] };
  r.exercises[0].sets = [{ ...makeSets(1, 20, 6)[0], warmup: true }, ...makeSets(5, 65, 8)];
  const first = done(r, day(7), monday);
  const earlier = { ...first, revision: 1, programDate: day(7) };
  const latest = { ...first, revision: 2 };
  const before = structuredClone(r);
  const result = reviewSchedule([r], day(35), [latest, earlier, done(r, day(35), day(28))]);
  assert.deepEqual(result.slots.map(s => [s.originalDate, s.protected, ...counts(s.routine)]), [[day(28), true, 2], [day(35), true, 5]]);
  assert.equal(result.slots[0].routine.exercises[0].sets[0].warmup, true);
  assert.deepEqual(r, before);
  const warmup = done(r, day(1), monday);
  warmup.exercises[0].sets[0].warmup = true;
  assert.deepEqual(reviewSchedule([r], day(35), [warmup, done(r, day(36), monday)]).slots.map(s => counts(s.routine)[0]), [5, 5]);
});

test("Календарные волны Лейда: до старта пусто, при переносе фаза исходная; число подходов сверено с запуском v1 и v2", t => {
  const reads = isolate(t);
  for (const version of ["v1", "v2"] as const) {
    const cycle = LaidDupPlan.routines({ ...laid, version, deloadWeeks: [1] });
    cycle[0].occurrenceOverrides = [{ from: day(7), to: day(14) }];
    const before = structuredClone(cycle);
    assert.deepEqual(reviewSchedule(cycle, day(-7)).slots, []);
    assert.deepEqual(reviewSchedule(cycle, day(-7)).unscheduled, []);
    for (const offset of [0, 7, 14, 42, 63]) {
      const prior = reads();
      const result = reviewSchedule(cycle, day(offset));
      assert.equal(reads(), prior);
      assert.ok(result.slots.every(s => s.protected));
      assert.equal(result.slots.length, offset === 7 ? 5 : offset === 14 ? 7 : 6);
      if (offset === 14) assert.deepEqual(result.slots.slice(0, 2).map(s => counts(s.routine)[0]), version === "v2" ? [2, 4] : [3, 5]);
      for (const slot of result.slots) {
        const source = cycle.find(r => r.id === slot.routine.id)!;
        const started = new TrainingProgram(source).start([], "UTC", slot.date, slot.originalDate, { cycle });
        assert.deepEqual(counts(slot.routine), counts(started), `${version}: ${slot.originalDate}`);
      }
    }
    assert.deepEqual(cycle, before);
  }
});

test("Каноническая разгрузка соседнего дня применяется к заменённому основному движению, после цикла есть предупреждение", () => {
  const cycle = LaidDupPlan.routines({ ...laid, substitutions: { squat: "smith-squat" } });
  cycle[1].periodization = { ...cycle[1].periodization!, deloadWeeks: [1], maxesFromWeek: 1 };
  const { slots } = reviewSchedule(cycle, day(7));
  assert.equal(slots[0].routine.exercises[0].exerciseId, "smith-squat");
  assert.equal(counts(slots[0].routine)[0], 3);
  const later = reviewSchedule(cycle, day(70));
  assert.equal(counts(later.slots[0].routine)[0], 5);
  assert.match(later.warnings.join(" "), /Цикл Лейда завершён/);
});

test("Плавающая неделя: шесть подтверждённых тренировок одного цикла, без дублей, будущего и неподтверждённых подходов", () => {
  const cycle = LaidDupPlan.routines({ ...laid, weekMode: "rolling", deloadWeeks: [1] });
  const facts = cycle.map((r, i) => done(r, day(i)));
  const pending = structuredClone(facts.at(-1)!);
  pending.exercises[0].sets[0].done = false;
  const other = done(routine("other", [0]), day(1));
  const five = [...facts.slice(0, 5), facts[0], pending, other, done(cycle[5], day(22))];
  const result = reviewSchedule(cycle, day(21), five);
  assert.equal(counts(result.slots[0].routine)[0], 5);
  assert.equal(counts(result.slots[1].routine)[0], 5);
  assert.equal(counts(result.slots[2].routine)[0], 3);
  assert.match(result.warnings.join(" "), /Плавающая неделя/);
  assert.equal(counts(reviewSchedule(cycle, day(21), facts).slots[0].routine)[0], 3);
});

test("Семь недель DUP v2: будущие дни не создают искусственную паузу, разгрузка остаётся в календаре", t => {
  const reads = isolate(t);
  const cycle = LaidDupPlan.routines({ ...laid, version: "v2", deloadWeeks: [2] });
  const history = [done(cycle[0], monday)];
  const before = reads();
  const horizon = reviewSchedule(cycle, monday, history, 7);
  assert.equal(reads(), before);
  assert.equal(horizon.slots.length, 42);
  const phase = horizon.slots.filter(s => s.date === day(14));
  assert.equal(phase[0].deload, true);
  assert.equal(counts(phase[0].routine)[0], 2);
  assert.equal(horizon.slots.find(s => s.date === day(21))?.routine, cycle[0]);
  assert.deepEqual(horizon.slots.slice(0, 6), reviewSchedule(cycle, monday, history).slots);
  assert.doesNotMatch(horizon.warnings.join(" "), /после паузы/);
});

test("Возврат DUP v2 по журналу не складывается с разгрузкой и не применяется к дню, перенесённому на более раннюю дату", t => {
  const reads = isolate(t);
  const cycle = LaidDupPlan.routines({ ...laid, version: "v2" });
  cycle[0].occurrenceOverrides = [{ from: day(35), to: day(28) }];
  const history = [done(cycle[1], day(1))];
  const src = structuredClone({ cycle, history });
  const prior = reads();
  for (const offset of [28, 42]) {
    const result = reviewSchedule(cycle, day(offset), history);
    assert.deepEqual(reviewSchedule(cycle, day(offset), history), result);
    if (offset === 28) {
      assert.deepEqual(result.slots.slice(0, 2).map(s => counts(s.routine)[0]), [3, 4]);
      assert.match(result.warnings.join(" "), /пауз/);
    } else {
      assert.deepEqual(counts(result.slots[0].routine), [2, 1, 1, 1, 2, 2]);
      assert.doesNotMatch(result.warnings.join(" "), /пауз/);
    }
  }
  assert.equal(reads(), prior);
  assert.deepEqual({ cycle, history }, src);
});
