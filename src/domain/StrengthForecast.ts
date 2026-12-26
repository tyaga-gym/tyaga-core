import { BIG_LIFTS, SBD_LIFTS, StrengthTotal, type BigLiftId, type StrengthTotalSummary } from "./StrengthTotal";
import { addCalendarDays, browserTimeZone, isCalendarDate, localDate } from "../lib/calendar";
import type { Workout } from "../lib/types";
import { exerciseResults, type ExerciseResults } from "./ExerciseResults";
import { TrainingVolume } from "./TrainingVolume";

export type BiologicalSex = "male" | "female";

/** A dated, actual measurement from the account's weight journal; never an EMA or an undated profile value. */
export interface StrengthWeighIn {
  date: string;
  weightKg: number;
}

export type StrengthTierId =
  | "novice"
  | "basic"
  | "intermediate"
  | "advanced"
  | "kms"
  | "elite";

export interface StrengthTierInfo {
  id: StrengthTierId;
  label: string;
  minDots: number;
  nextDots: number | null;
  nextLabel: string | null;
  dotsToNext: number | null;
  progress: number;
}

export interface DotsSummary {
  dots: number | null;
  wilks: number | null;
  sex: BiologicalSex;
  /** Date of the latest contributing lift, used only as a weighing cutoff, not the date of a meet or of all PRs. */
  recordCutoff: string | null;
  mass: (StrengthWeighIn & { source: "journal" }) | null;
  dotsBodyMassKg: number | null;
  wilksBodyMassKg: number | null;
}

export interface DatedE1rmPoint {
  date: string;
  e1rm: number;
}

export type ForecastConfidence = "high" | "medium" | "low" | "insufficient";
export type ForecastStatus = "on_track" | "achieved" | "plateau" | "insufficient_data";

export interface LiftForecast {
  id: string;
  label: string;
  short: string;
  progressKey: string | null;
  currentE1rm: number | null;
  targetKg: number;
  remainingKg: number | null;
  weeklyRateKg: number | null;
  r2: number | null;
  sampleCount: number;
  spanDays: number;
  confidence: ForecastConfidence;
  status: ForecastStatus;
  etaWeeks: number | null;
  etaDate: string | null;
  etaRange: { early: string; late: string } | null;
  limitation: "history" | "stale" | "unstable" | "distant" | null;
  projected9WeeksKg: number | null;
  history: DatedE1rmPoint[];
  projection: DatedE1rmPoint[];
}

export interface StrengthForecastReport {
  today: string;
  total: StrengthTotalSummary;
  dots: DotsSummary;
  lifts: Record<BigLiftId, LiftForecast>;
}

const LIFT_DEFAULTS: Record<BigLiftId, { defaultTarget: number; step: number }> = {
  bench: { defaultTarget: 100, step: 10 },
  squat: { defaultTarget: 140, step: 10 },
  deadlift: { defaultTarget: 180, step: 10 },
  ohp: { defaultTarget: 70, step: 5 },
};

const DOTS_COEFFS: Record<BiologicalSex, readonly [number, number, number, number, number]> = {
  male: [-0.000001093, 0.0007391293, -0.1918759221, 24.0900756, -307.75076],
  female: [-0.0000010706, 0.0005158568, -0.1126655495, 13.6175032, -57.96288],
};

const TIERS: ReadonlyArray<{
  id: StrengthTierId;
  label: string;
  minDots: number;
}> = [
  { id: "novice", label: "Новичок", minDots: 0 },
  { id: "basic", label: "Базовый", minDots: 200 },
  { id: "intermediate", label: "Уверенный", minDots: 275 },
  { id: "advanced", label: "Продвинутый", minDots: 340 },
  { id: "kms", label: "Сильный", minDots: 410 },
  { id: "elite", label: "Элита", minDots: 475 },
];

const WILKS_COEFFS: Record<BiologicalSex, readonly [number, number, number, number, number, number]> = {
  male: [-216.0475144, 16.2606339, -0.002388645, -0.00113732, 7.01863e-6, -1.291e-8],
  female: [594.31747775582, -27.23842536447, 0.82112226871, -0.00930733913, 4.731582e-5, -9.054e-8],
};

// Out-of-range masses use the boundary coefficient, without rewriting the actual weighing.
// OpenPowerlifting reference: https://gitlab.com/openpowerlifting/opl-data/-/tree/main/crates/coefficients/src
const DOTS_LIMITS = { male: [40, 210], female: [40, 150] } as const;
const WILKS_LIMITS = { male: [40, 201.9], female: [26.51, 154.53] } as const;
const clampMass = (kg: number, [lower, upper]: readonly [number, number]) => Math.max(lower, Math.min(upper, kg));

const MS_PER_DAY = 86_400_000;
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

function daysBetween(startIso: string, endIso: string): number {
  const a = Date.parse(`${startIso}T12:00:00Z`);
  const b = Date.parse(`${endIso}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / MS_PER_DAY);
}

/**
 * ООП-движок прогнозирования рекордов (e1RM-регрессия до целевых вех)
 * и расчёта тренировочных индексов DOTS и классического Wilks.
 */
export class StrengthForecast {
  private readonly workouts: readonly Workout[];
  private readonly timeZone: string;
  private readonly today: string;
  private readonly weighIns: readonly StrengthWeighIn[];
  private readonly sex: BiologicalSex;
  private readonly now: Date;

  constructor(
    workouts: readonly Workout[],
    options: {
      timeZone?: string;
      today?: string;
      /** Current undated weight from older callers is never used to score an earlier performance. */
      bodyMassKg?: number | null;
      weighIns?: readonly StrengthWeighIn[];
      sex?: BiologicalSex;
      /** Legacy option kept for backwards compatibility; does not alter DOTS/Wilks scores. */
      longLevers?: boolean;
      now?: Date;
    } = {},
  ) {
    this.workouts = workouts;
    this.timeZone = options.timeZone ?? browserTimeZone();
    this.now = options.now ?? new Date();
    this.today = options.today ?? localDate(this.now, this.timeZone);
    this.weighIns = options.weighIns ?? [];
    this.sex = options.sex ?? "male";
  }

  /** Баллы по формуле DOTS (не IPF GL и не спортивный разряд). */
  static computeDots(totalKg: number, bodyMassKg: number | null, sex: BiologicalSex = "male"): number | null {
    if (!Number.isFinite(totalKg) || totalKg <= 0 || !bodyMassKg || !Number.isFinite(bodyMassKg) || bodyMassKg <= 0) {
      return null;
    }
    const bw = clampMass(bodyMassKg, DOTS_LIMITS[sex]);
    const [a, b, c, d, e] = DOTS_COEFFS[sex];
    const denom = a * bw ** 4 + b * bw ** 3 + c * bw ** 2 + d * bw + e;
    if (!Number.isFinite(denom) || denom <= 0) return null;
    return round1(totalKg * (500 / denom));
  }

  /** Определяет ориентировочный уровень и прогресс до следующей ступени по баллам DOTS. */
  static classifyTier(dots: number | null): StrengthTierInfo | null {
    if (dots === null || !Number.isFinite(dots) || dots <= 0) return null;
    let idx = 0;
    for (let i = 0; i < TIERS.length; i++) {
      if (dots >= TIERS[i].minDots) idx = i;
    }
    const cur = TIERS[idx];
    const next = TIERS[idx + 1] ?? null;
    const span = next ? next.minDots - cur.minDots : 1;
    const progress = next ? Math.max(0, Math.min(1, (dots - cur.minDots) / span)) : 1;
    return {
      id: cur.id,
      label: cur.label,
      minDots: cur.minDots,
      nextDots: next ? next.minDots : null,
      nextLabel: next ? next.label : null,
      dotsToNext: next ? round1(Math.max(0, next.minDots - dots)) : null,
      progress: round2(progress),
    };
  }

  /** Классический индекс Wilks для справки рядом с DOTS. */
  static computeWilks(totalKg: number, bodyMassKg: number | null, sex: BiologicalSex = "male"): number | null {
    if (!Number.isFinite(totalKg) || totalKg <= 0 || !bodyMassKg || !Number.isFinite(bodyMassKg) || bodyMassKg <= 0) {
      return null;
    }
    const bw = clampMass(bodyMassKg, WILKS_LIMITS[sex]);
    const [a, b, c, d, e, f] = WILKS_COEFFS[sex];
    const denom = a + b * bw + c * bw ** 2 + d * bw ** 3 + e * bw ** 4 + f * bw ** 5;
    if (!Number.isFinite(denom) || denom <= 0) return null;
    return round1(totalKg * (500 / denom));
  }

  private scoreSnapshot(total: StrengthTotalSummary): DotsSummary {
    // These records can be months apart. This is a cutoff for choosing a weighing, not a single date of performance.
    const dates = SBD_LIFTS.map((id) => total.lifts[id].date).filter((d): d is string => d !== null);
    const recordCutoff = total.missingLifts.length === 0 && dates.length === SBD_LIFTS.length ? dates.sort().at(-1)! : null;
    let mass: DotsSummary["mass"] = null;
    if (recordCutoff) {
      for (const { date, weightKg } of this.weighIns) {
        if (isCalendarDate(date) && date <= recordCutoff && Number.isFinite(weightKg) && weightKg > 0 && (!mass || date > mass.date)) {
          mass = { date, weightKg, source: "journal" };
        }
      }
    }
    const bodyMassKg = mass?.weightKg ?? null;
    return {
      sex: this.sex, recordCutoff, mass,
      dots: StrengthForecast.computeDots(total.totalKg, bodyMassKg, this.sex),
      wilks: StrengthForecast.computeWilks(total.totalKg, bodyMassKg, this.sex),
      dotsBodyMassKg: mass ? clampMass(mass.weightKg, DOTS_LIMITS[this.sex]) : null,
      wilksBodyMassKg: mass ? clampMass(mass.weightKg, WILKS_LIMITS[this.sex]) : null,
    };
  }

  /** Подбирает ближайшую осмысленную круглую цель выше текущего e1RM. */
  static suggestTarget(currentE1rm: number | null, step = 10, fallback = 100): number {
    if (currentE1rm === null || !Number.isFinite(currentE1rm) || currentE1rm <= 0) return fallback;
    const next = Math.ceil((currentE1rm + 2.5) / step) * step;
    return Math.max(step, next);
  }

  /**
   * Взвешенная линейная регрессия (МНК) по точкам e1RM:
   * более свежие сессии получают чуть больший вес, чтобы отражать текущий темп мезоцикла.
   */
  static fitTrend(points: readonly DatedE1rmPoint[]): {
    weeklyRateKg: number;
    intercept: number;
    r2: number;
    spanDays: number;
  } | null {
    if (points.length < 2) return null;
    const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
    const origin = sorted[0].date;
    const xs = sorted.map((p) => daysBetween(origin, p.date));
    const ys = sorted.map((p) => p.e1rm);
    const spanDays = xs[xs.length - 1] - xs[0];
    if (spanDays < 7) return null;

    // Линейные веса от 0.65 (самые старые) до 1.35 (самые свежие)
    const n = sorted.length;
    const weights = sorted.map((_, i) => (n === 1 ? 1 : 0.65 + (0.7 * i) / (n - 1)));
    const wSum = weights.reduce((s, w) => s + w, 0);
    const xBar = weights.reduce((s, w, i) => s + w * xs[i], 0) / wSum;
    const yBar = weights.reduce((s, w, i) => s + w * ys[i], 0) / wSum;

    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - xBar;
      num += weights[i] * dx * (ys[i] - yBar);
      den += weights[i] * dx * dx;
    }
    if (den <= 0) return null;

    const slopePerDay = num / den;
    const intercept = yBar - slopePerDay * xBar;

    let ssRes = 0;
    let ssTot = 0;
    for (let i = 0; i < n; i++) {
      const pred = intercept + slopePerDay * xs[i];
      ssRes += weights[i] * (ys[i] - pred) ** 2;
      ssTot += weights[i] * (ys[i] - yBar) ** 2;
    }
    const r2 = ssTot > 1e-6 ? Math.max(0, Math.min(1, 1 - ssRes / ssTot)) : 0;

    return {
      weeklyRateKg: round2(slopePerDay * 7),
      intercept,
      r2: round2(r2),
      spanDays,
    };
  }

  /** Прогноз по произвольному ряду точек e1RM (используется и для базы, и для выбранного упражнения). */
  forecastSeries(params: {
    id: string;
    label: string;
    short: string;
    progressKey: string | null;
    points: readonly DatedE1rmPoint[];
    targetKg?: number;
    defaultTarget?: number;
    targetStep?: number;
  }): LiftForecast {
    const cutoff = addCalendarDays(this.today, -179);
    const daily = new Map<string, number>();
    for (const { date, e1rm } of params.points) {
      if (!isCalendarDate(date) || date < cutoff || date > this.today || !Number.isFinite(e1rm) || e1rm <= 0) continue;
      daily.set(date, Math.max(e1rm, daily.get(date) ?? 0));
    }
    const points = Array.from(daily, ([date, e1rm]) => ({ date, e1rm: round1(e1rm) }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const last = points.at(-1);
    const current = last?.e1rm ?? null;
    const targetKg = params.targetKg && Number.isFinite(params.targetKg) && params.targetKg > 0
      ? Math.max(0.5, Math.round(params.targetKg * 2) / 2)
      : StrengthForecast.suggestTarget(current, params.targetStep ?? 10, params.defaultTarget ?? 100);
    const spanDays = last ? daysBetween(points[0].date, last.date) : 0;
    const base: LiftForecast = {
      id: params.id, label: params.label, short: params.short, progressKey: params.progressKey,
      currentE1rm: current, targetKg, remainingKg: current === null ? null : round1(Math.max(0, targetKg - current)),
      weeklyRateKg: null, r2: null, sampleCount: points.length, spanDays, confidence: "insufficient",
      status: "insufficient_data", limitation: "history", etaWeeks: null, etaDate: null, etaRange: null,
      projected9WeeksKg: null, history: points.slice(-14), projection: [],
    };
    if (!last || current === null) return base;
    if (current >= targetKg) return { ...base, status: "achieved", limitation: null, etaWeeks: 0, etaDate: last.date };
    if (daysBetween(last.date, this.today) > 21) return { ...base, limitation: "stale" };
    if (points.length < 4 || spanDays < 14) return base;
    const fit = StrengthForecast.fitTrend(points);
    if (!fit) return base;
    const remainingKg = round1(targetKg - current);
    const trend = { ...base, weeklyRateKg: fit.weeklyRateKg, r2: fit.r2, confidence: "low" as const };
    if (fit.weeklyRateKg < 0.08) return { ...trend, status: "plateau", limitation: null };
    // Не выдаём один удачный день за устойчивый рост. Ограничиваем проверку последними 14 точками.
    if (fit.r2 < 0.35 || points.slice(-14).some(point =>
      (StrengthForecast.fitTrend(points.filter(p => p !== point))?.weeklyRateKg ?? 0) < 0.08)) {
      return { ...trend, limitation: "unstable" };
    }

    // Сценарии, не статистический доверительный интервал. Не публикуем обрезанную дату.
    const rate = Math.min(3.5, fit.weeklyRateKg);
    const daysAt = (factor: number) => Math.ceil(remainingKg * 7 / Math.min(3.5, rate * factor));
    if (daysAt(0.75) > 365) return { ...trend, limitation: "distant" };
    const etaWeeks = Math.ceil(daysAt(1) / 7);
    const strong = points.length >= 6 && spanDays >= 28 && fit.r2 >= 0.75 && fit.weeklyRateKg <= 3.5;
    const confidence = daysAt(1) > spanDays * 2 ? "low" : strong ? "high" : "medium";
    const projected = (days: number) => ({
      date: addCalendarDays(this.today, days), e1rm: round1(Math.min(targetKg, current + rate * days / 7)),
    });
    const horizon = Math.min(daysAt(1), 16 * 7);
    return {
      ...trend, weeklyRateKg: rate, confidence, status: "on_track", limitation: null,
      etaWeeks, etaDate: addCalendarDays(this.today, daysAt(1)),
      etaRange: { early: addCalendarDays(this.today, daysAt(1.25)), late: addCalendarDays(this.today, daysAt(0.75)) },
      projected9WeeksKg: round1(current + rate * 9),
      projection: [last, projected(Math.floor(horizon / 2)), projected(horizon)],
    };
  }

  /** Только обычные подходы одного варианта. Силовой тотал по-прежнему считается отдельно. */
  exercise(series: ExerciseResults, targetKg?: number): LiftForecast {
    const id = StrengthTotal.liftId(series.entry.exerciseId);
    const points: DatedE1rmPoint[] = [];
    for (const visits of series.byLoad.values()) for (const { workout, sets } of visits) {
      for (const set of sets) {
        const e1rm = TrainingVolume.e1rm(set, series.entry);
        if (e1rm !== null) points.push({ date: workout.date, e1rm });
      }
    }
    return this.forecastSeries({ id: id ?? series.key, label: series.name, short: series.name, progressKey: series.key,
      points, targetKg, defaultTarget: id ? LIFT_DEFAULTS[id].defaultTarget : undefined, targetStep: id ? LIFT_DEFAULTS[id].step : 5 });
  }

  /** Тренировочная сумма лучших оценок, её датированный снимок и отдельные прогнозы движений. */
  build(customTargets: Partial<Record<BigLiftId, number>> = {}): StrengthForecastReport {
    const observations = StrengthTotal.observations(this.workouts, this.timeZone, this.now, this.today);
    const total = StrengthTotal.fromObservations(observations);
    const lifts = {} as Record<BigLiftId, LiftForecast>;
    for (const id of BIG_LIFTS) {
      const { short, label } = total.lifts[id];
      lifts[id] = this.forecastSeries({ id, label, short, progressKey: null, points: [],
        targetKg: customTargets[id], defaultTarget: LIFT_DEFAULTS[id].defaultTarget, targetStep: LIFT_DEFAULTS[id].step });
    }
    const series = exerciseResults([...this.workouts], { timeZone: this.timeZone, now: this.now,
      from: addCalendarDays(this.today, -179), through: this.today });
    for (const row of series) {
      const id = StrengthTotal.liftId(row.entry.exerciseId);
      if (!id) continue;
      const candidate = this.exercise(row, customTargets[id]);
      const latest = candidate.history.at(-1);
      if (!latest || latest.date <= (lifts[id].history.at(-1)?.date ?? "")) continue;
      const { label, short } = total.lifts[id];
      lifts[id] = { ...candidate, label, short };
    }
    return { today: this.today, total, dots: this.scoreSnapshot(total), lifts };
  }
}
