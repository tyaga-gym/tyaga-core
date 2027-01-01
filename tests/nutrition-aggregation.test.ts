import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyTrainingDayFromWorkouts,
  evaluateDayCompletionStatus,
  recomputeDailyNutritionAggregate,
  resolveLocalLogDate,
} from "../src/domain/NutritionAggregation";
import type { FoodEntry } from "../src/domain/NutritionVerifier";
import type { Routine, Workout } from "../src/lib/types";

function makeEntry(overrides: Partial<FoodEntry> & { id: string; kcal: number }): FoodEntry {
  const sigmaKcal = overrides.sigmaKcal ?? overrides.kcal * 0.25;
  return {
    id: overrides.id,
    userId: overrides.userId ?? "u1",
    logDate: overrides.logDate ?? "2027-01-01",
    mealSlot: overrides.mealSlot ?? "lunch",
    localTimeHhmm: "13:00",
    tzOffsetMin: 180,
    foodRefType: "catalog",
    foodRefId: "seed",
    displayName: "Блюдо",
    grams: 300,
    weightState: "cooked_boiled",
    yieldFactorApplied: 1,
    macros: {
      kcal: overrides.kcal,
      proteinG: 20,
      fatG: 10,
      carbsG: 30,
      fiberG: 2,
      polyolsG: 0,
      alcoholG: 0,
    },
    sourceType: overrides.sourceType ?? "photo_plate",
    confidence: overrides.confidence ?? 0.55,
    sigmaKcal,
    rhoIntra: overrides.rhoIntra ?? 0.7,
    inputChannel: "telegram_photo",
    entryKind: overrides.entryKind ?? "item",
    telegramChatId: 1,
    telegramMessageId: 10,
    botCardMessageId: 20,
    revision: 1,
    updatedAtMs: overrides.updatedAtMs ?? 1000,
    deletedAtMs: overrides.deletedAtMs ?? null,
  };
}

test("recomputeDailyNutritionAggregate computes 1-factor correlated intra-day error (spec §5.2)", () => {
  // 3 restaurant photos totaling ~2500 kcal with CV=25%, rho=0.70 -> ~559 kcal (not naive 361)
  const e1 = makeEntry({ id: "1", kcal: 2500 / 3, sigmaKcal: (2500 / 3) * 0.25, rhoIntra: 0.7 });
  const e2 = makeEntry({ id: "2", kcal: 2500 / 3, sigmaKcal: (2500 / 3) * 0.25, rhoIntra: 0.7 });
  const e3 = makeEntry({ id: "3", kcal: 2500 / 3, sigmaKcal: (2500 / 3) * 0.25, rhoIntra: 0.7 });
  const agg = recomputeDailyNutritionAggregate("u1", "2027-01-01", [e1, e2, e3]);
  assert.ok(Math.abs(agg.sigmaKcalDay - 559) < 2, `expected ~559 got ${agg.sigmaKcalDay}`);
  assert.equal(agg.photoKcalShare, 1);
  assert.equal(agg.hasMergeAmbiguity, false);

  // 5 weighed entries totaling 2500 kcal with CV=5%, rho=0.25 -> ~79.1 kcal
  const weighed = [1, 2, 3, 4, 5].map((i) =>
    makeEntry({
      id: `w${i}`,
      kcal: 500,
      sigmaKcal: 25,
      rhoIntra: 0.25,
      sourceType: "weighed_db",
      confidence: 0.93,
    }),
  );
  const wAgg = recomputeDailyNutritionAggregate("u1", "2027-01-01", weighed);
  assert.ok(Math.abs(wAgg.sigmaKcalDay - 79.1) < 1, `expected ~79.1 got ${wAgg.sigmaKcalDay}`);
  assert.equal(wAgg.weighedKcalShare, 1);
});

test("recomputeDailyNutritionAggregate flags hasMergeAmbiguity without double-counting", () => {
  const manual = makeEntry({ id: "manual", kcal: 2400, entryKind: "legacy_manual_total" });
  const item = makeEntry({ id: "tg1", kcal: 350, entryKind: "item" });

  const ambiguous = recomputeDailyNutritionAggregate("u1", "2027-01-01", [manual, item]);
  assert.equal(ambiguous.hasMergeAmbiguity, true);
  assert.equal(ambiguous.totals.kcal, 2400);

  const added = recomputeDailyNutritionAggregate("u1", "2027-01-01", [manual, item], {
    mergeResolution: "add_items",
  });
  assert.equal(added.hasMergeAmbiguity, false);
  assert.equal(added.totals.kcal, 2750);
});

test("evaluateDayCompletionStatus enforces 5-state machine including forgotten-dinner guard", () => {
  // Breakfast + lunch = 1150 kcal with BMR=1800, target=2500 -> plausibleMin = 1125; test 1000 kcal
  const autoInc = evaluateDayCompletionStatus({
    currentStatus: "open",
    kcal: 1000,
    entriesCount: 2,
    entryMode: "entries",
    bmrKcal: 1800,
    targetKcal: 2500,
    isNightCutoff: true,
  });
  assert.equal(autoInc, "incomplete_auto");

  // Backdated dinner brings total to 2100 -> promotes incomplete_auto -> closed_auto
  const promoted = evaluateDayCompletionStatus({
    currentStatus: "incomplete_auto",
    kcal: 2100,
    entriesCount: 3,
    entryMode: "entries",
    bmrKcal: 1800,
    targetKcal: 2500,
    isNightCutoff: false,
  });
  assert.equal(promoted, "closed_auto");

  // Explicit close at 550 kcal allowed (>= 400)
  const expClose = evaluateDayCompletionStatus({
    currentStatus: "open",
    kcal: 550,
    entriesCount: 1,
    entryMode: "entries",
    bmrKcal: 1800,
    targetKcal: 2500,
    isNightCutoff: false,
    explicitAction: "close",
  });
  assert.equal(expClose, "closed_explicit");
});

test("resolveLocalLogDate applies 00:00–03:59 physiological-day rollover only when yesterday is open", () => {
  // 2027-01-01T21:30:00Z == 2027-01-02 00:30 in Europe/Moscow (+03:00)
  const utcMs = Date.parse("2027-01-01T21:30:00Z");
  const rolled = resolveLocalLogDate(utcMs, "Europe/Moscow", true, 0);
  assert.equal(rolled.calendarToday, "2027-01-02");
  assert.equal(rolled.logDate, "2027-01-01");
  assert.equal(rolled.rolledToYesterday, true);

  const notRolled = resolveLocalLogDate(utcMs, "Europe/Moscow", false, 0);
  assert.equal(notRolled.logDate, "2027-01-02");
  assert.equal(notRolled.rolledToYesterday, false);
});

test("classifyTrainingDayFromWorkouts honors deload priority and detects legs/pull/push/rest", () => {
  assert.equal(classifyTrainingDayFromWorkouts("2027-01-01", [], [], true), "deload");
  assert.equal(classifyTrainingDayFromWorkouts("2027-01-01", [], [], false), "rest");

  const legWorkout = {
    id: "w1",
    date: "2027-01-01",
    duration: 60,
    notes: "",
    exercises: [
      {
        id: "e1",
        exerciseId: "squat",
        definition: {
          id: "squat",
          name: "Приседания со штангой",
          primary: ["quads", "glutes"],
          secondary: ["hamstrings"],
          equipment: "gym",
          tip: "",
          catalogRevision: 1,
          familyId: "squat",
          nameEn: "Barbell Squat",
          variant: "",
          jointActions: [],
          recording: { loadMode: "total_external", implementCount: 1, laterality: "bilateral", repsMode: "total", e1rmEligible: true },
          muscles: [],
          evidence: [],
          limitations: "",
          provenance: { curator: "", reviewedAt: null, license: "", reviewStatus: "editorial" },
        },
        sets: [
          { weight: 100, reps: 8, done: true },
          { weight: 100, reps: 8, done: true },
          { weight: 100, reps: 8, done: true },
          { weight: 100, reps: 8, done: true },
          { weight: 100, reps: 8, done: true },
        ],
      },
    ],
  } as unknown as Workout;
  assert.equal(classifyTrainingDayFromWorkouts("2027-01-01", [legWorkout], [], false), "legs");
});

test("classifyTrainingDayFromWorkouts uses canonical Monday=0 TrainingCalendar schedule and occurrenceOverrides", () => {
  // 2027-01-04 is Monday -> weekday 0 in TrainingCalendar (getUTCDay() would return 1!)
  const mondayPullRoutine = {
    id: "r_pull",
    name: "Спина и бицепс",
    days: [0],
    occurrenceOverrides: [
      { from: "2027-01-11" }, // skipped Monday
      { from: "2027-01-18", to: "2027-01-19" }, // moved Monday -> Tuesday
    ],
    exercises: [
      {
        exerciseId: "row",
        sets: [
          { weight: 80, reps: 8 },
          { weight: 80, reps: 8 },
          { weight: 80, reps: 8 },
          { weight: 80, reps: 8 },
        ],
      },
    ],
  } as unknown as Routine;

  // Monday 2027-01-04 -> pull
  assert.equal(classifyTrainingDayFromWorkouts("2027-01-04", [], [mondayPullRoutine], false), "pull");
  // Tuesday 2027-01-05 -> rest
  assert.equal(classifyTrainingDayFromWorkouts("2027-01-05", [], [mondayPullRoutine], false), "rest");
  // Skipped Monday 2027-01-11 -> rest
  assert.equal(classifyTrainingDayFromWorkouts("2027-01-11", [], [mondayPullRoutine], false), "rest");
  // Moved Monday 2027-01-18 -> rest; target Tuesday 2027-01-19 -> pull
  assert.equal(classifyTrainingDayFromWorkouts("2027-01-18", [], [mondayPullRoutine], false), "rest");
  assert.equal(classifyTrainingDayFromWorkouts("2027-01-19", [], [mondayPullRoutine], false), "pull");
});
