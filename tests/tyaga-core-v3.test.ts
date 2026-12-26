import test from "node:test";
import assert from "node:assert/strict";
import { OneRepMaxFormulas } from "../src/domain/OneRepMaxFormulas";
import { MuscleTaxonomy } from "../src/domain/MuscleTaxonomy";
import { SessionTelemetry } from "../src/domain/SessionTelemetry";
import { WorkoutRestTimer } from "../src/domain/WorkoutRestTimer";
import { IntraSessionAutoregulator } from "../src/domain/IntraSessionAutoregulator";
import { BodyweightStrengthCouplingEngine } from "../src/domain/BodyweightStrengthCoupling";
import {
  ConflictArbiter,
  type ArbiterPriority,
  type CandidateRecommendation,
  type RecommendationDomain,
} from "../src/domain/ConflictArbiter";
import {
  buildUnifiedAthleteState,
  continuousEnergyCapacityMultiplier,
  detectEdemaWaterMaskDates,
} from "../src/domain/UnifiedAthleteState";
import { AdaptiveNutritionEngine, type DailyNutritionLog } from "../src/domain/AdaptiveNutritionEngine";
import { DeloadEngine } from "../src/domain/DeloadEngine";
import { ProgressionEngine } from "../src/domain/ProgressionEngine";
import { SupplementsStore, type SupplementsState } from "../src/domain/Supplements";
import { addCalendarDays } from "../src/lib/calendar";
import { exerciseById, makeWorkout, repeatWorkout } from "../src/lib/model";
import { newDraft } from "../src/lib/draft";
import type { BodyweightEntry } from "../src/domain/BodyweightTracker";
import type { SetKind, SetTiming, Workout } from "../src/lib/types";

function makeSetTiming(completedAtMs: number, overrides?: Partial<SetTiming>): SetTiming {
  return {
    startedAtMs: null,
    completedAtMs,
    estimatedWorkSec: 30,
    plannedRestSec: 135,
    localRestSec: null,
    systemicRestSec: null,
    effectiveRestSec: null,
    overtimeSec: 0,
    restRatio: null,
    restClass: "normal",
    reliability: "passive_reliable",
    restConfidence: 1.0,
    idleGapTrimmedSec: 0,
    userOverrodeIdleAsRest: false,
    ...overrides,
  };
}

function makeBw(id: string, date: string, weightKg: number): BodyweightEntry {
  return { id, date, weightKg, createdAt: Date.parse(`${date}T08:00:00.000Z`) };
}

function makeTimedSession(
  id: string,
  date: string,
  entries: Array<{
    exerciseId: string;
    supersetId?: string;
    sets: Array<{
      weight: number;
      reps: number;
      rir: number | null;
      warmup?: boolean;
      kind?: SetKind;
      completedAtMs?: number;
      restConfidence?: number;
    }>;
  }>,
): Workout {
  const w = makeWorkout(
    entries.map((e) => e.exerciseId),
    [],
    "UTC",
  );
  w.id = id;
  w.date = date;
  w.createdAt = `${date}T10:00:00.000Z`;
  w.updatedAt = `${date}T11:00:00.000Z`;
  w.exercises = w.exercises.map((ex, idx) => ({
    ...ex,
    ...(entries[idx].supersetId ? { supersetId: entries[idx].supersetId } : {}),
    sets: entries[idx].sets.map((s, si) => ({
      id: `${id}-${idx}-${si}`,
      weight: s.weight,
      reps: s.reps,
      rir: s.rir,
      warmup: Boolean(s.warmup || s.kind === "warmup" || s.kind === "reactivation"),
      ...(s.kind ? { kind: s.kind } : {}),
      done: true,
      ...(s.completedAtMs !== undefined || s.restConfidence !== undefined
        ? {
            timing: makeSetTiming(s.completedAtMs ?? Date.parse(`${date}T10:00:00.000Z`) + si * 180_000, {
              ...(s.restConfidence !== undefined ? { restConfidence: s.restConfidence } : {}),
            }),
          }
        : {}),
    })),
  }));
  return w;
}

// ============================================================================
// 1. CANONICAL 1RM, EFFORT PROFILE, BODYWEIGHT SCALING & ALLOMETRIC STRENGTH
// ============================================================================

test("v3 Canonical 1RM: anchored exponential hits 100.0 at n=1, monotonic, calibrated at n=5 & n=10", () => {
  assert.equal(OneRepMaxFormulas.anchoredE1rm(100, 1), 100);
  assert.equal(OneRepMaxFormulas.smoothE1rm(100, 1), 100);

  const pct5 = OneRepMaxFormulas.anchoredRetention(5);
  const pct10 = OneRepMaxFormulas.anchoredRetention(10);
  assert.ok(pct5 > 85.5 && pct5 < 87.2, `Expected ~86.3% at 5RM, got ${pct5}`);
  assert.ok(pct10 > 72.5 && pct10 < 74.5, `Expected ~73.4% at 10RM, got ${pct10}`);

  let prev = OneRepMaxFormulas.anchoredE1rm(100, 1);
  for (let n = 2; n <= 20; n++) {
    const cur = OneRepMaxFormulas.anchoredE1rm(100, n);
    assert.ok(cur > prev, `Expected strictly increasing e1RM at n=${n}`);
    prev = cur;
  }
});

test("v3 estimateV2: sharp cRir(4)=0.25, cRir(5)=0, null=0.5, effectiveReps>15 excluded, k_bm bodyweight scaling", () => {
  const base = {
    weight: 100,
    reps: 5,
    loadMode: "total_external" as const,
    currentBodyweightKg: 80,
    isWarmup: false,
    e1rmEligible: true,
  };
  assert.equal(OneRepMaxFormulas.estimateV2({ ...base, rir: 1 }).confidence, 1.0);
  assert.equal(OneRepMaxFormulas.estimateV2({ ...base, rir: 3 }).confidence, 0.85);
  assert.equal(OneRepMaxFormulas.estimateV2({ ...base, rir: 4 }).confidence, 0.25);
  assert.equal(OneRepMaxFormulas.estimateV2({ ...base, rir: 5 }).confidence, 0);
  assert.equal(OneRepMaxFormulas.estimateV2({ ...base, rir: 5 }).isExcludedFromTrend, true);
  assert.equal(OneRepMaxFormulas.estimateV2({ ...base, rir: null }).confidence, 0.5);

  // R_tot = 16 > 15 excluded
  const highRep = OneRepMaxFormulas.estimateV2({ ...base, reps: 14, rir: 2 });
  assert.equal(highRep.isExcludedFromTrend, true);
  assert.equal(highRep.e1rm, 0);

  // Bodyweight pushup k_bm = 0.72 vs pullup k_bm = 1.0
  const kPushup = OneRepMaxFormulas.bodyweightLoadFactor("pushup");
  const kPullup = OneRepMaxFormulas.bodyweightLoadFactor("pullup");
  assert.equal(kPushup, 0.72);
  assert.equal(kPullup, 1.0);
  const effPushup = OneRepMaxFormulas.effectiveLoadKg({
    weight: 10,
    loadMode: "added_bodyweight",
    bodyweightTrendKg: 80,
    exerciseId: "pushup",
  });
  assert.equal(effPushup, 67.6);

  // Allometric BW^(2/3) scaling
  const allo80 = OneRepMaxFormulas.allometricStrength(120, 80);
  const allo76 = OneRepMaxFormulas.allometricStrength(120, 76);
  assert.ok(allo80 !== null && allo76 !== null && allo76 > allo80, "Holding absolute strength while losing BW must increase allometric strength");
});

test("v3 setEffortProfile: <=4 reps 1.15x penalty applies ONLY at RIR <= 1, not RIR 2-3", () => {
  const heavyNearFail = OneRepMaxFormulas.setEffortProfile(3, 1);
  const heavyModerate = OneRepMaxFormulas.setEffortProfile(3, 2);
  const sixRepsModerate = OneRepMaxFormulas.setEffortProfile(6, 2);
  assert.ok(heavyNearFail.fatigue > heavyModerate.fatigue * 1.15);
  assert.equal(heavyModerate.fatigue, sixRepsModerate.fatigue);
});

// ============================================================================
// 2. REST-PERFORMANCE PHYSICS, SESSION TELEMETRY & AUTOREGULATOR V3
// ============================================================================

test("v3 Rest physics: predictRestDrop matches Willardson/Miranda bench 8RM @ RIR 0 calibration", () => {
  const drop60vs180 = SessionTelemetry.predictRestDrop({
    tier: "compound",
    actualRestSec: 60,
    plannedRestSec: 180,
    baseReps: 8,
    prevRir: 0,
    setNumber: 2,
  });
  assert.ok(drop60vs180.expectedRepDrop < -1.4 && drop60vs180.expectedRepDrop > -2.3, `got ${drop60vs180.expectedRepDrop}`);

  const drop60vs120 = SessionTelemetry.predictRestDrop({
    tier: "compound",
    actualRestSec: 60,
    plannedRestSec: 120,
    baseReps: 8,
    prevRir: 0,
    setNumber: 2,
  });
  assert.ok(drop60vs120.expectedRepDrop < -0.9 && drop60vs120.expectedRepDrop > -1.65, `got ${drop60vs120.expectedRepDrop}`);
});

test("v3 IntraSessionAutoregulator.evaluateV3: short rest suppresses Stop-Set & suggests +Δt_add; super_long blocks bump; cold_gap blocks drop", () => {
  // Short rest (r = 75/135 = 0.556) with expected drop (8 -> 6 reps = -5.1% e1RM) -> NO load drop, NO Stop-Set, suggests +75..90s
  const shortRes = IntraSessionAutoregulator.evaluateV3({
    exerciseId: "bench",
    isCompoundAxial: false,
    plannedWeight: 80,
    targetReps: 8,
    targetRIR: 1,
    actualReps: 6,
    actualRIR: 1,
    remainingSetsCount: 3,
    setNumber: 2,
    tier: "compound",
    actualRestSec: 75,
    plannedRestSec: 135,
    restClass: "short",
    prevRIR: 1,
    baseWeight: 80,
    baseReps: 8,
    baseRIR: 1,
  });
  assert.equal(shortRes.status, "short_rest");
  assert.equal(shortRes.loadDropPct, 0);
  assert.equal(shortRes.dropLastSet, false);
  assert.equal(shortRes.adjustedWeight, 80);
  assert.equal(shortRes.restConfidence, 0.25);
  assert.ok((shortRes.extraRestSec ?? 0) >= 60 && (shortRes.extraRestSec ?? 0) <= 105);
  assert.ok(shortRes.rushAlternative && shortRes.rushAlternative.label.length > 0);

  // Super-long rest (r = 300/135 = 2.22) with big jump -> Super-Rest Guard suppresses weight bump
  const superLong = IntraSessionAutoregulator.evaluateV3({
    exerciseId: "bench",
    isCompoundAxial: false,
    plannedWeight: 80,
    targetReps: 8,
    targetRIR: 2,
    actualReps: 11,
    actualRIR: 3,
    remainingSetsCount: 2,
    setNumber: 2,
    tier: "compound",
    actualRestSec: 300,
    plannedRestSec: 135,
    restClass: "super_long",
    baseWeight: 80,
    baseReps: 8,
    baseRIR: 2,
  });
  assert.equal(superLong.status, "super_long_guard");
  assert.equal(superLong.adjustedWeight, 80);
  assert.equal(superLong.restConfidence, 0.55);

  // Cold gap (18 min = 1080s) with drop -> NO load drop, NO Stop-Set
  const coldGap = IntraSessionAutoregulator.evaluateV3({
    exerciseId: "squat",
    isCompoundAxial: true,
    plannedWeight: 100,
    targetReps: 6,
    targetRIR: 2,
    actualReps: 4,
    actualRIR: 1,
    remainingSetsCount: 2,
    setNumber: 2,
    tier: "heavy_axial",
    actualRestSec: 1080,
    plannedRestSec: 195,
    restClass: "cold_gap",
    baseWeight: 100,
    baseReps: 6,
    baseRIR: 2,
  });
  assert.equal(coldGap.status, "cold_gap");
  assert.equal(coldGap.loadDropPct, 0);
  assert.equal(coldGap.dropLastSet, false);
  assert.equal(coldGap.restConfidence, 0.3);

  // Null RIR: must NOT fabricate RIR=0.5 (stays inside widened -4.5% deadzone for 1-rep dip)
  const nullRir = IntraSessionAutoregulator.evaluateV3({
    exerciseId: "bench",
    isCompoundAxial: false,
    plannedWeight: 80,
    targetReps: 8,
    targetRIR: 2,
    actualReps: 7,
    actualRIR: null,
    remainingSetsCount: 2,
    setNumber: 1,
    tier: "compound",
  });
  assert.equal(nullRir.shouldNotify, false);
  assert.equal(nullRir.dropLastSet, false);
});

test("v3 SessionTelemetry: exact 4-part additivity, 17-min auto-idle with reversible override, tail trim, reload invariance", () => {
  const t0 = Date.parse("2026-11-10T10:00:00.000Z");
  // Set 1 done at +2:00, Set 2 done at +4:45 (normal ~2:15 rest), Set 3 done at +22:15 (17.5 min chat gap!), finish at +30:15 (8 min tail idle)
  const workout = makeTimedSession("s-idle", "2026-11-10", [
    {
      exerciseId: "bench",
      sets: [
        { weight: 80, reps: 8, rir: 2, completedAtMs: t0 + 120_000 },
        { weight: 80, reps: 8, rir: 2, completedAtMs: t0 + 285_000 },
        { weight: 80, reps: 8, rir: 2, completedAtMs: t0 + 1_335_000 },
      ],
    },
  ]);

  const finishMs = t0 + 1_815_000;
  const run1 = SessionTelemetry.computeSessionTiming(workout, {
    sessionStartedAtMs: t0,
    sessionFinishedAtMs: finishMs,
    bodyweightTrendKg: 80,
  });
  const run2 = SessionTelemetry.computeSessionTiming(workout, {
    sessionStartedAtMs: t0,
    sessionFinishedAtMs: finishMs,
    bodyweightTrendKg: 80,
  });
  assert.deepEqual(run1.summary, run2.summary);

  const s = run1.summary!;
  assert.equal(s.wallClockSec, s.workSec + s.restSec + s.idlePauseSec + s.tailIdleSec);
  assert.equal(s.activeWorkoutSec, s.workSec + s.restSec);
  assert.ok(s.idlePauseSec >= 600, `Expected >=10 min auto idle, got ${s.idlePauseSec}s`);
  assert.ok(s.tailIdleSec >= 240, `Expected tail idle trim >4 min, got ${s.tailIdleSec}s`);
  assert.equal(s.idleSegments.length, 1);

  // Reversible undo: override the 17-min gap to count as rest
  const set3Id = workout.exercises[0].sets[2].id;
  const overridden = SessionTelemetry.computeSessionTiming(workout, {
    sessionStartedAtMs: t0,
    sessionFinishedAtMs: finishMs,
    bodyweightTrendKg: 80,
    idleOverrides: { [set3Id]: true },
  });
  const so = overridden.summary!;
  assert.equal(so.wallClockSec, so.workSec + so.restSec + so.idlePauseSec + so.tailIdleSec);
  assert.equal(so.idlePauseSec, 0);
  assert.ok(so.restSec > s.restSec + 600);
});

test("v3 SessionTelemetry: invalid_batch detector, superset overlap local/systemic rest, reactivation & personalized ETA", () => {
  const t0 = Date.parse("2026-11-10T10:00:00.000Z");
  const batchWorkout = makeTimedSession("s-batch", "2026-11-10", [
    {
      exerciseId: "bench",
      sets: [
        { weight: 80, reps: 8, rir: 2, completedAtMs: t0 + 60_000 },
        { weight: 80, reps: 8, rir: 2, completedAtMs: t0 + 65_000 },
        { weight: 80, reps: 8, rir: 2, completedAtMs: t0 + 70_000 },
      ],
    },
  ]);
  const batchRes = SessionTelemetry.computeSessionTiming(batchWorkout, {
    sessionStartedAtMs: t0,
    sessionFinishedAtMs: t0 + 90_000,
  });
  assert.equal(batchRes.exercises[0].sets[1].timing?.reliability, "invalid_batch");
  assert.equal(batchRes.exercises[0].sets[2].timing?.restClass, "unknown");
  assert.equal(batchRes.exercises[0].sets[2].timing?.effectiveRestSec, null);
  assert.equal(batchRes.exercises[0].sets[2].timing?.restConfidence, 0.7);

  // MuscleTaxonomy directed overlap: bench vs chest incline (high) vs row-chest-supported (low antagonist)
  const bench = exerciseById("bench");
  const incline = exerciseById("incline-db");
  const row = exerciseById("row-chest-supported");
  const highOverlap = MuscleTaxonomy.directedOverlap(bench, incline);
  const lowOverlap = MuscleTaxonomy.directedOverlap(bench, row);
  assert.ok(highOverlap > 0.5, `Expected bench->incline overlap > 0.5, got ${highOverlap}`);
  assert.ok(lowOverlap < 0.25, `Expected bench->row overlap < 0.25, got ${lowOverlap}`);

  // Superset A1 (bench) -> A2 (row) -> A1 (bench): localRestSec > systemicRestSec
  const ssWorkout = makeTimedSession("s-ss", "2026-11-10", [
    {
      exerciseId: "bench",
      supersetId: "A",
      sets: [
        { weight: 80, reps: 8, rir: 2, completedAtMs: t0 + 60_000 },
        { weight: 80, reps: 8, rir: 2, completedAtMs: t0 + 250_000 },
      ],
    },
    {
      exerciseId: "row-chest-supported",
      supersetId: "A",
      sets: [{ weight: 60, reps: 10, rir: 2, completedAtMs: t0 + 155_000 }],
    },
  ]);
  const ssRes = SessionTelemetry.computeSessionTiming(ssWorkout, {
    sessionStartedAtMs: t0,
    sessionFinishedAtMs: t0 + 260_000,
  });
  const benchSet2Timing = ssRes.exercises[0].sets[1].timing!;
  assert.ok((benchSet2Timing.localRestSec ?? 0) > (benchSet2Timing.systemicRestSec ?? 0) + 50);

  // Reactivation check after 18 min gap before heavy squat (>=80% 1RM / <=6 reps) and bodyweight pullups
  const react = SessionTelemetry.checkReactivation({
    gapSec: 18 * 60,
    nextExercise: exerciseById("squat"),
    nextSet: { weight: 120, reps: 5, warmup: false },
    estimated1RmKg: 145,
  });
  assert.ok(react !== null && react.recommended);
  assert.ok(react.suggestedWeightKg >= 75 && react.suggestedWeightKg <= 82.5);

  const bwReact = SessionTelemetry.checkReactivation({
    gapSec: 18 * 60,
    nextExercise: exerciseById("pullup"),
    nextSet: { weight: 0, reps: 5, warmup: false },
  });
  assert.ok(bwReact !== null && bwReact.recommended && bwReact.suggestedWeightKg === 0);

  // repeatWorkout strips timing, reactivation sets, and droppedBy
  const timedWithReact = makeTimedSession("s-rep", "2026-11-10", [
    {
      exerciseId: "bench",
      sets: [
        { weight: 60, reps: 3, rir: null, warmup: true, kind: "reactivation", completedAtMs: t0 + 30_000 },
        { weight: 80, reps: 8, rir: 2, completedAtMs: t0 + 90_000 },
      ],
    },
  ]);
  timedWithReact.exercises[0].sets[1].droppedBy = "stop_set";
  const repeated = repeatWorkout(timedWithReact, "UTC");
  assert.equal(repeated.sessionTiming, undefined);
  assert.equal(repeated.exercises[0].sets.length, 1);
  assert.equal(repeated.exercises[0].sets[0].timing, undefined);
  assert.equal(repeated.exercises[0].sets[0].droppedBy, undefined);

  // Personalized ETA responds to superset discount
  const regularEta = SessionTelemetry.estimateWorkoutDuration(
    ssWorkout.exercises.map((e) => ({ ...e, supersetId: undefined })),
    { userRestFactor: 1.0, userTransitionSec: 110 },
  );
  const ssEta = SessionTelemetry.estimateWorkoutDuration(ssWorkout.exercises, {
    userRestFactor: 1.0,
    userTransitionSec: 110,
  });
  assert.ok(ssEta.expectedSec < regularEta.expectedSec);
});

test("v3 WorkoutRestTimer: overtime transitions countdown -> overtime_mild -> overtime_long -> idle_detected", () => {
  const t0 = 1_000_000;
  let draft = newDraft(makeWorkout(["bench"], [], "UTC"), false, t0);
  draft = WorkoutRestTimer.start(draft, 120, t0);
  assert.equal(WorkoutRestTimer.phase(draft, t0 + 60_000), "countdown");
  assert.equal(WorkoutRestTimer.overtime(draft, t0 + 60_000), 0);
  assert.equal(WorkoutRestTimer.phase(draft, t0 + 140_000), "overtime_mild");
  assert.equal(WorkoutRestTimer.overtime(draft, t0 + 140_000), 20);
  assert.equal(WorkoutRestTimer.phase(draft, t0 + 200_000), "overtime_long");
  assert.equal(WorkoutRestTimer.phase(draft, t0 + 400_000), "idle_detected");
});

// ============================================================================
// 3. BODYWEIGHT × STRENGTH COUPLING (Q1–Q10) & DEFICIT-AWARE PLATEAU/DELOAD
// ============================================================================

test("v3 BodyweightStrengthCoupling: Q6 optimal cut suppresses false plateau, Q8 triggers diet break + volume cut, Q1/Q4/Q10 classify cleanly", () => {
  const today = "2026-11-28";
  const nutEngine = new AdaptiveNutritionEngine();

  const buildTrend = (startKg: number, weeklyKgDelta: number) => {
    const entries: BodyweightEntry[] = [];
    for (let d = 56; d >= 0; d -= 2) {
      const date = addCalendarDays(today, -d);
      const weeksElapsed = (56 - d) / 7;
      entries.push(makeBw(`bw-${d}`, date, Math.round((startKg + weeklyKgDelta * weeksElapsed) * 10) / 10));
    }
    return nutEngine.tdeeEstimator.computeTrendWeight(entries);
  };

  const buildHistory = (startBench: number, endBench: number, rir = 2): Workout[] => {
    const out: Workout[] = [];
    const totalSessions = 10;
    for (let i = 0; i < totalSessions; i++) {
      const daysAgo = 42 - Math.round((i / (totalSessions - 1)) * 40);
      const frac = i / (totalSessions - 1);
      const benchW = Math.round((startBench + (endBench - startBench) * frac) * 2) / 2;
      const squatW = Math.round((startBench * 1.25 + (endBench - startBench) * 1.25 * frac) * 2) / 2;
      out.push(
        makeTimedSession(`hist-${i}`, addCalendarDays(today, -daysAgo), [
          { exerciseId: "bench", sets: Array.from({ length: 4 }, () => ({ weight: benchW, reps: 6, rir })) },
          { exerciseId: "squat", sets: Array.from({ length: 4 }, () => ({ weight: squatW, reps: 6, rir })) },
        ]),
      );
    }
    return out;
  };

  // Q6: Slow cut (-0.5%/wk = -0.45 kg/wk from 82 kg) + held strength (90 -> 90 kg) -> Q6_optimal_cut, suppresses false plateau
  const q6 = BodyweightStrengthCouplingEngine.analyze({
    workouts: buildHistory(90, 90, 2),
    trendSeries: buildTrend(82, -0.45),
    today,
    adherence4w: 0.9,
    ewmaMaxRatio: 0.7,
    goalMode: "cut",
  });
  assert.equal(q6.shortTerm.quadrant, "Q6_optimal_cut");
  assert.equal(q6.suppressFalseCutPlateau, true);
  assert.ok((q6.shortTerm.allometricStrengthDeltaPct ?? 0) > 1.0);

  // ProgressionEngine.detectPlateau suppresses false plateau when losing BW while holding e1RM on deficit
  const cutPlateau = ProgressionEngine.detectPlateau({
    sessions: [
      { date: "2026-10-15", bestE1rm: 112, confidence: 1, avgRir: 1, missedTarget: true },
      { date: "2026-10-25", bestE1rm: 112, confidence: 1, avgRir: 1, missedTarget: true },
      { date: "2026-11-05", bestE1rm: 112, confidence: 1, avgRir: 1, missedTarget: true },
      { date: "2026-11-15", bestE1rm: 112, confidence: 1, avgRir: 1, missedTarget: true },
      { date: "2026-11-25", bestE1rm: 112, confidence: 1, avgRir: 1, missedTarget: true },
    ],
    isCoreOrDupFixed: true,
    weeksInCurrentVariant: 8,
    currentRepRange: [6, 8],
    loadMode: "total_external",
    globalDeloadRecommended: false,
    energyPhase: "deficit",
    allometricGrowthPct: 2.1,
  });
  assert.equal(cutPlateau.isPlateau, false);
  assert.equal(cutPlateau.protocol, "none");

  // Q8: Fast loss (-1.3%/wk = -1.05 kg/wk) + dropping strength (90 -> 82 kg) -> Q8_ffm_or_reds_risk
  const q8 = BodyweightStrengthCouplingEngine.analyze({
    workouts: buildHistory(90, 82, 1),
    trendSeries: buildTrend(84, -1.05),
    today,
    adherence4w: 0.9,
    ewmaMaxRatio: 0.88,
    goalMode: "cut",
  });
  assert.equal(q8.shortTerm.quadrant, "Q8_ffm_or_reds_risk");
  assert.equal(q8.recommendDietBreak, true);
  assert.equal(q8.recommendVolumeCutKeepIntensity, true);

  // Q1: Stable BW + growing strength (85 -> 92.5 kg)
  const q1 = BodyweightStrengthCouplingEngine.analyze({
    workouts: buildHistory(85, 92.5, 2),
    trendSeries: buildTrend(80, 0),
    today,
    adherence4w: 0.9,
    ewmaMaxRatio: 0.65,
    goalMode: "recomp",
  });
  assert.equal(q1.shortTerm.quadrant, "Q1_recomp_or_neural");

  // Q4: Stable BW + flat strength + high EWMA fatigue
  const q4 = BodyweightStrengthCouplingEngine.analyze({
    workouts: buildHistory(90, 90, 1),
    trendSeries: buildTrend(80, 0),
    today,
    adherence4w: 0.9,
    ewmaMaxRatio: 0.92,
    goalMode: "maintenance",
  });
  assert.equal(q4.shortTerm.quadrant, "Q4_accumulated_fatigue");

  // Q10: Fast gain (+0.7%/wk = +0.55 kg/wk) + flat strength + waist up
  const q10 = BodyweightStrengthCouplingEngine.analyze({
    workouts: buildHistory(90, 90, 2),
    trendSeries: buildTrend(78, 0.55),
    measurements: [
      { date: addCalendarDays(today, -40), waistCm: 82 },
      { date: addCalendarDays(today, -20), waistCm: 84 },
      { date: addCalendarDays(today, -2), waistCm: 86 },
    ],
    today,
    adherence4w: 0.9,
    ewmaMaxRatio: 0.6,
    goalMode: "lean_bulk",
  });
  assert.equal(q10.shortTerm.quadrant, "Q10_excess_fat_gain");
});

test("v3 DeloadEngine: ignores short-rest sets (c_rest < 0.7) in S1/S4 & uses continuous kEnergy", () => {
  const today = "2026-11-26";
  const history: Workout[] = [
    makeTimedSession("d1", "2026-11-05", [{ exerciseId: "squat", sets: [{ weight: 100, reps: 5, rir: 1, restConfidence: 1.0 }] }]),
    makeTimedSession("d2", "2026-11-10", [{ exerciseId: "squat", sets: [{ weight: 100, reps: 5, rir: 1, restConfidence: 1.0 }] }]),
    makeTimedSession("d3", "2026-11-15", [{ exerciseId: "squat", sets: [{ weight: 100, reps: 5, rir: 1, restConfidence: 1.0 }] }]),
    makeTimedSession("d4", "2026-11-24", [{ exerciseId: "squat", sets: [{ weight: 82, reps: 5, rir: 1, restConfidence: 0.25 }] }]),
  ];
  const ev = DeloadEngine.evaluateV2(history, { today, timeZone: "UTC", dailyBalanceKcal: -300 });
  assert.equal(ev.triggeredSignals.includes("S1_e1rm_drop"), false, "Short-rest sets must not trigger Deload S1");
  assert.equal(continuousEnergyCapacityMultiplier(-500), 0.82);
  assert.equal(continuousEnergyCapacityMultiplier(0), 1.0);
  assert.equal(continuousEnergyCapacityMultiplier(500), 1.15);
});

// ============================================================================
// 4. WATER MASKS (CREATINE + DOMS EDEMA) & DYNAMIC EEE
// ============================================================================

test("v3 Creatine auto-detection from SupplementsStore & Kalman TDEE shift <= 40 kcal on +1.3 kg water jump", () => {
  const today = "2026-11-20";
  const startDate = "2026-11-10";

  // Loading dose (20g -> 14d mask)
  const supLoading: SupplementsState = {
    version: 1,
    stack: [
      {
        id: "cr-1",
        catalogId: "creatine",
        name: "Креатин моногидрат",
        category: "base",
        dose: "20 г",
        doseAmount: 20,
        doseUnit: "г",
        timing: "anytime",
        accent: "#e2441f",
        createdAt: startDate,
      },
    ],
    logs: { [startDate]: ["cr-1"], "2026-11-11": ["cr-1"], "2026-11-12": ["cr-1"] },
  };
  const detLoad = SupplementsStore.detectCreatineWindow(supLoading, today);
  assert.equal(detLoad.active, true);
  assert.equal(detLoad.mode, "loading");
  assert.equal(detLoad.maskDays, 14);
  assert.equal(detLoad.startDate, startDate);

  // Slow ramp (5g -> 28d mask)
  const supSlow: SupplementsState = {
    ...supLoading,
    stack: [{ ...supLoading.stack[0], dose: "5 г", doseAmount: 5 }],
  };
  const detSlow = SupplementsStore.detectCreatineWindow(supSlow, today);
  assert.equal(detSlow.active, true);
  assert.equal(detSlow.mode, "slow_ramp");
  assert.equal(detSlow.maskDays, 28);

  // Kalman TDEE stability during +1.3 kg creatine water retention over 10 days
  const engine = new AdaptiveNutritionEngine();
  const profile = {
    sex: "male" as const,
    ageYears: 28,
    heightCm: 180,
    weightKg: 80,
    neatLevel: "moderate" as const,
    trainingLevel: "intermediate" as const,
  };
  const weighInsBase: BodyweightEntry[] = [];
  const weighInsJump: BodyweightEntry[] = [];
  const logs: DailyNutritionLog[] = [];
  for (let i = 0; i < 30; i++) {
    const date = addCalendarDays("2026-10-22", i);
    logs.push({ date, caloriesKcal: 2700, proteinG: 160, dayClosed: true });
    weighInsBase.push(makeBw(`b-${i}`, date, 80.0));
    const crDay = i - 19; // creatine starts on day 19 (2026-11-10)
    const waterJump = crDay >= 0 ? Math.min(1.3, 1.3 * (1 - Math.exp(-crDay / 4.5))) : 0;
    weighInsJump.push(makeBw(`j-${i}`, date, Math.round((80.0 + waterJump) * 100) / 100));
  }
  const tdeeClean = engine.tdeeEstimator.estimateTdee(profile, weighInsBase, logs, "maintenance", today);
  const tdeeMasked = engine.tdeeEstimator.estimateTdee(profile, weighInsJump, logs, "maintenance", today, startDate);
  const diffKcal = Math.abs(tdeeMasked.adaptiveTdeeKcal - tdeeClean.adaptiveTdeeKcal);
  assert.ok(diffKcal <= 40, `Expected creatine water mask to keep TDEE shift <= 40 kcal, got ${diffKcal} kcal`);
});

test("v3 DOMS/EIMD edema mask flags 24-72h after return pause & heavy leg spike, and dynamic EEE scales by tier", () => {
  const today = "2026-11-22";
  const workouts = [
    makeTimedSession("prior-before-pause", "2026-11-01", [
      { exerciseId: "bench", sets: Array.from({ length: 4 }, () => ({ weight: 80, reps: 8, rir: 2 })) },
    ]),
    makeTimedSession("legs-spike", "2026-11-18", [
      { exerciseId: "squat", sets: Array.from({ length: 5 }, () => ({ weight: 120, reps: 8, rir: 1 })) },
      { exerciseId: "rdl", sets: Array.from({ length: 4 }, () => ({ weight: 100, reps: 10, rir: 1 })) },
    ]),
  ];
  const maskDates = detectEdemaWaterMaskDates(workouts, today, "UTC");
  assert.ok(maskDates.includes("2026-11-19"));
  assert.ok(maskDates.includes("2026-11-20"));
  assert.ok(maskDates.includes("2026-11-21"));

  const heavy = makeTimedSession("e-h", today, [
    { exerciseId: "squat", sets: Array.from({ length: 6 }, () => ({ weight: 120, reps: 8, rir: 1 })) },
  ]);
  const iso = makeTimedSession("e-i", today, [
    { exerciseId: "curl-bar", sets: Array.from({ length: 6 }, () => ({ weight: 30, reps: 8, rir: 1 })) },
  ]);
  const eeeHeavy = SessionTelemetry.estimateSessionNetEeeKcal(heavy, 80);
  const eeeIso = SessionTelemetry.estimateSessionNetEeeKcal(iso, 80);
  assert.ok(eeeHeavy > eeeIso * 2.2, `Expected heavy EEE (${eeeHeavy}) >> iso EEE (${eeeIso})`);
});

// ============================================================================
// 5. CONFLICT ARBITER (30+ SYNTHETIC SCENARIOS) & UNIFIED ATHLETE STATE DAG
// ============================================================================

test("v3 ConflictArbiter: 32 synthetic conflict scenarios uphold P0>P1>P2>P3>P4, 1+1 budget, confidence gating, and zero contradictions", () => {
  const mk = (
    id: string,
    priority: ArbiterPriority,
    domain: RecommendationDomain,
    rootCauseKey: string,
    confidence: number,
    suppressesDomains?: RecommendationDomain[],
  ): CandidateRecommendation => ({
    id,
    priority,
    domain,
    rootCauseKey,
    confidence,
    title: id,
    detail: `detail-${id}`,
    suggestion: `suggest-${id}`,
    ...(suppressesDomains ? { suppressesDomains } : {}),
  });

  const scenarios: Array<{
    name: string;
    candidates: CandidateRecommendation[];
    expectPrimary: string | null;
    expectBlocked?: Partial<ReturnType<typeof ConflictArbiter.arbitrate>["blocks"]>;
    expectSuppressedIds?: string[];
  }> = [
    {
      name: "joint_vs_hypertrophy",
      candidates: [
        mk("joint", "P0", "joint_safety", "joint:shoulder", 1.0, ["hypertrophy", "progression"]),
        mk("hyp", "P4", "hypertrophy", "vol:chest", 0.9),
      ],
      expectPrimary: "joint",
      expectBlocked: { blockWeightIncrease: true, blockVolumeIncrease: true },
      expectSuppressedIds: ["hyp"],
    },
    {
      name: "joint_vs_ddp",
      candidates: [
        mk("ddp", "P4", "progression", "ddp:bench", 0.95),
        mk("joint", "P0", "joint_safety", "joint:elbow", 0.9, ["progression"]),
      ],
      expectPrimary: "joint",
      expectSuppressedIds: ["ddp"],
    },
    {
      name: "reds_floor_vs_cut_and_volume",
      candidates: [
        mk("reds", "P0", "energy_safety", "energy:reds", 0.95, ["progression", "hypertrophy"]),
        mk("cut_more", "P3", "energy_coupling", "energy:cut", 0.8),
        mk("add_vol", "P4", "hypertrophy", "vol:quads", 0.85),
      ],
      expectPrimary: "reds",
      expectBlocked: { blockCalorieCut: true, blockVolumeIncrease: true, blockPlateauAlerts: true },
      expectSuppressedIds: ["add_vol"],
    },
    {
      name: "p0_ignores_low_confidence_gate",
      candidates: [mk("joint_low", "P0", "joint_safety", "joint:knee", 0.3)],
      expectPrimary: "joint_low",
    },
    {
      name: "short_rest_vs_deload",
      candidates: [
        mk("short_rest", "P1", "rest_validity", "rest:rushed", 0.85, ["fatigue_deload"]),
        mk("deload", "P2", "fatigue_deload", "fatigue:s1", 0.8),
      ],
      expectPrimary: "short_rest",
      expectSuppressedIds: ["deload"],
    },
    {
      name: "creatine_mask_vs_fast_gain",
      candidates: [
        mk("creatine", "P1", "confounder_mask", "water:creatine", 0.9, ["energy_coupling"]),
        mk("fast_gain", "P3", "energy_coupling", "coupling:q10", 0.8),
      ],
      expectPrimary: "creatine",
      expectSuppressedIds: ["fast_gain"],
    },
    {
      name: "edema_mask_vs_fast_gain",
      candidates: [
        mk("edema", "P1", "confounder_mask", "water:edema", 0.85, ["energy_coupling"]),
        mk("fast_gain", "P3", "energy_coupling", "coupling:q10", 0.85),
      ],
      expectPrimary: "edema",
      expectSuppressedIds: ["fast_gain"],
    },
    {
      name: "low_adherence_vs_plateau_and_surplus",
      candidates: [
        mk("adh", "P1", "adherence", "adherence:low", 0.88, ["progression", "energy_coupling"]),
        mk("plateau", "P4", "progression", "plateau:bench", 0.85),
        mk("surplus", "P3", "energy_coupling", "coupling:q2", 0.78),
      ],
      expectPrimary: "adh",
      expectBlocked: { blockPlateauAlerts: true, blockSurplusNudge: true },
      expectSuppressedIds: ["plateau", "surplus"],
    },
    {
      name: "deload_vs_plateau_and_hypertrophy",
      candidates: [
        mk("deload", "P2", "fatigue_deload", "fatigue:ewma", 0.85, ["progression", "hypertrophy"]),
        mk("plateau", "P4", "progression", "plateau:squat", 0.8),
        mk("hyp", "P4", "hypertrophy", "vol:back", 0.8),
      ],
      expectPrimary: "deload",
      expectBlocked: { blockWeightIncrease: true, blockVolumeIncrease: true, blockPlateauAlerts: true },
      expectSuppressedIds: ["plateau", "hyp"],
    },
    {
      name: "deload_allows_nonconflicting_secondary_energy_context",
      candidates: [
        mk("deload", "P2", "fatigue_deload", "fatigue:ewma", 0.85, ["progression"]),
        mk("q8_diet_break", "P3", "energy_coupling", "coupling:q8", 0.82),
      ],
      expectPrimary: "deload",
    },
    {
      name: "q6_cut_vs_plateau",
      candidates: [
        mk("q6", "P3", "energy_coupling", "coupling:q6", 0.82, ["progression"]),
        mk("plateau", "P4", "progression", "plateau:bench", 0.85),
      ],
      expectPrimary: "q6",
      expectSuppressedIds: ["plateau"],
    },
    {
      name: "q10_excess_gain_beats_p4",
      candidates: [
        mk("q10", "P3", "energy_coupling", "coupling:q10", 0.78),
        mk("hyp", "P4", "hypertrophy", "vol:arms", 0.9),
      ],
      expectPrimary: "q10",
    },
    {
      name: "low_confidence_all_suppressed",
      candidates: [
        mk("c1", "P3", "energy_coupling", "k1", 0.44),
        mk("c2", "P4", "progression", "k2", 0.2),
      ],
      expectPrimary: null,
      expectSuppressedIds: ["c1", "c2"],
    },
    {
      name: "duplicate_root_cause_collapsed",
      candidates: [
        mk("fatigue_a", "P2", "fatigue_deload", "fatigue:shared", 0.9),
        mk("fatigue_b", "P3", "energy_coupling", "fatigue:shared", 0.85),
      ],
      expectPrimary: "fatigue_a",
      expectSuppressedIds: ["fatigue_b"],
    },
    {
      name: "attention_budget_strict_1_plus_1",
      candidates: [
        mk("a", "P2", "fatigue_deload", "r1", 0.9),
        mk("b", "P3", "energy_coupling", "r2", 0.85),
        mk("c", "P4", "hypertrophy", "r3", 0.8),
        mk("d", "P4", "progression", "r4", 0.78),
      ],
      expectPrimary: "a",
      expectSuppressedIds: ["c", "d"],
    },
  ];

  const priorityPairs: Array<[ArbiterPriority, RecommendationDomain, ArbiterPriority, RecommendationDomain]> = [
    ["P0", "joint_safety", "P1", "adherence"],
    ["P0", "joint_safety", "P2", "fatigue_deload"],
    ["P0", "joint_safety", "P3", "energy_coupling"],
    ["P0", "energy_safety", "P1", "confounder_mask"],
    ["P0", "energy_safety", "P2", "fatigue_deload"],
    ["P0", "energy_safety", "P3", "energy_coupling"],
    ["P0", "energy_safety", "P4", "progression"],
    ["P1", "rest_validity", "P2", "fatigue_deload"],
    ["P1", "rest_validity", "P3", "energy_coupling"],
    ["P1", "rest_validity", "P4", "progression"],
    ["P1", "confounder_mask", "P3", "energy_coupling"],
    ["P1", "confounder_mask", "P4", "hypertrophy"],
    ["P1", "adherence", "P2", "fatigue_deload"],
    ["P1", "adherence", "P4", "hypertrophy"],
    ["P2", "fatigue_deload", "P3", "energy_coupling"],
    ["P2", "fatigue_deload", "P4", "progression"],
    ["P3", "energy_coupling", "P4", "hypertrophy"],
  ];
  for (const [hiP, hiD, loP, loD] of priorityPairs) {
    scenarios.push({
      name: `pair_${hiP}_${hiD}_over_${loP}_${loD}`,
      candidates: [
        mk("lo", loP, loD, `root:${loD}`, 0.95),
        mk("hi", hiP, hiD, `root:${hiD}`, 0.76, [loD]),
      ],
      expectPrimary: "hi",
      expectSuppressedIds: ["lo"],
    });
  }

  assert.ok(scenarios.length >= 30);
  for (const sc of scenarios) {
    const out = ConflictArbiter.arbitrate(sc.candidates);
    assert.equal(out.primary?.id ?? null, sc.expectPrimary, `Scenario ${sc.name} primary mismatch`);
    if (sc.expectBlocked) {
      for (const [k, v] of Object.entries(sc.expectBlocked)) {
        assert.equal(
          out.blocks[k as keyof typeof out.blocks],
          v,
          `Scenario ${sc.name} block ${k} mismatch`,
        );
      }
    }
    if (sc.expectSuppressedIds) {
      const supSet = new Set(out.suppressed.map((s) => s.id));
      for (const id of sc.expectSuppressedIds) {
        assert.ok(supSet.has(id), `Scenario ${sc.name} expected ${id} to be suppressed`);
      }
    }
    if (out.primary && out.secondary) {
      assert.notEqual(out.primary.rootCauseKey, out.secondary.rootCauseKey);
    }
  }
});

test("v3 UnifiedAthleteState DAG builds end-to-end cleanly with zero browser storage", () => {
  const today = "2026-11-28";
  const workouts = [
    makeTimedSession("u1", "2026-11-10", [
      { exerciseId: "bench", sets: Array.from({ length: 4 }, () => ({ weight: 85, reps: 8, rir: 2 })) },
    ]),
    makeTimedSession("u2", "2026-11-24", [
      { exerciseId: "bench", sets: Array.from({ length: 4 }, () => ({ weight: 87.5, reps: 8, rir: 2 })) },
    ]),
  ];
  const state = buildUnifiedAthleteState({
    workouts,
    routines: [],
    today,
    timeZone: "UTC",
    now: new Date(`${today}T12:00:00.000Z`),
    bodyweightEntries: [
      makeBw("bw1", "2026-11-01", 80.5),
      makeBw("bw2", "2026-11-15", 80.4),
      makeBw("bw3", "2026-11-27", 80.5),
    ],
    painLogs: [],
    supplements: null,
  });

  assert.equal(state.asOfDateIso, today);
  assert.equal(state.safety.maxPainSeverity, 0);
  assert.ok(state.energy.avgDailyEee28dKcal > 0);
  assert.ok(state.fatigue.readinessItems.length === 12);
  assert.ok(state.telemetry.userRestFactor > 0);
});
