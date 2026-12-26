import test from "node:test";
import assert from "node:assert/strict";
import { StrengthForecast } from "../src/domain/StrengthForecast";
import { addCalendarDays } from "../src/lib/calendar";
import { makeWorkout, progressKey } from "../src/lib/model";

const today = "2026-11-24";
const options = { today, timeZone: "UTC", now: new Date(`${today}T12:00:00Z`) };
const forecast = new StrengthForecast([], options);
const points = (values: number[]) => values.map((e1rm, i) => ({ date: addCalendarDays(today, 7 * (1 + i - values.length)), e1rm }));
const base = { id: "bench", label: "Жим", short: "Жим", progressKey: null, targetKg: 100 };

test("Срок при стабильном темпе: диапазон вокруг ориентира, проверка надёжности и уникальности дней", () => {
  const history = points([90, 91, 92, 93, 94, 95]);
  const r = forecast.forecastSeries({ ...base, points: [...history, { date: today, e1rm: 70 },
    { date: "2026-11-26", e1rm: 160 }, { date: "2026-11-31", e1rm: 180 }, { date: "2025-11-24", e1rm: 175 }] });
  assert.equal(r.sampleCount, 6);
  assert.equal(r.confidence, "high");
  assert.equal(r.etaDate, addCalendarDays(today, 35));
  assert.deepEqual(r.etaRange, { early: addCalendarDays(today, 28), late: addCalendarDays(today, 47) });
  assert.equal(r.remainingKg, 5);
  assert.equal(forecast.forecastSeries({ ...base, points: history.slice(2) }).confidence, "medium");
  assert.equal(forecast.forecastSeries({ ...base, targetKg: 120, points: history }).confidence, "low");
});

test("Случайный рекорд, устаревшие точки, дальняя цель и короткий ряд не получают придуманную дату", () => {
  for (const [history, limitation] of [
    [points([80, 85, 90]), "history"], [points([80, 80, 80, 90]), "unstable"],
    [points([90, 90.1, 90.2, 90.3]), "distant"], [points([80, 82, 84, 86]).map(p => ({ ...p, date: addCalendarDays(p.date, -22) })), "stale"],
  ] as const) {
    const r = forecast.forecastSeries({ ...base, points: history });
    assert.equal(r.limitation, limitation);
    assert.equal(r.etaRange, null);
    assert.equal(r.etaDate, null);
    assert.deepEqual(r.projection, []);
  }
  const dip = forecast.forecastSeries({ ...base, points: points([120, 98, 97, 90]) });
  assert.equal(dip.currentE1rm, 90);
  assert.notEqual(dip.status, "achieved");
  assert.equal(dip.etaDate, null);
});

test("Прогноз и переход в «Силу» используют один вариант, не смешивая хват, дроп-сеты и разгрузку", () => {
  const logs = points([90, 91, 92, 93, 94, 95]).map(({ date, e1rm }, i) => {
    const w = makeWorkout(["bench"], [], "UTC");
    w.date = date;
    w.exercises[0].sets = [{ id: `${i}`, weight: e1rm, reps: 1, done: true, warmup: false, rir: 1 }];
    return w;
  });
  logs[0].exercises[0].execution = { grip: "узкий" };
  logs[1].exercises[0].sets[0].kind = "dropset";
  logs[2].name = "[Разгрузка]";
  const lift = new StrengthForecast(logs, options).build({ bench: 100 }).lifts.bench;
  assert.equal(lift.progressKey, progressKey(logs[5].exercises[0]));
  assert.equal(lift.sampleCount, 3);
  assert.equal(lift.etaDate, null);
});
