import { AnalyticsFacts } from "./AnalyticsFacts";
import { DeloadEngine } from "./DeloadEngine";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";
import {
  LIFT_META,
  StrengthTotal,
  type BigLiftId,
  type StrengthTotalSummary,
} from "./StrengthTotal";
import { TrainingVolume } from "./TrainingVolume";
import {
  addCalendarDays,
  browserTimeZone,
  daysBetween,
  isCalendarDate,
  localDate,
} from "../lib/calendar";
import { progressKey } from "../lib/model";
import type { Workout, WorkoutExercise } from "../lib/types";

export type BiologicalSex = "male" | "female";

export type StrengthTierId =
  "novice" | "basic" | "intermediate" | "advanced" | "kms" | "elite";

export interface StrengthTierInfo {
  id: StrengthTierId;
  label: string;
  minDots: number;
  nextDots: number | null;
  nextLabel: string | null;
  progress: number;
  dotsToNext: number | null;
}

export interface DotsSummary {
  dots: number | null;
  adjustedDots: number | null;
  wilks: number | null;
  sex: BiologicalSex;
  bodyMassKg: number | null;
  longLeversBonusPct: number;
  tier: StrengthTierInfo | null;
}

export interface DatedE1rmPoint {
  date: string;
  e1rm: number;
}

export type ForecastConfidence = "high" | "medium" | "low" | "insufficient";
export type ForecastStatus =
  | "on_track"
  | "achieved"
  | "plateau"
  | "insufficient_data"
  | "stale"
  | "unstable"
  | "beyond_horizon";

export interface LiftForecast {
  id: string;
  label: string;
  short: string;
  progressKey: string | null;
  currentE1rm: number | null;
  targetKg: number;
  remainingKg: number | null;
  weeklyRateKg: number | null;
  projectionRateKg: number | null;
  r2: number | null;
  sampleCount: number;
  spanDays: number;
  confidence: ForecastConfidence;
  status: ForecastStatus;
  etaWeeks: number | null;
  etaDate: string | null;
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

const BIG_LIFT_IDS: readonly BigLiftId[] = [
  "bench",
  "squat",
  "deadlift",
  "ohp",
];

const LIFT_DEFAULTS: Record<
  BigLiftId,
  { defaultTarget: number; step: number }
> = {
  bench: { defaultTarget: 100, step: 10 },
  squat: { defaultTarget: 140, step: 10 },
  deadlift: { defaultTarget: 180, step: 10 },
  ohp: { defaultTarget: 70, step: 5 },
};

// Coefficients and weight bounds: OpenPowerlifting crates/coefficients/src/{dots,wilks}.rs
const DOTS_COEFFS: Record<
  BiologicalSex,
  readonly [number, number, number, number, number]
> = {
  male: [-0.000001093, 0.0007391293, -0.1918759221, 24.0900756, -307.75076],
  female: [-0.0000010706, 0.0005158568, -0.1126655495, 13.6175032, -57.96288],
};

const WILKS_COEFFS: Record<
  BiologicalSex,
  readonly [number, number, number, number, number, number]
> = {
  male: [
    -216.0475144, 16.2606339, -0.002388645, -0.00113732, 7.01863e-6, -1.291e-8,
  ],
  female: [
    594.31747775582, -27.23842536447, 0.82112226871, -0.00930733913,
    4.731582e-5, -9.054e-8,
  ],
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

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Training estimates, not competition results or official sports ranks. */
export class StrengthForecast {
  private readonly workouts: readonly Workout[];
  private readonly timeZone: string;
  private readonly today: string;
  private readonly bodyMassKg: number | null;
  private readonly sex: BiologicalSex;
  private readonly longLevers: boolean;
  private readonly now: Date;

  constructor(
    workouts: readonly Workout[],
    options: {
      timeZone?: string;
      today?: string;
      bodyMassKg?: number | null;
      sex?: BiologicalSex;
      longLevers?: boolean;
      now?: Date;
    } = {},
  ) {
    this.workouts = workouts;
    this.timeZone = options.timeZone ?? browserTimeZone();
    this.now = options.now ?? new Date();
    this.today = options.today ?? localDate(this.now, this.timeZone);
    this.bodyMassKg =
      typeof options.bodyMassKg === "number" &&
      Number.isFinite(options.bodyMassKg) &&
      options.bodyMassKg > 0
        ? options.bodyMassKg
        : null;
    this.sex = options.sex ?? "male";
    this.longLevers = options.longLevers === true;
  }

  /** Баллы DOTS по сумме трёх движений. */
  static computeDots(
    totalKg: number,
    bodyMassKg: number | null,
    sex: BiologicalSex = "male",
  ): number | null {
    if (
      !Number.isFinite(totalKg) ||
      totalKg <= 0 ||
      !bodyMassKg ||
      !Number.isFinite(bodyMassKg) ||
      bodyMassKg <= 0
    ) {
      return null;
    }
    const bw = Math.max(40, Math.min(sex === "female" ? 150 : 210, bodyMassKg));
    const [a, b, c, d, e] = DOTS_COEFFS[sex];
    const denom = a * bw ** 4 + b * bw ** 3 + c * bw ** 2 + d * bw + e;
    if (!Number.isFinite(denom) || denom <= 0) return null;
    return round1(totalKg * (500 / denom));
  }

  /** Классический индекс Wilks для справки рядом с DOTS. */
  static computeWilks(
    totalKg: number,
    bodyMassKg: number | null,
    sex: BiologicalSex = "male",
  ): number | null {
    if (
      !Number.isFinite(totalKg) ||
      totalKg <= 0 ||
      !bodyMassKg ||
      !Number.isFinite(bodyMassKg) ||
      bodyMassKg <= 0
    ) {
      return null;
    }
    const bw =
      sex === "female"
        ? Math.max(26.51, Math.min(154.53, bodyMassKg))
        : Math.max(40, Math.min(201.9, bodyMassKg));
    const [a, b, c, d, e, f] = WILKS_COEFFS[sex];
    const denom =
      a + b * bw + c * bw ** 2 + d * bw ** 3 + e * bw ** 4 + f * bw ** 5;
    if (!Number.isFinite(denom) || denom <= 0) return null;
    return round1(totalKg * (500 / denom));
  }

  /** Определяет разрядный уровень и прогресс до следующей ступени по баллам DOTS. */
  static classifyTier(dots: number | null): StrengthTierInfo | null {
    if (dots === null || !Number.isFinite(dots) || dots <= 0) return null;
    let idx = 0;
    for (let i = 0; i < TIERS.length; i++) {
      if (dots >= TIERS[i].minDots) idx = i;
    }
    const cur = TIERS[idx];
    const next = TIERS[idx + 1] ?? null;
    if (!next) {
      return {
        id: cur.id,
        label: cur.label,
        minDots: cur.minDots,
        nextDots: null,
        nextLabel: null,
        progress: 1,
        dotsToNext: null,
      };
    }
    const span = Math.max(1, next.minDots - cur.minDots);
    return {
      id: cur.id,
      label: cur.label,
      minDots: cur.minDots,
      nextDots: next.minDots,
      nextLabel: next.label,
      progress: Math.max(0, Math.min(1, (dots - cur.minDots) / span)),
      dotsToNext: round1(Math.max(0, next.minDots - dots)),
    };
  }

  /** Подбирает ближайшую осмысленную круглую цель выше текущего e1RM. */
  static suggestTarget(
    currentE1rm: number | null,
    step = 10,
    fallback = 100,
  ): number {
    if (
      currentE1rm === null ||
      !Number.isFinite(currentE1rm) ||
      currentE1rm <= 0
    )
      return fallback;
    const next = Math.ceil((currentE1rm + 2.5) / step) * step;
    return Math.max(20, Math.min(500, next));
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
    const weights = sorted.map((_, i) =>
      n === 1 ? 1 : 0.65 + (0.7 * i) / (n - 1),
    );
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
    const byDay = new Map<string, number>();
    for (const { date, e1rm } of params.points) {
      if (
        !isCalendarDate(date) ||
        date > this.today ||
        !Number.isFinite(e1rm) ||
        e1rm <= 0
      )
        continue;
      byDay.set(date, Math.max(e1rm, byDay.get(date) ?? 0));
    }
    const sorted = [...byDay]
      .map(([date, e1rm]) => ({ date, e1rm: round1(e1rm) }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const cutoff = addCalendarDays(this.today, -179);
    const recent = sorted.filter((p) => p.date >= cutoff);
    const last = sorted.at(-1);
    const currentE1rm = last?.e1rm ?? null;
    const targetKg =
      params.targetKg && Number.isFinite(params.targetKg) && params.targetKg > 0
        ? Math.round(params.targetKg * 2) / 2
        : StrengthForecast.suggestTarget(
            currentE1rm,
            params.targetStep,
            params.defaultTarget,
          );
    const spanDays =
      recent.length && last ? daysBetween(recent[0].date, last.date) : 0;
    const fit =
      recent.length >= 3 && spanDays >= 14
        ? StrengthForecast.fitTrend(recent)
        : null;
    const result: LiftForecast = {
      id: params.id,
      label: params.label,
      short: params.short,
      progressKey: params.progressKey,
      currentE1rm,
      targetKg,
      sampleCount: recent.length,
      spanDays,
      remainingKg:
        currentE1rm === null
          ? null
          : round1(Math.max(0, targetKg - currentE1rm)),
      weeklyRateKg: fit?.weeklyRateKg ?? null,
      r2: fit?.r2 ?? null,
      confidence: "insufficient",
      status: "insufficient_data",
      etaWeeks: null,
      etaDate: null,
      projected9WeeksKg: null,
      projectionRateKg: null,
      history: recent.length ? recent.slice(-14) : sorted.slice(-1),
      projection: [],
    };
    if (!last || currentE1rm === null || result.remainingKg === null)
      return result;
    if (daysBetween(last.date, this.today) > 28)
      return {
        ...result,
        status: sorted.length === 1 ? "insufficient_data" : "stale",
      };
    if (currentE1rm >= targetKg)
      return { ...result, status: "achieved", etaWeeks: 0, etaDate: last.date };
    if (!fit) return result;
    result.confidence =
      recent.length >= 6 && spanDays >= 28 && fit.r2 >= 0.6
        ? "high"
        : fit.r2 >= 0.35
          ? "medium"
          : "low";
    if (fit.weeklyRateKg < 0.08) return { ...result, status: "plateau" };
    if (fit.r2 < 0.15) return { ...result, status: "unstable" };

    // Model from today, not from an old PR. Limit extrapolation, never truncate a date to two years.
    const rate = Math.min(3.5, fit.weeklyRateKg);
    const etaWeeks = Math.max(1, Math.ceil(result.remainingKg / rate - 1e-9));
    result.projectionRateKg = rate;
    result.projected9WeeksKg = round1(currentE1rm + rate * 9);
    if (etaWeeks > 104) return { ...result, status: "beyond_horizon" };
    const horizonDays = Math.min(etaWeeks, 16) * 7;
    const projection = [0, Math.round(horizonDays / 2), horizonDays].map(
      (day) => ({
        date: addCalendarDays(this.today, day),
        e1rm: round1(Math.min(targetKg, currentE1rm + (rate * day) / 7)),
      }),
    );
    return {
      ...result,
      status: "on_track",
      etaWeeks,
      etaDate: addCalendarDays(this.today, etaWeeks * 7),
      projection,
    };
  }

  /** Полный отчёт: тотал, DOTS/Wilks/разряд и прогнозы по 4 базовым движениям. */
  build(
    customTargets: Partial<Record<BigLiftId, number>> = {},
  ): StrengthForecastReport {
    const eligible = new AnalyticsFacts([...this.workouts], {
      now: this.now,
      timeZone: this.timeZone,
      through: this.today,
    }).workouts();

    const total = StrengthTotal.fromWorkouts(
      eligible,
      this.timeZone,
      this.bodyMassKg,
      this.now,
    );
    const sbd = total.countedLifts === 3 ? total.totalKg : 0;
    const rawDots = StrengthForecast.computeDots(
      sbd,
      this.bodyMassKg,
      this.sex,
    );
    const longLeversBonusPct = this.longLevers ? 4 : 0;
    const adjustedDots =
      rawDots !== null && this.longLevers ? round1(rawDots * 1.04) : rawDots;
    const wilks = StrengthForecast.computeWilks(sbd, this.bodyMassKg, this.sex);
    const tier = StrengthForecast.classifyTier(rawDots);

    const perLiftPoints: Record<BigLiftId, Map<string, number>> = {
      bench: new Map(),
      squat: new Map(),
      deadlift: new Map(),
      ohp: new Map(),
    };
    const perLiftKey: Partial<Record<BigLiftId, string>> = {};

    for (const w of eligible) {
      if (DeloadEngine.isDeloadName(w.name)) continue;
      for (const entry of w.exercises) {
        for (const id of BIG_LIFT_IDS) {
          if (!LIFT_META[id].ids.includes(entry.exerciseId)) continue;
          const bestInEntry = StrengthForecast.bestEntryE1rm(entry);
          if (bestInEntry <= 0) continue;
          const prev = perLiftPoints[id].get(w.date) ?? 0;
          if (bestInEntry > prev) perLiftPoints[id].set(w.date, bestInEntry);
          if (!perLiftKey[id]) perLiftKey[id] = progressKey(entry);
        }
      }
    }

    const lifts = {} as Record<BigLiftId, LiftForecast>;
    for (const id of BIG_LIFT_IDS) {
      const meta = LIFT_DEFAULTS[id];
      const pts: DatedE1rmPoint[] = [...perLiftPoints[id].entries()]
        .map(([date, e1rm]) => ({ date, e1rm: round1(e1rm) }))
        .sort((a, b) => a.date.localeCompare(b.date));
      lifts[id] = this.forecastSeries({
        id,
        label: LIFT_META[id].label,
        short: LIFT_META[id].short,
        progressKey: total.lifts[id].progressKey ?? perLiftKey[id] ?? null,
        points: pts,
        targetKg: customTargets[id],
        defaultTarget: meta.defaultTarget,
        targetStep: meta.step,
      });
    }

    return {
      today: this.today,
      total,
      dots: {
        dots: rawDots,
        adjustedDots,
        wilks,
        sex: this.sex,
        bodyMassKg: this.bodyMassKg,
        longLeversBonusPct,
        tier,
      },
      lifts,
    };
  }

  private static bestEntryE1rm(entry: WorkoutExercise): number {
    let best = 0;
    for (const set of entry.sets) {
      const raw = TrainingVolume.e1rm(set, entry);
      if (raw === null) continue;
      const e1rm = OneRepMaxFormulas.round(raw);
      if (e1rm > best) best = e1rm;
    }
    return best;
  }
}
