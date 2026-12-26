import { AnalyticsFacts } from "./AnalyticsFacts";
import { DeloadEngine } from "./DeloadEngine";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";
import { TrainingVolume } from "./TrainingVolume";
import { calendarWeekday } from "./TrainingCalendar";
import { progressKey } from "../lib/catalog";
import type { Workout } from "../lib/types";

export const SBD_LIFTS = ["squat", "bench", "deadlift"] as const;
export type SbdLiftId = (typeof SBD_LIFTS)[number];
export const BIG_LIFTS = [...SBD_LIFTS, "ohp"] as const;
export type BigLiftId = (typeof BIG_LIFTS)[number];

export interface StrengthObservation {
  id: BigLiftId;
  date: string;
  e1rmKg: number;
  weightKg: number;
  reps: number;
  key: string;
}

export interface BigLiftStat {
  id: BigLiftId;
  label: string;
  short: string;
  e1rmKg: number | null;
  bestWeightKg: number | null;
  bestReps: number | null;
  date: string | null;
  progressKey: string | null;
}

export interface TotalMilestone {
  prevKg: number;
  nextKg: number;
  remainingKg: number;
  ratio: number;
}

export interface StrengthTotalSummary {
  lifts: Record<BigLiftId, BigLiftStat>;
  /** Only a complete SBD has a total. A zero is the legacy empty sentinel for dashboard cards. */
  totalKg: number;
  countedLifts: number;
  missingLifts: SbdLiftId[];
  relativeBw: number | null;
  milestone: TotalMilestone;
  shares: Record<"squat" | "bench" | "deadlift", number>;
}

export interface WeekdayPulse {
  counts: [number, number, number, number, number, number, number];
  max: number;
  total: number;
  peakWeekday: number | null;
}

const MILESTONES = [100, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600, 700, 800, 900, 1000];

const LIFT_IDS = new Map<string, BigLiftId>([
  ["squat", "squat"], ["bench", "bench"], ["deadlift-bar", "deadlift"], ["deadlift", "deadlift"], ["ohp-bar", "ohp"],
]);

const LIFT_META: Record<BigLiftId, { label: string; short: string }> = {
  squat: { label: "Присед", short: "Присед" },
  bench: { label: "Жим лёжа", short: "Жим" },
  deadlift: { label: "Становая тяга", short: "Тяга" },
  ohp: { label: "Армейский жим", short: "Жим стоя" },
};

/**
 * Расчёт силового тотала (Присед + Жим лёжа + Становая) и распределения тренировок по дням недели.
 * Чистая доменная логика без React и хранилищ.
 */
export class StrengthTotal {
  static liftId(exerciseId: string) {
    return LIFT_IDS.get(exerciseId);
  }

  static milestoneFor(totalKg: number): TotalMilestone {
    const clean = Math.max(0, Number.isFinite(totalKg) ? totalKg : 0);
    const nextKg = MILESTONES.find((m) => m > clean) ?? (Math.floor(clean / 100) + 1) * 100;
    const prevIdx = MILESTONES.indexOf(nextKg) - 1;
    const prevKg = prevIdx >= 0 ? MILESTONES[prevIdx] : Math.max(0, nextKg - 100);
    const span = Math.max(1, nextKg - prevKg);
    return {
      prevKg,
      nextKg,
      remainingKg: Math.max(0, Math.round((nextKg - clean) * 10) / 10),
      ratio: Math.max(0, Math.min(1, (clean - prevKg) / span)),
    };
  }

  static summarize(
    lifts: Record<BigLiftId, BigLiftStat>,
    bodyMassKg?: number | null,
  ): StrengthTotalSummary {
    const s = lifts.squat.e1rmKg ?? 0;
    const b = lifts.bench.e1rmKg ?? 0;
    const d = lifts.deadlift.e1rmKg ?? 0;
    const missingLifts = SBD_LIFTS.filter((id) => {
      const kg = lifts[id].e1rmKg;
      return kg === null || !Number.isFinite(kg) || kg <= 0;
    });
    const countedLifts = SBD_LIFTS.length - missingLifts.length;
    const totalKg = missingLifts.length ? 0 : OneRepMaxFormulas.round(s + b + d);
    const relativeBw =
      bodyMassKg && Number.isFinite(bodyMassKg) && bodyMassKg > 0 && totalKg > 0
        ? Math.round((totalKg / bodyMassKg) * 100) / 100
        : null;
    const shares = {
      squat: totalKg > 0 ? Math.round((s / totalKg) * 100) : 0,
      bench: totalKg > 0 ? Math.round((b / totalKg) * 100) : 0,
      deadlift: totalKg > 0 ? Math.max(0, 100 - Math.round((s / totalKg) * 100) - Math.round((b / totalKg) * 100)) : 0,
    };
    return {
      lifts,
      totalKg,
      countedLifts,
      missingLifts,
      relativeBw,
      milestone: StrengthTotal.milestoneFor(totalKg),
      shares,
    };
  }

  /** The four tracked movements, using the ordinary training e1RM rules (up to 12 reps). */
  static observations(workouts: readonly Workout[], timeZone?: string, now = new Date(), through?: string): StrengthObservation[] {
    const result: StrengthObservation[] = [];
    for (const { workout, entry, set } of new AnalyticsFacts([...workouts], { now, timeZone, through }).sets()) {
      const id = LIFT_IDS.get(entry.exerciseId);
      if (!id || DeloadEngine.isDeloadName(workout.name)) continue;
      const value = TrainingVolume.e1rm(set, entry);
      if (value !== null) result.push({
        id, date: workout.date, e1rmKg: OneRepMaxFormulas.round(value), weightKg: set.weight,
        reps: set.reps, key: progressKey(entry, set),
      });
    }
    return result;
  }

  static fromObservations(observations: readonly StrengthObservation[], bodyMassKg?: number | null): StrengthTotalSummary {
    const best = new Map<BigLiftId, StrengthObservation>();
    for (const p of observations) {
      if (p.id !== "ohp" && p.reps > 10) continue; // Only the three-lift index uses this stricter window.
      const previous = best.get(p.id);
      // A repeated performance is not a new record (nor a new date for choosing a weighing).
      if (!previous || p.e1rmKg > previous.e1rmKg || (p.e1rmKg === previous.e1rmKg && p.date < previous.date)) {
        best.set(p.id, p);
      }
    }
    const lifts = {} as Record<BigLiftId, BigLiftStat>;
    for (const id of BIG_LIFTS) {
      const p = best.get(id);
      lifts[id] = {
        id, ...LIFT_META[id], e1rmKg: p?.e1rmKg ?? null, bestWeightKg: p?.weightKg ?? null,
        bestReps: p?.reps ?? null, date: p?.date ?? null, progressKey: p?.key ?? null,
      };
    }
    return this.summarize(lifts, bodyMassKg);
  }

  static fromWorkouts(workouts: readonly Workout[], timeZone?: string, bodyMassKg?: number | null, now = new Date()): StrengthTotalSummary {
    return this.fromObservations(this.observations(workouts, timeZone, now), bodyMassKg);
  }

  static weekdayPulse(workouts: readonly Workout[], timeZone?: string, now = new Date()): WeekdayPulse {
    const counts: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0];
    const eligible = new AnalyticsFacts([...workouts], { now, timeZone }).workouts();
    for (const w of eligible) {
      const day = calendarWeekday(w.date);
      if (day >= 0 && day <= 6) counts[day]++;
    }
    const max = Math.max(0, ...counts);
    const total = counts.reduce((a, b) => a + b, 0);
    const peakWeekday = max > 0 ? counts.indexOf(max) : null;
    return { counts, max, total, peakWeekday };
  }
}
