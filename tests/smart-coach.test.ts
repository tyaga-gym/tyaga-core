import test from "node:test";
import assert from "node:assert/strict";
import { SmartCoach } from "../src/domain/SmartCoach";
import { LaidDupPlan } from "../src/domain/LaidDupPlan";
import { makeWorkout } from "../src/lib/model";
import type { Workout } from "../src/lib/types";

function session(
  id: string,
  date: string,
  exerciseId: string,
  sets: Array<{ weight: number; reps: number; rir: number | null }>,
): Workout {
  const w = makeWorkout([exerciseId], [], "UTC");
  w.id = id;
  w.date = date;
  w.exercises[0].sets = sets.map((s, i) => ({
    id: `${id}-s-${i}`,
    weight: s.weight,
    reps: s.reps,
    rir: s.rir,
    warmup: false,
    done: true,
  }));
  return w;
}

test("whole-journal increase and crossing a muscle reference are two separate observations", () => {
  // Baseline: 1 light session per week in prior 3 weeks (6 sets/wk), then 24 sets at RIR 0 this week
  const workouts: Workout[] = [
    session("w-old-1", "2026-11-01", "bench", Array.from({ length: 6 }, () => ({ weight: 80, reps: 8, rir: 2 }))),
    session("w-old-2", "2026-11-08", "bench", Array.from({ length: 6 }, () => ({ weight: 80, reps: 8, rir: 2 }))),
    session("w-old-3", "2026-11-15", "bench", Array.from({ length: 6 }, () => ({ weight: 80, reps: 8, rir: 2 }))),
    session("w-now-1", "2026-11-19", "bench", Array.from({ length: 12 }, () => ({ weight: 85, reps: 8, rir: 0 }))),
    session("w-now-2", "2026-11-21", "bench", Array.from({ length: 12 }, () => ({ weight: 85, reps: 8, rir: 0 }))),
  ];

  const report = SmartCoach.analyze(workouts, [], "2026-11-22", "UTC", new Date("2026-11-22T12:00:00Z"));
  assert.equal(report.volume.overall.weeklyBaseline, 6);
  assert.equal(report.volume.overall.deltaPct, 300);
  assert.ok(report.aboveReferenceMuscles.some((m) => m.muscle === "chest" && m.sets === 24));
  assert.equal(report.insights.find((i) => i.id === "habitual-volume")?.severity, "info");
  assert.equal(report.insights.find((i) => i.id === "muscle-reference")?.severity, "info");
  assert.ok(report.insights.some((i) => i.id === "coach-failure"));
  assert.equal(report.performanceDrops.length, 0); // a higher weight is not a comparable decline
});

test("less recorded work than previous weeks does not diagnose insufficient stimulus", () => {
  const workouts: Workout[] = [
    session("u-1", "2026-10-28", "squat", Array.from({ length: 14 }, () => ({ weight: 100, reps: 6, rir: 2 }))),
    session("u-2", "2026-11-04", "squat", Array.from({ length: 14 }, () => ({ weight: 100, reps: 6, rir: 2 }))),
    session("u-3", "2026-11-11", "squat", Array.from({ length: 14 }, () => ({ weight: 100, reps: 6, rir: 2 }))),
    session("u-4", "2026-11-20", "squat", Array.from({ length: 4 }, () => ({ weight: 90, reps: 6, rir: 5 }))),
  ];

  const report = SmartCoach.analyze(workouts, [], "2026-11-22", "UTC", new Date("2026-11-22T12:00:00Z"));
  assert.equal(report.volume.overall.weeklyBaseline, 14);
  assert.equal(report.volume.overall.deltaPct, -71.4);
  assert.equal(report.volume.overall.direction, "below");
  assert.equal(report.insights.find((i) => i.id === "habitual-volume")?.severity, "info");
});

test("SmartCoach detects rising strength trend and audits active David Laid DUP cycle", () => {
  const workouts: Workout[] = [
    session("p-1", "2026-10-15", "bench", [{ weight: 80, reps: 8, rir: 2 }]),
    session("p-2", "2026-10-25", "bench", [{ weight: 82.5, reps: 8, rir: 2 }]),
    session("p-3", "2026-11-12", "bench", [{ weight: 90, reps: 8, rir: 2 }]),
    session("p-4", "2026-11-19", "lat-pulldown", Array.from({ length: 6 }, () => ({ weight: 60, reps: 10, rir: 2 }))),
    session("p-5", "2026-11-20", "squat", Array.from({ length: 6 }, () => ({ weight: 100, reps: 6, rir: 2 }))),
  ];
  const laid = LaidDupPlan.routines({
    maxes: { squat: 120, bench: 100, deadlift: 150, ohp: 65 },
    extras: true,
    light: false,
    startMonday: "2026-11-09",
  });

  const report = SmartCoach.analyze(workouts, laid, "2026-11-22", "UTC", new Date("2026-11-22T12:00:00Z"));
  assert.ok(report.liftTrends.some((t) => t.exerciseId === "bench" && t.status === "rising"));
  assert.ok(report.insights.some((i) => i.id === "strength-rising"));
  assert.ok(report.laidAudit !== null);
  assert.equal(report.performanceDrops.length, 0);
});

const observed = (date: string, rir: number | null, reps = 8, weight = 80) =>
  session(date, date, "bench", [{ weight, reps, rir }]);
const reportOf = (list: Workout[]) => SmartCoach.analyze(list, [], "2026-11-22", "UTC", new Date("2026-11-22T12:00:00Z"));

test("a repeated observation needs two consecutive comparable sessions, not one volume threshold", () => {
  const base = observed("2026-11-09", 3);
  const first = observed("2026-11-18", 2);
  const second = observed("2026-11-21", 1);
  assert.equal(reportOf([base, first]).performanceDrops.length, 0);
  const report = reportOf([second, base, first]);
  assert.equal(report.performanceDrops.length, 1);
  assert.equal(report.performanceDrops[0].reason, "less_reserve");
  assert.deepEqual(report.performanceDrops[0].dates, [base.date, first.date, second.date]);
  assert.ok(report.performanceDrops[0].muscles.includes("chest"));
  assert.ok(!report.aboveReferenceMuscles.some(r => r.muscle === "chest"));
  assert.equal(reportOf([observed(base.date, 1), first, observed(second.date, 3)]).performanceDrops.length, 0);
  assert.equal(reportOf([base, observed(first.date, null), second]).performanceDrops.length, 0);
  assert.equal(reportOf([base, observed(first.date, 2, 8, 100), second]).performanceDrops.length, 0);
  const different = observed(first.date, 2);
  different.exercises[0].sets[0].execution = { rom: "lengthened_partial" };
  assert.equal(reportOf([base, different, second]).performanceDrops.length, 0);
  const deliberate = observed(first.date, 4, 6);
  assert.equal(reportOf([base, deliberate, observed(second.date, 4, 4)]).performanceDrops.length, 0);
  assert.equal(reportOf([base, observed(first.date, 3, 7), observed(second.date, 3, 6)]).performanceDrops[0]?.reason, "fewer_reps");
});

test("SmartCoach handles empty history cleanly without NaN or fake scores", () => {
  const report = SmartCoach.analyze([], [], "2026-11-22", "UTC", new Date("2026-11-22T12:00:00Z"));
  assert.equal(report.status, "no_data");
  assert.equal("score" in report, false);
  assert.equal(report.acwr, null);
  assert.equal(report.v2.state, "NO_DATA");
  assert.equal(report.insights.length, 0);
});
