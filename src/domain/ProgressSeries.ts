import { AnalyticsFacts, type FactsOptions } from "./AnalyticsFacts";
import { TrainingVolume } from "./TrainingVolume";
import {
  estimatedOneRepMax,
  progressKey,
  recordedLoad,
  exerciseForEntry,
  type Workout,
  type WorkoutExercise,
  type SetEntry,
} from "../lib/model";

export interface ChartPoint {
  id: string;
  date: string;
  value: number;
  trend?: number;
  note?: string;
  detail?: string;
  isPr?: boolean;
}
export interface StrengthPoint {
  id: string;
  date: string;
  createdAt?: string;
  max: number;
  e1rm: number;
  volume: number;
  reps: number;
  sets: SetEntry[];
}

/** Calendar-based chart geometry and comparable strength metrics, shared by both screens. */
export class ProgressSeries {
  /** Returns the best observed value, reversing comparison for assistance loads. */
  static best(points: StrengthPoint[], lowerIsBetter = false): number | null {
    if (!points.length) return null;
    const values = points.map((point) => point.max);
    return lowerIsBetter ? Math.min(...values) : Math.max(...values);
  }
  /** В отсортированном ряду записи без времени влияют только на следующие дни,
   * а записи с одинаковой отметкой времени получают общую базу для рекорда. */
  static previousBests(points: readonly { date: string; createdAt?: string; value: number }[], lowerIsBetter = false) {
    const best = (a: number | null, b: number) => a === null ? b : lowerIsBetter ? Math.min(a, b) : Math.max(a, b);
    let date = "", stamp = NaN;
    let all: number | null = null, beforeDay: number | null = null;
    let timed: number | null = null, beforeStamp: number | null = null;
    return points.map(point => {
      if (point.date !== date) {
        date = point.date;
        beforeDay = timed = all;
        stamp = NaN;
      }
      all = best(all, point.value);
      const at = Date.parse(point.createdAt ?? "");
      if (!Number.isFinite(at)) return beforeDay;
      if (at !== stamp) {
        beforeStamp = timed;
        stamp = at;
      }
      timed = best(timed, point.value);
      return beforeStamp;
    });
  }

  static metric(entry: WorkoutExercise) {
    const spec = exerciseForEntry(entry)?.recording;
    const kind = spec?.type === "duration"
      ? "duration"
      : spec?.loadMode === "bodyweight"
        ? "reps"
        : spec?.loadMode === "assisted_bodyweight"
          ? "assistance"
          : "load";
    return {
      kind,
      unit: kind === "duration" ? "с" : kind === "reps" ? "повт." : "кг",
      lowerIsBetter: kind === "assistance",
      e1rmEligible: spec?.e1rmEligible ?? false,
    } as const;
  }

  /** В отсортированном ряду ID разрешает ничью для показа, но не для расчёта. */
  static endpoints<T extends Pick<StrengthPoint, "id" | "date" | "createdAt" | "max">>(points: readonly T[]) {
    const first = points[0];
    const last = points.at(-1);
    const latest = last && points.every(p => p === last || AnalyticsFacts.precedes(p, last)) ? last : undefined;
    const change = latest && points.length > 1 && points.every(p => p === first || AnalyticsFacts.precedes(first, p))
      ? latest.max - first.max : null;
    return { latest, change };
  }

  static summary(entry: WorkoutExercise, points: StrengthPoint[]) {
    const metric = this.metric(entry);
    const { latest, change } = this.endpoints(points);
    return {
      ...metric,
      best: this.best(points, metric.lowerIsBetter),
      change,
      lastSessionE1rm: metric.e1rmEligible ? latest?.e1rm || null : null,
    };
  }

  static value(entry: WorkoutExercise, set: SetEntry) {
    const spec = exerciseForEntry(entry)?.recording;
    return spec?.type === "duration"
      ? (set.durationSeconds ?? 0)
      : spec?.loadMode === "bodyweight"
        ? set.reps
        : recordedLoad(entry, set);
  }
  /** Omits uncompleted sessions; reps refer to the best set, never the sum of the workout. */
  static strength(workouts: Workout[], key: string, options: FactsOptions = {}): StrengthPoint[] {
    return new AnalyticsFacts(workouts, options).workouts()
      .sort(
        (a, b) =>
          a.date.localeCompare(b.date) ||
          (Date.parse(a.createdAt ?? "") || 0) - (Date.parse(b.createdAt ?? "") || 0) ||
          a.id.localeCompare(b.id),
      )
      .flatMap((w) => {
        const entries = w.exercises;
        const candidates = entries.flatMap((entry) =>
          entry.sets
            .filter((s) => progressKey(entry, s) === key)
            .map((set) => ({ entry, set, value: this.value(entry, set) })),
        );
        if (!candidates.length) return [];
        const lower = this.metric(candidates[0].entry).lowerIsBetter;
        candidates.sort(
          (a, b) =>
            (lower ? a.value - b.value : b.value - a.value) ||
            b.set.reps - a.set.reps,
        );
        const best = candidates[0];
        const spec = exerciseForEntry(best.entry)?.recording;
        const volume =
          spec &&
          spec.type !== "duration" &&
          (spec.loadMode === "total_external" || spec.loadMode === "per_implement")
            ? candidates.reduce((sum, c) => sum + TrainingVolume.setLoadVolume(c.entry, c.set), 0)
            : 0;
        return [
          {
            id: w.id,
            date: w.date,
            createdAt: w.createdAt,
            max: best.value,
            reps:
              spec?.type === "duration"
                ? (best.set.durationSeconds ?? 0)
                : best.set.reps,
            e1rm: Math.max(
              0,
              ...candidates.map((c) => estimatedOneRepMax(c.set, c.entry) ?? 0),
            ),
            volume,
            sets: candidates.map((c) => c.set),
          },
        ];
      });
  }
  /** Scales x by elapsed calendar days and y by observed values only, keeping remote goals out. */
  static geometry(points: ChartPoint[], width: number, height = 230) {
    const left = 46,
      right = Math.max(left + 1, width - 18),
      top = 18,
      bottom = height - 34;
    const values = points
      .flatMap((p) => (p.trend === undefined ? [p.value] : [p.value, p.trend]))
      .filter(Number.isFinite);
    const low = values.length ? Math.min(...values) : 0,
      high = values.length ? Math.max(...values) : 1;
    const padding = Math.max(0.5, (high - low) * 0.2);
    const min = Math.max(0, low - padding),
      max = high + padding;
    const dates = points.map((p) => Date.parse(p.date));
    const first = Math.min(...dates),
      last = Math.max(...dates);
    const y = (v: number) =>
      bottom - ((v - min) / (max - min || 1)) * (bottom - top);
    const coords = points.map((p, i) => ({
      ...p,
      x:
        first === last
          ? (left + right) / 2
          : left + ((dates[i] - first) / (last - first)) * (right - left),
      y: y(p.value),
      trendY: p.trend === undefined ? undefined : y(p.trend),
    }));
    const path = (trend = false) =>
      coords
        .map((p, i) => `${i ? "L" : "M"}${p.x},${trend ? p.trendY : p.y}`)
        .join(" ");
    return {
      left,
      right,
      top,
      bottom,
      min,
      max,
      y,
      coords,
      path,
      ticks: [min, (min + max) / 2, max],
    };
  }
}
