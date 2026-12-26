import { AnalyticsFacts, type SetFact } from "./AnalyticsFacts";
import { needsStation, sameMass } from "./ExerciseProgress";
import { exerciseResults, type SetVisit } from "./ExerciseResults";
import { personalTrends } from "./PersonalTrends";
import { addCalendarDays, calendarWeek, daysBetween, localDate } from "../lib/calendar";
import { DateText } from "./DateText";
import { MuscleCoverage } from "./MuscleCoverage";
import { VolumeLandmarksCalculator } from "./VolumeLandmarks";
import { muscleLoad, volumeSummary, type Workout } from "../lib/model";
import { PersonalRecordsCalculator } from "./PersonalRecords";
export type OverviewPeriod = "4w" | "30d" | "8w" | "12w" | "90d" | "6m" | "year" | "all";
export const OVERVIEW_PERIODS: { id: OverviewPeriod; label: string }[] = [
  { id: "4w", label: "4 нед." },
  { id: "30d", label: "30 дней" },
  { id: "8w", label: "8 нед." },
  { id: "12w", label: "12 нед." },
  { id: "90d", label: "90 дней" },
  { id: "6m", label: "6 месяцев" },
  { id: "year", label: "Год" },
  { id: "all", label: "Всё" },
];
export type WeekBucket = {
  start: string;
  from: string;
  through: string;
  workouts: number;
  sets: number;
  volumeKg: number;
};
/** Equal calendar windows and like-for-like e1RM comparisons; missing baselines remain unknown. */
export class ProgressOverview {
  private static monthsBefore(date: string, months: number) {
    const d = new Date(date + "T12:00:00Z");
    const day = d.getUTCDate();
    d.setUTCMonth(d.getUTCMonth() - months, 1);
    const last = new Date(d);
    last.setUTCMonth(d.getUTCMonth() + 1, 0);
    d.setUTCDate(Math.min(day, last.getUTCDate()));
    return d.toISOString().slice(0, 10);
  }

  /**
   * Сколько дней в периоде, включая сегодняшний. «6 месяцев» и «Год» — от той же даты в прошлом (включительно),
   * чтобы тренировка ровно годичной давности не выпадала; «Всё» — от первой тренировки (не меньше 4 недель).
   */
  static days(
    period: OverviewPeriod,
    workouts: Workout[],
    timeZone: string,
    now = new Date(),
    end = localDate(now, timeZone),
  ) {
    if (period === "4w") return 28;
    if (period === "30d") return 30;
    if (period === "8w") return 56;
    if (period === "12w") return 84;
    if (period === "90d") return 90;
    if (period === "6m" || period === "year") {
      return daysBetween(this.monthsBefore(end, period === "6m" ? 6 : 12), end) + 1;
    }
    const eligible = new AnalyticsFacts(workouts, { now, timeZone, through: end }).originals();
    const first = eligible.reduce((min, w) => (w.date < min ? w.date : min), end);
    return Math.max(28, daysBetween(first, end) + 1);
  }

  /** Недели (с понедельника), в которые попадает период: для графика «по неделям» с подписями месяцев. */
  static weekly(current: Workout[], start: string, end: string, timeZone: string, now = new Date()): WeekBucket[] {
    const first = calendarWeek(start).from;
    const buckets = new Map<string, WeekBucket>();
    for (let at = first; at <= end; at = addCalendarDays(at, 7)) {
      const sunday = addCalendarDays(at, 6);
      buckets.set(at, {
        start: at,
        from: at < start ? start : at,
        through: sunday > end ? end : sunday,
        workouts: 0,
        sets: 0,
        volumeKg: 0,
      });
    }
    for (const w of current) {
      if (w.date < start || w.date > end) continue;
      const bucket = buckets.get(calendarWeek(w.date).from);
      if (!bucket) continue;
      bucket.workouts += 1;
      bucket.sets += new AnalyticsFacts([w], { now, timeZone }).sets().length;
      bucket.volumeKg += volumeSummary([w], "working", { now, timeZone }).total;
    }
    return [...buckets.values()];
  }

  /** Подписи оси: месяц на первой неделе, в которой он начался; год — у января и у первой подписи. */
  static axis(buckets: WeekBucket[]) {
    const labels: { index: number; text: string }[] = [];
    let previous = "";
    buckets.forEach((bucket, index) => {
      // Неделя относится к тому месяцу, на который падает её четверг (как в ISO-неделях).
      const key = DateText.monthKey(addCalendarDays(bucket.start, 3));
      if (key === previous) return;
      previous = key;
      const text = DateText.monthShort(`${key}-01`).replace(/\.$/, "");
      labels.push({ index, text: !labels.length || key.endsWith("-01") ? `${text} ${key.slice(0, 4)}` : text });
    });
    return labels;
  }

  /** Запрашивается при раскрытии разбора. Из недельного отчёта берём только зачёт подходов, не нормы. */
  static muscleVolume(current: Workout[], timeZone: string, now = new Date()) {
    const options = { timeZone, now };
    const loads = muscleLoad(current, undefined, options);
    const groups = VolumeLandmarksCalculator.assessWeeklyLoads(loads)
      .filter(({ actualSets }) => actualSets > 0)
      .map(({ muscle, muscleName, directSets, indirectSets, actualSets }) =>
        ({ muscle, muscleName, directSets, indirectSets, actualSets }))
      .sort((a, b) => b.actualSets - a.actualSets);
    return { groups, unmarkedSets: MuscleCoverage.report(current, options).sets };
  }

  /** Закрытая неделя журнала, даже если сегодня воскресенье. Тренды тоже только на конец этой недели. */
  static lastFullWeek(workouts: Workout[], today: string, timeZone: string, now = new Date()) {
    const end = addCalendarDays(calendarWeek(today).from, -1);
    return {
      ...this.calculate(workouts, 7, timeZone, now, end),
      trends: personalTrends(workouts, end, timeZone, now),
    };
  }

  /** На каждой общей отметке берём последнюю обычную серию каждого окна, не лучшую из подходящих. */
  static comparableSeries(
    workouts: Workout[], start: string, end: string, previousStart: string, timeZone: string, now = new Date(),
  ) {
    const latest = (visits: SetVisit[]) => AnalyticsFacts.lastVisit(visits, v => v.workout);
    const groups = exerciseResults(workouts, { from: previousStart, through: end, timeZone, now });
    return groups.flatMap(series => {
      if (needsStation(series)) return [];
      return [...series.byLoad.values()].flatMap(visits => {
        const split = visits.findIndex(v => v.workout.date >= start);
        if (split <= 0) return [];
        const before = latest(visits.slice(0, split));
        const after = latest(visits.slice(split));
        if (!before || !after || before.sets.length !== after.sets.length) return [];
        if (series.spec.loadMode.includes("bodyweight") && !sameMass(series, [before, after])) return [];
        return [{ series, before, after }];
      });
    });
  }

  private static effort(facts: SetFact[]) {
    let knownRirSets = 0, rirSum = 0, timedSets = 0;
    for (const { set, exercise } of facts) {
      if (AnalyticsFacts.isTimed(set, exercise)) timedSets++;
      else if (set.rir != null) {
        knownRirSets++;
        rirSum += set.rir;
      }
    }
    return { knownRirSets, timedSets, avgRir: knownRirSets ? rirSum / knownRirSets : null };
  }

  static calculate(
    workouts: Workout[],
    days: number,
    timeZone: string,
    now = new Date(),
    end = localDate(now, timeZone),
  ) {
    const start = addCalendarDays(end, 1 - days);
    const priorStart = addCalendarDays(start, -days);
    const options = { now, timeZone };
    const current = new AnalyticsFacts(workouts, { ...options, from: start, through: end }).originals();
    const previous = new AnalyticsFacts(workouts, { ...options, from: priorStart, through: addCalendarDays(start, -1) }).originals();
    // Недели — календарные (пн–вс), как столбцы графика: «активных» и «всего» считаются одним способом.
    const weekOf = (date: string) => calendarWeek(date).from;
    const weeks = new Set(current.map((w) => weekOf(w.date)));
    const calendarWeeks = Math.round(daysBetween(weekOf(start), weekOf(end)) / 7) + 1;
    const currentPrs = new PersonalRecordsCalculator(
      current, now,
    ).calculateRecords(timeZone);
    const priorPrs = new Map(
      new PersonalRecordsCalculator(previous, now)
        .calculateRecords(timeZone)
        .map((p) => [p.key, p]),
    );
    const changes = currentPrs.flatMap((p) => {
      const before = priorPrs.get(p.key)?.bestE1rm?.e1rm,
        after = p.bestE1rm?.e1rm;
      return before && after ? [((after - before) / before) * 100] : [];
    });
    const facts = new AnalyticsFacts(current, options).sets();
    const sets = facts.length;
    const effort = this.effort(facts);
    const previousFacts = new AnalyticsFacts(previous, options).sets();
    const previousSets = previousFacts.length;
    const volume = volumeSummary(current, "working", options);
    const previousVolume = volumeSummary(previous, "working", options);
    return {
      current,
      previous,
      start,
      end,
      previousStart: priorStart,
      previousEnd: addCalendarDays(start, -1),
      workouts: current.length,
      previousWorkouts: previous.length,
      activeWeeks: weeks.size,
      totalWeeks: calendarWeeks,
      days,
      sets,
      ...effort,
      unknownRirSets: sets - effort.knownRirSets,
      previousEffort: this.effort(previousFacts),
      previousSets,
      volumeKg: volume.total,
      previousVolumeKg: previousVolume.total,
      volumeOmitted: volume.omittedSets,
      volumeUnknown: volume.unknownWeightRuleSets,
      workloadChange: previousSets
        ? Math.round(((sets - previousSets) / previousSets) * 100)
        : null,
      volumeChange:
        previousVolume.total > 0 && volume.total > 0
          ? Math.round(((volume.total - previousVolume.total) / previousVolume.total) * 100)
          : null,
      strengthChange: changes.length
        ? Math.round(changes.reduce((s, c) => s + c, 0) / changes.length)
        : null,
      comparedLifts: changes.length,
    };
  }
}
