import test from "node:test";
import assert from "node:assert/strict";
import { StrengthForecast } from "../src/domain/StrengthForecast";
import { WeakLinkAnalyzer } from "../src/domain/WeakLinkAnalyzer";
import { makeWorkout } from "../src/lib/model";
import type { Workout } from "../src/lib/types";

function makeSession(
  id: string,
  date: string,
  items: Array<{ exerciseId: string; weight: number; reps: number; rir?: number | null }>,
): Workout {
  const w = makeWorkout(
    items.map((x) => x.exerciseId),
    [],
    "UTC",
  );
  w.id = id;
  w.date = date;
  w.exercises.forEach((ex, idx) => {
    const src = items[idx];
    ex.sets = [
      {
        id: `${id}-${idx}-0`,
        weight: src.weight,
        reps: src.reps,
        rir: src.rir ?? 1,
        warmup: false,
        done: true,
      },
    ];
  });
  return w;
}

test("DOTS matches reference scores and saturates at the sex-specific bodyweight limits", () => {
  const dots = StrengthForecast.computeDots;
  assert.equal(dots(500, 83, "male"), 337.5);
  assert.equal(dots(350, 63, "female"), 376.4);
  for (const bw of [35, 40]) {
    assert.equal(dots(500, bw, "male"), 635.6);
    assert.equal(dots(350, bw, "female"), 519.7);
  }
  assert.equal(dots(350, 149, "female"), 269.9);
  for (const bw of [150, 151, 180, 210, 220]) assert.equal(dots(350, bw, "female"), 269.8);
  assert.equal(dots(500, 209, "male"), 248.0);
  for (const bw of [210, 220]) assert.equal(dots(500, bw, "male"), 247.8);
  for (const bw of [null, 0, -1, NaN, Infinity]) assert.equal(dots(350, bw, "female"), null);
  for (const total of [0, -1, NaN, Infinity]) assert.equal(dots(total, 80), null);

  const tier = StrengthForecast.classifyTier(335);
  assert.equal(tier?.id, "intermediate");
  assert.equal(tier?.nextLabel, "Продвинутый");
  assert.equal(tier?.dotsToNext, 5);
  const elite = StrengthForecast.classifyTier(490);
  assert.equal(elite?.id, "elite");
  assert.equal(elite?.nextDots, null);
});

test("original Wilks matches OpenPowerlifting; its bounds belong to Wilks, not DOTS", () => {
  const wilks = StrengthForecast.computeWilks;
  assert.equal(wilks(1000, 100, "male"), 608.6);
  assert.equal(wilks(500, 60, "female"), 557.4);
  for (const bw of [20, 40]) assert.equal(wilks(500, bw, "male"), 667.7);
  for (const bw of [201.9, 220]) assert.equal(wilks(500, bw, "male"), 265.8);
  for (const bw of [20, 26.51]) assert.equal(wilks(350, bw, "female"), 587.1);
  for (const bw of [154.53, 180, 210]) assert.equal(wilks(350, bw, "female"), 268.9);
  assert.equal(wilks(350, 0, "female"), null);
});

test("StrengthForecast projects realistic ETA, 9-week e1RM, plateau, and achieved milestones", () => {
  const today = "2026-11-27";
  const now = new Date(`${today}T12:00:00Z`);

  // Steady bench growth (~1.5 kg/week over 6 weeks) + flat squat (plateau)
  const workouts: Workout[] = [
    makeSession("w1", "2026-10-16", [
      { exerciseId: "bench", weight: 70, reps: 5, rir: 1 },
      { exerciseId: "squat", weight: 110, reps: 5, rir: 1 },
      { exerciseId: "deadlift-bar", weight: 140, reps: 5, rir: 1 },
    ]),
    makeSession("w2", "2026-10-30", [
      { exerciseId: "bench", weight: 72.5, reps: 5, rir: 1 },
      { exerciseId: "squat", weight: 110, reps: 5, rir: 1 },
    ]),
    makeSession("w3", "2026-11-13", [
      { exerciseId: "bench", weight: 75, reps: 5, rir: 1 },
      { exerciseId: "squat", weight: 110, reps: 5, rir: 1 },
    ]),
    makeSession("w4", "2026-11-27", [
      { exerciseId: "bench", weight: 77.5, reps: 5, rir: 1 },
      { exerciseId: "squat", weight: 110, reps: 5, rir: 1 },
    ]),
  ];

  const report = new StrengthForecast(workouts, {
    today,
    now,
    timeZone: "UTC",
    weighIns: [{ date: "2026-10-10", weightKg: 82 }],
  }).build({ bench: 105, squat: 150 });

  assert.ok(report.dots.dots !== null && report.dots.dots > 200);
  assert.equal(report.dots.mass?.date, "2026-10-10");

  // Bench should be on_track with positive weekly rate and projected ETA
  const bench = report.lifts.bench;
  assert.equal(bench.status, "on_track");
  assert.ok(bench.weeklyRateKg !== null && bench.weeklyRateKg > 1.0);
  assert.ok(bench.etaWeeks !== null && bench.etaWeeks >= 1 && bench.etaWeeks <= 20);
  assert.ok(bench.etaDate !== null && bench.etaDate > today);
  assert.ok(bench.projected9WeeksKg !== null && bench.projected9WeeksKg > (bench.currentE1rm ?? 0));
  assert.equal(bench.projection.length, 3);

  // Squat has zero slope -> plateau
  assert.equal(report.lifts.squat.status, "plateau");
  assert.equal(report.lifts.squat.etaWeeks, null);

  // Deadlift has only 1 point -> insufficient_data
  assert.equal(report.lifts.deadlift.status, "insufficient_data");

  // Already-achieved target
  const achieved = new StrengthForecast(workouts, { today, now, timeZone: "UTC" }).build({ bench: 80 });
  assert.equal(achieved.lifts.bench.status, "achieved");
  assert.equal(achieved.lifts.bench.remainingKg, 0);
});

const scoreDay = "2026-11-27";
const scoreOptions = { today: scoreDay, now: new Date(`${scoreDay}T12:00:00Z`), timeZone: "UTC" };
const sb = () => makeSession("sb", "2026-11-02", [
  { exerciseId: "squat", weight: 160, reps: 1 }, { exerciseId: "bench", weight: 120, reps: 1 },
]);
const dl = () => makeSession("dl", "2026-11-05", [{ exerciseId: "deadlift-bar", weight: 220, reps: 1 }]);

test("dated mass belongs to the contributing record window; a later weighing or tied lift cannot rewrite the index", () => {
  const weighIns = [{ date: "2026-11-06", weightKg: 83 }, { date: "2026-11-04", weightKg: 95 }, { date: "2026-10-25", weightKg: 97 }];
  const tied = { ...dl(), id: "tie", date: "2026-11-09" };
  for (const workouts of [[tied, sb(), dl()], [dl(), sb(), tied]]) {
    const r = new StrengthForecast(workouts, { ...scoreOptions, weighIns }).build();
    assert.equal(r.dots.dots, 314.9);
    assert.equal(r.dots.wilks, 311.0);
    assert.equal(r.dots.recordCutoff, "2026-11-05");
    assert.deepEqual(r.dots.mass, { date: "2026-11-04", weightKg: 95, source: "journal" });
    assert.deepEqual(r.total.missingLifts, []);
    assert.deepEqual([r.total.lifts.squat.date, r.total.lifts.bench.date, r.total.lifts.deadlift.date], ["2026-11-02", "2026-11-02", "2026-11-05"]);
    assert.equal("tier" in r.dots || "adjustedDots" in r.dots || "longLeversBonusPct" in r.dots, false);
  }
});

test("untimestamped, malformed and future weights do not backfill a historical SBD snapshot", () => {
  const r = new StrengthForecast([sb(), dl()], {
    ...scoreOptions, bodyMassKg: 83,
    weighIns: [{ date: "2026-11-06", weightKg: 83 }, { date: "2026-10-99", weightKg: 95 }, { date: "2026-11-05", weightKg: NaN }],
  }).build();
  assert.equal(r.total.totalKg, 500);
  assert.equal(r.dots.mass, null);
  assert.equal(r.dots.dots, null);
  assert.equal(r.dots.wilks, null);
});

test("complete female SBD uses the distinct DOTS and classic Wilks bodyweight limits", () => {
  const history = [makeSession("f", scoreDay, [
    { exerciseId: "squat", weight: 130, reps: 1 }, { exerciseId: "bench", weight: 75, reps: 1 }, { exerciseId: "deadlift-bar", weight: 145, reps: 1 },
  ])];
  const r = new StrengthForecast(history, { ...scoreOptions, sex: "female", weighIns: [{ date: scoreDay, weightKg: 210 }] }).build();
  assert.equal(r.dots.dots, 269.8);
  assert.equal(r.dots.wilks, 268.9);
  assert.equal(r.dots.mass?.weightKg, 210);
  assert.equal(r.dots.dotsBodyMassKg, 150);
  assert.equal(r.dots.wilksBodyMassKg, 154.53);
});

test("no SBD index or rank for one lift; keep the individual record and identify the missing lifts", () => {
  const r = new StrengthForecast([dl()], { ...scoreOptions, weighIns: [{ date: "2026-11-01", weightKg: 83 }] }).build();
  assert.equal(r.dots.dots, null);
  assert.equal(r.dots.wilks, null);
  assert.equal(r.dots.recordCutoff, null);
  assert.equal(r.dots.mass, null);
  assert.deepEqual(r.total.missingLifts, ["squat", "bench"]);
  assert.equal(r.total.lifts.deadlift.e1rmKg, 220);
  assert.equal(r.lifts.deadlift.currentE1rm, 220);
});

test("11–12 reps and individual forecasts remain available even though they cannot complete the three-lift index", () => {
  const w = makeSession("high", scoreDay, [{ exerciseId: "bench", weight: 90, reps: 12 }, { exerciseId: "close-grip-bench", weight: 190, reps: 1 }]);
  const r = new StrengthForecast([w, dl()], scoreOptions).build();
  assert.deepEqual(r.total.missingLifts, ["squat", "bench"]);
  assert.equal(r.dots.dots, null);
  assert.equal(r.lifts.bench.currentE1rm, 129.8); // AnchoredExp(90, 12)
  assert.equal(r.lifts.bench.history.length, 1);
  assert.ok(r.lifts.bench.progressKey);
});

test("an as-of report never includes records from after the selected day", () => {
  const r = new StrengthForecast([sb(), dl()], { ...scoreOptions, today: "2026-11-03" }).build();
  assert.deepEqual(r.total.missingLifts, ["deadlift"]);
  assert.equal(r.lifts.deadlift.currentE1rm, null);
});


test("WeakLinkAnalyzer detects lagging horizontal pull and adapts corridors for long levers", () => {
  const today = "2026-11-27";
  const now = new Date(`${today}T12:00:00Z`);

  // Strong bench (100 kg e1RM), weak row (60 kg -> ratio 0.60 < 0.80), solid squat (125 kg) & deadlift (160 kg)
  const workouts: Workout[] = [
    makeSession("s1", "2026-11-20", [
      { exerciseId: "bench", weight: 100, reps: 1, rir: 0 },
      { exerciseId: "row", weight: 60, reps: 1, rir: 0 },
      { exerciseId: "ohp-bar", weight: 65, reps: 1, rir: 0 },
      { exerciseId: "pullup", weight: 0, reps: 8, rir: 1 }, // bodyweight 80 kg -> ~102 kg e1RM
      { exerciseId: "squat", weight: 125, reps: 1, rir: 0 },
      { exerciseId: "deadlift-bar", weight: 160, reps: 1, rir: 0 },
    ]),
  ];

  const standard = new WeakLinkAnalyzer(workouts, {
    today,
    now,
    timeZone: "UTC",
    bodyMassKg: 80,
    longLevers: false,
  }).build();

  assert.equal(standard.measuredAxes, 6);
  assert.ok(standard.symmetryScore !== null && standard.symmetryScore > 40 && standard.symmetryScore < 95);
  assert.equal(standard.primaryWeakLink?.id, "row_vs_bench");
  assert.equal(standard.primaryWeakLink?.status, "lagging");
  assert.equal(standard.primaryWeakLink?.ratio, 0.6);

  // Pullup uses bodyMassKg automatically
  assert.ok((standard.patterns.vpull.e1rmKg ?? 0) > 95);

  // Long levers lowers squat/bench min corridor (1.18 vs 1.25) and raises hinge/squat corridor
  const longLeverReport = new WeakLinkAnalyzer(workouts, {
    today,
    now,
    timeZone: "UTC",
    bodyMassKg: 80,
    longLevers: true,
  }).build();

  const stdSq = standard.axes.find((a) => a.id === "squat_vs_bench")!;
  const llSq = longLeverReport.axes.find((a) => a.id === "squat_vs_bench")!;
  assert.ok(llSq.targetMin < stdSq.targetMin);

  const stdHinge = standard.axes.find((a) => a.id === "hinge_vs_squat")!;
  const llHinge = longLeverReport.axes.find((a) => a.id === "hinge_vs_squat")!;
  assert.ok(llHinge.targetIdeal > stdHinge.targetIdeal);
});

test("WeakLinkAnalyzer handles empty history gracefully", () => {
  const report = new WeakLinkAnalyzer([], { today: "2026-11-27", timeZone: "UTC" }).build();
  assert.equal(report.measuredAxes, 0);
  assert.equal(report.symmetryScore, null);
  assert.equal(report.primaryWeakLink, null);
  assert.equal(report.axes.every((a) => a.status === "missing"), true);
});

test("DOTS uses the correct sex-specific bounds and requires three distinct main lifts", () => {
  const S = StrengthForecast;
  assert.equal(S.computeDots(500, 83), 337.5);
  assert.equal(S.computeDots(350, 63, "female"), 376.4);
  assert.equal(S.computeDots(350, 200, "female"), 269.8);
  const history = [makeSession("s1", "2026-10-10", [
    {exerciseId:"front-squat",weight:120,reps:2}, {exerciseId:"close-grip-bench",weight:100,reps:1},
    {exerciseId:"deadlift-bar",weight:180,reps:1}, {exerciseId:"ohp-bar",weight:60,reps:1},
  ]), makeSession("s2", "2026-10-11", [
    {exerciseId:"bench",weight:100,reps:1}, {exerciseId:"squat",weight:120,reps:1},
  ])];
  const report = new S(history, {today:"2026-10-10",timeZone:"UTC",now:new Date("2026-10-12T12:00Z"),bodyMassKg:80}).build();
  assert.equal(report.total.countedLifts,1);
  assert.equal(report.dots.dots,null);
  assert.equal(report.dots.wilks,null);
  assert.equal(report.dots.mass,null);
  assert.equal(report.lifts.squat.currentE1rm,null);
  assert.equal(report.lifts.bench.currentE1rm,null);
});

test("Forecast uses the latest day's actual best; stale, sparse, falling and distant series cannot give false dates", () => {
  const model = new StrengthForecast([], {today:"2026-11-15"});
  const series = (weights:number[],targetKg=110) => model.forecastSeries({
    id:"bench",label:"Жим",short:"Жим",progressKey:null,targetKg,
    points:weights.map((e1rm,i)=>({date:["2026-10-25","2026-11-01","2026-11-08","2026-11-15","2026-11-15","2026-11-16","2026-02-31"][i],e1rm})),
  });
  const falling=series([125,120,105,90,80,150,180]);
  assert.equal(falling.currentE1rm,90);
  assert.equal(falling.sampleCount,4);
  assert.equal(falling.status,"plateau");
  assert.equal(falling.etaDate,null);
  assert.equal(falling.projected9WeeksKg,null);
  assert.equal(series([90,95]).status,"insufficient_data");
  const slow=series([90,90.1,90.2,90.3],200);
  assert.equal(slow.etaDate,null);
  assert.equal(slow.etaWeeks,null);
  assert.equal(slow.etaDate,null);
  const rapid=series([60,70,80,90],97);
  assert.equal(rapid.weeklyRateKg,3.5);
  assert.equal(rapid.etaDate,"2026-11-29");
  assert.equal(rapid.projection.at(-1)?.e1rm,97);
  assert.equal(series([80,81,82],82).etaWeeks,0);
  const stale=model.forecastSeries({...rapid,targetKg:140,points:[{date:"2026-01-01",e1rm:200},{date:"2026-10-01",e1rm:110}]});
  assert.equal(stale.limitation,"stale");
  assert.equal(stale.etaDate,null);
  assert.equal(stale.sampleCount,1);
});
