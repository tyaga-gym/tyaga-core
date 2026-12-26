import test from "node:test";
import assert from "node:assert/strict";
import { EXERCISES, exerciseById, makeWorkout } from "../src/lib/model";
import { ExerciseSwap } from "../src/domain/ExerciseSwap";
import {
  ALL_BIOMECH_PROFILES_V3,
  EXERCISE_PROFILES_V3,
} from "../src/domain/BiomechanicsCatalogV3";
import {
  JointGuardEngine,
  STANDARD_GYM_INVENTORY_ADAPTER,
  type JointPainLog,
} from "../src/domain/JointGuardEngine";
import {
  HypertrophyAuditEngine,
  type WeeklyExerciseVolume,
} from "../src/domain/HypertrophyAuditEngine";
import type { Routine } from "../src/lib/types";

const NOW = 1_795_700_000_000; // 2026-11-27
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

const guard = new JointGuardEngine();
const audit = new HypertrophyAuditEngine(guard);

test("Быстрая замена при дискомфорте не переписывает факты, начатые подходы и план DUP", () => {
  const [entry] = makeWorkout(["bench"]).exercises;
  entry.supersetId = "pair";
  entry.execution = { grip: "узкий" };
  entry.sets[0].weight = 80;
  const before = structuredClone(entry);
  for (const id of ["incline-bar", "flat-db-press", "pullup-assisted"]) {
    const result = ExerciseSwap.forDiscomfort(entry, exerciseById(id)!)!;
    assert.equal(result.exerciseId, id);
    assert.equal(result.supersetId, "pair");
    assert.equal(result.execution, undefined);
    assert.deepEqual(result.sets.map(s => s.id), entry.sets.map(s => s.id));
    assert.ok(result.sets.every(s => !s.done && !s.weight && !s.reps && s.rir === null && s.assistanceKg === undefined));
  }
  assert.deepEqual(entry, before);
  const target = exerciseById("flat-db-press")!;
  for (const patch of [{ done: true }, { warmup: true, done: true }, { laidV2: { startedAt: NOW } },
    { laidV2: { suppressed: true } }, { droppedBy: "stop_set" as const }]) {
    const started = structuredClone(entry);
    Object.assign(started.sets[0], patch);
    assert.equal(ExerciseSwap.forDiscomfort(started, target), null);
  }
});

test("Catalog V3 covers all exercises in EXERCISES with zero missing IDs", () => {
  assert.equal(ALL_BIOMECH_PROFILES_V3.length, EXERCISES.length);
  for (const ex of EXERCISES) {
    assert.ok(EXERCISE_PROFILES_V3[ex.id], `Missing V3 biomechanical profile for exercise ID: ${ex.id}`);
  }
});

test("TC1: longLevers sensitivity shifts bench (shoulder sev=1) and rdl (lumbar sev=1) from modify to swap_recommended", () => {
  const shoulderLog: JointPainLog[] = [{ zone: "shoulder_anterior", severity: 1, timestamp: NOW - DAY_MS }];
  const lumbarLog: JointPainLog[] = [{ zone: "lumbar", severity: 1, timestamp: NOW - DAY_MS }];

  const benchStd = guard.evaluateExerciseSafety("bench", shoulderLog, false, NOW);
  const benchLL = guard.evaluateExerciseSafety("bench", shoulderLog, true, NOW);
  assert.equal(benchStd.action, "modify_load_tempo");
  assert.equal(benchStd.loadMultiplier, 0.85);
  assert.equal(benchLL.action, "swap_recommended");
  assert.equal(benchLL.loadMultiplier, 0.85);

  const rdlStd = guard.evaluateExerciseSafety("rdl", lumbarLog, false, NOW);
  const rdlLL = guard.evaluateExerciseSafety("rdl", lumbarLog, true, NOW);
  assert.equal(rdlStd.action, "modify_load_tempo");
  assert.equal(rdlLL.action, "swap_recommended");
});

test("TC2: Axial lumbar escalation blocks squat (140 kg, lumbar sev=1, LL=true) and computes GymInventory swap weights", () => {
  const logs: JointPainLog[] = [{ zone: "lumbar", severity: 1, timestamp: NOW - DAY_MS }];
  const safety = guard.evaluateExerciseSafety("squat", logs, true, NOW);
  assert.equal(safety.action, "block_swap_required");
  assert.equal(safety.loadMultiplier, 0);
  assert.equal(safety.optionalWarmupProtocol, "mcgill_big_3");

  const swaps = guard.recommendSwap("squat", 140, logs, true, NOW, STANDARD_GYM_INVENTORY_ADAPTER, 3);
  assert.equal(swaps.length, 3);
  const byId = new Map(swaps.map((s) => [s.targetExerciseId, s]));
  assert.ok(byId.has("bulgarian-split-squat"));
  assert.ok(byId.has("hack-squat"));
  assert.ok(byId.has("legpress"));

  assert.equal(byId.get("bulgarian-split-squat")!.estimatedWorkingWeightKg, 28);
  assert.equal(byId.get("bulgarian-split-squat")!.score, 0.712);
  assert.equal(byId.get("hack-squat")!.estimatedWorkingWeightKg, 132.5);
  assert.equal(byId.get("legpress")!.estimatedWorkingWeightKg, 220);
});

test("TC3: Inter-modal weight conversion total_external -> per_implement on bench (100 kg, shoulder sev=2, LL=true)", () => {
  const logs: JointPainLog[] = [{ zone: "shoulder_anterior", severity: 2, timestamp: NOW - DAY_MS }];
  const safety = guard.evaluateExerciseSafety("bench", logs, true, NOW);
  assert.equal(safety.action, "block_swap_required");

  const swaps = guard.recommendSwap("bench", 100, logs, true, NOW, STANDARD_GYM_INVENTORY_ADAPTER, 3);
  assert.equal(swaps[0].targetExerciseId, "flat-db-press");
  assert.equal(swaps[0].score, 0.642);
  assert.equal(swaps[0].estimatedWorkingWeightKg, 34);
  assert.equal(swaps[0].safetyAction, "modify_load_tempo");

  assert.equal(swaps[1].targetExerciseId, "incline-db");
  assert.equal(swaps[1].score, 0.415);
  assert.equal(swaps[1].estimatedWorkingWeightKg, 28);

  assert.equal(swaps[2].targetExerciseId, "pec-deck-fly");
  assert.equal(swaps[2].score, 0.3197);
  assert.equal(swaps[2].estimatedWorkingWeightKg, 55);
});

test("TC4: Family filter excludes unrelated shrugs for row-bent-bar and ranks cable swaps for skullcrusher-ez", () => {
  const lumbarLogs: JointPainLog[] = [{ zone: "lumbar", severity: 2, timestamp: NOW - DAY_MS }];
  assert.equal(guard.evaluateExerciseSafety("row-bent-bar", lumbarLogs, true, NOW).action, "block_swap_required");

  const rowSwaps = guard.recommendSwap("row-bent-bar", 90, lumbarLogs, true, NOW, STANDARD_GYM_INVENTORY_ADAPTER, 3);
  assert.equal(rowSwaps.some((s) => s.targetExerciseId.startsWith("shrug")), false);
  assert.equal(rowSwaps[0].targetExerciseId, "row-chest-supported");
  assert.equal(rowSwaps[0].score, 0.8797);
  assert.equal(rowSwaps[0].safetyAction, "allow");
  assert.equal(rowSwaps[0].estimatedWorkingWeightKg, 60);

  assert.equal(rowSwaps[1].targetExerciseId, "row-single-cable");
  assert.equal(rowSwaps[1].score, 0.75);
  assert.equal(rowSwaps[1].estimatedWorkingWeightKg, 32.5);

  assert.equal(rowSwaps[2].targetExerciseId, "pullup-assisted");
  assert.equal(rowSwaps[2].score, 0.6456);
  assert.equal(rowSwaps[2].estimatedWorkingWeightKg, 60);

  const elbowLogs: JointPainLog[] = [{ zone: "elbow", severity: 2, timestamp: NOW - DAY_MS }];
  assert.equal(guard.evaluateExerciseSafety("skullcrusher-ez", elbowLogs, true, NOW).action, "block_swap_required");

  const triSwaps = guard.recommendSwap("skullcrusher-ez", 40, elbowLogs, true, NOW, STANDARD_GYM_INVENTORY_ADAPTER, 4);
  assert.deepEqual(triSwaps.map((s) => [s.targetExerciseId, s.score, s.estimatedWorkingWeightKg]), [
    ["extension-overhead-cable", 0.666, 22.5],
    ["french-press-cable", 0.666, 22.5],
    ["extension-v-pushdown", 0.1853, 27.5],
    ["triceps-push", 0.1823, 25],
  ]);
});

test("TC5: DeloadEngine v2 S5_pain contract applies 14-day window and 24-hour episode deduplication", () => {
  const logs: JointPainLog[] = [
    { zone: "elbow", severity: 1, timestamp: NOW - 16 * DAY_MS }, // expired (>14d)
    { zone: "wrist", severity: 1, timestamp: NOW - 3 * DAY_MS },
    { zone: "knee_patellar", severity: 2, timestamp: NOW - 10 * DAY_MS },
    { zone: "knee_patellar", severity: 2, timestamp: NOW - 10 * DAY_MS + HOUR_MS }, // same episode (<24h)
    { zone: "knee_patellar", severity: 2, timestamp: NOW - 4 * DAY_MS }, // distinct episode (>=24h)
  ];

  const signal = guard.evaluateDeloadS5(logs, NOW);
  assert.deepEqual(signal, { painFlagsCount: 2, corePainRepeated: true });
});

test("TC7: Red flag isAcuteNightOrRadiating overrides severity=2 to effective severity=3 and triggers medical banner", () => {
  const logs: JointPainLog[] = [
    { zone: "knee_patellar", severity: 2, timestamp: NOW - DAY_MS, isAcuteNightOrRadiating: true },
  ];

  const legpress = guard.evaluateExerciseSafety("legpress", logs, false, NOW);
  assert.equal(legpress.action, "block_swap_required");
  assert.equal(legpress.requiresMedicalReferralBanner, true);

  const rdl = guard.evaluateExerciseSafety("rdl", logs, false, NOW);
  assert.equal(rdl.action, "allow");
  assert.equal(rdl.requiresMedicalReferralBanner, true);

  assert.deepEqual(guard.evaluateDeloadS5(logs, NOW), {
    painFlagsCount: 1,
    corePainRepeated: true,
  });
});

test("TC8: Strict JointGuard -> HypertrophyAudit safety filter never recommends shoulder-risky exercises at sev=3", () => {
  const logs: JointPainLog[] = [{ zone: "shoulder_anterior", severity: 3, timestamp: NOW - DAY_MS }];
  const week: WeeklyExerciseVolume[] = [
    { exerciseId: "squat", sets: 6 },
    { exerciseId: "dip-weighted", sets: 4 },
    { exerciseId: "leg-extension", sets: 4 },
    { exerciseId: "rdl", sets: 4 },
    { exerciseId: "legcurl-seated", sets: 4 },
    { exerciseId: "barbell-hip-thrust", sets: 4 },
    { exerciseId: "calf-legpress", sets: 4 },
    { exerciseId: "row-chest-supported", sets: 5 },
    { exerciseId: "row-single-cable", sets: 6 },
    { exerciseId: "rear-delt-fly", sets: 4 },
    { exerciseId: "curl-preacher-ez", sets: 4 },
    { exerciseId: "hammer-seated", sets: 3 },
  ];

  const report = audit.auditWeek(week, true, logs, NOW, STANDARD_GYM_INVENTORY_ADAPTER);
  assert.equal(report.jointSafetyScore, 32.7);
  // Larger volume share of an unsafe exercise increases joint penalty proportionally
  const lowVolPain = audit.auditWeek(
    [{ exerciseId: "curl-bar", sets: 3 }, { exerciseId: "squat", sets: 12 }, { exerciseId: "leg-extension", sets: 35 }],
    false,
    [{ zone: "elbow", severity: 3, timestamp: NOW - DAY_MS }],
    NOW,
  );
  const highVolPain = audit.auditWeek(
    [{ exerciseId: "curl-bar", sets: 12 }, { exerciseId: "squat", sets: 12 }, { exerciseId: "leg-extension", sets: 26 }],
    false,
    [{ zone: "elbow", severity: 3, timestamp: NOW - DAY_MS }],
    NOW,
  );
  assert.ok(highVolPain.jointSafetyScore < lowVolPain.jointSafetyScore);
  // Every single recommended exercise must be strictly JointGuard-safe (allow or modify_load_tempo)
  for (const rec of report.recommendations) {
    const check = guard.evaluateExerciseSafety(rec.addExerciseId, logs, true, NOW);
    assert.ok(
      check.action === "allow" || check.action === "modify_load_tempo",
      `Unsafe recommendation ${rec.addExerciseId} (${check.action}) leaked through HypertrophyAudit!`,
    );
  }
  assert.equal(report.recommendations[0]?.type, "joint_safety");
  assert.equal(report.recommendations[0]?.removeExerciseId, "squat");
  assert.ok(report.recommendations.some((r) => r.addExerciseId === "extension-v-pushdown"));
});

test("TC9: Calibration A — David Laid DUP v2 scores 98.7 with 100% regional coverage and zero blind spots", () => {
  const dupV2: WeeklyExerciseVolume[] = [
    { exerciseId: "squat", sets: 4 },
    { exerciseId: "hack-squat", sets: 4 },
    { exerciseId: "leg-extension", sets: 4 },
    { exerciseId: "deadlift-bar", sets: 3 },
    { exerciseId: "rdl", sets: 3 },
    { exerciseId: "legcurl-seated", sets: 4 },
    { exerciseId: "barbell-hip-thrust", sets: 3 },
    { exerciseId: "calf-standing-machine", sets: 4 },
    { exerciseId: "bench", sets: 5 },
    { exerciseId: "incline-db", sets: 4 },
    { exerciseId: "pec-deck-fly", sets: 3 },
    { exerciseId: "shoulder-press-machine", sets: 3 },
    { exerciseId: "lateral-cable-single", sets: 6 },
    { exerciseId: "extension-overhead-cable", sets: 4 },
    { exerciseId: "extension-v-pushdown", sets: 4 },
    { exerciseId: "pullup-weighted", sets: 3 },
    { exerciseId: "lat-pulldown", sets: 4 },
    { exerciseId: "row-chest-supported", sets: 5 },
    { exerciseId: "facepull-er", sets: 4 },
    { exerciseId: "curl-preacher-ez", sets: 4 },
    { exerciseId: "hammer-seated", sets: 3 },
    { exerciseId: "cable-crunch", sets: 4 },
  ];

  const report = audit.auditWeek(dupV2, true, [], NOW, STANDARD_GYM_INVENTORY_ADAPTER);
  assert.equal(report.regionalCoverageScore, 100);
  assert.equal(report.stretchStimulusShare, 54.1);
  assert.equal(report.averageSfr, 8.07);
  assert.equal(report.jointSafetyScore, 100);
  assert.equal(report.totalScore, 98.7);
  assert.equal(report.blindSpots.length, 0);
  assert.equal(report.recommendations.length, 0);
});

test("TC10: Calibration B — Naive basic routine scores 66.9 with 9 blind spots and 3 targeted fixes", () => {
  const naive: WeeklyExerciseVolume[] = [
    { exerciseId: "bench", sets: 6 },
    { exerciseId: "squat", sets: 6 },
    { exerciseId: "deadlift-bar", sets: 4 },
    { exerciseId: "curl-bar", sets: 4 },
    { exerciseId: "skullcrusher-ez", sets: 4 },
    { exerciseId: "calf-seated", sets: 4 },
  ];

  const report = audit.auditWeek(naive, true, [], NOW, STANDARD_GYM_INVENTORY_ADAPTER);
  assert.equal(report.totalScore, 66.9);
  assert.equal(report.stretchStimulusShare, 28.6);
  assert.equal(report.blindSpots.length, 9);
  assert.equal(report.recommendations.length, 3);

  assert.equal(report.recommendations[0].mode, "swap_same_cluster");
  assert.equal(report.recommendations[0].removeExerciseId, "calf-seated");
  assert.equal(report.recommendations[0].addExerciseId, "calf-legpress");
  assert.equal(report.recommendations[1].addExerciseId, "lateral-cable-single");
  assert.equal(report.recommendations[2].addExerciseId, "rear-delt-fly");
});

test("HypertrophyAudit: >70% lengthened stretch stimulus scores 100 without penalty, and deficit enables improve_sfr", () => {
  const pplHeavyStretch: WeeklyExerciseVolume[] = [
    { exerciseId: "squat", sets: 4 },
    { exerciseId: "rdl", sets: 4 },
    { exerciseId: "legcurl-seated", sets: 4 },
    { exerciseId: "incline-db", sets: 4 },
    { exerciseId: "row-chest-supported", sets: 4 },
    { exerciseId: "extension-overhead-cable", sets: 4 },
    { exerciseId: "calf-legpress", sets: 4 },
  ];
  const stretchReport = audit.auditWeek(pplHeavyStretch, false, [], NOW);
  assert.ok(stretchReport.stretchStimulusShare > 70, `Expected >70% stretch share, got ${stretchReport.stretchStimulusShare}`);
  assert.equal(stretchReport.stretchMetricScore, 100);

  const deficitLowSfr: WeeklyExerciseVolume[] = [
    { exerciseId: "squat", sets: 6 },
    { exerciseId: "leg-extension", sets: 4 },
    { exerciseId: "deadlift-bar", sets: 8 },
    { exerciseId: "row-bent-bar", sets: 8 },
    { exerciseId: "push-press", sets: 6 },
    { exerciseId: "barbell-hip-thrust", sets: 4 },
    { exerciseId: "bench", sets: 6 },
    { exerciseId: "incline-bar", sets: 4 },
    { exerciseId: "pullup-weighted", sets: 4 },
    { exerciseId: "lateral-cable-single", sets: 6 },
    { exerciseId: "rear-delt-fly", sets: 4 },
    { exerciseId: "curl-bar", sets: 4 },
    { exerciseId: "hammer-seated", sets: 3 },
    { exerciseId: "extension-overhead-cable", sets: 4 },
    { exerciseId: "extension-v-pushdown", sets: 4 },
    { exerciseId: "legcurl-seated", sets: 4 },
    { exerciseId: "calf-legpress", sets: 4 },
  ];
  const defReport = audit.auditWeek(deficitLowSfr, false, [], NOW, STANDARD_GYM_INVENTORY_ADAPTER, undefined, {
    energyStatus: "deficit",
  });
  assert.ok(defReport.recommendations.some((r) => r.type === "improve_sfr"));
});

test("HypertrophyAudit: planned routines forward deficit energy status to SFR recommendations", () => {
  const exerciseSets: WeeklyExerciseVolume[] = [
    { exerciseId: "squat", sets: 6 },
    { exerciseId: "leg-extension", sets: 4 },
    { exerciseId: "deadlift-bar", sets: 8 },
    { exerciseId: "row-bent-bar", sets: 8 },
    { exerciseId: "push-press", sets: 6 },
    { exerciseId: "barbell-hip-thrust", sets: 4 },
    { exerciseId: "bench", sets: 6 },
    { exerciseId: "incline-bar", sets: 4 },
    { exerciseId: "pullup-weighted", sets: 4 },
    { exerciseId: "lateral-cable-single", sets: 6 },
    { exerciseId: "rear-delt-fly", sets: 4 },
    { exerciseId: "curl-bar", sets: 4 },
    { exerciseId: "hammer-seated", sets: 3 },
    { exerciseId: "extension-overhead-cable", sets: 4 },
    { exerciseId: "extension-v-pushdown", sets: 4 },
    { exerciseId: "legcurl-seated", sets: 4 },
    { exerciseId: "calf-legpress", sets: 4 },
  ];
  const plan: Routine = {
    id: "deficit-plan",
    name: "Deficit plan",
    notes: "",
    days: [1],
    exercises: exerciseSets.map(({ exerciseId, sets }) => ({
      exerciseId,
      sets: Array.from({ length: sets }, (_, index) => ({
        id: `${exerciseId}-${index}`,
        weight: 0,
        reps: 8,
        rir: null,
        warmup: false,
        done: false,
      })),
    })),
    restSeconds: 120,
    progression: "double",
    repMin: 6,
    repMax: 12,
    incrementKg: 2.5,
    revision: 1,
  };

  const baseline = audit.auditRoutines([plan]);
  const deficit = audit.auditRoutines([plan], { energyStatus: "deficit" });

  assert.equal(baseline.recommendations.some((r) => r.type === "improve_sfr"), false);
  assert.equal(deficit.recommendations.some((r) => r.type === "improve_sfr"), true);
});
