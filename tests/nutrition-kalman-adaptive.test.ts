import test from "node:test";
import assert from "node:assert/strict";
import {
  AdaptiveTdeeEstimator,
  computeAdaptiveKalmanKMin,
  computeWindowEffectiveSigmaSq,
  type BodyweightEntry,
  type DailyNutritionLog,
  type NutritionProfile,
} from "../src/domain/AdaptiveNutritionEngine";
import { addCalendarDays } from "../src/lib/calendar";

const PROFILE: NutritionProfile = {
  sex: "male",
  ageYears: 28,
  heightCm: 180,
  weightKg: 82,
  neatLevel: "moderate",
  weeklyTrainingSessions: 4,
  trainingLevel: "intermediate",
};

function makeDates(start: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addCalendarDays(start, i));
}

test("computeAdaptiveKalmanKMin matches legacy 0.06 and drops to 0.02 under high photo noise", () => {
  assert.equal(computeAdaptiveKalmanKMin(210 ** 2), 0.06);
  assert.equal(computeAdaptiveKalmanKMin(150 ** 2), 0.06);
  const photoSq = computeWindowEffectiveSigmaSq(
    Array.from({ length: 14 }, () => ({ varRandDay: 50000, sdCorrDay: 450 })),
  );
  assert.ok(photoSq > 210 ** 2 * 3);
  const kMinPhoto = computeAdaptiveKalmanKMin(photoSq);
  assert.ok(kMinPhoto >= 0.02 && kMinPhoto < 0.03, `expected near 0.02, got ${kMinPhoto}`);
});

test("legacy logs without correlated fields stay backward-compatible", () => {
  const est = new AdaptiveTdeeEstimator();
  const dates = makeDates("2027-01-01", 30);
  const weighIns: BodyweightEntry[] = dates.map((d) => ({ date: d, weightKg: 82 }));
  const logs: DailyNutritionLog[] = dates.map((d) => ({
    date: d,
    caloriesKcal: 2600,
    dayType: "push",
  }));
  const report = est.estimateTdee(PROFILE, weighIns, logs, "maintenance", dates[dates.length - 1]);
  assert.equal(report.mode, "pro");
  assert.equal(report.status, "converged");
  assert.ok(Math.abs(report.adaptiveTdeeKcal - 2600) < 200);
});

test("adaptive K_min drastically reduces TDEE drift during 14-day restaurant photo shock", () => {
  const est = new AdaptiveTdeeEstimator();
  const dates = makeDates("2027-01-01", 42);
  // Constant true weight 82 kg, true intake = 2600 kcal.
  // Days 0..27: weighed accurately (CV=5%, rho=0.25 -> varRand=937.5, sdCorr=62.5)
  // Days 28..41: 14-day restaurant photo shock under-reporting by -350 kcal (2250 kcal logged, CV=25%, rho=0.70)
  const weighIns: BodyweightEntry[] = dates.map((d) => ({ date: d, weightKg: 82 }));

  const legacyShock: DailyNutritionLog[] = dates.map((d, i) => ({
    date: d,
    caloriesKcal: i >= 28 ? 2250 : 2600,
    dayType: "push",
  }));
  const photoAwareShock: DailyNutritionLog[] = dates.map((d, i) =>
    i >= 28
      ? {
          date: d,
          caloriesKcal: 2250,
          dayType: "push",
          dayStatus: "closed_auto",
          varRandDay: 94922, // 3 * (1-0.7) * (750*0.25)^2 ≈ 31641..95000
          sdCorrDay: 470,
        }
      : {
          date: d,
          caloriesKcal: 2600,
          dayType: "push",
          dayStatus: "closed_auto",
          varRandDay: 1267,
          sdCorrDay: 65,
        },
  );

  const baseline = est.estimateTdee(PROFILE, weighIns, photoAwareShock.slice(0, 28), "maintenance", dates[27]);
  const legacyAfter = est.estimateTdee(PROFILE, weighIns, legacyShock, "maintenance", dates[41]);
  const adaptiveAfter = est.estimateTdee(PROFILE, weighIns, photoAwareShock, "maintenance", dates[41]);

  const legacyDrift = Math.abs(legacyAfter.adaptiveTdeeKcal - baseline.adaptiveTdeeKcal);
  const adaptiveDrift = Math.abs(adaptiveAfter.adaptiveTdeeKcal - baseline.adaptiveTdeeKcal);
  assert.ok(
    adaptiveDrift < legacyDrift * 0.7,
    `expected adaptive drift (${adaptiveDrift}) << legacy drift (${legacyDrift})`,
  );
  // Uncertainty SD widens properly under noisy photo window
  assert.ok(
    (adaptiveAfter.uncertaintySdKcal ?? 0) > (baseline.uncertaintySdKcal ?? 0),
    "expected uncertainty SD to widen during noisy photo window",
  );
});

test("dayStatus incomplete_auto and open are excluded from Kalman valid logs", () => {
  const est = new AdaptiveTdeeEstimator();
  const dates = makeDates("2027-01-01", 21);
  const weighIns: BodyweightEntry[] = dates.map((d) => ({ date: d, weightKg: 82 }));
  const logs: DailyNutritionLog[] = dates.map((d, i) => ({
    date: d,
    caloriesKcal: 2000,
    dayType: "push",
    dayStatus: i >= 12 ? "incomplete_auto" : "closed_auto",
  }));
  const report = est.estimateTdee(PROFILE, weighIns, logs, "maintenance", dates[20]);
  assert.equal(report.status, "holding_low_adherence");
});
