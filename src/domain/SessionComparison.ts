import { entryName, type Workout, type WorkoutExercise } from "../lib/model";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { needsStation } from "./ExerciseProgress";
import { compareVisits, sessionResults, type ExerciseResults, type SetVisit } from "./ExerciseResults";
import { scoreAttempt, type GoalAttempt, type SeriesGoal } from "./SeriesGoals";
import { TrainingVolume } from "./TrainingVolume";
import { achievements, commonVolume } from "./SessionOutcome";

type Metric = "load" | "reps" | "duration" | "assistance";
export type SessionBaseline = {
  key: string;
  name: string;
  entry: WorkoutExercise;
  metricKind: Metric;
  after: SetVisit;
  currentLabel: string;
  bestAtLoad: boolean;
  series: ExerciseResults;
  records: string[];
  goalAttempt?: GoalAttempt;
};

export type SessionExerciseComparison = SessionBaseline & {
  previous: Workout;
  before: SetVisit;
  previousLabel: string;
  deltaLabel: string | null;
  totalDelta: number | null;
  trend: "up" | "down" | "same" | "mixed" | "station";
  improved: boolean;
  e1rmDeltaKg: number | null;
};

const amount = (n: number) => n.toLocaleString("ru-RU", { maximumFractionDigits: 3 });
const signed = (n: number) => `${n > 0 ? "+" : ""}${amount(n)}`;

function bestLabel(kind: Metric, visit: SetVisit) {
  if (kind === "duration") return `${visit.best.durationSeconds} с`;
  if (kind === "reps") return `${visit.best.reps} повт.`;
  return `${amount(visit.load)} × ${visit.best.reps}`;
}

function baseline(series: ExerciseResults): SessionBaseline {
  const { key, entry, spec, top } = series;
  const after = top.at(-1)!;
  const { labels: records, bestAtLoad } = achievements(series);
  const metricKind = spec.type === "duration" ? "duration" : spec.loadMode === "assisted_bodyweight" ? "assistance"
    : spec.loadMode === "bodyweight" ? "reps" : "load";
  return { series, records, key, name: entryName(entry), entry, metricKind, after, bestAtLoad, currentLabel: bestLabel(metricKind, after) };
}

/** Изменение веса и результат на этом весе — разные факты. Например, 80×8 → 85×6 не победа и не спад. */
function compare(series: ExerciseResults, row: SessionBaseline, before: SetVisit): SessionExerciseComparison {
  const { after, entry, metricKind: kind } = row;
  const change = compareVisits(before, after);
  const timed = kind === "duration";
  const reps = timed ? after.best.durationSeconds! - before.best.durationSeconds! : change.reps;
  const load = kind === "assistance" ? -change.load : change.load;
  const values = [load, reps, change.total ?? 0];
  const up = values.some(n => n > 0);
  const down = values.some(n => n < 0);
  const trend = needsStation(series) ? "station" : up && down ? "mixed" : up ? "up" : down ? "down" : "same";
  const oldMax = TrainingVolume.e1rm(before.best, entry);
  const newMax = TrainingVolume.e1rm(after.best, entry);
  const e1rmDeltaKg = newMax !== null && oldMax !== null ? Math.round((newMax - oldMax) * 10) / 10 : null;
  let deltaLabel: string | null = null;
  if (load && reps && e1rmDeltaKg) deltaLabel = `e1RM ${signed(e1rmDeltaKg)} кг`;
  else if (load) deltaLabel = `${signed(change.load)} кг${kind === "assistance" ? " помощи" : ""}`;
  else if (reps) deltaLabel = `${signed(reps)} ${timed ? "с" : "повт."}`;
  return { ...row, previous: before.workout, before, previousLabel: bestLabel(kind, before), deltaLabel,
    totalDelta: change.total, trend, improved: up && !down, e1rmDeltaKg };
}

/** У каждого варианта — собственный прошлый раз. Итоги двух тренировок целиком считаются отдельно. */
export class SessionComparison {
  static compare(workout: Workout, allWorkouts: readonly Workout[] = [], timeZone?: string, goals: readonly SeriesGoal[] = []) {
    timeZone = workout.timeZone ?? timeZone;
    const series = sessionResults(workout, allWorkouts, timeZone);
    if (!series.length) return null;
    const exercises: SessionExerciseComparison[] = [];
    const baselines: SessionBaseline[] = [];
    const samePlan = (w: Workout) => !!workout.routineId && workout.routineId === w.routineId;
    const overlap = new Map<Workout, number>();
    for (const item of series) {
      const row = baseline(item);
      const goal = goals.find(g => g.context === item.context);
      const visitAtGoal = goal && item.byLoad.get(goal.load)?.at(-1);
      if (goal && visitAtGoal?.workout === workout && item.spec.type !== "duration" && !needsStation(item)) {
        row.goalAttempt = scoreAttempt(goal, visitAtGoal);
      }
      const prior = item.top.slice(0, -1);
      const routineVisits = prior.filter(v => samePlan(v.workout));
      for (const { workout: w } of prior) overlap.set(w, (overlap.get(w) ?? 0) + 1);
      const before = AnalyticsFacts.lastVisit(routineVisits.length ? routineVisits : prior, v => v.workout);
      if (before) exercises.push(compare(item, row, before));
      else baselines.push(row);
    }
    const candidates = [...overlap.keys()];
    const plan = candidates.filter(samePlan);
    const pool = plan.length ? plan : candidates;
    const shared = pool.reduce((count, w) => Math.max(count, overlap.get(w)!), 0);
    const previous = AnalyticsFacts.lastVisit(pool.filter(w => overlap.get(w) === shared), w => w);
    const totals = (w: Workout) => TrainingVolume.sessions([w], { timeZone });
    const now = totals(workout);
    const past = previous && totals(previous);
    const volumeDeltaKg = now.total && past?.total ? Math.round((now.total - past.total) * 10) / 10 : null;
    return {
      previousId: previous?.id, previousDate: previous?.date, previousName: previous?.name,
      matchedByRoutine: !!previous && samePlan(previous),
      setsDelta: past ? now.count - past.count : null,
      volumeDeltaKg,
      volumeDeltaPct: volumeDeltaKg !== null && past ? Math.round((now.total - past.total) * 100 / past.total) : null,
      commonVolume: commonVolume(series, previous),
      minutesDelta: previous && previous.duration > 0 && workout.duration > 0 ? workout.duration - previous.duration : null,
      exercises, baselines,
    };
  }
}
