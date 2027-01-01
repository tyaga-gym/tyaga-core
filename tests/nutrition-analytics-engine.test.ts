import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCrossDomainNutritionAnalytics,
  buildDynamicDayBudget,
  computeBodyAssessment,
  detectScheduleMismatch,
} from "../src/domain/NutritionAnalyticsEngine";

test("buildDynamicDayBudget explains day-type modifier and RED-S safety guardrail without diagnoses", () => {
  const legs = buildDynamicDayBudget({
    baseTargetKcal: 2520,
    tdeeKcal: 2520,
    weightKg: 80,
    ffmKg: 66,
    bmrKcal: 1750,
    sex: "male",
    goalMode: "maintenance",
    dayType: "legs",
    carbCyclingEnabled: true,
  });
  assert.equal(legs.dayTypeLabelRu, "День ног");
  assert.ok(legs.deltaKcal > 200);
  assert.ok(legs.targetMacros.fiberG >= 25);
  assert.match(legs.explanationRu, /день ног/i);

  const low = buildDynamicDayBudget({
    baseTargetKcal: 1600,
    tdeeKcal: 2200,
    weightKg: 75,
    ffmKg: 62,
    bmrKcal: 1680,
    sex: "male",
    goalMode: "cut",
    dayType: "rest",
    carbCyclingEnabled: true,
    dynamicDailyEeeKcal: 250,
  });
  assert.equal(low.redsFloorActive, true);
  assert.ok(low.redsNoticeRu);
  assert.doesNotMatch(low.redsNoticeRu ?? "", /синдром|диагноз|болезнь|гормон/i);
});

test("detectScheduleMismatch catches unplanned workout on rest day and missed heavy workout", () => {
  const unplanned = detectScheduleMismatch({
    plannedDayType: "rest",
    actualWorkoutDayType: "legs",
    hasOverride: false,
    localHour: 15,
    currentTargetKcal: 2060,
    suggestedTargetKcal: 2820,
  });
  assert.equal(unplanned?.kind, "unplanned_workout_on_rest");
  assert.match(unplanned?.messageRu ?? "", /2060 → 2820/);

  const missed = detectScheduleMismatch({
    plannedDayType: "legs",
    actualWorkoutDayType: null,
    hasOverride: false,
    localHour: 21,
    currentTargetKcal: 2820,
  });
  assert.equal(missed?.kind, "missed_heavy_workout");
  assert.equal(missed?.suggestedDayType, "rest");

  const suppressed = detectScheduleMismatch({
    plannedDayType: "rest",
    actualWorkoutDayType: "legs",
    hasOverride: true,
    localHour: 15,
    currentTargetKcal: 2060,
  });
  assert.equal(suppressed, null);
});

test("buildCrossDomainNutritionAnalytics produces 5 clean blocks with epistemic humility", () => {
  const res = buildCrossDomainNutritionAnalytics({
    windowDays: 14,
    todayIso: "2027-01-01",
    nutritionLogs: [
      { date: "2026-12-28", caloriesKcal: 2100, proteinG: 160, dayType: "legs", sigmaKcalDay: 220 },
      { date: "2026-12-29", caloriesKcal: 2600, proteinG: 150, dayType: "rest", sigmaKcalDay: 210 },
      { date: "2026-12-30", caloriesKcal: 2050, proteinG: 165, dayType: "legs", sigmaKcalDay: 180 },
      { date: "2026-12-31", caloriesKcal: 2550, proteinG: 155, dayType: "rest", sigmaKcalDay: 200 },
    ],
    foodEntries: [
      {
        id: "e1",
        userId: "u1",
        logDate: "2026-12-31",
        mealSlot: "lunch",
        localTimeHhmm: "13:00",
        tzOffsetMin: 180,
        foodRefType: "catalog",
        foodRefId: "f1",
        displayName: "Курица с рисом",
        grams: 300,
        weightState: "cooked_boiled",
        yieldFactorApplied: 1,
        macros: { kcal: 500, proteinG: 40, fatG: 10, carbsG: 60, fiberG: 3, polyolsG: 0, alcoholG: 0 },
        sourceType: "weighed_db",
        confidence: 0.93,
        sigmaKcal: 25,
        rhoIntra: 0.25,
        inputChannel: "app",
        entryKind: "item",
        telegramChatId: null,
        telegramMessageId: null,
        botCardMessageId: null,
        revision: 1,
        updatedAtMs: 1,
        deletedAtMs: null,
      },
      {
        id: "e2",
        userId: "u1",
        logDate: "2026-12-31",
        mealSlot: "dinner",
        localTimeHhmm: "19:00",
        tzOffsetMin: 180,
        foodRefType: "ad_hoc",
        foodRefId: null,
        displayName: "Шаурма",
        grams: 400,
        weightState: "as_packaged",
        yieldFactorApplied: 1,
        macros: { kcal: 700, proteinG: 32, fatG: 30, carbsG: 72, fiberG: 4, polyolsG: 0, alcoholG: 0 },
        sourceType: "photo_plate_clarified",
        clarificationApplied: true,
        confidence: 0.78,
        sigmaKcal: 91,
        rhoIntra: 0.35,
        inputChannel: "telegram_photo",
        entryKind: "item",
        telegramChatId: 1,
        telegramMessageId: 2,
        botCardMessageId: 3,
        revision: 1,
        updatedAtMs: 2,
        deletedAtMs: null,
      },
    ],
    weighIns: [
      { date: "2026-12-20", weightKg: 80.5 },
      { date: "2026-12-26", weightKg: 80.2 },
      { date: "2027-01-01", weightKg: 79.9 },
    ],
    workouts: [],
    profile: {
      sex: "male",
      ageYears: 28,
      heightCm: 178,
      weightKg: 80,
      bodyFatPct: null,
      ffmFormula: "janmahasatian",
      neatLevel: "moderate",
      weeklyTrainingSessions: 4,
      trainingLevel: "intermediate",
      longLevers: false,
    },
    goalMode: "cut",
    targetKcal: 2500,
    creatineStartDate: "2026-12-28",
  });

  assert.equal(res.energyMetabolismSeries.length, 14);
  assert.equal(res.dayTypeAdherence.length, 4);
  assert.ok(res.diaryTrustIndex.trustScorePct > 70);
  assert.equal(res.diaryTrustIndex.clarifiedPhotoPct, 58);
  assert.ok(res.priorityInsights.length >= 1 && res.priorityInsights.length <= 2);
  for (const ins of res.priorityInsights) {
    assert.ok(ins.confidence >= 0.45);
    assert.doesNotMatch(ins.bodyRu, /кортизол|тестостерон|тендинит|диагноз|перетренированность ЦНС/i);
  }
});

test("computeBodyAssessment evaluates athlete-aware BMI, FFMI, SBD strength, and all 5 goal previews", () => {
  // 1. Muscular lifter: 178cm, 84kg -> BMI 26.5, high FFMI -> athletic_high or overweight with FFMI context
  const athletic = computeBodyAssessment({
    profile: {
      sex: "male",
      ageYears: 27,
      heightCm: 178,
      weightKg: 84,
      bodyFatPct: 14,
      ffmFormula: "janmahasatian",
      neatLevel: "moderate",
      weeklyTrainingSessions: 4,
      trainingLevel: "intermediate",
      longLevers: false,
    },
    tdeeKcal: 2850,
    sbdTotalKg: 420,
    squatE1rmKg: 150,
    benchE1rmKg: 110,
    deadliftE1rmKg: 160,
    workoutsLast28d: 14,
  });
  assert.equal(athletic.bmi, 26.5);
  assert.equal(athletic.bmiZone, "athletic_high");
  assert.ok(athletic.normalizedFfmi >= 21.5);
  assert.equal(athletic.strengthContext.sbdTotalKg, 420);
  assert.equal(athletic.strengthContext.relativeBw, 5);
  assert.equal(athletic.strengthContext.levelRu, "Продвинутый");
  assert.equal(athletic.goalPreviews.length, 6);
  assert.equal(athletic.goalPreviews.filter((g) => g.recommended).length, 1);

  const cutOpt = athletic.goalPreviews.find((g) => g.goalMode === "cut")!;
  const mildCutOpt = athletic.goalPreviews.find((g) => g.goalMode === "mild_cut")!;
  const leanBulkOpt = athletic.goalPreviews.find((g) => g.goalMode === "lean_bulk")!;
  const bulkOpt = athletic.goalPreviews.find((g) => g.goalMode === "bulk")!;
  // Logical monotonic ordering: cut loses faster than mild_cut; bulk gains faster than lean_bulk
  assert.ok(cutOpt.weeklyRateKg < mildCutOpt.weeklyRateKg);
  assert.ok(cutOpt.targetKcal < mildCutOpt.targetKcal);
  assert.ok(leanBulkOpt.weeklyRateKg > 0 && bulkOpt.weeklyRateKg > leanBulkOpt.weeklyRateKg);
  assert.ok(bulkOpt.targetKcal > leanBulkOpt.targetKcal);
  assert.ok(cutOpt.proteinG >= 150);
  for (const opt of athletic.goalPreviews) {
    assert.equal(opt.proteinG * 4 + opt.fatG * 9 + opt.carbsG * 4, opt.targetKcal);
  }
  assert.doesNotMatch(athletic.bmiNoteRu, /диагноз|ожирение|болезнь/i);

  // 2. Lean athlete -> recommends lean_bulk
  const lean = computeBodyAssessment({
    profile: {
      sex: "male",
      ageYears: 23,
      heightCm: 182,
      weightKg: 66,
      bodyFatPct: 11,
      ffmFormula: "janmahasatian",
      neatLevel: "moderate",
      weeklyTrainingSessions: 4,
      trainingLevel: "novice",
      longLevers: false,
    },
    workoutsLast28d: 10,
  });
  assert.equal(lean.recommendedGoal, "lean_bulk");

  // 3. Higher bodyfat intermediate -> recommends cut
  const highBf = computeBodyAssessment({
    profile: {
      sex: "male",
      ageYears: 34,
      heightCm: 175,
      weightKg: 98,
      bodyFatPct: 28,
      ffmFormula: "janmahasatian",
      neatLevel: "sedentary",
      weeklyTrainingSessions: 3,
      trainingLevel: "intermediate",
      longLevers: false,
    },
    sbdTotalKg: 340,
    workoutsLast28d: 8,
  });
  assert.equal(highBf.recommendedGoal, "cut");
  assert.ok(highBf.goalPreviews.find((g) => g.goalMode === "cut")?.recommended);
});
