import test from "node:test";
import assert from "node:assert/strict";
import { AnalyticsFacts } from "../src/domain/AnalyticsFacts";
import { VolumeLandmarksCalculator } from "../src/domain/VolumeLandmarks";
import { EXERCISES, exerciseById, makeWorkout } from "../src/lib/model";
import { MuscleParticipation } from "../src/domain/MuscleParticipation";
import { ExerciseAlternativesFinder, detectExerciseEquipment } from "../src/domain/ExerciseAlternatives";
import { PersonalRecordsCalculator } from "../src/domain/PersonalRecords";
import { TrainingVolume } from "../src/domain/TrainingVolume";
import { OneRepMaxFormulas } from "../src/domain/OneRepMaxFormulas";
import { BiomechanicsEngine } from "../src/domain/BiomechanicsEngine";
import { DeloadEngine } from "../src/domain/DeloadEngine";
import { SmartRestPlanner } from "../src/domain/SmartRestPlanner";
import { SubstitutionPolicy } from "../src/domain/SubstitutionPolicy";
import { WorkoutSetRest } from "../src/domain/WorkoutSetRest";
import { isHeavyCompoundAux } from "../src/domain/laidDupData";
import { MuscleReadiness } from "../src/domain/MuscleReadiness";
import { LaidDupPlan } from "../src/domain/LaidDupPlan";
import { TrainingProgram } from "../src/domain/TrainingProgram";
import { MachineRegistry } from "../src/domain/MachineRegistry";
import type { Workout } from "../src/lib/types";

function makeDone(
  id: string,
  date: string,
  sets: Array<{ weight: number; reps: number; rir: number | null; rom?: "full" | "shortened_partial" | "lengthened_partial" }>,
): Workout {
  const w = makeWorkout([id], [], "UTC");
  w.date = date;
  w.exercises[0].sets = sets.map((s, i) => ({
    id: `${id}-${date}-${i}`,
    weight: s.weight,
    reps: s.reps,
    rir: s.rir,
    warmup: false,
    done: true,
    ...(s.rom ? { execution: { rom: s.rom } } : {}),
  }));
  return w;
}

test("Изоляция остаётся изоляцией при смене снаряда, работе лопатки и наличии помощников", () => {
  const rest = new SmartRestPlanner();
  for (const id of ["fly-db-flat", "fly", "pec-deck-fly", "high-cable-fly", "lateral", "lateral-cable-single", "lateral-machine", "pullover-cable", "rear-delt-fly"]) {
    const ex = exerciseById(id)!;
    assert.equal(rest.classify(ex), "isolation", id);
    assert.equal(BiomechanicsEngine.loadClass(ex), "isolation", id);
    assert.equal(DeloadEngine.axialLoadMultiplier(ex), 0.15, id);
    assert.equal(isHeavyCompoundAux(id), false, id);
    assert.equal(SubstitutionPolicy.classify(exerciseById("bench"), ex, { hasOwnHistory: true }).prescriptionMode, "rir_range", id);
  }
  for (const id of ["bench", "flat-db-press", "close-grip-bench", "row-chest-supported", "facepull-er"]) {
    assert.equal(BiomechanicsEngine.loadClass(exerciseById(id)), "compound", id);
  }
  const [fly, raise, squat] = makeWorkout(["fly-db-flat", "lateral", "squat"]).exercises;
  const context = { fallbackSeconds: 120, inDeload: false };
  assert.equal(WorkoutSetRest.forSet(fly, 0, true, { ...context, nextEntry: raise }).seconds, 15);
  assert.equal(WorkoutSetRest.forSet(fly, 0, true, { ...context, nextEntry: squat }).seconds, 45);
  assert.equal(WorkoutSetRest.forSet(squat, 0, true, { ...context, nextEntry: fly }).seconds, 45);
});

test("Несколько подходов одного упражнения не доказывают, что недельная нагрузка сбалансирована", () => {
  const date = "2026-10-12";
  const bench = makeDone("bench", date, [2, 2, 2, null].map(rir => ({ weight: 70, reps: 8, rir })));
  const report = BiomechanicsEngine.analyzeWeek([bench], date, { now: new Date(`${date}T12:00:00Z`), timeZone: "UTC" });
  const summary = report.signals.find(s => s.id === "balanced-week")!;
  assert.match(summary.detail, /3 из 4/);
  assert.doesNotMatch(`${summary.title} ${summary.detail}`, /ровно|хороший баланс/i);
});

test("Охват RIR в тексте сигнала учитывает только подходы с повторами", () => {
  const holds = timedHolds();
  const bench = makeDone("bench", holds.date, [2, null, null, null].map(rir => ({ weight: 70, reps: 8, rir })));
  const report = BiomechanicsEngine.analyzeWeek([holds, bench], holds.date, { now: new Date(`${holds.date}T12:00:00Z`), timeZone: "UTC" });
  assert.equal(report.workingSets, 11);
  assert.match(report.signals.find(s => s.id === "low-rir-coverage")!.detail, /1 из 4 подходов с повторами/);
});

test("every curated chest exercise maps to an explicit chest subhead and dip-weighted uses shoulder flexion", () => {
  const chestExercises = EXERCISES.filter((e) =>
    e.muscles.some((m) => m.muscleId === "pectoralis-major" && m.role === "primary"),
  );
  assert.ok(chestExercises.length >= 10);
  for (const ex of chestExercises) {
    const roles = MuscleParticipation.roles(ex);
    const hasSubhead = roles.some(
      (r) =>
        r.role === "primary" &&
        ["pectoralis-clavicular", "pectoralis-sternal", "pectoralis-abdominal"].includes(r.muscleId),
    );
    assert.ok(hasSubhead, `${ex.id} (${ex.name}) must have a primary chest subhead`);
  }

  const dip = exerciseById("dip-weighted")!;
  assert.ok(dip.jointActions.includes("Сгибание плеча"));
  assert.ok(!dip.jointActions.includes("Разгибание плеча"));
  assert.equal(MuscleParticipation.headRole("chest-lower", dip), "primary");
  assert.equal(MuscleParticipation.headRole("chest-mid", exerciseById("pec-deck-fly")!), "primary");
  assert.equal(MuscleParticipation.headRole("chest-mid", exerciseById("fly-db-flat")!), "primary");
});

test("ExerciseAlternativesFinder uses anatomical subheads (never substring matching) and classifies equipment accurately", () => {
  assert.equal(detectExerciseEquipment(exerciseById("dip-weighted")!), "bodyweight");
  assert.equal(detectExerciseEquipment(exerciseById("pullup-weighted")!), "bodyweight");
  assert.equal(detectExerciseEquipment(exerciseById("pullup-assisted")!), "machine");

  // "Сведение в кроссовере с верхних блоков" targets LOWER chest (pectoralis-abdominal), not upper chest
  const highFly = exerciseById("high-cable-fly")!;
  const flyAlts = ExerciseAlternativesFinder.findAlternatives(highFly, EXERCISES, 4);
  const topIds = flyAlts.slice(0, 3).map((a) => a.exercise.id);
  assert.ok(
    topIds.includes("dip-weighted") || topIds.includes("fly-db-flat") || topIds.includes("pec-deck-fly"),
    `Expected lower-chest/fly alternatives, got ${topIds.join(", ")}`,
  );
  assert.notEqual(flyAlts[0].exercise.id, "incline-db", "High-to-low cable fly must not match incline press as #1");

  // Facepull targets posterior delt → rear-delt-fly must be top recommendation
  const facepull = exerciseById("facepull-er")!;
  const rearAlts = ExerciseAlternativesFinder.findAlternatives(facepull, EXERCISES, 4);
  assert.equal(rearAlts[0].exercise.id, "rear-delt-fly");
});

test("Push/Pull and Upper/Lower ratios do not misclassify deadlifts, back extensions, or core as upper-body pull", () => {
  const deadlift = makeDone("deadlift-bar", "2026-11-10", [
    { weight: 140, reps: 5, rir: 1 },
    { weight: 140, reps: 5, rir: 1 },
    { weight: 140, reps: 5, rir: 1 },
  ]);
  const crunch = makeDone("crunch", "2026-11-10", [
    { weight: 0, reps: 15, rir: 2 },
    { weight: 0, reps: 15, rir: 2 },
  ]);
  const backExt = makeDone("back-extension", "2026-11-10", [
    { weight: 0, reps: 12, rir: 2 },
  ]);

  const ratios = new PersonalRecordsCalculator([deadlift, crunch, backExt], new Date("2026-11-11T12:00:00Z")).calculateRatios("UTC");
  assert.equal(ratios.pullSets, 0, "deadlift & back-extension are posterior chain, not upper-body pulling");
  assert.equal(ratios.upperSets, 0, "deadlift, back-extension, and core do not inflate upperSets");
  assert.equal(ratios.lowerSets, 3, "deadlift counts toward lower-body sets");
});

test("Machine calibration pulleyRatio/stackRatio produces calibratedVolume alongside raw stack volume", () => {
  const w = makeDone("row", "2026-11-10", [
    { weight: 60, reps: 10, rir: 2 },
    { weight: 60, reps: 10, rir: 2 },
  ]);
  const m = MachineRegistry.create();
  m.nickname = "Блок 2:1";
  m.calibration = { pulleyRatio: 0.5, stackRatio: 1 };
  w.exercises[0].machineInstanceId = m.id;
  w.exercises[0].machineSnapshot = m;

  const rows = TrainingVolume.machines([w], { now: new Date("2026-11-11T12:00:00Z"), timeZone: "UTC" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].volume, 1200);
  assert.equal(rows[0].calibrationFactor, 0.5);
  assert.equal(rows[0].calibratedVolume, 600);
});

test("RIR-adjusted 1RM and BiomechanicsEngine accurately model RIR, rep zones, axial load, and signals", () => {
  // 100 kg × 5 @ RIR 3 ≈ 100 kg × 8 @ RIR 0 = 126.7 kg
  assert.equal(OneRepMaxFormulas.round(OneRepMaxFormulas.rirAdjustedEpley(100, 5, 3)!), 126.7);
  assert.equal(OneRepMaxFormulas.round(OneRepMaxFormulas.rirAdjustedEpley(100, 5, 0)!), OneRepMaxFormulas.round(OneRepMaxFormulas.epley(100, 5)));
  assert.equal(OneRepMaxFormulas.rirAdjustedEpley(100, 12, 5), null, "effectiveReps > 15 returns null");

  const rir0 = OneRepMaxFormulas.setEffortProfile(8, 0);
  const rir2 = OneRepMaxFormulas.setEffortProfile(8, 2);
  const rir6 = OneRepMaxFormulas.setEffortProfile(8, 6);
  assert.ok(rir0.fatigue > rir2.fatigue, "RIR 0 costs more fatigue than RIR 2");
  assert.ok(rir6.stimulus < 0.5, "RIR 6 yields low hypertrophy stimulus");

  // High failure ratio + junk volume + chest upper gap detection
  const w1 = makeDone("bench", "2026-11-10", Array.from({ length: 8 }, () => ({ weight: 80, reps: 8, rir: 0 })));
  const report = BiomechanicsEngine.analyzeWeek([w1], "2026-11-11", { now: new Date("2026-11-11T12:00:00Z"), timeZone: "UTC" });
  assert.equal(report.workingSets, 8);
  assert.equal(report.failureSets, 8);
  assert.equal(report.repZones.hypertrophy, 8);
  assert.ok(report.signals.some((s) => s.id === "high-failure-ratio"));
  assert.ok(report.signals.some((s) => s.id === "chest-upper-gap"));

  // MuscleReadiness V2 differentiates brutal failure session from light session
  const heavyChest = makeDone("bench", "2026-11-10", Array.from({ length: 10 }, () => ({ weight: 100, reps: 6, rir: 0 })));
  const readinessHeavy = MuscleReadiness.fromWorkoutsV2([heavyChest], "2026-11-11", "UTC", new Date("2026-11-11T12:00:00Z"));
  const chestHeavy = readinessHeavy.find((g) => g.id === "chest")!;
  assert.ok(chestHeavy.readinessPct < 75, "10 sets to failure yesterday leaves chest fatigued");

  const lightChest = makeDone("bench", "2026-11-10", [{ weight: 60, reps: 8, rir: 4 }]);
  const readinessLight = MuscleReadiness.fromWorkoutsV2([lightChest], "2026-11-11", "UTC", new Date("2026-11-11T12:00:00Z"));
  const chestLight = readinessLight.find((g) => g.id === "chest")!;
  assert.ok(chestLight.readinessPct > chestHeavy.readinessPct, "lighter session recovers faster than 10 sets to failure");
});

function timedHolds() {
  const w = makeDone("crunch", "2026-11-11", [0, 0, 0, 0, 6, 6, null].map(rir => ({ weight: 0, reps: 1, rir })));
  const entry = w.exercises[0];
  const base = exerciseById("crunch")!;
  entry.exerciseId = "custom:hold:1";
  entry.catalogRevision = 3;
  entry.externalDefinition = {
    ...base, id: entry.exerciseId, name: "Планка", familyId: "hold", catalogRevision: 3,
    custom: { familyId: "hold", declaredZones: ["core"] },
    primary: ["core"], secondary: ["triceps"], muscles: [],
    recording: { ...base.recording, type: "duration", e1rmEligible: false },
  };
  entry.sets = entry.sets.map(s => ({ ...s, durationSeconds: 30 }));
  return w;
}

test("timed sets keep recorded volume but never turn a stale RIR into effort, failure or a one-rep max", () => {
  const w = timedHolds();
  const options = { now: new Date(`${w.date}T12:00:00Z`), timeZone: "UTC" };
  const entry = w.exercises[0];
  entry.sets.push({ ...entry.sets[0], id: "warm", warmup: true }, { ...entry.sets[0], id: "todo", done: false });
  const before = structuredClone(w);
  const profile = BiomechanicsEngine.setProfile(entry, entry.sets[0]);
  assert.deepEqual([profile.repZone, profile.stimulus, profile.fatigueCost, profile.sfr, profile.rirAdjustedE1rm], [null, null, null, null, null]);
  assert.equal(profile.isHard || profile.isFailure || profile.isJunk, false);
  assert.equal(new AnalyticsFacts([w], { ...options, maxRir: 3 }).sets().length, 0);
  const bio = BiomechanicsEngine.analyzeWeek([w], w.date, options);
  assert.deepEqual([bio.workingSets, bio.timedSets, bio.knownRirSets, bio.unknownRirSets], [7, 7, 0, 7]);
  assert.deepEqual(bio.repZones, { strength: 0, hypertrophy: 0, endurance: 0 });
  assert.deepEqual(bio.rirBands, { high: 0, moderate: 0, light: 0, unknown: 7 });
  assert.deepEqual([bio.hardSets, bio.failureSets, bio.junkSets, bio.signals.length], [0, 0, 0, 0]);
  assert.deepEqual([bio.effectiveSetsTotal, bio.avgRir, bio.avgSfr], [null, null, null]);
  const volume = VolumeLandmarksCalculator.assessWeek([w], w.date, options);
  for (const [muscle, sets] of [["core", 7], ["triceps", 3.5]] as const) {
    const zone = bio.zones.find(z => z.muscle === muscle)!;
    assert.deepEqual([zone.timedSets, zone.knownRirSets, zone.unknownRirSets, zone.avgRir, zone.effectiveSets], [7, 0, 7, null, null]);
    const assessed = volume.assessments.find(a => a.muscle === muscle)!;
    assert.deepEqual([assessed.actualSets, assessed.knownHardSets], [sets, 0]);
  }
  assert.deepEqual(w, before);
});

test("timed rows neither dilute effort signals nor mask missing RIR in repetition sets", () => {
  const w = timedHolds();
  const bench = makeDone("bench", w.date, [0, 0, 0, 0, null].map(rir => ({ weight: 70, reps: 8, rir })));
  const options = { now: new Date(`${w.date}T12:00:00Z`), timeZone: "UTC" };
  const reps = BiomechanicsEngine.analyzeWeek([bench], w.date, options);
  const mixed = BiomechanicsEngine.analyzeWeek([w, bench], w.date, options);
  assert.deepEqual([mixed.workingSets, mixed.timedSets, mixed.knownRirSets, mixed.unknownRirSets], [12, 7, 4, 8]);
  assert.deepEqual([mixed.effectiveSetsTotal, mixed.avgSfr, mixed.avgRir], [reps.effectiveSetsTotal, reps.avgSfr, reps.avgRir]);
  assert.equal(mixed.failureSets, 4);
  assert.match(mixed.signals.find(s => s.id === "high-failure-ratio")!.detail, /Без RIR: 1\./);
});

test("a saved duration still prevents a phantom single when the recording type is missing", () => {
  const w = makeDone("bench", "2026-11-11", [{ weight: 70, reps: 1, rir: 0 }]);
  const entry = w.exercises[0];
  assert.equal(BiomechanicsEngine.setProfile(entry, entry.sets[0]).rirAdjustedE1rm, 70);
  const withSeconds = { ...entry.sets[0], durationSeconds: 30 };
  const timed = BiomechanicsEngine.setProfile(entry, withSeconds);
  assert.deepEqual([timed.repZone, timed.rirAdjustedE1rm, timed.stimulus, timed.isFailure], [null, null, null, false]);
  const bench = exerciseById("bench")!;
  const explicitReps = BiomechanicsEngine.setProfile(entry, withSeconds, {
    ...bench, recording: { ...bench.recording, type: "reps" },
  });
  assert.deepEqual([explicitReps.repZone, explicitReps.rirAdjustedE1rm, explicitReps.isFailure], ["strength", 70, true]);
});

test("David Laid DUP updates wave-aux reps across weeks, excludes partial ROM from 1RM estimate, and audits axial load", () => {
  const maxes = { squat: 120, bench: 100, deadlift: 160, ohp: 70 };
  const cycle = LaidDupPlan.routines({ maxes, extras: true, light: false, startMonday: "2026-11-09" });
  const push1 = cycle.find((r) => r.periodization!.day === "push1")!;

  // Week 1 Push 1: complete push-press 3 × 4 @ 60 kg
  const w1 = new TrainingProgram(push1).start([], "UTC", "2026-11-10");
  const pp1 = w1.exercises.find((e) => e.exerciseId === "push-press")!;
  pp1.sets.forEach((s) => {
    s.weight = 60;
    s.reps = 4;
    s.done = true;
  });
  w1.date = "2026-11-10";

  // Week 2 Push 1: wave target for push-press is now 8 reps (not 4 from Week 1!)
  const w2 = new TrainingProgram(push1).start([w1], "UTC", "2026-11-17");
  const pp2 = w2.exercises.find((e) => e.exerciseId === "push-press")!;
  assert.equal(pp2.repMin, 8);
  assert.equal(pp2.repMax, 8);
  assert.deepEqual(pp2.sets.map((s) => s.reps), [8, 8, 8]);
  assert.match(pp2.progressionNote!, /Волна недели: 3 × 8/);

  // Partial ROM set must not corrupt full-ROM 1RM estimate (canonical Anchored Exponential)
  const partialSquat = makeDone("squat", "2026-11-12", [{ weight: 180, reps: 5, rir: 1, rom: "shortened_partial" }]);
  const fullSquat = makeDone("squat", "2026-11-12", [{ weight: 110, reps: 5, rir: 1, rom: "full" }]);
  assert.equal(LaidDupPlan.estimate([partialSquat], "squat"), null);
  assert.equal(LaidDupPlan.estimate([partialSquat, fullSquat], "squat"), 127.4);

  // Deduplication keeps latest revision of a workout
  const badRev = makeDone("bench", "2026-11-12", [{ weight: 250, reps: 5, rir: 0 }]);
  badRev.id = "same-workout";
  badRev.revision = 1;
  const fixedRev = makeDone("bench", "2026-11-12", [{ weight: 90, reps: 5, rir: 1 }]);
  fixedRev.id = "same-workout";
  fixedRev.revision = 2;
  assert.equal(LaidDupPlan.estimate([badRev, fixedRev], "bench"), 104.3);

  // Audit flags pull-before-legs in classic 6x1 (Pull 1 Wed → Legs 2 Thu)
  const audit = BiomechanicsEngine.auditLaidCycle(cycle, [], "2026-11-12");
  assert.ok(audit.weeklyAxialSets >= 30);
  assert.ok(audit.pullBeforeLegsPairs.length >= 1);
  assert.ok(audit.topSetFeedback.some((s) => s.id === "laid-pull-before-legs"));

  // V2 provenance & rirCoverageLow & unified axial t-bar-row
  assert.equal(BiomechanicsEngine.loadClass(exerciseById("t-bar-row")), "axial_compound");
  const unmarkedV2 = makeDone("squat", "2026-11-10", Array.from({ length: 6 }, () => ({ weight: 120, reps: 5, rir: 0 })));
  for (const s of unmarkedV2.exercises[0].sets) s.laidV2 = {};
  const bioLow = BiomechanicsEngine.analyzeWeek([unmarkedV2], "2026-11-11", {
    now: new Date("2026-11-11T12:00:00Z"),
    timeZone: "UTC",
  });
  assert.equal(bioLow.failureSets, 0);
  assert.equal(bioLow.unknownRirSets, 6);
  assert.equal(bioLow.rirCoverageLow, true);
  assert.ok(bioLow.signals.some((s) => s.id === "low-rir-coverage"));
  assert.ok(!bioLow.signals.some((s) => s.id === "balanced-week"));

  // low-rir-coverage signal stays visible even when another signal (e.g. chest-upper-gap) also triggers
  const flatBenchLowRir = makeDone(
    "bench",
    "2026-11-10",
    Array.from({ length: 8 }, () => ({ weight: 80, reps: 8, rir: null })),
  );
  const bioMixed = BiomechanicsEngine.analyzeWeek([flatBenchLowRir], "2026-11-11", {
    now: new Date("2026-11-11T12:00:00Z"),
    timeZone: "UTC",
  });
  assert.ok(bioMixed.signals.some((s) => s.id === "chest-upper-gap"));
  assert.ok(bioMixed.signals.some((s) => s.id === "low-rir-coverage"));
});
