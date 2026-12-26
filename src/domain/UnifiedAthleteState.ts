import { addCalendarDays, browserTimeZone, daysBetween, localDate } from "../lib/calendar";
import { exerciseForEntry } from "../lib/catalog";
import type { Routine, Workout } from "../lib/types";
import {
  AdaptiveNutritionEngine,
  NutritionStore,
  type DailyNutritionLog,
  type GoalMode,
  type NutritionProfile,
  type TdeeEstimateReport,
  type TrainingLevel,
  type WeeklyCheckInResult,
} from "./AdaptiveNutritionEngine";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { BiomechanicsProfileStore } from "./BiomechanicsProfile";
import { BodyMeasurementsStore, type BodyMeasurementEntry } from "./BodyMeasurements";
import {
  BodyweightStrengthCouplingEngine,
  type BodyweightStrengthCoupling,
} from "./BodyweightStrengthCoupling";
import { BodyweightTracker, type BodyweightEntry } from "./BodyweightTracker";
import {
  ConflictArbiter,
  type ArbitratedOutput,
  type CandidateRecommendation,
} from "./ConflictArbiter";
import { DeloadEngine, type DeloadEvaluationV2, type EnergyStatus } from "./DeloadEngine";
import { JointGuardEngine, JointPainStore, type JointPainLog } from "./JointGuardEngine";
import { LaidDupPlan } from "./LaidDupPlan";
import { MuscleReadiness, type MuscleReadinessV2Item } from "./MuscleReadiness";
import { SessionTelemetry } from "./SessionTelemetry";
import { SupplementsStore, type CreatineWindowDetection, type SupplementsState } from "./Supplements";
import { TrainingCalendar } from "./TrainingCalendar";

export interface UnifiedAthleteState {
  asOfDateIso: string;
  safety: {
    jointPainByZone: Record<"lumbar" | "anterior_shoulder" | "elbow" | "knee" | "wrist", 0 | 1 | 2 | 3>;
    maxPainSeverity: 0 | 1 | 2 | 3;
    energyAvailabilityKcalPerKgFfm: number | null;
    redsRiskFlag: "none" | "watch" | "floor_breached";
  };
  confounders: {
    creatineMaskActive: boolean;
    creatineMaskMode: "none" | "loading" | "slow_ramp" | "washout";
    creatineSource: "manual" | "supplements" | "none";
    creatineStartDate: string | null;
    creatineStopDate: string | null;
    edemaWaterMaskActive: boolean;
    edemaMaskDates: string[];
    kalmanNoiseMultiplier: number;
    detrainingDaysSinceLastSession: number;
    adherence4w: number;
  };
  fatigue: {
    axialEwmaRatio: number;
    localEwmaRatio: number;
    muscleReadinessByGroup: Record<string, number>;
    readinessItems: MuscleReadinessV2Item[];
    deloadTriggered: boolean;
    deloadActiveSignals: Array<"S1" | "S2" | "S3" | "S4" | "S5">;
    deloadEvaluation: DeloadEvaluationV2;
  };
  energy: {
    trendWeightKg: number | null;
    ffmKg: number | null;
    whtr: number | null;
    trainingLevel: TrainingLevel;
    phase: "deficit" | "maintenance" | "surplus" | "unknown";
    energyStatus: EnergyStatus;
    dailyBalanceKcal: number | null;
    avgDailyEee7dKcal: number;
    avgDailyEee28dKcal: number;
    kEnergyMultiplier: number;
    tdeeReport: TdeeEstimateReport | null;
    weeklyCheckIn: WeeklyCheckInResult | null;
    coupling: BodyweightStrengthCoupling;
  };
  telemetry: {
    userRestFactor: number;
    userTransitionSec: number;
    recentShortRestSharePct: number;
  };
  arbiter: ArbitratedOutput;
}

export interface BuildUnifiedAthleteStateInput {
  workouts: readonly Workout[];
  routines: readonly Routine[];
  today?: string;
  timeZone?: string;
  now?: Date;
  accountId?: string;
  /** Optional explicit overrides (for pure unit tests without localStorage). */
  bodyweightEntries?: readonly BodyweightEntry[];
  measurements?: readonly BodyMeasurementEntry[];
  nutritionProfile?: NutritionProfile;
  nutritionLogs?: readonly DailyNutritionLog[];
  goalMode?: GoalMode;
  creatineStartDate?: string | null;
  creatineStopDate?: string | null;
  weeksInPhase?: number;
  previousTargetKcal?: number | null;
  supplements?: SupplementsState | null;
  painLogs?: readonly JointPainLog[];
  longLevers?: boolean;
  isDeloadActive?: boolean;
}

const clamp = (val: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, val));
const round1 = (val: number) => Math.round(val * 10) / 10;
const round2 = (val: number) => Math.round(val * 100) / 100;

/**
 * Вычисляет непрерывный множитель восстановительной ёмкости `kEnergy` (tyaga-core v3, Блок 5.2 #8):
 * `clamp(1.0 + 0.18 * dailyBalanceKcal / 500, 0.72, 1.15)`.
 */
export function continuousEnergyCapacityMultiplier(
  dailyBalanceKcal: number | null,
  fallbackStatus: EnergyStatus = "unknown",
): number {
  if (dailyBalanceKcal !== null && Number.isFinite(dailyBalanceKcal)) {
    return round2(clamp(1.0 + (0.18 * dailyBalanceKcal) / 500, 0.72, 1.15));
  }
  switch (fallbackStatus) {
    case "deficit":
      return 0.85;
    case "optimal_surplus":
      return 1.1;
    case "high_surplus":
      return 1.15;
    default:
      return 1.0;
  }
}

/**
 * Детектор посттренировочного воспалительного отёка (EIMD/DOMS, 24–72 ч) по журналу тренировок (Блок 2.4).
 * Активирует маску `M_edema = 2.5` после всплеска осевого/ножного объёма (>1.4× 28д среднего)
 * или после первой тренировки вслед за паузой >= 10 дней.
 */
export function detectEdemaWaterMaskDates(
  workouts: readonly Workout[],
  today: string,
  timeZone?: string,
  now = new Date(),
): string[] {
  const from42 = addCalendarDays(today, -41);
  const recent = new AnalyticsFacts([...workouts], {
    from: from42,
    through: today,
    timeZone,
    now,
    setKind: "working",
    completedOnly: true,
  })
    .workouts()
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!recent.length) return [];

  // O(N) подсчёт тяжёлых осевых/ножных сетов по каталогу (с фолбэком на ID, если упражнение отсутствует)
  const LEG_ZONES = new Set(["quads", "hamstrings", "glutes", "calves"]);
  const scores: Array<{ date: string; score: number }> = [];
  for (const w of recent) {
    let score = 0;
    for (const e of w.exercises) {
      const def = exerciseForEntry(e);
      const isLegOrAxial = def
        ? DeloadEngine.axialLoadMultiplier(def) >= 1.5 ||
          def.primary.some((m) => LEG_ZONES.has(m)) ||
          Boolean(def.custom?.declaredZones?.some((m) => LEG_ZONES.has(m)))
        : /squat|deadlift|rdl|lunge|legpress|hack|hinge|calf|hamstring/i.test(e.exerciseId);
      for (const s of e.sets) {
        if (!s.done || s.warmup || s.kind === "reactivation") continue;
        score += isLegOrAxial ? 1.5 : 0.4;
      }
    }
    scores.push({ date: w.date, score });
  }

  const avgScore =
    scores.reduce((sum, x) => sum + x.score, 0) / Math.max(1, scores.length);
  const maskDates = new Set<string>();

  for (let i = 0; i < scores.length; i++) {
    const cur = scores[i];
    const gapFromPrev = i > 0 ? daysBetween(scores[i - 1].date, cur.date) : 0;
    const isReturnSpike = i > 0 && gapFromPrev >= 10 && cur.score >= 4;
    const isVolumeSpike = scores.length >= 4 && cur.score >= 8 && cur.score > avgScore * 1.4;
    if (isReturnSpike || isVolumeSpike) {
      // Пик воспалительного отёка: +1, +2, +3 дня после сессии (24–72 ч)
      for (let d = 1; d <= 3; d++) {
        const dt = addCalendarDays(cur.date, d);
        if (dt <= today) maskDates.add(dt);
      }
    }
  }

  return [...maskDates].sort();
}

/**
 * Главный построитель однонаправленного DAG `UnifiedAthleteState` (L0 → L1 → L2 → L3, сложность O(N)).
 * Все аналитические движки и UI-компоненты читают один согласованный снимок без циклов и рассинхрона.
 */
export function buildUnifiedAthleteState(input: BuildUnifiedAthleteStateInput): UnifiedAthleteState {
  const tz = input.timeZone ?? browserTimeZone();
  const effectiveNow =
    input.now ??
    (input.today && localDate(new Date(), tz) !== input.today
      ? new Date(`${input.today}T12:00:00Z`)
      : new Date());
  const today = input.today ?? localDate(effectiveNow, tz);
  const workouts = [...input.workouts];
  const routines = [...input.routines];

  // --- L0: Сбор сырых хранилищ (с поддержкой явных overrides для тестов) ---
  let bwEntries: readonly BodyweightEntry[] = input.bodyweightEntries ?? [];
  let measurements: readonly BodyMeasurementEntry[] = input.measurements ?? [];
  let savedNutrition = null as ReturnType<NutritionStore["readRaw"]>;
  let painLogs: readonly JointPainLog[] = input.painLogs ?? [];
  let longLevers = input.longLevers ?? false;
  let supplements = input.supplements ?? null;

  if (input.accountId) {
    try {
      if (!input.bodyweightEntries) {
        bwEntries = BodyweightTracker.fromSyncedCache(input.accountId, tz).getEntries();
      }
      if (!input.measurements) {
        measurements = BodyMeasurementsStore.read(input.accountId);
      }
      if (!input.nutritionProfile || !input.nutritionLogs) {
        savedNutrition = new NutritionStore(input.accountId).readRaw(today);
      }
      if (!input.painLogs) {
        painLogs = JointPainStore.read(undefined, effectiveNow.getTime(), input.accountId);
      }
      if (input.longLevers === undefined) {
        longLevers = BiomechanicsProfileStore.read(undefined, input.accountId).longLevers;
      }
      if (input.supplements === undefined) {
        supplements = SupplementsStore.load(input.accountId);
      }
    } catch {
      // Non-browser test environments
    }
  }

  // --- L1: Канонические фильтры и маски (Supplements → Creatine, Workouts → EEE & Edema & Telemetry) ---
  const creatineAuto: CreatineWindowDetection = supplements
    ? SupplementsStore.detectCreatineWindow(supplements, today)
    : { active: false, mode: "none", startDate: null, stopDate: null, maskDays: 0 };

  const manualCrStart = input.creatineStartDate ?? savedNutrition?.creatineStartDate ?? null;
  const manualCrStop = input.creatineStopDate ?? savedNutrition?.creatineStopDate ?? null;
  const creatineSource: "manual" | "supplements" | "none" = manualCrStart
    ? "manual"
    : creatineAuto.startDate
      ? "supplements"
      : "none";
  const effectiveCrStart = manualCrStart ?? creatineAuto.startDate;
  const effectiveCrStop = manualCrStop ?? creatineAuto.stopDate;

  const edemaMaskDates = detectEdemaWaterMaskDates(workouts, today, tz, effectiveNow);
  const edemaSet = new Set(edemaMaskDates);
  const edemaWaterMaskActive = edemaSet.has(today);

  // Базовая оценка тренда веса (Huber-EWMA) до расчёта EEE
  const nutEngine = new AdaptiveNutritionEngine();
  const trendSeries = nutEngine.tdeeEstimator.computeTrendWeight(
    bwEntries.filter((e) => e.date <= today),
    effectiveCrStart,
    0.15,
    0.008,
    0.6,
    7,
    effectiveCrStop,
  );
  const latestTrendPt = trendSeries.at(-1) ?? null;
  const trendWeightKg = latestTrendPt ? round1(latestTrendPt.scaleTrendKg) : null;
  const bwForEee = trendWeightKg ?? savedNutrition?.profile.weightKg ?? input.nutritionProfile?.weightKg ?? 75;

  // Динамический чистый EEE из реальных тренировок за 7 и 28 дней (вместо 5.25)
  const start7 = addCalendarDays(today, -6);
  const start28 = addCalendarDays(today, -27);
  const w7 = new AnalyticsFacts(workouts, { from: start7, through: today, timeZone: tz, now: effectiveNow }).workouts();
  const w28 = new AnalyticsFacts(workouts, { from: start28, through: today, timeZone: tz, now: effectiveNow }).workouts();

  const sumEee = (list: Workout[]) =>
    list.reduce(
      (sum, w) =>
        sum + (w.sessionTiming?.estimatedNetEeeKcal ?? SessionTelemetry.estimateSessionNetEeeKcal(w, bwForEee)),
      0,
    );
  const avgDailyEee7dKcal = round1(sumEee(w7) / 7);
  const avgDailyEee28dKcal = round1(sumEee(w28) / 28);

  // Персональный темп отдыха и переходов
  const timingProfile = SessionTelemetry.computeUserTimingProfile(workouts);

  // Посещаемость за 28 дней (4 недели)
  let planned28 = 0;
  let done28 = 0;
  if (routines.length > 0) {
    const routinesWithHistory = new Set(workouts.map((w) => w.routineId).filter((id): id is string => Boolean(id)));
    for (let d = 27; d >= 0; d--) {
      const dayIso = addCalendarDays(today, -d);
      const slots = TrainingCalendar.onDate(routines, dayIso);
      for (const slot of slots) {
        const isLaid = Boolean(LaidDupPlan.periodizationOf(slot.routine));
        if (!isLaid && !routinesWithHistory.has(slot.routine.id)) continue;
        const completed = Boolean(TrainingCalendar.completed(slot, workouts));
        if (d === 0 && !completed) continue;
        planned28++;
        if (completed) done28++;
      }
    }
  }
  const adherence4w =
    planned28 > 0 ? round2(done28 / planned28) : round2(Math.min(1, w28.length / 10));

  // Давность последней тренировки (Detraining)
  const pastDates = workouts
    .filter((w) => w.date <= today && w.exercises.some((e) => e.sets.some((s) => s.done && !s.warmup)))
    .map((w) => w.date)
    .sort();
  const lastWorkoutDate = pastDates.at(-1) ?? null;
  const detrainingDaysSinceLastSession = lastWorkoutDate ? daysBetween(lastWorkoutDate, today) : 0;

  // --- L1b: Фильтр Калмана TDEE (с авто-масками креатина и отёка + реальным EEE) ---
  const nutritionProfile: NutritionProfile | null =
    input.nutritionProfile ??
    (savedNutrition
      ? {
          ...savedNutrition.profile,
          weightKg: trendWeightKg ?? savedNutrition.profile.weightKg,
          weeklyTrainingSessions: round2(w28.length / 4),
          longLevers,
        }
      : null);
  const nutritionLogs = input.nutritionLogs ?? savedNutrition?.logs ?? [];
  const goalMode: GoalMode = input.goalMode ?? savedNutrition?.goalMode ?? "maintenance";

  let tdeeReport: TdeeEstimateReport | null = null;
  let energyStatus: EnergyStatus = "unknown";
  let dailyBalanceKcal: number | null = null;
  let energyAvailabilityKcalPerKgFfm: number | null = null;
  let ffmKg: number | null = null;

  if (nutritionProfile && (bwEntries.length > 0 || nutritionLogs.length > 0)) {
    tdeeReport = nutEngine.tdeeEstimator.estimateTdee(
      nutritionProfile,
      bwEntries,
      nutritionLogs,
      goalMode,
      today,
      effectiveCrStart,
      effectiveCrStop,
      { edemaMaskDates: edemaSet },
    );
    ffmKg = tdeeReport.prior.ffmKg;
    const bridged = nutEngine.energyBridge.deriveEnergyStatus(
      tdeeReport,
      savedNutrition?.lastEnergyStatus ?? "unknown",
    );
    energyStatus = bridged.energyStatus;
    dailyBalanceKcal = tdeeReport.netEnergyBalanceKcal;
    if (dailyBalanceKcal === null && tdeeReport.confidence >= 0.35 && Math.abs(tdeeReport.rateKgPerWeek) > 0.01) {
      // Lite-режим: оценка баланса по наклону Huber-EWMA (Δкг/нед × 7700 / 7)
      dailyBalanceKcal = Math.round((tdeeReport.rateKgPerWeek * 7700) / 7);
    }
    if (tdeeReport.avgIntake14dKcal !== null && ffmKg > 0) {
      energyAvailabilityKcalPerKgFfm = round1((tdeeReport.avgIntake14dKcal - avgDailyEee7dKcal) / ffmKg);
    }
  } else if (trendSeries.length >= 2) {
    // Без настроенного профиля питания: оцениваем фазу из Huber-EWMA тренда веса
    const recent = trendSeries.filter((p) => p.date >= addCalendarDays(today, -21));
    if (recent.length >= 2) {
      const span = daysBetween(recent[0].date, recent[recent.length - 1].date);
      if (span >= 7) {
        const rateKgWk = ((recent[recent.length - 1].metabolicTrendKg - recent[0].metabolicTrendKg) * 7) / span;
        const ratePctWk = (rateKgWk / recent[0].metabolicTrendKg) * 100;
        dailyBalanceKcal = Math.round((rateKgWk * 7700) / 7);
        energyStatus =
          ratePctWk <= -0.25
            ? "deficit"
            : ratePctWk < 0.2
              ? "maintenance"
              : ratePctWk <= 0.5
                ? "optimal_surplus"
                : "high_surplus";
      }
    }
  }

  const phase: UnifiedAthleteState["energy"]["phase"] =
    energyStatus === "deficit"
      ? "deficit"
      : energyStatus === "maintenance"
        ? "maintenance"
        : energyStatus === "optimal_surplus" || energyStatus === "high_surplus"
          ? "surplus"
          : "unknown";
  const kEnergyMultiplier = continuousEnergyCapacityMultiplier(dailyBalanceKcal, energyStatus);

  // Суставная безопасность (JointGuard v3)
  const rawJointZones = JointGuardEngine.activeZoneSeverities(painLogs, effectiveNow.getTime());
  const jointPainByZone = {
    lumbar: rawJointZones.lumbar,
    anterior_shoulder: rawJointZones.shoulder_anterior,
    elbow: rawJointZones.elbow,
    knee: rawJointZones.knee_patellar,
    wrist: rawJointZones.wrist,
  } as const;
  const maxPainSeverity = Math.max(
    jointPainByZone.lumbar,
    jointPainByZone.anterior_shoulder,
    jointPainByZone.elbow,
    jointPainByZone.knee,
    jointPainByZone.wrist,
  ) as 0 | 1 | 2 | 3;
  const jointS5 = new JointGuardEngine().evaluateDeloadS5(painLogs, effectiveNow.getTime());

  // --- L2: Усталость (Dual-EWMA v2 с непрерывным kEnergy + 12-групповая готовность) ---
  const deloadEvaluation = DeloadEngine.evaluateV2(workouts, {
    now: effectiveNow,
    today,
    timeZone: tz,
    isLongLimbed: longLevers,
    energyStatus,
    dailyBalanceKcal: dailyBalanceKcal ?? undefined,
    currentBodyweightKg: trendWeightKg ?? undefined,
    painFlagsCount: jointS5.painFlagsCount,
    corePainRepeated: jointS5.corePainRepeated,
  });
  const readinessItems = MuscleReadiness.fromWorkoutsV2(workouts, today, tz, effectiveNow);
  const muscleReadinessByGroup = Object.fromEntries(
    readinessItems.map((r) => [r.id, r.readinessPct]),
  );

  const signalShortMap: Record<string, "S1" | "S2" | "S3" | "S4" | "S5"> = {
    S1_e1rm_drop: "S1",
    S2_rir_drift: "S2",
    S3_ewma_overload: "S3",
    S4_rep_drop: "S4",
    S5_pain: "S5",
  };
  const deloadActiveSignals = deloadEvaluation.triggeredSignals
    .map((s) => signalShortMap[s])
    .filter((s): s is "S1" | "S2" | "S3" | "S4" | "S5" => Boolean(s));

  const ewmaMaxRatio = Math.max(deloadEvaluation.axialUtilization, deloadEvaluation.localUtilization);
  const worstE1rmDropPct = deloadEvaluation.e1rmDropExercises.length
    ? Math.max(...deloadEvaluation.e1rmDropExercises.map((e) => Math.abs(e.dropPct))) / 100
    : 0;

  // Подключаем реальные e1rmDropPct, ewmaFatigueHigh и avgDailyEee7dKcal в WeeklyCheckIn!
  const weeksFromSavedPhase = savedNutrition?.phaseStartedDate
    ? Math.max(1, Math.floor(daysBetween(savedNutrition.phaseStartedDate, today) / 7) + 1)
    : 1;
  const weeklyCheckIn =
    tdeeReport && nutritionProfile
      ? nutEngine.phaseController.computeWeeklyCheckIn(tdeeReport, nutritionProfile, goalMode, {
          previousTargetKcal: input.previousTargetKcal ?? savedNutrition?.currentTargetKcal ?? null,
          weeksInPhase: input.weeksInPhase ?? weeksFromSavedPhase,
          e1rmDropPct: worstE1rmDropPct,
          ewmaFatigueHigh: ewmaMaxRatio >= 0.85,
          dynamicDailyEeeKcal: avgDailyEee7dKcal > 0 ? avgDailyEee7dKcal : undefined,
        })
      : null;

  // RED-S оценка (IOC 2023)
  const sex = nutritionProfile?.sex ?? "male";
  const eaThresh = sex === "female" ? 30 : 25;
  const redsRiskFlag: UnifiedAthleteState["safety"]["redsRiskFlag"] =
    weeklyCheckIn?.safetyFloorHit ||
    (energyAvailabilityKcalPerKgFfm !== null && energyAvailabilityKcalPerKgFfm < eaThresh)
      ? "floor_breached"
      : energyAvailabilityKcalPerKgFfm !== null && energyAvailabilityKcalPerKgFfm <= eaThresh + 3
        ? "watch"
        : "none";

  // Обхват талии и WHtR
  const waistLatest = BodyweightStrengthCouplingEngine.smoothWaistDelta(measurements, addCalendarDays(today, -83), today).latestCm;
  const whtr =
    waistLatest && nutritionProfile?.heightCm && nutritionProfile.heightCm > 100
      ? round2(waistLatest / nutritionProfile.heightCm)
      : null;

  // Креатиновая маска
  const creatineMaskActive = latestTrendPt?.inCreatineWindow === true || creatineAuto.active;
  const creatineMaskMode: UnifiedAthleteState["confounders"]["creatineMaskMode"] = !creatineMaskActive
    ? "none"
    : manualCrStop && today >= manualCrStop
      ? "washout"
      : creatineAuto.active
        ? creatineAuto.mode
        : "slow_ramp";
  const kalmanNoiseMultiplier = round2((creatineMaskActive ? 4.0 : 1.0) * (edemaWaterMaskActive ? 2.5 : 1.0));

  // Недельный рабочий объём
  const weeklyWorkingSets = new AnalyticsFacts(workouts, {
    from: start7,
    through: today,
    timeZone: tz,
    now: effectiveNow,
    setKind: "working",
    completedOnly: true,
  }).sets().length;

  // Двухоконная связка Вес тела × Сила × Талия × Приверженность
  const coupling = BodyweightStrengthCouplingEngine.analyze({
    workouts,
    trendSeries,
    measurements,
    today,
    timeZone: tz,
    now: effectiveNow,
    heightCm: nutritionProfile?.heightCm ?? null,
    sex,
    trainingLevel: nutritionProfile?.trainingLevel ?? "intermediate",
    goalMode: nutritionProfile ? goalMode : null,
    adherence4w,
    ewmaMaxRatio,
    rirDrift: deloadEvaluation.rirDrift,
    weeklyWorkingSets,
    energyAvailabilityKcalPerKgFfm,
    creatineMaskActive,
    detrainingActive: detrainingDaysSinceLastSession >= 14,
    dailyBalanceKcal,
  });

  // --- L3: Сборка кандидатов и арбитраж конфликтов (`ConflictArbiter`, 1+1 бюджет внимания) ---
  const candidates: CandidateRecommendation[] = [];

  if (maxPainSeverity >= 2) {
    candidates.push({
      id: "arbiter-joint-pain",
      priority: "P0",
      domain: "joint_safety",
      rootCauseKey: "joint_pain",
      confidence: 1.0,
      title: "Ограничение по суставному дискомфорту",
      detail: `Отмечена боль уровня ${maxPainSeverity}/3 — повышение весов и объёма в нагружающих движениях заблокировано.`,
      suggestion: "Используй безопасные замены из JointGuard и при острой/ночной боли обратись к врачу.",
      metric: `Боль ${maxPainSeverity}/3`,
      suppressesDomains: ["progression", "hypertrophy"],
    });
  }

  if (redsRiskFlag === "floor_breached") {
    candidates.push({
      id: "arbiter-reds-floor",
      priority: "P0",
      domain: "energy_safety",
      rootCauseKey: "low_energy_availability",
      confidence: 0.95,
      title: "Нижняя граница доступности энергии",
      detail: `Расчётная доступность энергии ${energyAvailabilityKcalPerKgFfm !== null ? `${energyAvailabilityKcalPerKgFfm} ккал/кг FFM` : "у нижнего порога"} — дальнейшее углубление дефицита заблокировано.`,
      suggestion: "Не снижай калории ниже безопасного пола и сократи объём тренировок до поддерживающего (MV).",
      metric: energyAvailabilityKcalPerKgFfm !== null ? `EA ${energyAvailabilityKcalPerKgFfm}` : "Пол IOC",
      suppressesDomains: ["hypertrophy", "progression"],
    });
  }

  if (creatineMaskActive || edemaWaterMaskActive) {
    candidates.push({
      id: "arbiter-water-mask",
      priority: "P1",
      domain: "confounder_mask",
      rootCauseKey: "water_retention_mask",
      confidence: 0.85,
      title: creatineMaskActive ? "Активна маска креатина" : "Возможна задержка воды после нагрузки",
      detail: creatineMaskActive
        ? "Прибавка веса в первые 2–4 недели приёма (или сдвиг после отмены) креатина учитывается как водная флуктуация и не искажает TDEE."
        : "После всплеска тяжёлой нагрузки на ноги или возврата после паузы весы 24–72 ч могут показывать временный отёк.",
      suggestion: "Оценивай динамику питания после завершения окна стабилизации.",
      metric: `R ×${kalmanNoiseMultiplier}`,
    });
  }

  if (timingProfile.sampleSessions >= 2 && timingProfile.recentShortRestSharePct >= 35) {
    candidates.push({
      id: "arbiter-short-rest-trend",
      priority: "P1",
      domain: "rest_validity",
      rootCauseKey: "short_rest_habit",
      confidence: 0.8,
      title: "Частый короткий отдых между подходами",
      detail: `В ${timingProfile.recentShortRestSharePct}% недавних рабочих подходов пауза была короче плана (<75%). Это снижает повторения без истинной системной усталости.`,
      suggestion: "Дай себе полный плановый отдых на базовых подходах — недоотдохнувшие сеты исключены из тревог разгрузки.",
      metric: `${timingProfile.recentShortRestSharePct}% коротких`,
    });
  }

  if (planned28 >= 4 && adherence4w < 0.65 && detrainingDaysSinceLastSession < 14) {
    candidates.push({
      id: "arbiter-low-adherence",
      priority: "P1",
      domain: "adherence",
      rootCauseKey: "low_adherence",
      confidence: 0.85,
      title: "Низкая регулярность тренировок за 4 недели",
      detail: `Выполнено ${Math.round(adherence4w * 100)}% запланированных сессий — оценка плато и профицита временно приостановлена.`,
      suggestion: "Верни стабильный ритм тренировок на 2–3 недели, прежде чем менять программу или калорийность.",
      metric: `${Math.round(adherence4w * 100)}% плана`,
      suppressesDomains: ["progression"],
    });
  }

  if (deloadEvaluation.status === "deload_recommended" || input.isDeloadActive) {
    candidates.push({
      id: "arbiter-fatigue-deload",
      priority: "P2",
      domain: "fatigue_deload",
      rootCauseKey: "accumulated_fatigue",
      confidence: 0.9,
      title: input.isDeloadActive ? "Идёт разгрузочная неделя" : "Совпали сигналы накопленной нагрузки",
      detail: deloadEvaluation.summary,
      suggestion: "Сфокусируйся на восстановлении (50% объёма, RIR 3–4), без смены программы и погони за рекордами.",
      metric: `EWMA ${Math.round(ewmaMaxRatio * 100)}%`,
      suppressesDomains: ["progression", "hypertrophy"],
    });
  }

  const primaryCoupling =
    coupling.longTerm.quadrant !== "INSUFFICIENT_DATA" &&
    coupling.longTerm.confidence >= coupling.shortTerm.confidence
      ? coupling.longTerm
      : coupling.shortTerm;

  if (primaryCoupling.quadrant !== "INSUFFICIENT_DATA") {
    const isUrgentCut = primaryCoupling.quadrant === "Q8_ffm_or_reds_risk";
    candidates.push({
      id: `arbiter-coupling-${primaryCoupling.quadrant}`,
      priority: isUrgentCut ? "P2" : "P3",
      domain: "energy_coupling",
      rootCauseKey:
        primaryCoupling.quadrant === "Q4_accumulated_fatigue"
          ? "accumulated_fatigue"
          : isUrgentCut
            ? "low_energy_availability"
            : `coupling_${primaryCoupling.quadrant}`,
      confidence: primaryCoupling.confidence,
      title: coupling.headline,
      detail: coupling.detail,
      suggestion: coupling.suggestion,
      metric: coupling.quadrantLabel,
      ...(isUrgentCut ? { suppressesDomains: ["progression", "hypertrophy"] as CandidateRecommendation["suppressesDomains"] } : {}),
    });
  }

  const arbiter = ConflictArbiter.arbitrate(candidates);

  return {
    asOfDateIso: today,
    safety: {
      jointPainByZone,
      maxPainSeverity,
      energyAvailabilityKcalPerKgFfm,
      redsRiskFlag,
    },
    confounders: {
      creatineMaskActive,
      creatineMaskMode,
      creatineSource,
      creatineStartDate: effectiveCrStart,
      creatineStopDate: effectiveCrStop,
      edemaWaterMaskActive,
      edemaMaskDates,
      kalmanNoiseMultiplier,
      detrainingDaysSinceLastSession,
      adherence4w,
    },
    fatigue: {
      axialEwmaRatio: deloadEvaluation.axialUtilization,
      localEwmaRatio: deloadEvaluation.localUtilization,
      muscleReadinessByGroup,
      readinessItems,
      deloadTriggered: deloadEvaluation.status === "deload_recommended",
      deloadActiveSignals,
      deloadEvaluation,
    },
    energy: {
      trendWeightKg,
      ffmKg,
      whtr,
      trainingLevel: nutritionProfile?.trainingLevel ?? "intermediate",
      phase,
      energyStatus,
      dailyBalanceKcal,
      avgDailyEee7dKcal,
      avgDailyEee28dKcal,
      kEnergyMultiplier,
      tdeeReport,
      weeklyCheckIn,
      coupling,
    },
    telemetry: {
      userRestFactor: timingProfile.userRestFactor,
      userTransitionSec: timingProfile.userTransitionSec,
      recentShortRestSharePct: timingProfile.recentShortRestSharePct,
    },
    arbiter,
  };
}
