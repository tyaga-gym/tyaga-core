import { exerciseTrend, nextStep, progressionPlan, seriesGuidance } from "./ExerciseProgress";
import { exerciseResults } from "./ExerciseResults";
import { goalLabel, type SeriesGoal } from "./SeriesGoals";
import { LaidV2Log } from "./LaidV2Log";
import { LaidV2Progression } from "./LaidV2Progression";
import { addCalendarDays, daysBetween, localDate } from "../lib/calendar";
import { feeling } from "../lib/sessionFeeling";
import type { Muscle, Routine, Workout } from "../lib/types";
import { AdaptiveNutritionEngine, NutritionStore } from "./AdaptiveNutritionEngine";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { BiomechanicsEngine, type LaidCycleAudit, type WeeklyBiomechanicsReport } from "./BiomechanicsEngine";
import { BiomechanicsProfileStore } from "./BiomechanicsProfile";
import { BodyweightTracker } from "./BodyweightTracker";
import {
  DeloadEngine,
  type DeloadEvaluationV2,
  type EnergyStatus,
} from "./DeloadEngine";
import type { DeloadPlanRecord } from "./DeloadPlan";
import { GymInventoryStore } from "./GymInventory";
import { JointGuardEngine, JointPainStore } from "./JointGuardEngine";
import { LaidDupPlan } from "./LaidDupPlan";
import {
  MuscleReadiness,
  type MuscleReadinessV2Item,
} from "./MuscleReadiness";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";
import { PersonalRecordsCalculator, type BalanceRatios } from "./PersonalRecords";
import {
  ProgressionEngine,
  toProgressionInventory,
  type DetrainingPlan,
} from "./ProgressionEngine";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { ExerciseAvoidStore } from "./SubstitutionPolicy";
import { TrainingCalendar } from "./TrainingCalendar";
import { TrainingProgram } from "./TrainingProgram";
import { VolumeLandmarksCalculator, type WeeklyVolumeReport } from "./VolumeLandmarks";
import type { VolumeReferenceOverrides } from "./VolumeReferences";
import { exerciseById, exerciseForEntry } from "../lib/model";

export type CoachLoadStatus = "no_data" | "recorded" | "attention";
export type CoachInsightCategory = "overload" | "underload" | "progress" | "balance";
export type CoachSeverity = "critical" | "warn" | "good" | "info";

export type CoachStateV2 =
  | "PEAK_PROGRESSIVE"
  | "NO_DATA"
  | "MANAGE_FATIGUE"
  | "DELOAD_ACTIVE"
  | "OVERLOAD_WARNING";

export interface CoachActionV2 {
  id: string;
  priority: 1 | 2 | 3;
  kind: "deload" | "detraining" | "tm_update" | "plateau" | "progression";
  title: string;
  detail: string;
  metric?: string;
  exerciseKey?: string;
}

export interface WeightIncreaseRecommendationV2 {
  exerciseId: string;
  name: string;
  fromKg: number;
  toKg: number;
  targetReps: number;
  label: string;
}

export interface SmartCoachV2Summary {
  state: CoachStateV2;
  stateLabel: string;
  verdict: string;
  deload: DeloadEvaluationV2;
  readiness: MuscleReadinessV2Item[];
  detraining: DetrainingPlan;
  /** Строго максимум 3 приоритизированных действия с правилами подавления шума. */
  actions: CoachActionV2[];
  /** Рекомендации повышения веса (гарантированно пусто при DELOAD_ACTIVE, OVERLOAD_WARNING и Detraining). */
  weightIncreaseRecommendations: WeightIncreaseRecommendationV2[];
  silenceActive: boolean;
  painExerciseIds: ReadonlySet<string>;
  /** Энергетический статус, учтённый при расчёте порогов разгрузки (питание v5 или кеш массы тела). */
  energyStatus: EnergyStatus;
}

export interface SmartCoachAnalyzeOptions {
  lesson?: import("./CoachMemory").LessonFor;
  seriesGoals?: readonly SeriesGoal[];
  volumeReferences?: VolumeReferenceOverrides;
  isLongLimbed?: boolean;
  energyStatus?: EnergyStatus;
  currentBodyweightKg?: number;
}

export interface CoachInsight {
  id: string;
  category: CoachInsightCategory;
  severity: CoachSeverity;
  title: string;
  detail: string;
  action: string;
  metric?: string;
}

export interface LiftTrend {
  key: string;
  exerciseId: string;
  name: string;
  context?: string;
  recentE1rm: number;
  priorE1rm: number;
  changePct: number;
  sessionsCount: number;
  confidence: "high" | "moderate" | "low";
  status: "rising" | "plateau" | "dip";
}

export interface NextSessionSuggestion {
  focusLabels: string[];
  recommendedRir: string;
  headline: string;
  reason: string;
}

export interface SmartCoachReport {
  volume: WeeklyVolumeReport;
  performanceDrops: DeloadEvaluationV2["observedPerformanceDrops"];
  status: CoachLoadStatus;
  statusLabel: string;
  headline: string;
  /** Legacy read-only alias: last 7 dates / weekly mean of the disjoint previous 21 dates. Not a risk score. */
  acwr: number | null;
  acuteSets: number;
  workouts7d: number;
  workouts28d: number;
  overloadedMuscles: Array<{ muscle: Muscle; name: string; sets: number }>;
  aboveReferenceMuscles: Array<{ muscle: Muscle; name: string; sets: number; mrv: number }>;
  liftTrends: LiftTrend[];
  insights: CoachInsight[];
  nextSession: NextSessionSuggestion;
  /** Выполнение запланированных тренировок по программам за последние 14 дней. */
  planAdherence: { planned: number; done: number; pct: number } | null;
  /** Сдвиг среднего RIR за последние 14 дн. vs предыдущие 15–42 дн. (отрицательный = те же веса даются тяжелее). */
  rirDrift: number | null;
  /** Упражнения, скрытые по причине дискомфорта/боли (до пересмотра) или помеченные painFlags. */
  painFlagsSummary: { count: number; names: string[] };
  /** Активна ли сейчас разгрузочная неделя (ручная разгрузка, периодическая 5-я неделя или неделя 10 после Лейда). */
  activeDeload: { active: boolean; reason: string } | null;
  biomechanics: WeeklyBiomechanicsReport;
  ratios: BalanceRatios;
  laidAudit: LaidCycleAudit | null;
  /** Единое ядро SmartCoach v2/v3: сглаженная нагрузка, 12 групп мышц и варианты изменения программы. */
  v2: SmartCoachV2Summary;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function daysDiff(fromIso: string, toIso: string): number {
  return Math.max(
    0,
    Math.round((Date.parse(`${toIso}T12:00:00Z`) - Date.parse(`${fromIso}T12:00:00Z`)) / 86_400_000),
  );
}

export function inferEnergyAndBodyweight(
  accountId: string | undefined,
  today: string,
  timeZone: string | undefined,
  opts?: SmartCoachAnalyzeOptions,
): { energyStatus: EnergyStatus; currentBodyweightKg?: number } {
  let energyStatus: EnergyStatus = opts?.energyStatus ?? "unknown";
  let currentBodyweightKg = opts?.currentBodyweightKg;
  if (currentBodyweightKg !== undefined && (!Number.isFinite(currentBodyweightKg) || currentBodyweightKg <= 0)) {
    currentBodyweightKg = undefined;
  }
  if (accountId && (opts?.energyStatus === undefined || opts?.currentBodyweightKg === undefined)) {
    try {
      const tracker = BodyweightTracker.fromSyncedCache(accountId, timeZone);
      const entries = tracker.getEntries();
      const stats = tracker.getStats();
      if (opts?.currentBodyweightKg === undefined && stats?.currentKg) {
        currentBodyweightKg = stats.currentKg;
      }
      if (opts?.energyStatus === undefined) {
        const nutritionStore = new NutritionStore(accountId);
        const savedNutrition = nutritionStore.readRaw(today);
        if (savedNutrition && (savedNutrition.logs.length > 0 || entries.length > 0)) {
          const engine = new AdaptiveNutritionEngine();
          const tdee = engine.tdeeEstimator.estimateTdee(
            {
              ...savedNutrition.profile,
              weightKg: stats?.currentKg ?? savedNutrition.profile.weightKg,
            },
            entries,
            savedNutrition.logs,
            savedNutrition.goalMode,
            today,
            savedNutrition.creatineStartDate,
            savedNutrition.creatineStopDate,
          );
          const bridged = engine.energyBridge.deriveEnergyStatus(
            tdee,
            savedNutrition.lastEnergyStatus,
          );
          if (bridged.energyStatus !== "unknown") {
            energyStatus = bridged.energyStatus;
          }
        }
        if (energyStatus === "unknown" && entries.length >= 2) {
          const engine = new AdaptiveNutritionEngine();
          const trend = engine.tdeeEstimator.computeTrendWeight(
            entries.filter((e) => e.date <= today),
            null,
            0.15,
            0.008,
            0.6,
            7,
            null,
          );
          const recent = trend.filter((p) => p.date >= addCalendarDays(today, -21));
          if (recent.length >= 2) {
            const span = daysBetween(recent[0].date, recent[recent.length - 1].date);
            if (span >= 7 && recent[0].metabolicTrendKg > 0) {
              const rateKgWk =
                ((recent[recent.length - 1].metabolicTrendKg - recent[0].metabolicTrendKg) * 7) / span;
              const ratePctWk = (rateKgWk / recent[0].metabolicTrendKg) * 100;
              energyStatus =
                ratePctWk <= -0.20
                  ? "deficit"
                  : ratePctWk < 0.12
                    ? "maintenance"
                    : ratePctWk < 0.50
                      ? "optimal_surplus"
                      : "high_surplus";
            }
          }
        }
      }
    } catch {
      // Ignore storage errors in non-browser/test environments
    }
  }
  return { energyStatus, currentBodyweightKg };
}

/** Recorded observations and optional programme templates; no readiness or risk score. */
export class SmartCoach {
  static analyze(
    workouts: Workout[],
    routines: Routine[],
    today: string,
    timeZone?: string,
    now?: Date,
    accountId?: string,
    deload?: DeloadPlanRecord | null,
    options?: SmartCoachAnalyzeOptions,
  ): SmartCoachReport {
    const effectiveNow =
      now ??
      (localDate(new Date(), timeZone) === today
        ? new Date()
        : new Date(`${today}T12:00:00Z`));
    const bio = BiomechanicsEngine.analyzeWeek(workouts, today, { timeZone, now: effectiveNow });
    const volumeWeek = VolumeLandmarksCalculator.assessWeek(workouts, today, { timeZone, now: effectiveNow, volumeReferences: options?.volumeReferences });

    // Сначала разрешаем правки и отбираем выполненную работу, затем проверяем план и даты.
    const logged = new AnalyticsFacts(workouts, { through: today, timeZone, now: effectiveNow }).workouts();
    // Выполнение плана за последние 14 дней
    let planned14 = 0;
    let done14 = 0;
    if (routines.length > 0) {
      const routinesWithHistory = new Set(
        logged.map((w) => w.routineId).filter((id): id is string => Boolean(id)),
      );
      for (let d = 13; d >= 0; d--) {
        const dayIso = addCalendarDays(today, -d);
        const slots = TrainingCalendar.onDate(routines, dayIso);
        for (const slot of slots) {
          const isLaid = Boolean(LaidDupPlan.periodizationOf(slot.routine));
          if (!isLaid && !routinesWithHistory.has(slot.routine.id)) continue;
          const completed = Boolean(TrainingCalendar.completed(slot, logged));
          if (d === 0 && !completed) continue;
          planned14++;
          if (completed) done14++;
        }
      }
    }
    const planAdherence =
      planned14 > 0
        ? { planned: planned14, done: done14, pct: Math.round((done14 / planned14) * 100) }
        : null;

    // Сводка ограничений по боли (avoid list + painFlags в циклах Лейда)
    const painExerciseIds = new Set<string>();
    const painNameSet = new Set<string>();
    if (accountId) {
      for (const item of new ExerciseAvoidStore(accountId).read()) {
        if (item.reason !== "pain") continue;
        painExerciseIds.add(item.exerciseId);
        painNameSet.add(exerciseById(item.exerciseId)?.name ?? item.exerciseId);
      }
    }
    for (const r of routines) {
      const p = LaidDupPlan.periodizationOf(r);
      if (p?.painFlags?.length) {
        for (const lift of p.painFlags) {
          painNameSet.add(LaidDupPlan.liftLabel(lift, p.substitutions, p.version));
          painExerciseIds.add(LaidDupPlan.liftExerciseId(lift, p.substitutions, p.version));
        }
      }
    }
    const painFlagsSummary = { count: painNameSet.size, names: [...painNameSet] };

    const start7 = addCalendarDays(today, -6);
    const start28 = addCalendarDays(today, -27);
    const start56 = addCalendarDays(today, -55);
    const recent7 = logged.filter(w => w.date >= start7);
    const recent28 = logged.filter(w => w.date >= start28);
    const hasData = recent28.length > 0;
    const acuteSets = volumeWeek.workingSets;
    const { weeklyBaseline } = volumeWeek.overall;
    const acwr = weeklyBaseline !== null && acuteSets > 0 ? acuteSets / weeklyBaseline : null;
    const ratios = new PersonalRecordsCalculator(recent28, effectiveNow).calculateRatios(timeZone);
    const aboveReferenceMuscles = volumeWeek.assessments
      .filter((a) => a.status === "above_reference")
      .sort((a, b) => (b.actualSets - b.bracket.mrv) - (a.actualSets - a.bracket.mrv))
      .map((a) => ({ muscle: a.muscle, name: a.muscleName, sets: a.actualSets, mrv: a.bracket.mrv }));

    // Детектор прогресса и плато по e1RM (последние 21 день против 22–56 дней назад; исключаем разгрузки)
    const splitDate = addCalendarDays(today, -20);
    const nonDeloadWorkouts = logged.filter((w) => !DeloadEngine.isDeloadName(w.name));
    const recentPrs = new PersonalRecordsCalculator(
      new AnalyticsFacts(nonDeloadWorkouts, { from: splitDate, through: today, timeZone, now: effectiveNow }).workouts(),
      effectiveNow,
    ).calculateRecords(timeZone);
    const priorPrs = new Map(
      new PersonalRecordsCalculator(
        new AnalyticsFacts(nonDeloadWorkouts, { from: start56, through: addCalendarDays(splitDate, -1), timeZone, now: effectiveNow }).workouts(),
        effectiveNow,
      )
        .calculateRecords(timeZone)
        .map((p) => [p.key, p]),
    );

    const liftTrends: LiftTrend[] = [];
    for (const pr of recentPrs) {
      const prior = priorPrs.get(pr.key);
      if (!pr.bestE1rm || !prior?.bestE1rm) continue;
      const sessionsCount = pr.workoutCount + prior.workoutCount;
      if (sessionsCount < 3) continue;
      const changePct = round1(((pr.bestE1rm.e1rm - prior.bestE1rm.e1rm) / prior.bestE1rm.e1rm) * 100);
      const status: LiftTrend["status"] =
        changePct >= 2 ? "rising" : changePct <= -2.5 ? "dip" : "plateau";
      const confidence: LiftTrend["confidence"] =
        sessionsCount >= 6 && pr.bestE1rm.reps <= 5
          ? "high"
          : sessionsCount >= 4 && pr.bestE1rm.reps <= 10
            ? "moderate"
            : "low";
      liftTrends.push({
        key: pr.key,
        exerciseId: pr.exerciseId,
        name: pr.name,
        ...(pr.context ? { context: pr.context } : {}),
        recentE1rm: pr.bestE1rm.e1rm,
        priorE1rm: prior.bestE1rm.e1rm,
        changePct,
        sessionsCount,
        confidence,
        status,
      });
    }
    liftTrends.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct));

    // Аудит цикла Дэвида Лейда и проверка активной разгрузочной недели
    const laidCycles = LaidDupPlan.cycles(routines);
    const laidAudit = laidCycles.length > 0
      ? BiomechanicsEngine.auditLaidCycle(laidCycles[0], workouts, today, { timeZone, now: effectiveNow })
      : null;
    const isManualDeload = !!deload && deload.until >= today;
    const recentCutoff35 = addCalendarDays(today, -35);
    const periodicDeloadRoutine = routines.find(
      (r) =>
        !LaidDupPlan.periodizationOf(r) &&
        logged.some((w) => w.routineId === r.id && w.date >= recentCutoff35 && w.date <= today) &&
        new TrainingProgram(r).isDeload(logged, today),
    );
    const laidStates = laidCycles.map((c) => ({ cycle: c, state: LaidDupPlan.cycleState(c, workouts, today) }));
    const laidDeloadEntry = laidStates.find((x) => x.state.isCurrentDeload);
    const laidFinishedEntry = laidStates.find(({ state }) =>
      !LaidDupPlan.usesRollingWeek(state.first) && state.position.finished &&
      state.rawWeek === state.totalWeeks &&
      !LaidDupPlan.isDeloadWeek(state.first, state.totalWeeks - 1),
    );
    const activeDeload: SmartCoachReport["activeDeload"] = isManualDeload
      ? { active: true, reason: `Включена разгрузка до ${deload!.until}` }
      : laidDeloadEntry
        ? {
            active: true,
            reason: `Разгрузочная неделя цикла Дэвида Лейда (неделя ${laidDeloadEntry.state.rawWeek + 1})`,
          }
        : periodicDeloadRoutine
          ? { active: true, reason: `Плановая разгрузочная неделя программы «${periodicDeloadRoutine.name}»` }
          : laidFinishedEntry
            ? { active: true, reason: "Первая неделя после завершения цикла Дэвида Лейда" }
            : null;
    const isDeloadWeek = !!activeDeload?.active;

    // === Модуль 6: SmartCoach v2 (определяем состояние и правила тишины до генерации инсайтов) ===
    const { energyStatus, currentBodyweightKg } = inferEnergyAndBodyweight(
      accountId,
      today,
      timeZone,
      options,
    );
    const isLongLimbed = options?.isLongLimbed ?? BiomechanicsProfileStore.read(undefined, accountId).longLevers;
    const jointS5 = new JointGuardEngine().evaluateDeloadS5(
      JointPainStore.read(undefined, effectiveNow.getTime(), accountId),
      effectiveNow.getTime(),
    );
    const deloadV2 = DeloadEngine.evaluateV2(workouts, {
      now: effectiveNow,
      today,
      timeZone,
      isLongLimbed,
      energyStatus,
      currentBodyweightKg,
      painFlagsCount: Math.max(painFlagsSummary.count, jointS5.painFlagsCount),
      corePainRepeated: jointS5.corePainRepeated,
    });
    const avgRirInRange = (fromDate: string, throughDate: string): number | null => {
      const list = new AnalyticsFacts(workouts, { from: fromDate, through: throughDate, timeZone, now: effectiveNow }).workouts();
      let sum = 0;
      let count = 0;
      for (const w of list) {
        if (DeloadEngine.isDeloadName(w.name)) continue;
        for (const e of w.exercises) {
          for (const s of e.sets) {
            if (!s.done || s.warmup) continue;
            if (s.timing && s.timing.restConfidence < 0.7) continue;
            const rir = LaidV2Log.effectiveRir(s);
            if (rir !== null && Number.isFinite(rir)) {
              sum += rir;
              count++;
            }
          }
        }
      }
      return count >= 4 ? sum / count : null;
    };
    const recent14AvgRir = avgRirInRange(addCalendarDays(today, -13), today);
    const prior14AvgRir = avgRirInRange(addCalendarDays(today, -27), addCalendarDays(today, -14));
    const overallRirDrift =
      recent14AvgRir !== null && prior14AvgRir !== null
        ? round1(recent14AvgRir - prior14AvgRir)
        : null;
    const rirDrift = deloadV2.rirDrift ?? overallRirDrift;
    const readinessV2 = MuscleReadiness.fromWorkoutsV2(workouts, today, timeZone, effectiveNow);
    const lastWorkoutDate = logged.map(w => w.date).sort().at(-1);
    const gapDays = lastWorkoutDate ? daysDiff(lastWorkoutDate, today) : 0;
    const detraining = ProgressionEngine.evaluateDetraining(gapDays);
    const performanceDrops = deloadV2.observedPerformanceDrops;
    // Оценка относится к этому дню, не к физиологической готовности и не к постоянным настройкам плана.
    const difficultToday = !!accountId && logged.some(w => {
      if (w.date !== today) return false;
      const score = feeling(accountId, w.id);
      return score === 1 || score === 2;
    });

    let coachStateV2: CoachStateV2 = "PEAK_PROGRESSIVE";
    let stateLabelV2 = "По журналу";
    let verdictV2 = deloadV2.summary;

    if (isDeloadWeek) {
      coachStateV2 = "DELOAD_ACTIVE";
      stateLabelV2 = "Режим разгрузки";
      verdictV2 = activeDeload?.reason
        ? `${activeDeload.reason}. Целевой запас по плану: RIR 3–4.`
        : "Идёт разгрузочная неделя программы.";
    } else if (deloadV2.status === "pain_reported") {
      coachStateV2 = "MANAGE_FATIGUE";
      stateLabelV2 = "Отметки боли";
      verdictV2 = deloadV2.summary;
    } else if (deloadV2.status === "deload_recommended") {
      coachStateV2 = "OVERLOAD_WARNING";
      stateLabelV2 = "Сигналы нагрузки";
      verdictV2 = deloadV2.summary;
    } else if (detraining.active) {
      coachStateV2 = "MANAGE_FATIGUE";
      stateLabelV2 = "Возврат после паузы";
      verdictV2 = `Последняя запись была ${detraining.gapDays} дн. назад. Если это был перерыв в тренировках, можно посмотреть шаблон возврата.`;
    } else if (!hasData) {
      coachStateV2 = "NO_DATA";
      stateLabelV2 = "Недостаточно данных";
      verdictV2 = "Нет недавних записей о выполненных рабочих подходах. Это не означает, что нагрузка была нулевой.";
    } else if (performanceDrops.length) {
      coachStateV2 = "MANAGE_FATIGUE";
      stateLabelV2 = "Повторное изменение результата";
      verdictV2 = "В двух недавних тренировках результат отличался от предыдущей сопоставимой записи.";
    } else if (difficultToday) {
      coachStateV2 = "MANAGE_FATIGUE";
      stateLabelV2 = "Тренировка далась тяжело";
      verdictV2 = "Сегодня ты отметил самочувствие на 1–2 из 5. Прибавку пока не предлагаем. Оцени самочувствие перед следующим занятием.";
    } else if (deloadV2.status === "productive_overreach") {
      coachStateV2 = "MANAGE_FATIGUE";
      stateLabelV2 = "Индекс нагрузки";
      verdictV2 = deloadV2.summary;
    }

    // Правила тишины (Silence Rules): при DELOAD_ACTIVE / OVERLOAD_WARNING / Pain / Detraining подавляем повышения и плато
    const silenceActive =
      difficultToday ||
      coachStateV2 === "DELOAD_ACTIVE" ||
      coachStateV2 === "OVERLOAD_WARNING" ||
      deloadV2.status === "pain_reported" ||
      performanceDrops.length > 0 ||
      detraining.active;

    // Генерация приоритетных инсайтов
    const insights: CoachInsight[] = [];

    if (isDeloadWeek && activeDeload) {
      insights.push({
        id: "active-deload",
        category: "balance",
        severity: "info",
        title: "Разгрузочная неделя по плану",
        detail: `${activeDeload.reason}. Рабочие веса снижаются (включая тренажёры — 60–85 %), подходы режутся примерно вдвое, целевой запас RIR 3–4.`,
        action: "Не гонись за прошлым весом и не ходи в отказ — задача недели сбросить усталость перед следующей волной.",
        metric: "RIR 3–4",
      });
    }

    if (acuteSets && volumeWeek.overall.deltaPct !== null) {
      insights.push({
        id: "habitual-volume", category: "balance", severity: "info", title: "Объём по всем записям",
        detail: VolumeLandmarksCalculator.describeComparison(volumeWeek.overall, "подх."),
        action: "При сравнении учитывай, все ли тренировки попали в журнал.",
      });
    }
    if (aboveReferenceMuscles.length) {
      insights.push({
        id: "muscle-reference", category: "balance", severity: "info", title: "Выше верхнего ориентира",
        detail: aboveReferenceMuscles.map(m => `${m.name}: ${m.sets} экв. подх., ориентир ${m.mrv}`).join("; ") + ".",
        action: "Это сравнение с выбранной отметкой объёма. Изменение результата проверяется отдельно.",
      });
    }
    for (const [i, drop] of performanceDrops.entries()) {
      insights.push({
        id: `observed-performance-${i}`, category: "progress", severity: "info", title: `${drop.name}: два сопоставимых наблюдения`,
        detail: `${drop.weight} кг · ${drop.reason === "less_reserve" ? "тот же вес и повторы, меньше запас (RIR)" : "тот же вес, не больше запас, меньше повторов"}: ${drop.values.join(" → ")}. Даты: ${drop.dates.join(", ")}.`,
        action: "Сверь технику, отдых между подходами и самочувствие. Эти записи не устанавливают причину.",
      });
    }
    for (const sig of bio.signals) {
      if (sig.id === "high-failure-ratio" || sig.id === "axial-load" || sig.id === "junk-volume" || sig.id === "delt-imbalance" || sig.id === "chest-upper-gap" || sig.id === "calves-straight-knee-gap") {
        insights.push({
          id: sig.id === "high-failure-ratio" ? "coach-failure" : `coach-${sig.id}`,
          category: "balance", severity: "info", title: sig.title, detail: sig.detail,
          action: "Сопоставь распределение подходов с планом на эту неделю.",
        });
      }
    }

    // 5. Дисбаланс Жимы/Тяги или Верх/Низ за 28 дней
    if (ratios.pushPullStatus === "push-dominant" && ratios.pushSets >= 12) {
      insights.push({
        id: "ratio-push-dominant",
        category: "balance",
        severity: "info",
        title: "В журнале больше жимовых подходов",
        detail: `За 4 недели: ${ratios.pushSets} жимовых подходов против ${ratios.pullSets} тяговых.`,
        action: "Сверь распределение жимов и тяг с задачами программы.",
        metric: `${ratios.pushSets}:${ratios.pullSets}`,
      });
    } else if (ratios.upperLowerStatus === "upper-dominant" && ratios.upperSets >= 18) {
      insights.push({
        id: "ratio-upper-dominant",
        category: "balance",
        severity: "info",
        title: "Больше записанных подходов на верх тела",
        detail: `За 4 недели верх тела получил ${ratios.upperSets} подходов, низ — ${ratios.lowerSets}.`,
        action: "Сравни с планом: число подходов на верх и низ не обязано совпадать.",
        metric: `${ratios.upperSets}:${ratios.lowerSets}`,
      });
    }

    // 6. Силовой прогресс / Плато / Спад по e1RM
    const rising = liftTrends.filter((t) => t.status === "rising");
    const dips = liftTrends.filter((t) => t.status === "dip");
    const plateaus = liftTrends.filter((t) => t.status === "plateau");

    if (dips.length > 0) {
      const top = dips[0];
      insights.push({
        id: "strength-dip",
        category: "overload",
        severity: "warn",
        title: `Ниже оценка 1ПМ: «${top.name}»`,
        detail: `Расчётный 1ПМ снизился с ${top.priorE1rm} до ${top.recentE1rm} кг (${top.changePct}%) между двумя окнами записей.`,
        action: "Сравни исходные подходы. Это расчёт, а не измеренный максимум и не свидетельство причины изменения.",
        metric: `${top.changePct}%`,
      });
    }
    if (!silenceActive && plateaus.length > 0 && dips.length === 0) {
      const top = plateaus[0];
      insights.push({
        id: "strength-plateau",
        category: "progress",
        severity: "info",
        title: `Оценка 1ПМ почти не изменилась: «${top.name}»`,
        detail: `За ${top.sessionsCount} тренировок e1RM держится на уровне ~${top.recentE1rm} кг (${top.changePct > 0 ? "+" : ""}${top.changePct}%).`,
        action: "В «Прогресс → Сила» сравни сумму повторов и запас на одном весе. Один и тот же 1ПМ ещё не означает плато.",
        metric: `${top.recentE1rm} кг`,
      });
    }
    if (rising.length > 0) {
      const best = rising.sort((a, b) => b.changePct - a.changePct)[0];
      insights.push({
        id: "strength-rising",
        category: "progress",
        severity: "good",
        title: `Выше оценка 1ПМ: «${best.name}»`,
        detail: `Расчётный 1ПМ вырос с ${best.priorE1rm} до ${best.recentE1rm} кг (+${best.changePct}%) за последние недели.`,
        action: "Сравни условия и диапазоны повторений в записях.",
        metric: `+${best.changePct}%`,
      });
    }

    // 7. Фидбек по Дэвиду Лейду (если есть цикл)
    if (laidAudit) {
      for (const sig of laidAudit.topSetFeedback) {
        if (silenceActive && sig.id === "laid-easy-topsets") continue;
        insights.push({
          id: `coach-${sig.id}`,
          category: sig.id === "laid-missed-reps" ? "overload" : "balance",
          severity: sig.severity === "warn" ? "warn" : "info",
          title: `Дэвид Лейд · ${sig.title}`,
          detail: sig.detail,
          action:
            sig.id === "laid-missed-reps"
              ? "Открой карточку Лейда → «Обновить максимумы» и снизь рабочий 1ПМ на 5 %."
              : sig.id === "laid-easy-topsets"
                ? "Подними рабочий максимум на 2,5–5 кг со следующей недели."
                : "Открой «Дни недели» в карточке Лейда и поставь отдых перед днём ног.",
        });
      }
    }

    const status: CoachLoadStatus = !hasData && !isDeloadWeek ? "no_data"
      : (performanceDrops.length || deloadV2.status === "pain_reported") ? "attention" : "recorded";
    const statusLabel = isDeloadWeek ? "Разгрузочная неделя" : stateLabelV2;
    const headline = verdictV2;
    const recommendedRir = isDeloadWeek ? "RIR 3–4"
      : coachStateV2 === "OVERLOAD_WARNING" && deloadV2.protocolParams ? `RIR ${deloadV2.protocolParams.targetRIRFloor}+`
      : detraining.active && detraining.rirFloor !== null ? `RIR ${detraining.rirFloor}+` : "По плану";
    const nextSession: NextSessionSuggestion = {
      focusLabels: [], recommendedRir,
      headline: laidFinishedEntry ? "Разгрузка после 9 недель Лейда" : isDeloadWeek ? "Разгрузочная тренировка по плану" : "Нагрузка по записям",
      reason: recommendedRir === "По плану" ? "Журнал не определяет, какие мышцы готовы к новой тренировке." : "Целевой запас выбранного шаблона, не измерение готовности.",
    };

    // Сортируем инсайты по важности
    const sevRank: Record<CoachSeverity, number> = { critical: 0, warn: 1, good: 2, info: 3 };
    insights.sort((a, b) => sevRank[a.severity] - sevRank[b.severity]);

    // Для разбора плато и прибавки используем те же рабочие отметки, что и на экране «Сила».
    const p35Start = addCalendarDays(today, -34);
    const series = !silenceActive && hasData
      ? exerciseResults(workouts, { from: p35Start, through: today, timeZone, now: effectiveNow }) : [];
    const goals = new Map(options?.seriesGoals?.map(goal => [goal.context, goal]));
    const flatContexts = new Set<string>();
    const declining = new Set<string>();
    for (const row of series) {
      const { kind } = exerciseTrend(row, row.top, today);
      if (kind === "plateau") flatContexts.add(LaidV2Log.context(row.entry));
      if (kind === "fewer") declining.add(row.context);
    }
    const weightIncreaseRecommendations: WeightIncreaseRecommendationV2[] = [];
    const inventory = toProgressionInventory(GymInventoryStore.read(accountId));
    let seriesAction: CoachActionV2 | undefined;
    for (const row of series) {
      const goal = goals.get(row.context);
      if (!goal || painExerciseIds.has(row.entry.exerciseId) || flatContexts.has(LaidV2Log.context(row.entry))) continue;
      const { step: suggestion, proposal } = seriesGuidance(row, { today, inventory, routines, pause: null, goal });
      if (suggestion.kind === "hold") continue;
      const weight = suggestion.kind === "weight";
      const last = row.top.at(-1)!;
      const lesson = last.workout.routineId && options?.lesson?.(last.workout.routineId, row.entry.exerciseId, suggestion.kind,
        weight ? suggestion.load - last.load : 0);
      if (lesson && (lesson.level === "pending" || lesson.level === "wait")) continue;
      seriesAction = {
        id: `series-${row.key}`, kind: "progression", priority: 2, exerciseKey: row.key,
        title: `${weight ? (proposal ? "Серия выполнена" : "Начни новую серию") : "Ещё один повтор"}: ${goal.name}`,
        detail: weight
          ? `На следующей тренировке можно начать с ${goalLabel({ ...goal, load: suggestion.load, reps: suggestion.reps })}.`
          : `Цель: ${goalLabel(goal)}. В подходе №${suggestion.set} попробуй ${suggestion.reps} повт., если остаётся запас.`,
      };
      break;
    }
    if (series.length && routines.length) {
      const seenEx = new Set<string>();
      for (const r of routines) {
        if (r.progression !== "double" || LaidDupPlan.periodizationOf(r)) continue;
        for (const plan of r.exercises) {
          if (seenEx.has(plan.exerciseId) || painExerciseIds.has(plan.exerciseId)) continue;
          const row = series.find(item => LaidV2Log.context(item.entry) === LaidV2Log.context(plan));
          if (!row?.spec.e1rmEligible || goals.has(row.context) || declining.has(row.context) || flatContexts.has(LaidV2Log.context(row.entry))) continue;
          const visit = row.top.at(-1)!;
          if (visit.workout.routineId && visit.workout.routineId !== r.id) continue;
          const range = new TrainingProgram(r).range(plan);
          const prescription = progressionPlan(row, routines);
          const suggestion = nextStep(row, visit, { today, inventory, routines, pause: null },
            !visit.workout.routineId && prescription.kind !== "program"
              ? { kind: "double", range, step: r.incrementKg, count: visit.sets.length } : prescription,
            range, false);
          if (suggestion.kind !== "weight" || suggestion.load <= visit.load) continue;
          const lesson = visit.workout.routineId && options?.lesson?.(r.id, plan.exerciseId, "weight", suggestion.load - visit.load);
          if (lesson && (lesson.level === "pending" || lesson.level === "wait")) continue;
          seenEx.add(plan.exerciseId);
          weightIncreaseRecommendations.push({
            exerciseId: plan.exerciseId, name: row.name, fromKg: visit.load, toKg: suggestion.load, targetReps: suggestion.reps,
            label: `${row.name}: ${visit.load} → ${suggestion.load} кг × ${suggestion.reps}`,
          });
        }
      }
    }

    // Плато требует сопоставимых записей, а не только совпадения ID упражнения.
    const plateauActions: CoachActionV2[] = [];
    if (flatContexts.size) {
      const regular = logged.filter(LaidV2Progression.regular);
      const earliestDateByExecution = new Map<string, string>();
      for (const w of regular) {
        for (const entry of w.exercises) for (const e of ExecutionIdentity.split(entry)) {
          if (!e.sets.some((s) => LaidV2Log.working(e, s))) continue;
          const key = LaidV2Log.context(e);
          const cur = earliestDateByExecution.get(key);
          if (!cur || w.date < cur) earliestDateByExecution.set(key, w.date);
        }
      }

      const recent35 = regular.filter((w) => w.date >= p35Start);
      const sessionsByExecution = new Map<
        string,
        {
          def: NonNullable<ReturnType<typeof exerciseForEntry>>;
          points: Array<{ date: string; bestE1rm: number; confidence: number; avgRir: number | null }>;
          repsObserved: number[];
        }
      >();
      for (const w of recent35) {
        for (const entry of w.exercises) for (const e of ExecutionIdentity.split(entry)) {
          const def = exerciseForEntry(e);
          if (!def?.recording.e1rmEligible || painExerciseIds.has(e.exerciseId) || !flatContexts.has(LaidV2Log.context(e))) continue;
          const mode = def.recording.loadMode;
          if ((mode === "machine_stack" || mode === "assisted_bodyweight") && !e.machineInstanceId && !e.equipmentNote?.trim()) continue;
          // Без массы для назначения нельзя переводить оценку в доп. вес или помощь.
          if ((mode === "added_bodyweight" || mode === "assisted_bodyweight") && currentBodyweightKg === undefined) continue;
          let best = 0;
          let bestConf = 0;
          let rirSum = 0;
          let rirN = 0;
          const repsList: number[] = [];
          for (const s of e.sets) {
            if (!LaidV2Log.working(e, s) || s.rir === null) continue;
            const cRest = s.timing?.restConfidence ?? 1.0;
            if (cRest < 0.7) continue;
            repsList.push(s.reps);
            rirSum += s.rir;
            rirN++;
            const est = OneRepMaxFormulas.estimateV2({
              weight: s.weight,
              reps: s.reps,
              rir: s.rir,
              loadMode: def.recording.loadMode,
              implementCount: def.recording.implementCount,
              currentBodyweightKg: e.bodyMassKg ?? currentBodyweightKg,
              assistanceKg: s.assistanceKg,
              isWarmup: s.warmup,
              e1rmEligible: def.recording.e1rmEligible,
              exerciseId: def.id,
              familyId: def.familyId,
              restConfidence: cRest,
            });
            if (!est.isExcludedFromTrend && est.e1rm > best) {
              best = est.e1rm;
              bestConf = est.confidence;
            }
          }
          if (best > 0) {
            const key = LaidV2Log.context(e);
            const bucket = sessionsByExecution.get(key) ?? { def, points: [], repsObserved: [] };
            bucket.points.push({
              date: w.date,
              bestE1rm: best,
              confidence: bestConf,
              avgRir: rirN > 0 ? rirSum / rirN : null,
            });
            bucket.repsObserved.push(...repsList);
            sessionsByExecution.set(key, bucket);
          }
        }
      }
      const inv = toProgressionInventory(GymInventoryStore.read(accountId));
      const energyPhase =
        energyStatus === "deficit"
          ? "deficit"
          : energyStatus === "maintenance"
            ? "maintenance"
            : energyStatus === "optimal_surplus" || energyStatus === "high_surplus"
              ? "surplus"
              : "unknown";
      for (const [key, { def, points: pts, repsObserved }] of sessionsByExecution) {
        if (new Set(pts.map((point) => point.date)).size < 4) continue;
        const exId = def.id;
        const firstDate = earliestDateByExecution.get(key);
        const weeksInCurrentVariant = firstDate ? Math.max(1, Math.floor(daysDiff(firstDate, today) / 7)) : 1;
        let currentRepRange: [number, number] | null = null;
        for (const r of routines) {
          const match = r.exercises.find((re) => re.exerciseId === exId);
          if (match) {
            currentRepRange = [match.repMin ?? r.repMin, match.repMax ?? r.repMax];
            break;
          }
        }
        if (!currentRepRange) {
          const sortedReps = [...repsObserved].sort((a, b) => a - b);
          const med = sortedReps[Math.floor(sortedReps.length / 2)] ?? 8;
          currentRepRange = [Math.max(1, med - 2), med + 2];
        }
        const pDec = ProgressionEngine.detectPlateau({
          sessions: pts,
          isCoreOrDupFixed: ["squat", "bench", "deadlift-bar", "trap-bar-deadlift", "ohp-bar", "ohp"].includes(exId),
          weeksInCurrentVariant,
          currentRepRange,
          loadMode: def.recording.loadMode,
          implementCount: def.recording.implementCount,
          currentBodyweightKg,
          exerciseId: def.id,
          familyId: def.familyId,
          globalDeloadRecommended: deloadV2.status === "deload_recommended",
          energyPhase,
          suppressFalseCutPlateau: energyPhase === "deficit" && pts[pts.length - 1].bestE1rm >= pts[0].bestE1rm * 0.985,
          inventory: inv,
        });
        if (pDec.isPlateau) {
          plateauActions.push({
            id: `v2-plateau-${exId}`,
            priority: 3,
            kind: "plateau",
            title: `Плато: ${def.name}`,
            detail: pDec.reason,
            metric: `${pDec.growthPct > 0 ? "+" : ""}${pDec.growthPct}%`,
          });
          break;
        }
      }
    }

    // Собираем строго максимум 3 приоритизированных действия (бюджет UX)
    const actionsV2: CoachActionV2[] = [];
    if (coachStateV2 === "OVERLOAD_WARNING" && deloadV2.protocolParams) {
      const modeName: Record<typeof deloadV2.recommendedMode, string> = {
        none: "Без разгрузки",
        local_micro_deload: "Локальная микро-разгрузка",
        volume_deload: "Объёмная разгрузка",
        intensity_taper: "Тапер-разгрузка",
        pivot_recovery: "Восстановительный Pivot-блок",
      };
      actionsV2.push({
        id: "v2-deload-action",
        priority: 1,
        kind: "deload",
        title: `Вариант: ${modeName[deloadV2.recommendedMode]} на ${deloadV2.protocolParams.durationDays} дн.`,
        detail: `Вес ${Math.round(deloadV2.protocolParams.weightMultiplier * 100)} %, подходы ${Math.round(deloadV2.protocolParams.volumeMultiplier * 100)} %, запас не ниже RIR ${deloadV2.protocolParams.targetRIRFloor}.`,
        metric: `RIR ${deloadV2.protocolParams.targetRIRFloor}+`,
      });
    } else if (coachStateV2 === "DELOAD_ACTIVE") {
      actionsV2.push({
        id: "v2-deload-active",
        priority: 1,
        kind: "deload",
        title: "Разгрузка по плану активна",
        detail: "Повышения весов и алерты плато временно скрыты — фокусируйся на технике и восстановлении.",
        metric: "RIR 3–4",
      });
    } else if (detraining.active) {
      actionsV2.push({
        id: "v2-detraining",
        priority: 1,
        kind: "detraining",
        title: "Если был перерыв: вариант возврата",
        detail: `Шаблон: ${Math.round(detraining.weightMultiplier * 100)} % веса и ${Math.round(detraining.volumeMultiplier * 100)} % подходов на старте, переход за ${detraining.rampSessions} тр. Если тренировки не записывались, этот шаблон не применим.`,
        metric: `−${Math.round((1 - detraining.weightMultiplier) * 100)}%`,
      });
    }

    if (seriesAction && actionsV2.length < 3) {
      actionsV2.push(seriesAction);
    } else if (!silenceActive && weightIncreaseRecommendations.length > 0 && actionsV2.length < 3) {
      const first = weightIncreaseRecommendations[0];
      actionsV2.push({
        id: `v2-ddp-${first.exerciseId}`,
        priority: 2,
        kind: "progression",
        title: `Достигнута цель программы: ${first.name}`,
        detail: `DDP: цель взята чисто — поднимай до ${first.toKg} кг × ${first.targetReps} в первом подходе.`,
        metric: `+${Math.round((first.toKg - first.fromKg) * 10) / 10} кг`,
      });
    }

    if (!silenceActive && plateauActions.length > 0 && actionsV2.length < 3) {
      actionsV2.push(plateauActions[0]);
    }

    const v2: SmartCoachV2Summary = {
      state: coachStateV2,
      stateLabel: stateLabelV2,
      verdict: verdictV2,
      deload: deloadV2,
      readiness: readinessV2,
      detraining,
      actions: actionsV2.slice(0, 3),
      weightIncreaseRecommendations,
      silenceActive,
      painExerciseIds,
      energyStatus,
    };

    return {
      volume: volumeWeek,
      performanceDrops,
      status,
      statusLabel,
      headline,
      acwr,
      acuteSets,
      workouts7d: recent7.length,
      workouts28d: recent28.length,
      aboveReferenceMuscles,
      overloadedMuscles: aboveReferenceMuscles,
      liftTrends,
      insights,
      nextSession,
      planAdherence,
      rirDrift,
      painFlagsSummary,
      activeDeload,
      biomechanics: bio,
      ratios,
      laidAudit,
      v2,
    };
  }
}
