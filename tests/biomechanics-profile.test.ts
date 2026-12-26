import assert from "node:assert/strict";
import test from "node:test";
import { BiomechanicsProfileStore, DEFAULT_BIOMECHANICS_PROFILE } from "../src/domain/BiomechanicsProfile";
import { AdaptiveNutritionEngine } from "../src/domain/AdaptiveNutritionEngine";
import { LaidDupPlan } from "../src/domain/LaidDupPlan";
import { exerciseById } from "../src/lib/model";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

test("BiomechanicsProfileStore persists longLevers and calculates 1.4-1.5x bench grip", () => {
  const store = memoryStorage();
  assert.deepEqual(BiomechanicsProfileStore.read(store), DEFAULT_BIOMECHANICS_PROFILE);

  const saved = BiomechanicsProfileStore.save({ longLevers: true, biacromialCm: 40 }, store);
  assert.deepEqual(saved, { longLevers: true, biacromialCm: 40 });
  assert.deepEqual(BiomechanicsProfileStore.optimalBenchGripCm(40), { min: 56, max: 60 });

  const benchCue = BiomechanicsProfileStore.techniqueCue(exerciseById("bench"), saved);
  assert.ok(benchCue && benchCue.includes("56–60 см"));

  const squatCue = BiomechanicsProfileStore.techniqueCue(exerciseById("squat"), saved);
  assert.ok(squatCue && squatCue.includes("25°"));

  // Off by default -> null
  assert.equal(BiomechanicsProfileStore.techniqueCue(exerciseById("bench"), DEFAULT_BIOMECHANICS_PROFILE), null);
});

test("AdaptiveNutritionEngine weeklyCheckIn detects lean bulk NEAT plateau, optimal lean bulk, and too-fast gain", () => {
  const engine = new AdaptiveNutritionEngine();
  const profile = {
    sex: "male" as const,
    ageYears: 27,
    heightCm: 178,
    weightKg: 75,
    neatLevel: "moderate" as const,
  };
  const makeLogs = (start: string, days: number, kcal: number) =>
    Array.from({ length: days }, (_, i) => {
      const d = new Date(Date.parse(`${start}T12:00:00Z`) + i * 86400_000).toISOString().slice(0, 10);
      return { date: d, caloriesKcal: kcal, dayType: "push" as const, partialLog: false, dayClosed: true };
    });
  const makeBwSeries = (start: string, weights: number[]) =>
    weights.map((w, i) => {
      const d = new Date(Date.parse(`${start}T12:00:00Z`) + i * 86400_000).toISOString().slice(0, 10);
      return { id: `bw-${i}`, date: d, weightKg: w, createdAt: i };
    });

  // 14 days flat at 75 kg while aiming lean_bulk -> positive calorie nudge
  const flatWeights = Array.from({ length: 14 }, () => 75);
  const flatCycle = engine.runFullCycle({
    profile,
    weighIns: makeBwSeries("2026-11-01", flatWeights),
    nutritionLogs: makeLogs("2026-11-01", 14, 2800),
    goalMode: "lean_bulk",
    todayDayType: "push",
    asOfDate: "2026-11-14",
    checkInOptions: { previousTargetKcal: 2800, weeksInPhase: 3 },
  });
  assert.ok(flatCycle.checkIn.nextTargetKcal !== null && flatCycle.checkIn.nextTargetKcal >= 2800);

  // Fast gain (>0.6 kg/wk) -> throttles surplus
  const fastWeights = Array.from({ length: 14 }, (_, i) => 75 + i * 0.14);
  const fastCycle = engine.runFullCycle({
    profile,
    weighIns: makeBwSeries("2026-11-01", fastWeights),
    nutritionLogs: makeLogs("2026-11-01", 14, 3400),
    goalMode: "lean_bulk",
    todayDayType: "push",
    asOfDate: "2026-11-14",
    checkInOptions: { previousTargetKcal: 3400, weeksInPhase: 3 },
  });
  assert.ok(fastCycle.checkIn.nextTargetKcal !== null && fastCycle.checkIn.nextTargetKcal < 3400);
});

test("LaidDupPlan Long Levers preset creates valid conflict-free routines with reduced axial load", () => {
  const baseline = LaidDupPlan.routines({
    maxes: { squat: 100, bench: 80, deadlift: 140, ohp: 60 },
    extras: true,
    light: false,
    startMonday: "2026-11-09",
  });
  const longSubs = LaidDupPlan.toggleLongLevers({}, true);
  assert.equal(LaidDupPlan.isLongLevers(longSubs), true);

  const adapted = LaidDupPlan.routines({
    maxes: { squat: 100, bench: 80, deadlift: 140, ohp: 60 },
    extras: true,
    light: true,
    startMonday: "2026-11-09",
    substitutions: longSubs,
    deloadWeeks: [6],
  });

  // Zero duplicate exercise IDs in any day
  for (const r of adapted) {
    const ids = r.exercises.map((e) => e.exerciseId);
    assert.equal(new Set(ids).size, ids.length, `duplicate exercise in ${r.name}`);
  }

  const baseVol = LaidDupPlan.cycleMuscleVolume(baseline);
  const adaptedVol = LaidDupPlan.cycleMuscleVolume(adapted);
  assert.ok(adaptedVol.axialSets < baseVol.axialSets);
});
