import test from "node:test";
import assert from "node:assert/strict";
import { ProgressSeries } from "../src/domain/ProgressSeries";
import { PersonalRecordsCalculator } from "../src/domain/PersonalRecords";
import { EXERCISES, makeWorkout, progressKey } from "../src/lib/model";

test("chart uses calendar distance, includes trend in y bounds and centers a single point", () => {
  const points = [
    { id: "a", date: "2026-11-01", value: 61, trend: 60.8 },
    { id: "b", date: "2026-11-02", value: 62, trend: 61 },
    { id: "c", date: "2026-11-10", value: 61.5, trend: 61.2 },
  ];
  const g = ProgressSeries.geometry(points, 600);
  assert.ok(
    g.coords[1].x - g.coords[0].x < (g.coords[2].x - g.coords[1].x) / 7,
  );
  assert.ok(g.max < 63);
  assert.ok(g.min < 60.8);
  assert.ok(!g.path().includes("NaN"));
  const one = ProgressSeries.geometry(points.slice(0, 1), 320);
  assert.equal(one.coords[0].x, (one.left + one.right) / 2);
});

test("strength omits unfinished workouts and reports reps of the best completed set", () => {
  const w = makeWorkout(["bench"], [], "UTC");
  const key = progressKey(w.exercises[0]);
  assert.equal(ProgressSeries.strength([w], key).length, 0);
  w.exercises[0].sets = [
    { id: "a", done: true, warmup: false, weight: 80, reps: 5, rir: 2 },
    { id: "b", done: true, warmup: false, weight: 60, reps: 12, rir: 1 },
  ];
  const p = ProgressSeries.strength([w], key)[0];
  assert.equal(p.reps, 5);
  assert.equal(p.max, 80);
});

test("statistics count paired dumbbells and exclude warmups from volume", () => {
  const exercise = EXERCISES.find(
    (e) =>
      e.recording.loadMode === "per_implement" &&
      e.recording.implementCount === 2,
  )!;
  assert.ok(exercise);
  const w = makeWorkout([exercise.id], [], "UTC");
  w.exercises[0].sets = [
    { id: "work", weight: 20, reps: 8, rir: 2, done: true, warmup: false },
    { id: "warm", weight: 10, reps: 10, rir: 4, done: true, warmup: true },
  ];
  const calc = new PersonalRecordsCalculator([w]);
  assert.equal(calc.calculateRecords()[0].totalVolume, 320);
  assert.equal(calc.calculateRecords()[0].bestSetVolume.volume, 320);
  assert.equal(
    calc.calculateHeatmap(16, "UTC").find((d) => d.date === w.date)
      ?.totalVolume,
    320,
  );
});

test("assisted movement chooses less assistance and bodyweight movement reports repetitions", () => {
  for (const mode of ["assisted_bodyweight", "bodyweight"] as const) {
    const ex = EXERCISES.find(
      (e) => e.recording.loadMode === mode && e.recording.type !== "duration",
    )!;
    assert.ok(ex);
    const w = makeWorkout([ex.id], [], "UTC");
    w.exercises[0].sets = [
      {
        id: "a",
        weight: 0,
        assistanceKg: 40,
        reps: 8,
        done: true,
        warmup: false,
        rir: 2,
      },
      {
        id: "b",
        weight: 0,
        assistanceKg: 20,
        reps: 10,
        done: true,
        warmup: false,
        rir: 2,
      },
    ];
    const best = ProgressSeries.strength([w], progressKey(w.exercises[0]))[0];
    assert.equal(best.max, mode === "assisted_bodyweight" ? 20 : 10);
    assert.equal(
      new PersonalRecordsCalculator([w]).calculateRecords()[0].bestWeight
        .weight,
      best.max,
    );
  }
});

test("strength summary keeps repetitions and assistance separate from external load", () => {
  const now = new Date("2026-11-10T12:00:00Z");
  for (const [mode, kind, before, after, unit, delta] of [
    ["bodyweight", "reps", 5, 8, "повт.", 3],
    ["assisted_bodyweight", "assistance", 40, 20, "кг", -20],
  ] as const) {
    const exercise = EXERCISES.find((e) => e.recording.loadMode === mode && e.recording.type !== "duration")!;
    const workouts = [before, after].map((value, index) => {
      const session = makeWorkout([exercise.id], [], "UTC");
      session.date = index === 0 ? "2026-11-08" : "2026-11-10";
      session.exercises[0].sets = [{
        id: "work", weight: 0, reps: mode === "bodyweight" ? value : 5,
        assistanceKg: mode === "assisted_bodyweight" ? value : undefined,
        rir: 2, done: true, warmup: false,
      }];
      return session;
    });
    const entry = workouts[0].exercises[0];
    const points = ProgressSeries.strength(workouts, progressKey(entry), { now, timeZone: "UTC" });
    const summary = ProgressSeries.summary(entry, points);
    assert.equal(summary.kind, kind);
    assert.equal(summary.unit, unit);
    assert.equal(summary.best, after);
    assert.equal(summary.change, delta);
    assert.equal(summary.e1rmEligible, false);
    assert.equal(summary.lastSessionE1rm, null);
  }
});

test("single-session summary uses the best 1RM estimate from that session, not the last set", () => {
  const workout = makeWorkout(["bench"], [], "UTC");
  const entry = workout.exercises[0];
  entry.sets = [
    { id: "top", weight: 100, reps: 1, rir: 0, done: true, warmup: false },
    { id: "last", weight: 60, reps: 5, rir: 2, done: true, warmup: false },
  ];
  const points = ProgressSeries.strength([workout], progressKey(entry), { timeZone: "UTC" });
  const summary = ProgressSeries.summary(entry, points);
  assert.equal(summary.lastSessionE1rm, 100);
  assert.equal(summary.change, null);
});

test("Равное и неизвестное время не определяют крайние точки динамики по ID", () => {
  const [a, b, c] = [60, 80, 90].map((weight, i) => {
    const w = makeWorkout(["bench"], [], "UTC");
    w.date = i === 0 ? "2026-10-01" : "2026-10-02";
    w.createdAt = `${w.date}T10:00:00Z`;
    Object.assign(w.exercises[0].sets[0], { weight, reps: 1, done: true });
    return w;
  });
  const entry = a.exercises[0];
  const read = () => ProgressSeries.summary(entry, ProgressSeries.strength([b, c, a], progressKey(entry), { now: new Date("2026-10-03T12:00Z") }));
  assert.equal(read().best, 90);
  assert.equal(read().lastSessionE1rm, null);
  assert.equal(read().change, null);
  delete c.createdAt;
  assert.equal(read().change, null);
  c.createdAt = "2026-10-02T11:00:00+04:00";
  assert.equal(read().change, 20);
  assert.equal(read().lastSessionE1rm, 80);
  a.date = b.date;
  a.createdAt = c.createdAt;
  assert.equal(read().change, null);
  assert.equal(read().lastSessionE1rm, 80);
});

test("Рекорды графика сравниваются только с более ранними результатами", () => {
  const points = ["", "09", "09", "10", ""].map((hour, i) => ({
    date: i === 4 ? "2026-10-02" : "2026-10-01",
    createdAt: hour ? `2026-10-01T${hour}:00:00Z` : undefined,
    value: [100, 50, 80, 90, 110][i],
  }));
  assert.deepEqual(ProgressSeries.previousBests(points), [null, null, null, 80, 100]);
  assert.deepEqual(ProgressSeries.previousBests(points, true), [null, null, null, 50, 50]);
  assert.deepEqual(ProgressSeries.previousBests([...points, { ...points[4], value: 120 }]), [null, null, null, 80, 100, 100]);
});

test("no previous volume is not reported as a 100 percent gain", () => {
  const w = makeWorkout(["bench"], [], "UTC");
  w.exercises[0].sets[0].done = true;
  assert.equal(
    new PersonalRecordsCalculator([w]).calculateVolumeTrends("UTC").growthPct,
    0,
  );
});
