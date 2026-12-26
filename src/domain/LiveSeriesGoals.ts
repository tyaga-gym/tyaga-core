import { exerciseForEntry } from "../lib/catalog";
import type { Workout } from "../lib/types";
import { exerciseResults, regularSession, regularSet, resultContext } from "./ExerciseResults";
import { scoreAttempt, type GoalAttempt, type SeriesGoal } from "./SeriesGoals";

export type LiveGoalRow = { goal: SeriesGoal; attempt?: GoalAttempt };

/** Неотмеченные строки нужны только для показа цели. Зачёт всегда из тех же фактов, что и в истории. */
export function liveGoalRows(workout: Workout | undefined, goals: readonly SeriesGoal[]) {
  const rows = new Map<string, LiveGoalRow>();
  if (!workout || !goals.length || !regularSession(workout)) return rows;
  const byContext = new Map(goals.map((goal): [string, LiveGoalRow] => [goal.context, { goal }]));
  for (const entry of workout.exercises) {
    const spec = exerciseForEntry(entry)?.recording;
    if (!spec || spec.type === "duration") continue;
    for (const set of entry.sets) {
      if (!regularSet(set)) continue;
      const row = byContext.get(resultContext(entry, set, spec));
      if (row) rows.set(set.id, row);
    }
  }
  if (!rows.size) return rows;
  for (const series of exerciseResults([workout])) {
    const row = byContext.get(series.context);
    if (!row) continue;
    const visit = series.byLoad.get(row.goal.load)?.[0];
    if (visit) row.attempt = scoreAttempt(row.goal, visit);
  }
  return rows;
}
