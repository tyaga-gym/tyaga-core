// ============================================================================
// TYAGA — NutritionAnalyticsEngine (Pure Deterministic, Zero-Deps)
// Implements Spec §3.1–§3.3:
//   - Transparent dynamic day budget formula (weekly base -> day-type modifier -> today)
//   - RED-S safety guardrail notice (IOC 2023; strictly non-diagnostic)
//   - Schedule mismatch detection (unplanned workout / missed heavy workout >=20:00)
//   - 5 cross-domain analytics blocks for Progress ("Энергия и адаптация")
//   - Epistemic-humility ConflictArbiter wording (P0–P4, zero medical diagnoses)
// ============================================================================

import { addCalendarDays } from "../lib/calendar";
import type { Workout } from "../lib/types";
import {
  AdaptiveTdeeEstimator,
  MacroPeriodizer,
  PHASE_CONFIG,
  type BiologicalSex,
  type BodyweightEntry,
  type DailyNutritionLog,
  type DupDayType,
  type GoalMode,
  type NutritionProfile,
} from "./AdaptiveNutritionEngine";
import type { FoodEntry } from "./NutritionVerifier";

function estimateSetE1rm(weightKg: number, reps: number): number {
  if (reps <= 1) return weightKg;
  return weightKg * (1 + Math.min(reps, 15) / 30);
}

export const DAY_TYPE_META: Readonly<Record<DupDayType, { labelRu: string; shortRu: string; modifierPct: number }>> = {
  legs: { labelRu: "День ног", shortRu: "Ноги", modifierPct: 12 },
  pull: { labelRu: "День тяги", shortRu: "Тяга", modifierPct: 6 },
  push: { labelRu: "День жима", shortRu: "Жим", modifierPct: 0 },
  rest: { labelRu: "День отдыха", shortRu: "Отдых", modifierPct: -18 },
  deload: { labelRu: "Разгрузка", shortRu: "Разгрузка", modifierPct: 0 },
};

export interface DynamicDayBudget {
  weeklyBaseKcal: number;
  dayType: DupDayType;
  dayTypeLabelRu: string;
  modifierPct: number;
  deltaKcal: number;
  finalTargetKcal: number;
  targetMacros: {
    proteinG: number;
    fatG: number;
    carbsG: number;
    fiberG: number;
  };
  explanationRu: string;
  redsFloorActive: boolean;
  redsFloorKcal: number;
  redsNoticeRu: string | null;
}

export function buildDynamicDayBudget(input: {
  baseTargetKcal: number;
  tdeeKcal?: number;
  weightKg: number;
  ffmKg: number;
  bmrKcal: number;
  sex: BiologicalSex;
  goalMode: GoalMode;
  dayType: DupDayType;
  carbCyclingEnabled?: boolean;
  dynamicDailyEeeKcal?: number;
}): DynamicDayBudget {
  const periodizer = new MacroPeriodizer();
  const baseKcal = Math.round(input.dayType === "deload" && input.tdeeKcal ? input.tdeeKcal : input.baseTargetKcal);
  const macroResult = periodizer.allocateDailyMacros(
    input.baseTargetKcal,
    input.weightKg,
    input.ffmKg,
    input.sex,
    input.goalMode,
    input.dayType,
    input.tdeeKcal ?? input.baseTargetKcal,
    input.carbCyclingEnabled ?? true,
  );

  // IOC 2023 RED-S energy availability safety floor (never a medical diagnosis)
  const minEaFactor = input.sex === "female" ? (input.goalMode === "mini_cut" ? 27 : 30) : input.goalMode === "mini_cut" ? 22 : 25;
  const eee = Math.max(0, input.dynamicDailyEeeKcal ?? 0);
  const eaFloor = minEaFactor * input.ffmKg + eee;
  const bmrFloor = 0.95 * input.bmrKcal;
  const absFloor = input.sex === "female" ? 1200 : 1500;
  const redsFloorKcal = Math.round(Math.max(eaFloor, bmrFloor, absFloor));

  const redsFloorActive = macroResult.targetKcal <= redsFloorKcal + 10;
  const finalTargetKcal = Math.round(macroResult.targetKcal);
  const deltaKcal = finalTargetKcal - Math.round(input.baseTargetKcal);
  const meta = DAY_TYPE_META[input.dayType];
  const fiberG = Math.max(25, Math.round((finalTargetKcal / 1000) * 14));

  const carbsDeltaG = Math.round(deltaKcal / 4);
  let explanationRu: string;
  if (input.dayType === "deload") {
    explanationRu = `Неделя разгрузки: цель выровнена к поддерживающему расходу (${baseKcal} ккал) для восстановления.`;
  } else if (deltaKcal > 0) {
    explanationRu = `Белок (${Math.round(macroResult.proteinG)} г) и минимальные жиры (${Math.round(macroResult.fatG)} г) стабильны всю неделю. В ${meta.labelRu.toLowerCase()} переносим +${Math.abs(carbsDeltaG)} г углеводов из дней отдыха под рабочий объём; средний баланс недели сохраняется.`;
  } else if (deltaKcal < 0) {
    explanationRu = `Белок (${Math.round(macroResult.proteinG)} г) и жиры стабильны. В ${meta.labelRu.toLowerCase()} углеводы снижены на ${Math.abs(carbsDeltaG)} г, чтобы компенсировать прибавку в тяжёлые тренировочные дни.`;
  } else {
    explanationRu = `Базовый день недели без смещения углеводов: белок ${Math.round(macroResult.proteinG)} г, жиры ${Math.round(macroResult.fatG)} г, углеводы ${Math.round(macroResult.carbsG)} г.`;
  }

  return {
    weeklyBaseKcal: Math.round(input.baseTargetKcal),
    dayType: input.dayType,
    dayTypeLabelRu: meta.labelRu,
    modifierPct: meta.modifierPct,
    deltaKcal,
    finalTargetKcal,
    targetMacros: {
      proteinG: Math.round(macroResult.proteinG),
      fatG: Math.round(macroResult.fatG),
      carbsG: Math.round(macroResult.carbsG),
      fiberG,
    },
    explanationRu,
    redsFloorActive,
    redsFloorKcal,
    redsNoticeRu: redsFloorActive
      ? "Защитный пол энергии активен: бюджет не опускается ниже безопасного ориентира доступности энергии с учётом тренировки."
      : null,
  };
}

export interface ScheduleMismatchBanner {
  kind: "unplanned_workout_on_rest" | "missed_heavy_workout";
  suggestedDayType: DupDayType;
  messageRu: string;
  primaryCtaRu: string;
  secondaryCtaRu: string;
}

export function detectScheduleMismatch(input: {
  plannedDayType: DupDayType;
  actualWorkoutDayType: DupDayType | null;
  hasOverride: boolean;
  localHour: number;
  currentTargetKcal: number;
  suggestedTargetKcal?: number;
}): ScheduleMismatchBanner | null {
  if (input.hasOverride) return null;

  // Unplanned heavy workout logged on a rest day
  if (
    input.plannedDayType === "rest" &&
    input.actualWorkoutDayType &&
    input.actualWorkoutDayType !== "rest"
  ) {
    const meta = DAY_TYPE_META[input.actualWorkoutDayType];
    const diffText =
      input.suggestedTargetKcal && input.suggestedTargetKcal !== input.currentTargetKcal
        ? ` (${Math.round(input.currentTargetKcal)} → ${Math.round(input.suggestedTargetKcal)} ккал)`
        : "";
    return {
      kind: "unplanned_workout_on_rest",
      suggestedDayType: input.actualWorkoutDayType,
      messageRu: `Записана тренировка (${meta.labelRu.toLowerCase()}) · Пересчитать бюджет на сегодня${diffText}?`,
      primaryCtaRu: "Пересчитать сегодня",
      secondaryCtaRu: "Оставить как есть",
    };
  }

  // Heavy day scheduled, nothing logged by 20:00
  if (
    input.localHour >= 20 &&
    !input.actualWorkoutDayType &&
    (input.plannedDayType === "legs" || input.plannedDayType === "pull")
  ) {
    const meta = DAY_TYPE_META[input.plannedDayType];
    return {
      kind: "missed_heavy_workout",
      suggestedDayType: "rest",
      messageRu: `${meta.labelRu} сегодня не отмечена — переключить бюджет дня на «Отдых −18%»?`,
      primaryCtaRu: "Переключить на отдых",
      secondaryCtaRu: "Оставить как есть",
    };
  }

  return null;
}

export interface EnergyMetabolismPoint {
  date: string;
  rawWeightKg: number | null;
  metabolicTrendKg: number | null;
  creatineWaterKg: number;
  tdeeKcal: number | null;
  tdeeSigmaKcal: number | null;
  intakeKcal: number | null;
  deltaKcal: number | null;
}

export interface StrengthVolumePoint {
  date: string;
  energyBalanceKcal: number | null;
  volumeTolerance: number;
  topLiftE1rmKg: number | null;
  topLiftName: string | null;
  isDeload: boolean;
  hasJointDiscomfort: boolean;
}

export interface DayTypeAdherenceRow {
  dayType: "legs" | "pull" | "push" | "rest";
  labelRu: string;
  daysCount: number;
  proteinHitPct: number;
  avgKcalDelta: number;
  avgCarbsDeltaG: number;
}

export interface DiaryTrustIndex {
  weighedBarcodePct: number;
  labelRecipePct: number;
  textMeasuresPct: number;
  clarifiedPhotoPct: number;
  rawPhotoPct: number;
  trustScorePct: number;
  accurateDays14d: number;
  totalDays14d: number;
  effectiveKalmanK: number;
  leverageTipRu: string;
}

export interface PriorityNutritionInsight {
  id: string;
  priority: "P0" | "P1" | "P2" | "P3" | "P4";
  confidence: number;
  confidenceLabelRu: "Гипотеза" | "Устойчивый паттерн";
  titleRu: string;
  bodyRu: string;
  dismissibleTiming?: boolean;
}

export interface CrossDomainNutritionAnalytics {
  windowDays: 14 | 30 | 90 | 180;
  energyMetabolismSeries: EnergyMetabolismPoint[];
  energySummary: {
    trendDeltaKg: number | null;
    avgIntakeKcal: number | null;
    avgBalanceKcal: number | null;
    latestTdeeKcal: number | null;
    latestTdeeSigmaKcal: number | null;
  };
  strengthVolumeSeries: StrengthVolumePoint[];
  avgVolumeTolerance: number;
  dayTypeAdherence: DayTypeAdherenceRow[];
  adherenceSummaryRu: string | null;
  diaryTrustIndex: DiaryTrustIndex;
  priorityInsights: PriorityNutritionInsight[];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function computeBestWorkoutE1rm(w: Workout): { name: string; e1rmKg: number } | null {
  let best: { name: string; e1rmKg: number } | null = null;
  for (const ex of w.exercises ?? []) {
    const label = ex.displayNameSnapshot || ex.externalDefinition?.name || ex.exerciseId || "Упражнение";
    for (const s of ex.sets ?? []) {
      if (s.warmup || !s.weight || !s.reps) continue;
      const val = estimateSetE1rm(s.weight, s.reps);
      if (!best || val > best.e1rmKg) best = { name: label, e1rmKg: Math.round(val * 10) / 10 };
    }
  }
  return best;
}

export function buildCrossDomainNutritionAnalytics(input: {
  windowDays: 14 | 30 | 90 | 180;
  todayIso: string;
  nutritionLogs: readonly DailyNutritionLog[];
  foodEntries: readonly FoodEntry[];
  weighIns: readonly BodyweightEntry[];
  workouts: readonly Workout[];
  profile: NutritionProfile;
  goalMode: GoalMode;
  targetKcal: number;
  creatineStartDate?: string | null;
  creatineStopDate?: string | null;
  jointPainAreas?: readonly string[];
  deloadActive?: boolean;
  timingHintDismissed?: boolean;
}): CrossDomainNutritionAnalytics {
  const estimator = new AdaptiveTdeeEstimator();
  const prior = estimator.estimatePriorTdee(input.profile);
  const startIso = addCalendarDays(input.todayIso, -(input.windowDays - 1));

  // Run Kalman + Huber-EWMA up to today
  const tdee = estimator.estimateTdee(
    input.profile,
    input.weighIns,
    input.nutritionLogs,
    input.goalMode,
    input.todayIso,
    input.creatineStartDate ?? null,
    input.creatineStopDate ?? null,
  );
  const estTdeeVal = Math.round(tdee.adaptiveTdeeKcal || prior.priorTdeeKcal);
  const estTdeeSd = Math.round(tdee.uncertaintySdKcal ?? 140);

  const weightByDate = new Map(input.weighIns.map((w) => [w.date, w.weightKg]));
  const logByDate = new Map(input.nutritionLogs.map((l) => [l.date, l]));
  const workoutByDate = new Map<string, Workout[]>();
  for (const w of input.workouts) {
    const arr = workoutByDate.get(w.date) ?? [];
    arr.push(w);
    workoutByDate.set(w.date, arr);
  }

  const trendByDate = new Map<string, { trend: number; water: number }>();
  if (tdee.trendSeries) {
    for (const p of tdee.trendSeries) {
      trendByDate.set(p.date, {
        trend: p.metabolicTrendKg,
        water: Math.max(0, p.scaleTrendKg - p.metabolicTrendKg),
      });
    }
  }

  const energyMetabolismSeries: EnergyMetabolismPoint[] = [];
  const strengthVolumeSeries: StrengthVolumePoint[] = [];
  let intakeSum = 0;
  let intakeCount = 0;
  let tolSum = 0;
  let tolCount = 0;

  for (let i = 0; i < input.windowDays; i++) {
    const date = addCalendarDays(startIso, i);
    const log = logByDate.get(date);
    const tr = trendByDate.get(date);
    const rawW = weightByDate.get(date) ?? null;
    const isIncomplete =
      Boolean(log?.partialLog) ||
      log?.dayStatus === "incomplete_explicit" ||
      log?.dayStatus === "incomplete_auto";
    const intake = log && log.caloriesKcal > 0 && !isIncomplete ? Math.round(log.caloriesKcal) : null;
    const delta = intake !== null ? intake - estTdeeVal : null;

    if (intake !== null) {
      intakeSum += intake;
      intakeCount++;
    }

    energyMetabolismSeries.push({
      date,
      rawWeightKg: rawW,
      metabolicTrendKg: tr ? Math.round(tr.trend * 100) / 100 : rawW,
      creatineWaterKg: tr ? Math.round(tr.water * 100) / 100 : 0,
      tdeeKcal: estTdeeVal,
      tdeeSigmaKcal: estTdeeSd,
      intakeKcal: intake,
      deltaKcal: delta,
    });

    const dayWorkouts = workoutByDate.get(date) ?? [];
    const balance = delta ?? input.targetKcal - estTdeeVal;
    const volTol = Math.round(clamp(1.0 + (0.18 * balance) / 500, 0.72, 1.15) * 100) / 100;
    tolSum += volTol;
    tolCount++;

    let bestLift: { name: string; e1rmKg: number } | null = null;
    for (const w of dayWorkouts) {
      const b = computeBestWorkoutE1rm(w);
      if (b && (!bestLift || b.e1rmKg > bestLift.e1rmKg)) bestLift = b;
    }

    strengthVolumeSeries.push({
      date,
      energyBalanceKcal: delta,
      volumeTolerance: volTol,
      topLiftE1rmKg: bestLift?.e1rmKg ?? null,
      topLiftName: bestLift?.name ?? null,
      isDeload: Boolean(input.deloadActive && date === input.todayIso),
      hasJointDiscomfort: Boolean((input.jointPainAreas?.length ?? 0) > 0 && date === input.todayIso),
    });
  }

  const firstTrend = energyMetabolismSeries.find((p) => p.metabolicTrendKg !== null)?.metabolicTrendKg ?? null;
  const lastTrend = [...energyMetabolismSeries].reverse().find((p) => p.metabolicTrendKg !== null)?.metabolicTrendKg ?? null;

  // Block 3: Adherence by training day type
  const periodizer = new MacroPeriodizer();
  const buckets: Record<"legs" | "pull" | "push" | "rest", { count: number; pHit: number; kcalDelta: number; carbDelta: number }> = {
    legs: { count: 0, pHit: 0, kcalDelta: 0, carbDelta: 0 },
    pull: { count: 0, pHit: 0, kcalDelta: 0, carbDelta: 0 },
    push: { count: 0, pHit: 0, kcalDelta: 0, carbDelta: 0 },
    rest: { count: 0, pHit: 0, kcalDelta: 0, carbDelta: 0 },
  };
  for (let i = 0; i < input.windowDays; i++) {
    const date = addCalendarDays(startIso, i);
    const log = logByDate.get(date);
    const isIncomplete =
      Boolean(log?.partialLog) ||
      log?.dayStatus === "incomplete_explicit" ||
      log?.dayStatus === "incomplete_auto";
    if (!log || log.caloriesKcal <= 0 || isIncomplete) continue;
    const dt = (log.dayType === "deload" || !log.dayType ? "push" : log.dayType) as "legs" | "pull" | "push" | "rest";
    const target = periodizer.allocateDailyMacros(
      input.targetKcal,
      input.profile.weightKg,
      prior.ffmKg,
      input.profile.sex,
      input.goalMode,
      dt,
      estTdeeVal,
      true,
    );
    const b = buckets[dt];
    b.count++;
    if ((log.proteinG ?? 0) >= target.proteinG * 0.9) b.pHit++;
    b.kcalDelta += log.caloriesKcal - target.targetKcal;
    b.carbDelta += (log.caloriesKcal - target.targetKcal) / 4;
  }

  const dayTypeAdherence: DayTypeAdherenceRow[] = (["legs", "pull", "push", "rest"] as const).map((dt) => {
    const b = buckets[dt];
    return {
      dayType: dt,
      labelRu: DAY_TYPE_META[dt].labelRu,
      daysCount: b.count,
      proteinHitPct: b.count > 0 ? Math.round((b.pHit / b.count) * 100) : 0,
      avgKcalDelta: b.count > 0 ? Math.round(b.kcalDelta / b.count) : 0,
      avgCarbsDeltaG: b.count > 0 ? Math.round(b.carbDelta / b.count) : 0,
    };
  });

  const legsRow = dayTypeAdherence.find((r) => r.dayType === "legs")!;
  const restRow = dayTypeAdherence.find((r) => r.dayType === "rest")!;
  let adherenceSummaryRu: string | null = null;
  if (legsRow.daysCount >= 2 && restRow.daysCount >= 2 && legsRow.avgKcalDelta < -180 && restRow.avgKcalDelta > 150) {
    adherenceSummaryRu =
      "Частый перекос: в дни ног недобор энергии и углеводов, а в дни отдыха — перебор сверх плана. Попробуйте сместить часть углеводов к дням ног.";
  }

  // Block 4: 14-day Diary Trust Index
  const trustStart = addCalendarDays(input.todayIso, -13);
  const recentEntries = input.foodEntries.filter(
    (e) => e.deletedAtMs === null && e.logDate >= trustStart && e.logDate <= input.todayIso,
  );
  let weighed = 0;
  let labelRec = 0;
  let clarified = 0;
  let rawPhoto = 0;
  let totalK = 0;
  for (const e of recentEntries) {
    const k = Math.max(0, e.macros.kcal);
    totalK += k;
    if (e.sourceType === "verified_barcode" || e.sourceType === "weighed_db") weighed += k;
    else if (e.sourceType === "label_ocr" || e.sourceType === "homemade_recipe") labelRec += k;
    else if (e.sourceType === "photo_plate_clarified" || e.clarificationApplied) clarified += k;
    else if (e.sourceType === "photo_plate" || e.sourceType === "llm_fallback_est") rawPhoto += k;
  }
  const pct = (v: number) => (totalK > 0 ? Math.round((v / totalK) * 100) : 0);
  const weighedBarcodePct = pct(weighed);
  const labelRecipePct = pct(labelRec);
  const clarifiedPhotoPct = pct(clarified);
  const rawPhotoPct = pct(rawPhoto);
  const textMeasuresPct = totalK > 0 ? Math.max(0, 100 - weighedBarcodePct - labelRecipePct - clarifiedPhotoPct - rawPhotoPct) : 0;

  const trustScorePct =
    totalK > 0
      ? Math.round(
          clamp(
            weighedBarcodePct * 1.0 +
              labelRecipePct * 0.9 +
              clarifiedPhotoPct * 0.78 +
              textMeasuresPct * 0.65 +
              rawPhotoPct * 0.4,
            0,
            100,
          ),
        )
      : 0;

  const recentDates = new Set<string>();
  const accurateDates = new Set<string>();
  for (const l of input.nutritionLogs) {
    const isIncomplete =
      Boolean(l.partialLog) ||
      l.dayStatus === "incomplete_explicit" ||
      l.dayStatus === "incomplete_auto";
    if (l.date >= trustStart && l.date <= input.todayIso && l.caloriesKcal > 0 && !isIncomplete) {
      recentDates.add(l.date);
      const daySigma = l.sigmaKcalDay ?? 210;
      if (daySigma / Math.max(400, l.caloriesKcal) <= 0.15) accurateDates.add(l.date);
    }
  }
  const effectiveKalmanK = Math.round(clamp(0.02 + (trustScorePct / 100) * 0.16, 0.02, 0.18) * 1000) / 1000;
  const leverageTipRu =
    rawPhotoPct >= 25
      ? "Ответы на 1–2 уточняющих чипа после фото поднимут индекс доверия и ускорят калибровку реального расхода."
      : textMeasuresPct >= 40
        ? "Взвешивание 2–3 основных продуктов дня (крупа, мясо, масло) заметно сузит коридор ±ккал."
        : "Хорошая точность дневника — фильтр Калмана уверенно учитывает эти дни в расчёте TDEE.";

  // Block 5: Priority ConflictArbiter insights (P0..P4, ZERO medical diagnoses)
  const insights: PriorityNutritionInsight[] = [];
  const avgBal = intakeCount > 0 ? Math.round(intakeSum / intakeCount - estTdeeVal) : 0;
  const avgVolTol = tolCount > 0 ? Math.round((tolSum / tolCount) * 100) / 100 : 1.0;
  const hasJointPain = (input.jointPainAreas?.length ?? 0) > 0;
  const eaMin = input.profile.sex === "female" ? 30 : 25;
  const nearFloor = input.targetKcal <= Math.round(eaMin * prior.ffmKg + 60);

  if (nearFloor && hasJointPain) {
    insights.push({
      id: "p0_floor_joint",
      priority: "P0",
      confidence: 0.85,
      confidenceLabelRu: "Устойчивый паттерн",
      titleRu: "Осторожно с объёмом при низком бюджете",
      bodyRu:
        "Энергетический запас близок к защитному полу, а в журнале отмечен дискомфорт в суставах. Безопаснее снизить рабочий объём на 20–30% или запланировать разгрузку; при сохранении боли обратитесь к врачу.",
    });
  }

  if (input.creatineStartDate && input.creatineStartDate >= addCalendarDays(input.todayIso, -14)) {
    insights.push({
      id: "p1_creatine_mask",
      priority: "P1",
      confidence: 0.82,
      confidenceLabelRu: "Устойчивый паттерн",
      titleRu: "Водная задержка на старте креатина",
      bodyRu:
        "Рост веса в первые 2 недели после начала приёма креатина обычно связан с задержкой воды, а не с набором жира. Цели питания пока менять рано.",
    });
  }

  if (avgBal < -350 && avgVolTol < 0.88 && insights.length < 2) {
    insights.push({
      id: "p2_deficit_fatigue",
      priority: "P2",
      confidence: 0.62,
      confidenceLabelRu: "Гипотеза",
      titleRu: "Усталость может опережать восстановление",
      bodyRu:
        "При заметном дефиците переносимость объёма снижается. Если ближайшая сессия пройдёт тяжелее обычного, стоит рассмотреть разгрузку и неделю на уровне поддержания.",
    });
  }

  if (legsRow.daysCount >= 2 && legsRow.avgCarbsDeltaG <= -45 && insights.length < 2) {
    insights.push({
      id: "p3_legs_carbs",
      priority: "P3",
      confidence: 0.78,
      confidenceLabelRu: "Устойчивый паттерн",
      titleRu: "Недобор углеводов в дни ног",
      bodyRu: `В последние дни ног углеводов было ниже плана в среднем на ${Math.abs(legsRow.avgCarbsDeltaG)} г. Попробуйте сместить часть углеводов к тяжёлым тренировочным дням.`,
    });
  }

  if (!input.timingHintDismissed && insights.length < 2) {
    const todayW = workoutByDate.get(input.todayIso) ?? [];
    if (todayW.length > 0 && legsRow.daysCount >= 1) {
      insights.push({
        id: "p4_peri_workout",
        priority: "P4",
        confidence: 0.56,
        confidenceLabelRu: "Гипотеза",
        titleRu: "Ориентир по питанию вокруг тренировки",
        bodyRu:
          "Длительные тяжёлые тренировки ног и тяги натощак (>8 ч без еды) могут ограничивать число качественных подходов. Можно попробовать 25–40 г углеводов и 20–30 г белка за 30–60 минут до зала и сравнить ощущения.",
        dismissibleTiming: true,
      });
    }
  }

  const filteredInsights = insights.filter((x) => x.confidence >= 0.45).slice(0, 2);

  return {
    windowDays: input.windowDays,
    energyMetabolismSeries,
    energySummary: {
      trendDeltaKg:
        firstTrend !== null && lastTrend !== null ? Math.round((lastTrend - firstTrend) * 100) / 100 : null,
      avgIntakeKcal: intakeCount > 0 ? Math.round(intakeSum / intakeCount) : null,
      avgBalanceKcal: intakeCount > 0 ? avgBal : null,
      latestTdeeKcal: estTdeeVal,
      latestTdeeSigmaKcal: estTdeeSd,
    },
    strengthVolumeSeries,
    avgVolumeTolerance: avgVolTol,
    dayTypeAdherence,
    adherenceSummaryRu,
    diaryTrustIndex: {
      weighedBarcodePct,
      labelRecipePct,
      textMeasuresPct,
      clarifiedPhotoPct,
      rawPhotoPct,
      trustScorePct,
      accurateDays14d: accurateDates.size,
      totalDays14d: recentDates.size,
      effectiveKalmanK,
      leverageTipRu,
    },
    priorityInsights: filteredInsights,
  };
}

// ============================================================================
// BODY & STRENGTH ASSESSMENT + GOAL PREVIEW ENGINE (Epistemic Humility, Zero-Deps)
// ============================================================================

export interface GoalPreviewOption {
  goalMode: GoalMode;
  labelRu: string;
  shortTagRu: string;
  summaryRu: string;
  targetKcal: number;
  deltaFromTdeeKcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
  fiberG: number;
  weeklyRateKg: number;
  weeklyRateLabelRu: string;
  recommended: boolean;
}

export interface BodyAssessment {
  bmi: number;
  bmiPositionPct: number;
  bmiZone: "underweight" | "normal" | "athletic_high" | "overweight" | "high";
  bmiLabelRu: string;
  bmiNoteRu: string;
  ffmKg: number;
  estimatedBfPct: number;
  ffmi: number;
  normalizedFfmi: number;
  ffmiTierRu: string;
  priorTdeeKcal: number;
  bmrKcal: number;
  strengthContext: {
    sbdTotalKg: number;
    relativeBw: number | null;
    squatE1rmKg: number | null;
    benchE1rmKg: number | null;
    deadliftE1rmKg: number | null;
    workoutsLast28d: number;
    levelRu: string;
    summaryRu: string;
  };
  recommendedGoal: GoalMode;
  recommendedLabelRu: string;
  recommendationReasonRu: string;
  goalPreviews: GoalPreviewOption[];
}

const GOAL_LABELS_RU: Readonly<Record<GoalMode, { label: string; tag: string; desc: string }>> = {
  cut: {
    label: "Сушка",
    tag: "−18% · классика",
    desc: "Полноценное снижение жира с высоким белком и сохранением рабочих весов на 8–16 недель.",
  },
  mild_cut: {
    label: "Лёгкая сушка",
    tag: "−10% · мягкий темп",
    desc: "Комфортный небольшой дефицит без голода и просадки энергии на тренировках.",
  },
  mini_cut: {
    label: "Экспресс-сушка",
    tag: "−25% · 4–6 недель",
    desc: "Короткий интенсивный рывок на 4–6 недель с максимальным белком между фазами набора.",
  },
  recomp: {
    label: "Рекомпозиция",
    tag: "Мышцы + рельеф",
    desc: "Постепенное улучшение состава тела при стабильном весе и повышенном белке.",
  },
  maintenance: {
    label: "Поддержание",
    tag: "Ровный баланс",
    desc: "Удержание текущего веса, восстановление сил и точная калибровка реального расхода.",
  },
  lean_bulk: {
    label: "Набор сухой массы",
    tag: "+9% · минимум жира",
    desc: "Аккуратный чистый профицит для качественного роста мышц без лишнего жира.",
  },
  bulk: {
    label: "Набор массы",
    tag: "+16% · сила и объём",
    desc: "Активный профицит калорий и углеводов для быстрого роста мышечной массы и силовых.",
  },
};

const GOAL_PREVIEW_ORDER: readonly GoalMode[] = [
  "cut",
  "mild_cut",
  "recomp",
  "maintenance",
  "lean_bulk",
  "bulk",
];

/**
 * Computes athlete-aware BMI, Janmahasatian FFM, normalized FFMI, strength tier context,
 * a non-diagnostic recommended nutrition phase, and exact kcal/macro previews for all 5 goals.
 */
export function computeBodyAssessment(input: {
  profile: NutritionProfile;
  tdeeKcal?: number | null;
  sbdTotalKg?: number;
  squatE1rmKg?: number | null;
  benchE1rmKg?: number | null;
  deadliftE1rmKg?: number | null;
  workoutsLast28d?: number;
}): BodyAssessment {
  const { profile } = input;
  const est = new AdaptiveTdeeEstimator().estimatePriorTdee(profile);
  const baseTdee = Math.round(
    input.tdeeKcal && Number.isFinite(input.tdeeKcal) && input.tdeeKcal >= 1100
      ? input.tdeeKcal
      : est.priorTdeeKcal,
  );

  const heightM = Math.max(1.2, Math.min(2.4, profile.heightCm / 100));
  const bmi = Math.round((profile.weightKg / (heightM * heightM)) * 10) / 10;
  // Map BMI 16..34 onto 0..100% visual gauge
  const bmiPositionPct = Math.round(Math.max(2, Math.min(98, ((bmi - 16) / 18) * 100)));

  const ffmi = Math.round((est.ffmKg / (heightM * heightM)) * 10) / 10;
  const normalizedFfmi = Math.round((ffmi + 6.1 * (1.8 - heightM)) * 10) / 10;

  const isMale = profile.sex === "male";
  const highMuscle = isMale ? normalizedFfmi >= 21.0 : normalizedFfmi >= 17.5;
  const ffmiTierRu = isMale
    ? normalizedFfmi >= 23.0
      ? "Высокая мышечная база"
      : normalizedFfmi >= 20.5
        ? "Атлетическая база"
        : normalizedFfmi >= 18.5
          ? "Средняя база"
          : "Начальная база"
    : normalizedFfmi >= 19.0
      ? "Высокая мышечная база"
      : normalizedFfmi >= 16.5
        ? "Атлетическая база"
        : normalizedFfmi >= 14.5
          ? "Средняя база"
          : "Начальная база";

  let bmiZone: BodyAssessment["bmiZone"];
  let bmiLabelRu: string;
  let bmiNoteRu: string;
  if (bmi < 18.5) {
    bmiZone = "underweight";
    bmiLabelRu = "Ниже нормы (<18.5)";
    bmiNoteRu = "Масса ниже базового диапазона — для роста силы и мышц лучше комфортный профицит.";
  } else if (bmi < 25.0) {
    bmiZone = "normal";
    bmiLabelRu = "Норма (18.5–24.9)";
    bmiNoteRu = "Комфортный диапазон для силовых тренировок: можно гибко выбирать набор, рекомпозицию или поддержание.";
  } else if (bmi < 27.5 && highMuscle) {
    bmiZone = "athletic_high";
    bmiLabelRu = "Выше 25 · атлетический";
    bmiNoteRu = `Для силового атлета ИМТ часто завышен из-за мышечной массы (расчётный FFMI ${normalizedFfmi}) — ориентируйся на форму, динамику силы и тренд веса.`;
  } else if (bmi < 30.0) {
    bmiZone = "overweight";
    bmiLabelRu = "Повышен (25–29.9)";
    bmiNoteRu =
      highMuscle
        ? `Часть массы приходится на мышцы (FFMI ${normalizedFfmi}), но умеренный дефицит или рекомпозиция улучшат соотношение силы к весу.`
        : "Умеренное снижение жировой массы улучшит выносливость, восстановление и относительную силу.";
  } else {
    bmiZone = "high";
    bmiLabelRu = "Высокий (30+)";
    bmiNoteRu = "Оптимален спокойный устойчивый дефицит с высоким белком и силовыми тренировками (не медицинская оценка).";
  }

  // Strength context from real Tyaga workouts
  const sbdTotalKg = Math.max(0, Math.round((input.sbdTotalKg ?? 0) * 10) / 10);
  const relativeBw =
    sbdTotalKg > 0 && profile.weightKg > 0
      ? Math.round((sbdTotalKg / profile.weightKg) * 100) / 100
      : null;
  const workoutsLast28d = Math.max(0, Math.round(input.workoutsLast28d ?? 0));

  let levelRu = "Базовый";
  let effectiveLevel: NutritionProfile["trainingLevel"] = profile.trainingLevel ?? "intermediate";
  if (relativeBw !== null) {
    const advThresh = isMale ? 4.5 : 3.2;
    const intThresh = isMale ? 3.2 : 2.2;
    if (relativeBw >= advThresh) {
      levelRu = "Продвинутый";
      effectiveLevel = "advanced";
    } else if (relativeBw >= intThresh) {
      levelRu = "Уверенный средний";
      effectiveLevel = "intermediate";
    } else {
      levelRu = "Развивающийся";
      effectiveLevel = "novice";
    }
  } else if (workoutsLast28d >= 12) {
    levelRu = "Регулярный";
    effectiveLevel = "intermediate";
  } else if (workoutsLast28d > 0) {
    levelRu = "В ритме";
    effectiveLevel = "novice";
  }

  const strengthSummaryRu =
    sbdTotalKg > 0 && relativeBw !== null
      ? `Тотал ~${Math.round(sbdTotalKg)} кг (${relativeBw.toFixed(2)}× веса тела) · ${workoutsLast28d} трен. за 28 дней`
      : workoutsLast28d > 0
        ? `${workoutsLast28d} тренировок за 28 дней · расчётные 1ПМ появятся после записей приседа, жима и тяги`
        : "Пока нет записанных тренировок — расчёт опирается на выбранную частоту занятий";

  // Evidence-based goal recommendation (epistemic humility: user can always override)
  const bf = est.estimatedBfPct;
  let recommendedGoal: GoalMode;
  let recommendationReasonRu: string;

  if (bmi < 18.8) {
    recommendedGoal = "bulk";
    recommendationReasonRu =
      "Масса ниже комфортной базы — активный профицит (+16%) с высоким объёмом углеводов ускорит рост силы и мышц.";
  } else if (bmi < 20.0 || (isMale ? bf <= 12.5 : bf <= 20.5)) {
    recommendedGoal = "lean_bulk";
    recommendationReasonRu =
      "Небольшой процент жира и запас по массе — набор сухой массы (+9%) даст качественный прирост силы и мышц без лишнего жира.";
  } else if (bmi >= 28.0 && !highMuscle) {
    recommendedGoal = "cut";
    recommendationReasonRu =
      "Классическая сушка (−18%) с высоким белком снизит жировую массу при сохранении рабочих весов.";
  } else if (isMale ? bf >= 22.5 : bf >= 30.5) {
    recommendedGoal = effectiveLevel === "novice" ? "recomp" : "cut";
    recommendationReasonRu =
      effectiveLevel === "novice"
        ? "На текущем этапе отлично сработает рекомпозиция: можно одновременно укреплять силовые и плавно улучшать состав тела."
        : "Оценка состава тела указывает на запас для классической сушки (−18%) перед следующей фазой набора.";
  } else if (isMale ? bf >= 17.5 : bf >= 25.5) {
    recommendedGoal = effectiveLevel === "advanced" ? "mild_cut" : "recomp";
    recommendationReasonRu =
      effectiveLevel === "advanced"
        ? "Лёгкая сушка (−10%) мягко освежит форму без просадки силовых и глубокой усталости."
        : "Комфортная середина: рекомпозиция позволит растить силу и постепенно убирать лишнее без жёстких ограничений.";
  } else {
    recommendedGoal = workoutsLast28d >= 6 || effectiveLevel !== "novice" ? "lean_bulk" : "maintenance";
    recommendationReasonRu =
      recommendedGoal === "lean_bulk"
        ? "Отличная атлетическая база и регулярные тренировки — набор сухой массы (+9%) даст стабильный прогресс в зале."
        : "Сбалансированная форма — поддержание закрепит привычки и откалибрует точный расход TDEE.";
  }

  // Build exact kcal + macro preview for all 6 strategy options
  const periodizer = new MacroPeriodizer();
  const sessionsWk = profile.weeklyTrainingSessions ?? 4;
  const netDailyEeeKcal = (3.2 * est.ffmKg * sessionsWk) / 7;

  const goalPreviews: GoalPreviewOption[] = GOAL_PREVIEW_ORDER.map((mode) => {
    const cfg = PHASE_CONFIG[mode];
    const targetRatePct = cfg.ratePctByLevel[effectiveLevel];
    let rawGoalDelta = ((targetRatePct / 100) * profile.weightKg * cfg.kcalPerKg) / 7;
    if (mode === "recomp") {
      const bfCut = isMale ? 16.0 : 25.0;
      rawGoalDelta = est.estimatedBfPct > bfCut ? -150 : 0;
    }
    const goalDelta = Math.max(cfg.deltaBounds[0], Math.min(cfg.deltaBounds[1], rawGoalDelta));
    const eaFactor = isMale
      ? mode === "mini_cut"
        ? 22.0
        : 25.0
      : mode === "mini_cut"
        ? 27.0
        : 30.0;
    const safetyFloorKcal = Math.ceil(Math.max(eaFactor * est.ffmKg + netDailyEeeKcal, 0.95 * est.bmrKcal, isMale ? 1500 : 1200) / 10) * 10;
    const targetKcal = Math.max(safetyFloorKcal, Math.round((baseTdee + goalDelta) / 10) * 10);
    const macros = periodizer.allocateDailyMacros(
      targetKcal,
      profile.weightKg,
      est.ffmKg,
      profile.sex,
      mode,
      "push",
      baseTdee,
      false,
    );
    const proteinG = Math.round(macros.proteinG);
    const fatG = Math.round(macros.fatG);
    const carbsG = Math.round(macros.carbsG);
    const exactKcal = proteinG * 4 + fatG * 9 + carbsG * 4;
    const weeklyRateKg = Math.round(((targetRatePct / 100) * profile.weightKg) * 100) / 100;
    const weeklyRateLabelRu =
      Math.abs(weeklyRateKg) < 0.05
        ? "Стабильный вес"
        : `${weeklyRateKg > 0 ? "+" : ""}${weeklyRateKg.toFixed(2)} кг/нед`;

    return {
      goalMode: mode,
      labelRu: GOAL_LABELS_RU[mode].label,
      shortTagRu: GOAL_LABELS_RU[mode].tag,
      summaryRu: GOAL_LABELS_RU[mode].desc,
      targetKcal: exactKcal,
      deltaFromTdeeKcal: Math.round(exactKcal - baseTdee),
      proteinG,
      fatG,
      carbsG,
      fiberG: Math.max(25, Math.round((exactKcal / 1000) * 14)),
      weeklyRateKg,
      weeklyRateLabelRu,
      recommended: mode === recommendedGoal,
    };
  });

  return {
    bmi,
    bmiPositionPct,
    bmiZone,
    bmiLabelRu,
    bmiNoteRu,
    ffmKg: Math.round(est.ffmKg * 10) / 10,
    estimatedBfPct: Math.round(est.estimatedBfPct * 10) / 10,
    ffmi,
    normalizedFfmi,
    ffmiTierRu,
    priorTdeeKcal: Math.round(est.priorTdeeKcal),
    bmrKcal: Math.round(est.bmrKcal),
    strengthContext: {
      sbdTotalKg,
      relativeBw,
      squatE1rmKg: input.squatE1rmKg ?? null,
      benchE1rmKg: input.benchE1rmKg ?? null,
      deadliftE1rmKg: input.deadliftE1rmKg ?? null,
      workoutsLast28d,
      levelRu,
      summaryRu: strengthSummaryRu,
    },
    recommendedGoal,
    recommendedLabelRu: GOAL_LABELS_RU[recommendedGoal].label,
    recommendationReasonRu,
    goalPreviews,
  };
}
