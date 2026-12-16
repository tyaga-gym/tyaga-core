import assert from "node:assert/strict";
import test from "node:test";
import { offsets, scenarios } from "../scripts/dup-calibration-sample";
import { decisions, summary } from "../scripts/dup-start-report";
import { compare, indices, limitedStart, nextTwo } from "../scripts/dup-start-sample";
import { LaidDupPlan } from "../src/domain/LaidDupPlan";
import { LaidV2Log } from "../src/domain/LaidV2Log";
import { startPreview } from "../src/domain/LaidV2Start";
import { OneRepMaxFormulas } from "../src/domain/OneRepMaxFormulas";
import { TrainingProgram } from "../src/domain/TrainingProgram";
import type { Routine, SetEntry, Workout } from "../src/lib/types";

const startMonday = "2026-11-30";
const cycle = (start = startMonday) =>
  LaidDupPlan.routines({
    version: "v2",
    extras: true,
    light: true,
    startMonday: start,
    maxes: { squat: 100, bench: 108, deadlift: 140, ohp: 60 },
  });

function topWorkout(routine: Routine, date: string, changes: Partial<SetEntry> = {}, rest = 210): Workout {
  const w = new TrainingProgram(routine).start([], "UTC", date, date);
  const entry = w.exercises[0];
  const first = entry.sets[0];
  const done: SetEntry = {
    ...first,
    done: true,
    rir: 2,
    ...changes,
    laidV2: {
      ...first.laidV2,
      rirSource: "explicit",
      startedAt: 10_000_000,
      endedAt: 10_020_000,
      rest: { source: "measured", warmupSeconds: rest },
    },
  };
  return { ...w, exercises: [{ ...entry, sets: [done] }] };
}

test("DUP v2 start: v2StartHistory requires two eligible dates within 90d and ignores stale or missing RIR sets", () => {
  const priorBench = cycle("2026-10-26")[1];
  const oldBench = cycle("2026-06-29")[1];
  const today = "2026-11-29";
  const single = [topWorkout(priorBench, "2026-11-10")];
  assert.equal(LaidDupPlan.v2StartHistory(single, "bench", today).estimate, null);
  assert.equal(LaidDupPlan.v2StartHistory(single, "bench", today).points.length, 1);

  const stale = [topWorkout(oldBench, "2026-07-07"), topWorkout(oldBench, "2026-07-14")];
  const staleRes = LaidDupPlan.v2StartHistory(stale, "bench", today);
  assert.equal(staleRes.stale, true);
  assert.equal(staleRes.estimate, null);

  const missingRir = topWorkout(priorBench, "2026-11-17", { rir: null });
  delete missingRir.exercises[0].sets[0].laidV2!.rirSource;
  const rirZero = topWorkout(priorBench, "2026-11-24", { rir: 0 });
  assert.equal(LaidDupPlan.v2StartHistory([...single, missingRir, rirZero], "bench", today).estimate, null);

  const valid = [topWorkout(priorBench, "2026-11-03"), topWorkout(priorBench, "2026-11-10")];
  const res = LaidDupPlan.v2StartHistory(valid, "bench", today);
  assert.equal(res.stale, false);
  assert.equal(res.points.length, 2);
  assert.equal(res.estimate, OneRepMaxFormulas.round(res.points[0].value));
});

test("DUP v2 start: startPreview skips past dates, matches TrainingProgram.start and drops non-percent substitutions", () => {
  const weekdays = LaidDupPlan.WEEKDAY;
  const rows = startPreview("bench", 100, 108, {
    startMonday,
    today: "2026-12-02",
    weekdays,
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.date), ["2026-12-08", "2026-12-15"]);
  const nextCycle = LaidDupPlan.routines({
    version: "v2",
    extras: true,
    light: true,
    startMonday,
    maxes: { squat: 100, bench: 100, deadlift: 140, ohp: 60 },
  });
  const push1 = nextCycle.find((r) => r.periodization?.day === "push1")!;
  const started = new TrainingProgram(push1).start([], "UTC", rows[0].date, rows[0].date);
  const sets = started.exercises[0].sets;
  assert.equal(sets[0].weight, rows[0].plan.heavy.weightKg);
  assert.equal(sets[1].weight, rows[0].plan.work.weightKg);
  assert.ok(rows[0].alternative && rows[0].alternative.heavy.weightKg > rows[0].plan.heavy.weightKg);

  const same = startPreview("bench", 100, 100, { startMonday, today: "2026-11-30", weekdays });
  assert.equal(same[0].alternative, null);

  const rirSub = startPreview("bench", 100, 108, {
    startMonday,
    today: "2026-11-30",
    weekdays,
    substitutions: { bench: "fly-cable" },
  });
  assert.deepEqual(rirSub, []);
});

test("DUP v2 start: v2TmFromAnchor converts tested/estimated once and v2ManualMaxes keeps per-lift anchors", () => {
  assert.equal(LaidDupPlan.v2TmFromAnchor({ mode: "manual", kg: 107.3 }), 107.5);
  assert.equal(LaidDupPlan.v2TmFromAnchor({ mode: "tested", kg: 120 }), 108);
  assert.equal(LaidDupPlan.v2TmFromAnchor({ mode: "estimated", kg: 120 }), 108);

  const base = cycle()[1].periodization!;
  const updated = LaidDupPlan.v2ManualMaxes(
    { ...base, v2TmStages: [{ lift: "bench", kg: 110, fromWeek: 2, evidence: ["push1:2026-12-01"] }] },
    { ...base.maxes, bench: 103.5 },
    2,
    ["bench"],
    { bench: { mode: "tested", kg: 115 } },
  );
  assert.equal(updated.maxes.bench, 103.5);
  assert.deepEqual(updated.v2TmAnchors?.bench, { mode: "tested", kg: 115 });
  assert.equal(updated.v2TmResetWeeks?.bench, 2);
  assert.deepEqual(updated.v2TmStages, []);
});

test("DUP v2 start lab: dev and control indices stay disjoint, missing RIR never diverges, and limitedStart enforces caps", () => {
  const dev = indices.slice(0, 4);
  const ctrl = indices.slice(4);
  const devSeeds = new Set(dev.flatMap((i) => Array.from(scenarios(i)).map((s) => s.seed)));
  for (const i of ctrl) {
    const list = Array.from(scenarios(i));
    assert.equal(list.length, 180);
    assert.ok(!devSeeds.has(list[0].seed));
  }

  const sample = { ...Array.from(scenarios(201))[0], offset: 0 as const };
  const missing = compare({ ...sample, error: "missing" });
  for (const row of missing) {
    assert.equal(row.eligible, false);
    assert.deepEqual(row.manual, row.history);
    assert.deepEqual(row.manual, row.limited);
  }

  assert.equal(
    limitedStart(100, [{ date: "2026-11-20", value: 120 }, { date: "2026-11-10", value: 120 }], "2026-11-29"),
    102.5,
  );
  assert.equal(
    limitedStart(100, [{ date: "2026-11-20", value: 120 }, { date: "2026-10-01", value: 120 }], "2026-11-29"),
    100,
  );

  const allOffsets = offsets.flatMap((offset) => compare({ ...sample, offset }));
  assert.equal(nextTwo([], "bench").dates.length, 0);
  const baseSummary = summary(allOffsets, "manual");
  assert.ok(baseSummary.top.n > 0);
  const broken = structuredClone(allOffsets);
  broken[0].history.top.miss++;
  assert.ok(decisions(broken, "history").some((m) => m.includes("больше недоборов")));
  assert.ok(LaidV2Log !== undefined);
});
