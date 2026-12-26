import test from "node:test";
import assert from "node:assert/strict";
import { progressCalendar } from "../src/domain/ProgressCalendar";
import { makeSets, makeWorkout, type Workout } from "../src/lib/model";

const week = { period: "week", today: "2026-11-10", timeZone: "Europe/Saratov" } as const;
const month = { ...week, period: "month" } as const;
function session(date: string, count = 1, createdAt = `${date}T10:00:00Z`): Workout {
  const w = makeWorkout(["bench"], [], week.timeZone);
  w.date = date;
  w.createdAt = createdAt;
  w.exercises[0].sets = makeSets(count, 60, 10, 1).map(s => ({ ...s, done: true }));
  return w;
}

test("Календарь: на вторник сравниваем только пн–вт, за один день видны обе исходные записи", () => {
  const first = session("2026-11-09", 2, "2026-11-08T20:20:00Z");
  const second = session("2026-11-09", 1, "2026-11-09T14:00:00Z");
  const data = progressCalendar([session("2026-11-08", 9), second, session("2026-11-03"), first,
    session(week.today, 2), session("2026-11-11", 10)], week);
  assert.deepEqual(data.window, { from: "2026-11-09", through: "2026-11-15" });
  assert.deepEqual(data.comparison.before, { from: "2026-11-02", through: "2026-11-03", days: 2, activeDays: 1, workouts: 1, sets: 1 });
  assert.deepEqual(data.current, { from: "2026-11-09", through: week.today, days: 2, activeDays: 2, workouts: 3, sets: 5 });
  assert.deepEqual(data.comparison.after, data.current);
  assert.equal(data.calendar.length, 7);
  assert.equal(data.calendar[2].sets, 0);
  assert.equal(data.best, data.calendar[0]);
  assert.equal(data.best?.sets, 3);
  assert.equal(data.best?.sessions[0].source.workout, first);
  assert.equal(data.best?.sessions[1].source.workout, second);
  assert.equal(data.back, "2026-11-08");
  assert.equal(data.next, null);
});

test("Календарь: ревизии до фильтра дат, только факты, первый рабочий подход ведёт к полной тренировке", () => {
  const moved = session("2026-11-09", 3);
  const original = session(week.today, 2);
  const [warm, work] = original.exercises[0].sets;
  warm.warmup = true;
  original.exercises[0].sets.push({ ...work }, { ...work, id: "unchecked", done: false }, { ...work, id: "invalid", reps: 0 });
  const history = [original, session("2026-11-31"), moved, { ...moved, date: "2026-11-11", revision: 3 },
    { ...original, revision: 0, exercises: [] }];
  const snapshot = structuredClone(history);
  const data = progressCalendar(history, week);
  assert.deepEqual([data.current.activeDays, data.current.workouts, data.current.sets], [1, 1, 1]);
  const source = data.best!.sessions[0].source;
  assert.equal(source.workout, original);
  assert.equal(source.setId, work.id);
  assert.deepEqual(history, snapshot);
});

test("Календарь: 30 марта сравнимы только общие дни с февраля, итог и лучший день охватывают все прошедшие дни", () => {
  for (const [year, last] of [[2024, 29], [2025, 28]]) {
    const data = progressCalendar([
      session(`${year}-02-${last}`, 2), session(`${year}-03-${last}`), session(`${year}-03-30`, 3),
    ], { ...month, today: `${year}-03-30` });
    assert.equal(data.partial, true);
    assert.equal(data.calendar.length, 31);
    assert.equal(data.current.days, 30);
    assert.equal(data.current.sets, 4);
    assert.equal(data.best?.date, `${year}-03-30`);
    assert.equal(data.comparison.before.through, `${year}-02-${last}`);
    assert.equal(data.comparison.after.through, `${year}-03-${last}`);
    assert.equal(data.comparison.before.sets, 2);
    assert.equal(data.comparison.after.sets, 1);
  }
});

test("Календарь: завершённые месяцы целиком, не скользящие 30 дней; недели считаются только внутри периода", () => {
  const history = [session("2024-01-31"), session("2024-02-01", 2), session("2024-02-29", 2), session("2024-03-01", 8)];
  const data = progressCalendar(history, { ...month, anchor: "2024-02-17" });
  assert.equal(data.partial, false);
  assert.equal(data.firstWeekday, 3);
  assert.equal(data.back, "2024-01-31");
  assert.equal(data.next, "2024-03-01");
  assert.equal(data.activeWeeks, 2);
  assert.equal(data.elapsedWeeks, 5);
  assert.equal(data.best?.date, "2024-02-29"); // при равенстве — более свежий день
  assert.equal(data.comparison.before.days, 31);
  assert.equal(data.comparison.before.sets, 1);
  assert.equal(data.comparison.after.days, 29);
  assert.equal(data.comparison.after.sets, 4);
  const partial = progressCalendar([session("2026-10-31"), session("2026-11-10")], month);
  assert.equal(partial.elapsedWeeks, 3); // 1 ноября — воскресенье
  assert.equal(partial.activeWeeks, 1);
  assert.equal(partial.comparison.before.through, "2026-10-10");
  assert.equal(partial.comparison.before.workouts, 0);
});

test("Календарь: смена года, границы по дате журнала даже за пределами системного сегодня, без ложного лучшего дня", () => {
  const today = "2099-01-01";
  const current = progressCalendar([session(today, 3, "2098-12-31T12:05:00Z"), session("2099-01-02")],
    { ...month, timeZone: "Pacific/Kiritimati", today, anchor: "2099-03-01" });
  assert.equal(current.current.days, 1);
  assert.equal(current.activeWeeks, 1);
  assert.equal(current.current.sets, 3);
  assert.equal(current.back, "2098-12-31");
  assert.equal(current.comparison.before.through, "2098-12-01");
  const empty = progressCalendar([], { ...week, today: "2025-01-01" });
  assert.deepEqual(empty.window, { from: "2024-12-30", through: "2025-01-05" });
  assert.equal(empty.activeWeeks, 0);
  assert.equal(empty.best, undefined);
  assert.equal(empty.comparison.before.through, "2024-12-25");
  assert.throws(() => progressCalendar([], { ...month, today: "2025-02-29" }), RangeError);
});
