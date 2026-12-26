import { addCalendarDays, daysBetween, localDate } from "../lib/calendar";
import { exerciseForEntry } from "../lib/catalog";
import type { Workout } from "../lib/types";
import type { GoalMode, TrainingLevel, TrendWeightPoint } from "./AdaptiveNutritionEngine";
import { AnalyticsFacts } from "./AnalyticsFacts";
import type { BodyMeasurementEntry } from "./BodyMeasurements";
import { DeloadEngine } from "./DeloadEngine";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { LaidV2Log } from "./LaidV2Log";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";
import { SessionTelemetry } from "./SessionTelemetry";

export type CouplingQuadrant =
  | "Q1_recomp_or_neural"
  | "Q2_energy_ceiling"
  | "Q3_low_stimulus"
  | "Q4_accumulated_fatigue"
  | "Q5_local_stagnation"
  | "Q6_optimal_cut"
  | "Q7_expected_cut_dip"
  | "Q8_ffm_or_reds_risk"
  | "Q9_lean_bulk"
  | "Q10_excess_fat_gain"
  | "INSUFFICIENT_DATA";

export interface WindowedCouplingMetrics {
  windowDays: 28 | 42 | 84;
  bwTrendStartKg: number | null;
  bwTrendEndKg: number | null;
  bwRatePctPerWeek: number | null;
  waistDeltaCm: number | null;
  kgPerCmWaistRatio: number | null;
  anchorE1rmDeltaPct: number | null;
  allometricStrengthDeltaPct: number | null;
  matchedLoadRepDelta: number | null;
  anchorLiftsCount: number;
  growingAnchorsCount: number;
  flatAnchorsCount: number;
  adherenceRatio: number;
  medianRir: number | null;
  quadrant: CouplingQuadrant;
  confidence: number;
}

export interface BodyweightStrengthCoupling {
  shortTerm: WindowedCouplingMetrics;
  longTerm: WindowedCouplingMetrics;
  suppressFalseCutPlateau: boolean;
  recommendDietBreak: boolean;
  recommendVolumeCutKeepIntensity: boolean;
  headline: string;
  detail: string;
  suggestion: string;
  quadrantLabel: string;
}

export interface CouplingAnalyzeInput {
  workouts: readonly Workout[];
  trendSeries: readonly TrendWeightPoint[];
  measurements?: readonly BodyMeasurementEntry[];
  today: string;
  timeZone?: string;
  now?: Date;
  heightCm?: number | null;
  sex?: "male" | "female";
  trainingLevel?: TrainingLevel;
  goalMode?: GoalMode | null;
  adherence4w?: number; // 0..1
  ewmaMaxRatio?: number;
  rirDrift?: number | null;
  weeklyWorkingSets?: number;
  energyAvailabilityKcalPerKgFfm?: number | null;
  creatineMaskActive?: boolean;
  detrainingActive?: boolean;
  dailyBalanceKcal?: number | null;
}

const TIER_ANCHOR_WEIGHT: Record<ReturnType<typeof SessionTelemetry.classifyTier>, number> = {
  heavy_axial: 1.5,
  compound: 1.2,
  machine_compound: 0.8,
  isolation: 0.4,
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Многооконная связка «Масса тела × Обхват талии × Сила (абс. + аллометрическая BW^2/3 + повторы) × Приверженность».
 * Реализует матрицу 10 квадрантов Q1–Q10 (tyaga-core v3, Блок 2) в спокойных, эпистемически честных формулировках.
 */
export class BodyweightStrengthCouplingEngine {
  /** Сглаженный ряд талии (EWMA α=0.35) и значимый сдвиг |ΔWaist| за окно. */
  static smoothWaistDelta(
    measurements: readonly BodyMeasurementEntry[],
    fromDate: string,
    toDate: string,
  ): { latestCm: number | null; deltaCm: number | null; count: number } {
    const valid = measurements
      .filter((m) => typeof m.waistCm === "number" && Number.isFinite(m.waistCm) && m.date <= toDate)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (!valid.length) return { latestCm: null, deltaCm: null, count: 0 };

    const smoothed: Array<{ date: string; cm: number }> = [];
    let ema = valid[0].waistCm!;
    for (let i = 0; i < valid.length; i++) {
      ema = i === 0 ? valid[i].waistCm! : 0.35 * valid[i].waistCm! + 0.65 * ema;
      smoothed.push({ date: valid[i].date, cm: round2(ema) });
    }
    const inWindow = smoothed.filter((p) => p.date >= fromDate);
    const latestCm = round1(smoothed[smoothed.length - 1].cm);
    if (inWindow.length < 2) {
      // Если в окне только 1 замер, но есть опора до начала окна в пределах 45 дней — используем её
      const prior = smoothed.filter((p) => p.date < fromDate && daysBetween(p.date, fromDate) <= 45).at(-1);
      if (prior && inWindow.length === 1 && daysBetween(prior.date, inWindow[0].date) >= 14) {
        return {
          latestCm,
          deltaCm: round1(inWindow[0].cm - prior.cm),
          count: 2,
        };
      }
      return { latestCm, deltaCm: null, count: inWindow.length };
    }
    const span = daysBetween(inWindow[0].date, inWindow[inWindow.length - 1].date);
    if (span < 14) return { latestCm, deltaCm: null, count: inWindow.length };
    return {
      latestCm,
      deltaCm: round1(inWindow[inWindow.length - 1].cm - inWindow[0].cm),
      count: inWindow.length,
    };
  }

  /** Вычисляет трендовый вес на дату `date` (линейная интерполяция по `metabolicTrendKg`). */
  static trendWeightAt(series: readonly TrendWeightPoint[], date: string): number | null {
    if (!series.length) return null;
    if (date <= series[0].date) return series[0].metabolicTrendKg;
    if (date >= series[series.length - 1].date) return series[series.length - 1].metabolicTrendKg;
    for (let i = 1; i < series.length; i++) {
      if (series[i].date >= date) {
        const prev = series[i - 1];
        const next = series[i];
        const span = Math.max(1, daysBetween(prev.date, next.date));
        const frac = daysBetween(prev.date, date) / span;
        return round2(prev.metabolicTrendKg + frac * (next.metabolicTrendKg - prev.metabolicTrendKg));
      }
    }
    return series[series.length - 1].metabolicTrendKg;
  }

  /** Анализ одного окна (42 дн. оперативного или 84 дн. стратегического). */
  static analyzeWindow(
    input: CouplingAnalyzeInput,
    windowDays: 28 | 42 | 84,
  ): WindowedCouplingMetrics {
    const today = input.today;
    const fromDate = addCalendarDays(today, -(windowDays - 1));
    const midDate = addCalendarDays(today, -Math.floor(windowDays / 2));
    const level: TrainingLevel = input.trainingLevel ?? "intermediate";

    // 1. Тренд массы тела (Huber-EWMA metabolicTrendKg)
    const inWinTrend = input.trendSeries.filter((p) => p.date >= fromDate && p.date <= today);
    const bwCount = inWinTrend.length;
    const bwSpan =
      bwCount >= 2 ? daysBetween(inWinTrend[0].date, inWinTrend[bwCount - 1].date) : 0;
    const bwTrendStartKg = bwCount >= 2 && bwSpan >= 7 ? round2(inWinTrend[0].metabolicTrendKg) : null;
    const bwTrendEndKg = bwCount >= 1 ? round2(inWinTrend[bwCount - 1].metabolicTrendKg) : null;
    const bwRatePctPerWeek =
      bwTrendStartKg && bwTrendEndKg && bwSpan >= 7
        ? round2((((bwTrendEndKg - bwTrendStartKg) / bwTrendStartKg) * 100 * 7) / bwSpan)
        : null;

    // 2. Сглаженная талия и отношение кг/см
    const waistInfo = this.smoothWaistDelta(input.measurements ?? [], fromDate, today);
    const bwDeltaKg =
      bwTrendStartKg !== null && bwTrendEndKg !== null ? bwTrendEndKg - bwTrendStartKg : null;
    const kgPerCmWaistRatio =
      bwDeltaKg !== null &&
      waistInfo.deltaCm !== null &&
      bwDeltaKg <= -1.0 &&
      waistInfo.deltaCm <= -0.5 &&
      windowDays >= 42
        ? round2(Math.abs(bwDeltaKg) / Math.abs(waistInfo.deltaCm))
        : null;

    // 3. Якорный индекс абсолютной силы ΔS_abs, аллометрическая сила ΔS_allo и ΔR_matched
    const nonDeload = input.workouts.filter((w) => !DeloadEngine.isDeloadName(w.name));
    const facts = new AnalyticsFacts(nonDeload, {
      from: fromDate,
      through: today,
      timeZone: input.timeZone,
      now: input.now ?? new Date(`${today}T12:00:00Z`),
      setKind: "working",
      completedOnly: true,
    }).workouts();

    interface SeriesSession {
      date: string;
      e1rm: number;
      allo: number | null;
      confidence: number;
      tierWeight: number;
      bestLoad: number;
      effRepsAtLoad: number;
    }

    const bySeries = new Map<string, SeriesSession[]>();
    const allRirs: number[] = [];

    for (const w of facts) {
      const bwOnDate = this.trendWeightAt(input.trendSeries, w.date);
      const sessionBySeries = new Map<string, SeriesSession>();
      for (const e of w.exercises) {
        const def = exerciseForEntry(e);
        if (!def) continue;
        const tier = SessionTelemetry.classifyTier(def);
        const tierWeight = TIER_ANCHOR_WEIGHT[tier];
        for (const s of e.sets) {
          if (!s.done || s.warmup || s.kind === "reactivation" || s.droppedBy === "stop_set") continue;
          const rir = LaidV2Log.effectiveRir(s);
          if (rir !== null) allRirs.push(rir);

          // Отсекаем недоотдохнувшие / холодные подходы с c_rest < 0.70 (Блок 1.3)
          const cRest = s.timing?.restConfidence ?? 1.0;
          if (cRest < 0.7) continue;

          const key = ExecutionIdentity.key(e, s);
          const bwUse = bwOnDate ?? e.bodyMassKg;
          const est = OneRepMaxFormulas.estimateV2({
            weight: s.weight,
            reps: s.reps,
            rir,
            loadMode: def.recording.loadMode,
            implementCount: def.recording.implementCount,
            currentBodyweightKg: bwUse,
            assistanceKg: s.assistanceKg,
            isWarmup: false,
            e1rmEligible: def.recording.e1rmEligible,
            exerciseId: def.id,
            familyId: def.familyId,
            restConfidence: cRest,
          });
          if (est.isExcludedFromTrend || est.e1rm <= 0 || est.confidence < 0.4) continue;

          const allo = OneRepMaxFormulas.allometricStrength(est.e1rm, bwUse);
          const effReps = s.reps + (rir ?? 2);
          const cur = sessionBySeries.get(key);
          if (!cur || est.e1rm > cur.e1rm) {
            sessionBySeries.set(key, {
              date: w.date,
              e1rm: est.e1rm,
              allo,
              confidence: est.confidence,
              tierWeight,
              bestLoad: est.effectiveWeight,
              effRepsAtLoad: effReps,
            });
          }
        }
      }
      for (const [key, point] of sessionBySeries) {
        const list = bySeries.get(key) ?? [];
        list.push(point);
        bySeries.set(key, list);
      }
    }

    let logAbsNum = 0;
    let logAbsDen = 0;
    let logAlloNum = 0;
    let logAlloDen = 0;
    const matchedRepDeltas: number[] = [];
    let anchorLiftsCount = 0;
    let growingAnchorsCount = 0;
    let flatAnchorsCount = 0;

    const growthThresholdPct =
      level === "novice" ? 3.0 : level === "advanced" ? 0.75 : 1.5;

    for (const sessions of bySeries.values()) {
      sessions.sort((a, b) => a.date.localeCompare(b.date));
      const early = sessions.filter((s) => s.date <= midDate);
      const late = sessions.filter((s) => s.date > midDate);
      if (!early.length || !late.length) continue;
      const startAvg = early.reduce((sum, s) => sum + s.e1rm, 0) / early.length;
      const endAvg = late.reduce((sum, s) => sum + s.e1rm, 0) / late.length;
      if (startAvg <= 0 || endAvg <= 0) continue;

      const avgConf =
        [...early, ...late].reduce((sum, s) => sum + s.confidence, 0) / (early.length + late.length);
      const weight = avgConf * late[late.length - 1].tierWeight;
      logAbsNum += weight * Math.log(endAvg / startAvg);
      logAbsDen += weight;
      anchorLiftsCount++;

      const liftPct = ((endAvg - startAvg) / startAvg) * 100;
      if (liftPct >= growthThresholdPct) growingAnchorsCount++;
      else if (Math.abs(liftPct) < growthThresholdPct) flatAnchorsCount++;

      const earlyAllo = early.filter((s) => s.allo !== null);
      const lateAllo = late.filter((s) => s.allo !== null);
      if (earlyAllo.length && lateAllo.length) {
        const a0 = earlyAllo.reduce((sum, s) => sum + s.allo!, 0) / earlyAllo.length;
        const a1 = lateAllo.reduce((sum, s) => sum + s.allo!, 0) / lateAllo.length;
        if (a0 > 0 && a1 > 0) {
          logAlloNum += weight * Math.log(a1 / a0);
          logAlloDen += weight;
        }
      }

      // Индекс повторно-объёмной мощности на сопоставимом весе (±2.5%)
      const eLoad = early[early.length - 1];
      const lLoad = late[late.length - 1];
      if (eLoad.bestLoad > 0 && Math.abs(lLoad.bestLoad - eLoad.bestLoad) / eLoad.bestLoad <= 0.025) {
        matchedRepDeltas.push(lLoad.effRepsAtLoad - eLoad.effRepsAtLoad);
      }
    }

    const anchorE1rmDeltaPct =
      logAbsDen > 0 ? round2((Math.exp(logAbsNum / logAbsDen) - 1) * 100) : null;
    const allometricStrengthDeltaPct =
      logAlloDen > 0 ? round2((Math.exp(logAlloNum / logAlloDen) - 1) * 100) : null;
    const matchedLoadRepDelta =
      matchedRepDeltas.length > 0 ? round2(median(matchedRepDeltas)!) : null;
    const medianRir = allRirs.length >= 3 ? round1(median(allRirs)!) : null;

    // Приверженность (из календаря или по частоте тренировок)
    const weeks = windowDays / 7;
    const inferredAdherence = Math.min(1, facts.length / Math.max(2, weeks * 2.5));
    const adherenceRatio = round2(input.adherence4w ?? inferredAdherence);

    // Доверительный балл окна (0..1)
    const minBwEntries = windowDays <= 42 ? 4 : 6;
    const bwConf = bwSpan >= 14 ? Math.min(1, bwCount / minBwEntries) : bwSpan >= 7 ? 0.45 : 0;
    const strConf = anchorLiftsCount >= 2 ? 1.0 : anchorLiftsCount === 1 ? 0.7 : 0;
    const rirConf = allRirs.length >= 6 ? 1.0 : allRirs.length >= 2 ? 0.75 : 0.6;
    const confidence = round2(bwConf * 0.45 + strConf * 0.4 + rirConf * 0.15);

    // 4. Классификация квадранта Q1–Q10
    const quadrant = this.classifyQuadrant({
      bwRatePctPerWeek,
      anchorE1rmDeltaPct,
      allometricStrengthDeltaPct,
      matchedLoadRepDelta,
      waistDeltaCm: waistInfo.deltaCm,
      waistLatestCm: waistInfo.latestCm,
      kgPerCmWaistRatio,
      heightCm: input.heightCm,
      sex: input.sex,
      goalMode: input.goalMode,
      adherenceRatio,
      medianRir,
      ewmaMaxRatio: input.ewmaMaxRatio ?? 0,
      rirDrift: input.rirDrift ?? null,
      weeklyWorkingSets: input.weeklyWorkingSets ?? 0,
      energyAvailabilityKcalPerKgFfm: input.energyAvailabilityKcalPerKgFfm ?? null,
      creatineMaskActive: input.creatineMaskActive === true,
      detrainingActive: input.detrainingActive === true,
      anchorLiftsCount,
      growingAnchorsCount,
      flatAnchorsCount,
      growthThresholdPct,
      confidence,
      dailyBalanceKcal: input.dailyBalanceKcal ?? null,
    });

    return {
      windowDays,
      bwTrendStartKg,
      bwTrendEndKg,
      bwRatePctPerWeek,
      waistDeltaCm: waistInfo.deltaCm,
      kgPerCmWaistRatio,
      anchorE1rmDeltaPct,
      allometricStrengthDeltaPct,
      matchedLoadRepDelta,
      anchorLiftsCount,
      growingAnchorsCount,
      flatAnchorsCount,
      adherenceRatio,
      medianRir,
      quadrant,
      confidence,
    };
  }

  private static classifyQuadrant(p: {
    bwRatePctPerWeek: number | null;
    anchorE1rmDeltaPct: number | null;
    allometricStrengthDeltaPct: number | null;
    matchedLoadRepDelta: number | null;
    waistDeltaCm: number | null;
    waistLatestCm: number | null;
    kgPerCmWaistRatio: number | null;
    heightCm?: number | null;
    sex?: "male" | "female";
    goalMode?: GoalMode | null;
    adherenceRatio: number;
    medianRir: number | null;
    ewmaMaxRatio: number;
    rirDrift: number | null;
    weeklyWorkingSets: number;
    energyAvailabilityKcalPerKgFfm: number | null;
    creatineMaskActive: boolean;
    detrainingActive: boolean;
    anchorLiftsCount: number;
    growingAnchorsCount: number;
    flatAnchorsCount: number;
    growthThresholdPct: number;
    confidence: number;
    dailyBalanceKcal: number | null;
  }): CouplingQuadrant {
    if (
      p.detrainingActive ||
      p.bwRatePctPerWeek === null ||
      p.anchorE1rmDeltaPct === null ||
      p.confidence < 0.45
    ) {
      return "INSUFFICIENT_DATA";
    }

    const rate = p.bwRatePctPerWeek;
    const bwClass =
      rate < -1.0
        ? "fast_loss"
        : rate <= -0.25
          ? "slow_loss"
          : rate <= 0.2
            ? "weight_stable"
            : rate <= 0.5
              ? "slow_gain"
              : "fast_gain";

    const abs = p.anchorE1rmDeltaPct;
    const allo = p.allometricStrengthDeltaPct ?? abs;
    const repBonus = p.matchedLoadRepDelta !== null && p.matchedLoadRepDelta >= 1.2;
    const strGrowing = abs >= p.growthThresholdPct || (Math.abs(abs) <= 1.0 && repBonus);
    const strDropping = abs <= -2.0 || (p.rirDrift !== null && p.rirDrift <= -1.0);

    const eaFloor = p.sex === "female" ? 30 : 25;
    const eaLow =
      p.energyAvailabilityKcalPerKgFfm !== null && p.energyAvailabilityKcalPerKgFfm <= eaFloor;
    const whtr =
      p.waistLatestCm && p.heightCm && p.heightCm > 100
        ? p.waistLatestCm / p.heightCm
        : null;

    // --- Ветка похудения (Deficit / Cut) ---
    if (bwClass === "fast_loss" || bwClass === "slow_loss") {
      const severeAbsDrop = abs <= -3.5;
      const severeAlloDrop = allo <= -2.0;
      const highLeanLossWaist = p.kgPerCmWaistRatio !== null && p.kgPerCmWaistRatio > 1.0;
      const steepDeficit = p.dailyBalanceKcal !== null && p.dailyBalanceKcal < -500;

      // Q8: риск потери FFM / переутомления / LEA
      if (
        eaLow ||
        (bwClass === "fast_loss" && (strDropping || severeAlloDrop || p.ewmaMaxRatio >= 0.85)) ||
        (severeAbsDrop && severeAlloDrop) ||
        (steepDeficit && strDropping) ||
        (highLeanLossWaist && strDropping)
      ) {
        return "Q8_ffm_or_reds_risk";
      }

      // Q6: образцовая сушка (относительная сила растёт или абсолютная держится/растёт)
      if (!strDropping && (allo >= 1.0 || abs >= -0.8 || repBonus)) {
        return "Q6_optimal_cut";
      }

      // Q7: ожидаемый мягкий дефицитный спад (гликоген / рычаги)
      return "Q7_expected_cut_dip";
    }

    // --- Ветка набора массы (Surplus) ---
    if (bwClass === "slow_gain" || bwClass === "fast_gain") {
      // Во время креатиновой маски не обвиняем в лишнем жире (Q10)
      if (strGrowing && bwClass === "slow_gain") {
        return "Q9_lean_bulk";
      }
      if (!strGrowing && !p.creatineMaskActive) {
        return "Q10_excess_fat_gain";
      }
      if (bwClass === "fast_gain" && !p.creatineMaskActive && (p.waistDeltaCm === null || p.waistDeltaCm >= 1.5)) {
        return "Q10_excess_fat_gain";
      }
      return "Q9_lean_bulk";
    }

    // --- Ветка стабильного веса (Maintenance / Recomp / Plateau) ---
    // Q1: вес стоит, рабочие веса/повторы растут -> рекомпозиция / нейроадаптация
    if (strGrowing) {
      return "Q1_recomp_or_neural";
    }

    // Дерево исключений Сценария Б (Блок 2.3):
    // 1) Сначала отсекаем накопленную усталость -> Q4
    if (p.ewmaMaxRatio >= 0.85 || (p.rirDrift !== null && p.rirDrift <= -0.8) || strDropping) {
      return "Q4_accumulated_fatigue";
    }
    // 2) Недостаточный стимул (объём < MEV или высокий RIR >= 4.0) -> Q3
    if ((p.medianRir !== null && p.medianRir >= 4.0) || (p.weeklyWorkingSets > 0 && p.weeklyWorkingSets < 18)) {
      return "Q3_low_stimulus";
    }
    // 3) Локальная стагнация (1–2 якоря встали, остальные растут) -> Q5
    if (p.anchorLiftsCount >= 2 && p.growingAnchorsCount >= 1 && p.flatAnchorsCount >= 1) {
      return "Q5_local_stagnation";
    }
    // 4) Энергетический потолок при высокой посещаемости, хорошем усилии и низком WHtR / цели набора -> Q2
    const leanOrBulkGoal =
      p.goalMode === "lean_bulk" || (whtr !== null && whtr < 0.46) || p.goalMode === "recomp";
    if (p.adherenceRatio >= 0.75 && leanOrBulkGoal) {
      return "Q2_energy_ceiling";
    }
    // По умолчанию при стабильном весе и локальном застое без явного дефицита — Q5
    return p.adherenceRatio >= 0.75 ? "Q2_energy_ceiling" : "Q3_low_stimulus";
  }

  /** Полный двухоконный расчёт (42 дня + 84 дня) со спокойными честными пояснениями. */
  static analyze(input: CouplingAnalyzeInput): BodyweightStrengthCoupling {
    const shortTerm = this.analyzeWindow(input, 42);
    const longTerm = this.analyzeWindow(input, 84);
    const primary =
      longTerm.quadrant !== "INSUFFICIENT_DATA" && longTerm.confidence >= shortTerm.confidence
        ? longTerm
        : shortTerm;

    const suppressFalseCutPlateau =
      shortTerm.quadrant === "Q6_optimal_cut" || longTerm.quadrant === "Q6_optimal_cut";
    const recommendDietBreak =
      shortTerm.quadrant === "Q8_ffm_or_reds_risk" || longTerm.quadrant === "Q8_ffm_or_reds_risk";
    const recommendVolumeCutKeepIntensity =
      shortTerm.quadrant === "Q8_ffm_or_reds_risk" ||
      shortTerm.quadrant === "Q7_expected_cut_dip" ||
      longTerm.quadrant === "Q8_ffm_or_reds_risk";

    const copy = this.describeQuadrant(primary, input.trainingLevel ?? "intermediate");
    return {
      shortTerm,
      longTerm,
      suppressFalseCutPlateau,
      recommendDietBreak,
      recommendVolumeCutKeepIntensity,
      ...copy,
    };
  }

  static describeQuadrant(
    m: WindowedCouplingMetrics,
    level: TrainingLevel,
  ): { quadrantLabel: string; headline: string; detail: string; suggestion: string } {
    const bwTxt =
      m.bwRatePctPerWeek !== null
        ? `${m.bwRatePctPerWeek > 0 ? "+" : ""}${m.bwRatePctPerWeek}%/нед.`
        : "—";
    const strTxt =
      m.anchorE1rmDeltaPct !== null
        ? `${m.anchorE1rmDeltaPct > 0 ? "+" : ""}${m.anchorE1rmDeltaPct}%`
        : "—";
    const alloTxt =
      m.allometricStrengthDeltaPct !== null
        ? `${m.allometricStrengthDeltaPct > 0 ? "+" : ""}${m.allometricStrengthDeltaPct}%`
        : "—";
    const waistTxt =
      m.waistDeltaCm !== null
        ? `, талия ${m.waistDeltaCm > 0 ? "+" : ""}${m.waistDeltaCm} см`
        : "";

    switch (m.quadrant) {
      case "Q1_recomp_or_neural":
        return {
          quadrantLabel: "Рекомпозиция / рост силы",
          headline: "Вес тела стабилен, а рабочие показатели растут",
          detail: `За ${m.windowDays} дн.: тренд веса ${bwTxt}${waistTxt}, якорная сила ${strTxt} (относительная ${alloTxt}). Это паттерн нейромышечной адаптации и/или рекомпозиции.`,
          suggestion:
            level === "advanced" && m.windowDays >= 84
              ? "Калории менять не обязательно, пока прогресс идёт. Если темп замедлится, можно рассмотреть мягкий профицит +150–200 ккал/сут."
              : "Калории сейчас повышать не нужно — текущая схема даёт чистый прогресс без лишнего набора жира.",
        };
      case "Q2_energy_ceiling":
        return {
          quadrantLabel: "Энергетический потолок",
          headline: "Вес и рабочие веса стоят при стабильных тренировках",
          detail: `За ${m.windowDays} дн.: тренд веса ${bwTxt}, сила ${strTxt}, посещаемость ${Math.round(m.adherenceRatio * 100)}%, усталость невысокая. Поддерживающая калорийность может ограничивать дальнейший рост.`,
          suggestion:
            "Вместо резкой смены программы можно попробовать небольшой профицит (+150…+250 ккал/сут, ориентир +0,25% веса/нед.) и оценить динамику через 4 недели.",
        };
      case "Q3_low_stimulus":
        return {
          quadrantLabel: "Недостаточный стимул",
          headline: "Вес и сила стоят — стимула может не хватать",
          detail: `За ${m.windowDays} дн.: вес ${bwTxt}, сила ${strTxt}${m.medianRir !== null ? `, медианный RIR ${m.medianRir}` : ""}. Калории здесь вторичны — не хватает близости к отказу или регулярного объёма.`,
          suggestion:
            "Попробуй приблизить рабочие подходы к RIR 1–3 и держать стабильную частоту тренировок перед любыми правками питания.",
        };
      case "Q4_accumulated_fatigue":
        return {
          quadrantLabel: "Накопленная усталость",
          headline: "Прогресс может маскироваться накопленной усталостью",
          detail: `За ${m.windowDays} дн.: вес ${bwTxt}, сила ${strTxt} на фоне повышенного индекса нагрузки или утяжеления RIR.`,
          suggestion:
            "Не меняй программу и не торопись с профицитом — проведи 1 неделю разгрузки (−40–50% объёма при сохранении рабочего веса) и переоцени динамику.",
        };
      case "Q5_local_stagnation":
        return {
          quadrantLabel: "Локальное плато",
          headline: "Застой в отдельных движениях при росте остальных",
          detail: `За ${m.windowDays} дн.: вес ${bwTxt}, часть якорных движений растёт (${m.growingAnchorsCount}/${m.anchorLiftsCount}), часть стоит.`,
          suggestion:
            "Питание менять не нужно — для застоявшегося упражнения попробуй смену диапазона повторений (6–8 ↔ 10–12) или вариацию.",
        };
      case "Q6_optimal_cut":
        return {
          quadrantLabel: "Чистая сушка",
          headline: "Относительная сила растёт на фоне снижения веса",
          detail: `За ${m.windowDays} дн.: вес ${bwTxt}${waistTxt}, абсолютная сила ${strTxt}, относительная (BW^2/3) ${alloTxt}. Это не плато, а качественное удержание силовых на дефиците.`,
          suggestion:
            "Сохраняй текущий умеренный дефицит, высокий белок (2,0–2,6 г/кг) и рабочие веса на штанге.",
        };
      case "Q7_expected_cut_dip":
        return {
          quadrantLabel: "Дефицитный спад",
          headline: "Небольшой спад силовых — ожидаемо на дефиците",
          detail: `За ${m.windowDays} дн.: вес ${bwTxt}${waistTxt}, сила ${strTxt} (относительная ${alloTxt}). Снижение гликогена и рычагов часто даёт −1,5…−3,5% в жимах.`,
          suggestion:
            "Удерживай рабочий вес (интенсивность), но сократи объём рабочих подходов на 15–20%, чтобы не копить лишнюю усталость.",
        };
      case "Q8_ffm_or_reds_risk":
        return {
          quadrantLabel: "Риск жёсткого дефицита",
          headline: "Сила падает на фоне быстрого снижения веса или усталости",
          detail: `За ${m.windowDays} дн.: вес ${bwTxt}${waistTxt}, сила ${strTxt}, относительная ${alloTxt}. Паттерн повышенного риска утомления и потери сухой массы.`,
          suggestion:
            "Имеет смысл смягчить дефицит (до −300…−400 ккал/сут или ≤0,7%/нед.), рассмотреть 1 неделю паузы диеты на поддержке и срезать объём подходов на 30–50% при сохранении весов.",
        };
      case "Q9_lean_bulk":
        return {
          quadrantLabel: "Качественный набор",
          headline: "Плавный набор веса сопровождается ростом рабочих весов",
          detail: `За ${m.windowDays} дн.: тренд веса ${bwTxt}${waistTxt}, якорная сила ${strTxt}. Темп набора и прогрессия согласованы.`,
          suggestion: "Продолжай текущую схему питания и прогрессивную перегрузку без резких правок.",
        };
      case "Q10_excess_fat_gain":
        return {
          quadrantLabel: "Профицит без роста силы",
          headline: "Вес растёт быстрее, чем рабочие показатели",
          detail: `За ${m.windowDays} дн.: тренд веса ${bwTxt}${waistTxt}, сила ${strTxt}, посещаемость ${Math.round(m.adherenceRatio * 100)}%.`,
          suggestion:
            "Временно верни калории к уровню поддержки, восстанови стабильную посещаемость и работу в RIR 1–3 (или проведи разгрузку при высокой усталости), прежде чем снова идти в профицит.",
        };
      case "INSUFFICIENT_DATA":
      default:
        return {
          quadrantLabel: "Набираем данные",
          headline: "Пока недостаточно данных для связки веса и силы",
          detail: `Нужны регулярные взвешивания (минимум 4 замера за 2–6 недель) и сопоставимые рабочие подходы в одних упражнениях.`,
          suggestion: "Записывай вес тела 3–4 раза в неделю и отмечай RIR в базовых движениях — связка появится автоматически.",
        };
    }
  }
}

export function todayIsoOrDefault(today?: string, timeZone?: string, now = new Date()): string {
  return today ?? localDate(now, timeZone);
}
