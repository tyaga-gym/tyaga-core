import { AnalyticsFacts } from "./AnalyticsFacts";
import { addCalendarDays, trailingWindow } from "../lib/calendar";
import { MUSCLES } from "../data/muscles";
import type { Muscle, MuscleLoad, Workout } from "../lib/types";
import type { AnalysisOptions } from "./TrainingAnalytics";
import { resolveMuscleMapping, targetVolumeRoles } from "./TargetVolumeRoles";
import { VolumeReferences, type VolumeReference, type VolumeReferenceOverrides } from "./VolumeReferences";

export interface VolumeLandmarkBracket extends VolumeReference {
  muscle: Muscle;
  muscleName: string;
  referenceMin: number;
  referenceMax: number;
}
export type VolumeStatusKind = "no_sets" | "below_reference" | "within_reference" | "above_reference";
/** Stable IDs for existing consumers; these are bands of recorded volume, not physiological states. */
export type VolumePhase = "no_sets" | "below_mv" | "maintenance" | "min_growth" | "optimal_growth" | "high_volume" | "overreaching";

export interface MuscleVolumeAssessment {
  muscle: Muscle;
  muscleName: string;
  actualSets: number;
  directSets: number;
  indirectSets: number;
  bracket: VolumeLandmarkBracket;
  status: VolumeStatusKind;
  statusLabel: string;
  statusColor: string;
  phase: VolumePhase;
  phaseLabel: string;
  phaseShort: string;
  phaseColor: string;
  effectSummary: string;
  recommendation: string;
  progressPercent: number;
}

export interface RecordedVolumeComparison {
  current: number;
  prior21: number;
  /** Number of separate 7-date blocks with at least one entry for this exact series. */
  baselineWeeks: number;
  weeklyBaseline: number | null;
  deltaPct: number | null;
  direction: "above" | "below" | "unchanged" | "insufficient_baseline" | "no_current_records";
  sessions: number;
  maxSessionSets: number | null;
}

interface SeriesAccumulator {
  current: number;
  priorWeeks: [number, number, number];
  bySession: Map<string, number>;
}
interface GroupAccumulator extends SeriesAccumulator {
  direct: number;
  indirect: number;
  knownHard: number;
  unknownRir: number;
}

const amount = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });

/** Counts describe journal entries. Landmarks and past recorded volume are independent comparisons. */
export class VolumeLandmarksCalculator {
  static getBracket(muscle: Muscle, overrides?: VolumeReferenceOverrides): VolumeLandmarkBracket {
    const zone = MUSCLES.find((m) => m.id === muscle)!;
    const reference = VolumeReferences.resolve(muscle, overrides);
    return { ...reference, muscle, muscleName: zone.name, referenceMin: reference.mev, referenceMax: reference.mrv };
  }

  static assessMuscleVolume(muscle: Muscle, actualSets: number, overrides?: VolumeReferenceOverrides): MuscleVolumeAssessment {
    if (!Number.isFinite(actualSets) || actualSets < 0)
      throw new RangeError("Число подходов должно быть конечным и неотрицательным");
    const bracket = this.getBracket(muscle, overrides);
    const { mv, mev, mavLow, mavHigh, mrv } = bracket;
    const band = (
      phase: VolumePhase, status: VolumeStatusKind, label: string, short: string, color: string, description: string,
    ): MuscleVolumeAssessment => ({
      muscle, muscleName: bracket.muscleName, actualSets, directSets: actualSets, indirectSets: 0, bracket,
      phase, status, statusLabel: short, statusColor: color, phaseLabel: label, phaseShort: short, phaseColor: color,
      effectSummary: description,
      recommendation: "Сопоставляй объём с предыдущими записями, результатами и самочувствием. Он не определяет перетренированность.",
      progressPercent: 100 * actualSets / (mrv + 4),
    });
    if (actualSets === 0) return band("no_sets", "no_sets", "Нет зачтённых подходов", "Нет подходов", "#7e8b91", "Для этой группы в выбранных записях нет зачтённых прямых или косвенных подходов.");
    if (actualSets < mv) return band("below_mv", "below_reference", "Ниже нижней отметки (MV)", "Ниже MV", "#94a3b8", `Записано меньше нижней отметки — ${mv} экв. подх.`);
    if (actualSets < mev) return band("maintenance", "below_reference", "Нижний диапазон (MV–MEV)", "От MV до MEV", "#38bdf8", `От ${mv} до ${mev} экв. подх., не включая верхнюю границу.`);
    if (actualSets < mavLow) return band("min_growth", "within_reference", "От MEV до начала MAV", "От MEV до MAV", "#38bdf8", `От ${mev} до ${mavLow} экв. подх., не включая верхнюю границу.`);
    if (actualSets <= mavHigh) return band("optimal_growth", "within_reference", "Средний диапазон (MAV)", "В диапазоне MAV", "#4ade80", `От ${mavLow} до ${mavHigh} экв. подх. включительно.`);
    if (actualSets <= mrv) return band("high_volume", "within_reference", "Высокий объём (до MRV включительно)", "Высокий объём", "#f59e0b", `Выше ${mavHigh}, но не выше верхнего ориентира ${mrv} экв. подх.`);
    return band("overreaching", "above_reference", "Выше верхнего ориентира (MRV)", "Выше ориентира", "#e5a84c", `Записанный объём выше верхнего ориентира ${mrv} экв. подх. Он не определяет индивидуальную переносимость нагрузки.`);
  }

  static assessWeeklyLoads(loads: MuscleLoad[], overrides?: VolumeReferenceOverrides): MuscleVolumeAssessment[] {
    return loads.map(load => ({
      ...this.assessMuscleVolume(load.id, load.direct + load.indirect * 0.5, overrides),
      directSets: load.direct, indirectSets: load.indirect,
    }));
  }

  private static series(): SeriesAccumulator {
    return { current: 0, priorWeeks: [0, 0, 0], bySession: new Map() };
  }

  private static add(series: SeriesAccumulator, block: number, session: string, value: number) {
    if (block < 3) { series.priorWeeks[block] += value; return; }
    series.current += value;
    series.bySession.set(session, (series.bySession.get(session) ?? 0) + value);
  }

  /** Пустая неделя — пробел в журнале, не доказательство отсутствия тренировок. */
  static baseline(weeks: readonly number[]) {
    const prior21 = weeks.reduce((a, b) => a + b, 0);
    const baselineWeeks = weeks.filter(n => n > 0).length;
    const weeklyBaseline = weeks.length === 3 && baselineWeeks === 3 && prior21 >= 6 ? prior21 / 3 : null;
    return { prior21, baselineWeeks, weeklyBaseline };
  }

  private static compare(series: SeriesAccumulator): RecordedVolumeComparison {
    const { prior21, baselineWeeks, weeklyBaseline } = this.baseline(series.priorWeeks);
    const deltaPct = !series.current || weeklyBaseline === null ? null : Math.round((series.current / weeklyBaseline - 1) * 1000) / 10;
    return {
      current: series.current, prior21, baselineWeeks, weeklyBaseline, deltaPct,
      direction: !series.current ? "no_current_records" : deltaPct === null ? "insufficient_baseline" : deltaPct > 0 ? "above" : deltaPct < 0 ? "below" : "unchanged",
      sessions: series.bySession.size,
      maxSessionSets: series.bySession.size ? Math.max(...series.bySession.values()) : null,
    };
  }

  static describeComparison(c: RecordedVolumeComparison, unit: "подх." | "экв. подх."): string {
    if (c.direction === "no_current_records") return "За последние 7 дней нет зачтённых подходов; изменение не оценивается.";
    if (c.deltaPct === null || c.weeklyBaseline === null) return `Мало данных для сравнения: ${amount.format(c.prior21)} ${unit} за предыдущие 21 день, с записями ${c.baselineWeeks} из 3 недель.`;
    const delta = c.deltaPct > 0 ? `+${amount.format(c.deltaPct)}` : amount.format(c.deltaPct);
    const relation = c.direction === "above" ? "Выше привычного по записям" : c.direction === "below" ? "Ниже привычного по записям" : "На уровне прошлых записей";
    return `${relation}: ${delta}% к среднему ${amount.format(c.weeklyBaseline)} ${unit}/нед.`;
  }

  /** One pass over canonical facts across both windows: a revised date cannot leave an older copy in either. */
  static assessWeek(workouts: Workout[], endDate: string, options: Pick<AnalysisOptions, "mapping" | "timeZone" | "now"> & { volumeReferences?: VolumeReferenceOverrides } = {}) {
    const currentWindow = trailingWindow(endDate, 7);
    const baselineWindow = { from: addCalendarDays(currentWindow.from, -21), through: addCalendarDays(currentWindow.from, -1) };
    const secondWeek = addCalendarDays(baselineWindow.from, 7);
    const thirdWeek = addCalendarDays(secondWeek, 7);
    const facts = new AnalyticsFacts(workouts, { ...options, from: baselineWindow.from, through: endDate }).sets();
    const overall = this.series();
    const groups = new Map<Muscle, GroupAccumulator>(MUSCLES.map(m => [m.id, { ...this.series(), direct: 0, indirect: 0, knownHard: 0, unknownRir: 0 }]));
    let unknownRirSets = 0;
    for (const { workout, set, entry, exercise } of facts) {
      const block = workout.date >= currentWindow.from ? 3 : workout.date >= thirdWeek ? 2 : workout.date >= secondWeek ? 1 : 0;
      this.add(overall, block, workout.id, 1);
      if (block === 3 && set.rir === null) unknownRirSets++;
      const roles = targetVolumeRoles(resolveMuscleMapping({ entry, exercise }, options.mapping));
      const credit = (m: Muscle, direct: boolean) => {
        const g = groups.get(m)!;
        const v = direct ? 1 : 0.5;
        this.add(g, block, workout.id, v);
        if (block !== 3) return;
        if (direct) g.direct++; else g.indirect++;
        if (set.rir === null) g.unknownRir++;
        if (AnalyticsFacts.isHard(set)) g.knownHard += v;
      };
      for (const m of roles.primary) credit(m, true);
      for (const m of roles.secondary) credit(m, false);
    }
    return {
      startDate: currentWindow.from, endDate, currentWindow, baselineWindow,
      workingSets: overall.current, unknownRirSets, overall: this.compare(overall),
      assessments: Array.from(groups, ([m, g]) => ({
        ...this.assessMuscleVolume(m, g.current, options.volumeReferences),
        directSets: g.direct, indirectSets: g.indirect, knownHardSets: g.knownHard,
        unknownRirSets: g.unknownRir, comparison: this.compare(g),
      })),
    };
  }
}

export type WeeklyVolumeReport = ReturnType<typeof VolumeLandmarksCalculator.assessWeek>;
