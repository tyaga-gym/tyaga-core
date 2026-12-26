import { trailingWindow } from "../lib/calendar";
import { exerciseForEntry, MUSCLES } from "../lib/catalog";
import type { Muscle, Workout } from "../lib/types";
import { exerciseTrend } from "./ExerciseProgress";
import { exerciseResults, type ExerciseResults, type SetVisit } from "./ExerciseResults";
import { targetVolumeRoles } from "./TargetVolumeRoles";

// Сравниваем только записанные результаты, не расчётный максимум, тоннаж или нормы объёма.
const rank = {
  fewer: 0, plateau: 1, variable: 2, reserve: 3, moreReps: 4, moreReserve: 5,
  unknownEffort: 6, mixedLoad: 7, mixedCount: 8, bodyMass: 9, station: 10, ambiguous: 11, insufficient: 12, stale: 13,
};
export type PersonalTrendKind = keyof typeof rank;
export type PersonalTrend = {
  series: ExerciseResults;
  visits: SetVisit[];
  primary: Muscle[];
  kind: PersonalTrendKind;
  comparable: boolean;
  flagged: boolean;
};

function assess(series: ExerciseResults, today: string): PersonalTrend {
  const { recent: visits, kind, sustained } = exerciseTrend(series, series.top, today);
  const { primary } = targetVolumeRoles(exerciseForEntry(series.entry));
  const row = (result: PersonalTrendKind, comparable: boolean): PersonalTrend => ({
    series, visits, primary, kind: result, comparable, flagged: result === "fewer" || result === "plateau",
  });
  switch (kind) {
    case "station": case "stale": case "ambiguous": case "insufficient": case "mixedLoad": case "mixedCount": case "unknownEffort": case "bodyMass":
      return row(kind, false);
  }
  return row(sustained ? kind : "variable", true);
}

/** Разные хваты, стороны и тренажёры одного упражнения — не независимые голоса.
 * Если хотя бы один сопоставимый вариант не подтверждает сигнал, общего вывода нет. */
function muscleTrends(rows: PersonalTrend[]) {
  return MUSCLES.flatMap(({ id, name }) => {
    const relevant = rows.filter(row => row.primary.includes(id));
    if (!relevant.length) return [];
    const distinct = (list: PersonalTrend[]) => new Set(list.map(row => row.series.entry.exerciseId)).size;
    const measured = relevant.filter(row => row.comparable);
    const comparable = distinct(measured);
    const conflicting = new Set(measured.filter(row => !row.flagged).map(row => row.series.entry.exerciseId));
    const flagged = comparable - conflicting.size;
    return [{ id, name, total: distinct(relevant), comparable, flagged, signal: comparable >= 2 && flagged === comparable }];
  }).sort((a, b) => Number(b.signal) - Number(a.signal) || b.flagged - a.flagged || b.comparable - a.comparable);
}

export function personalTrends(workouts: Workout[], today: string, timeZone: string, now?: Date) {
  const window = trailingWindow(today, 35);
  const rows = exerciseResults(workouts, { ...window, timeZone, now })
    .map(series => assess(series, today))
    .sort((a, b) => rank[a.kind] - rank[b.kind]);
  return { window, rows, groups: muscleTrends(rows), comparable: rows.filter(row => row.comparable).length,
    flagged: rows.filter(row => row.flagged).length };
}
