import { addCalendarDays, daysBetween, localDate } from "../lib/calendar";
import { recordsLoadedPlates } from "../lib/catalog";
import type { Workout } from "../lib/types";
import { equipmentStepKg, toProgressionInventory } from "./EquipmentStepPolicy";
import type { GymInventory } from "./GymInventory";
import { adaptationJournal } from "./AdaptationHistory";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { loggedDeload } from "./BlockCalendar";
import { exerciseResults, type ExerciseResults, type SetVisit } from "./ExerciseResults";
import { goalPace, type PaceResult } from "./GoalPace";
import { comparable } from "./ResponseHistory";
import { measuredPause } from "./SessionOutcome";
import { buildGoal, goalProgress, type SeriesGoal } from "./SeriesGoals";

export type ForecastMode = "reps" | "weight" | "assistance";
export type ForecastSample = { date: string; load: number; reps: number[]; reserve: number[] };
type NoDate = "history" | "conditions" | "mass" | "reserve" | "twoFactors" | "paused" | "past" | "equipment";
export type SeriesForecast = { mode: ForecastMode; samples: ForecastSample[] } & (PaceResult | { kind: NoDate });
type Options = { now: Date; timeZone: string; through?: string; from?: string; bodyMassKg?: number | null; inventory?: GymInventory };

// Настройки зала не отменяют уже записанные попытки. Проверяем только ещё не опробованную отметку.
function available(series: ExerciseResults, load: number, gear: GymInventory) {
  const mode = series.spec.loadMode;
  if (mode === "per_implement") return !gear.dumbbellStepsKg?.length || gear.dumbbellStepsKg.includes(load);
  const plates = mode === "machine_stack" && recordsLoadedPlates(series.entry.exerciseId);
  const stack = !plates && (mode === "machine_stack" || mode === "assisted_bodyweight");
  if (stack && !gear.stackStepKg) return true;
  const step = plates ? gear.minPlateKg : equipmentStepKg(load, mode, toProgressionInventory(gear));
  // У стека первая отметка не обязательно ноль.
  const origin = stack ? series.top.at(-1)!.load : mode === "total_external" ? gear.barWeightKg : 0;
  const steps = (load - origin) / step;
  return (stack || steps >= 0) && Math.abs(steps - Math.round(steps)) < 1e-6;
}

export function restChanged(visits: SetVisit[], index: number) {
  if (!index) return false;
  const sets = visits.map(v => v.sets[index]);
  const categories = new Set(sets.flatMap(s => s.laidV2?.rest?.source === "manual" ? [s.laidV2.rest.category] : []));
  const pauses = sets.map(s => measuredPause(s) ?? s.timing?.effectiveRestSec).filter(n => n != null);
  return categories.size > 1 || (pauses.length > 1 && Math.max(...pauses) - Math.min(...pauses) > 30);
}

function sample(visit: SetVisit, count: number): ForecastSample {
  const sets = visit.sets.slice(0, count);
  return { date: visit.workout.date, load: visit.load, reps: sets.map(s => s.reps), reserve: sets.map(s => s.rir!) };
}

/** Прогноз не присваивает зачёт. Для веса нужна вся серия с целевыми повторами;
 * для повторов — ровно выбранный вес. Каждая смена схемы обрывает ряд. */
function estimate(series: ExerciseResults, goal: SeriesGoal, records: Workout[], today: string, mass?: number | null): SeriesForecast | undefined {
  const { entry, spec } = series;
  const last = AnalyticsFacts.lastVisit(series.top, v => v.workout);
  if (series.context !== goal.context) return;
  try {
    const check = buildGoal(series, { count: String(goal.count), reps: String(goal.reps), load: String(goal.load) });
    if (check.load !== goal.load || check.unit !== goal.unit) return;
  } catch { return; }
  const progress = goalProgress(series, goal);
  if (progress.last?.remaining === 0) return;
  if (progress.firstHit) return { kind: "past", mode: "reps", samples: [] };
  if (!last) return { kind: "conditions", mode: "reps", samples: [] };
  const assist = spec.loadMode === "assisted_bodyweight";
  const mode = last.load === goal.load ? "reps" : assist ? "assistance" : "weight";
  const sign = assist ? -1 : 1;
  const samples: ForecastSample[] = [];
  const stop = (kind: NoDate | "stale"): SeriesForecast => ({ kind, mode, samples });
  if (daysBetween(last.workout.date, today) >= 14) return stop("stale");
  if (spec.loadMode.includes("bodyweight") && (!entry.bodyMassKg || (mass != null && mass !== entry.bodyMassKg) ||
    (assist && goal.load >= entry.bodyMassKg))) return stop("mass");
  const own = records.filter(w => w.routineId === last.workout.routineId);
  const { attempts } = comparable(entry, series, own, new Set(own.filter(loggedDeload)));
  if (!attempts.length || attempts.at(-1)?.visit !== last) return stop("conditions");
  const count = last.sets.length;
  let cause: NoDate = "history";
  for (let i = attempts.length - 1; i >= 0 && samples.length < 10; i--) {
    const { visit: v, date } = attempts[i];
    if (!v || v.sets.length !== count || count < goal.count) { cause = "conditions"; break; }
    if (samples.length) {
      const gap = daysBetween(date, samples[0].date);
      if (gap < 2 || gap >= 14) break;
    }
    const point = sample(v, goal.count);
    if (point.reserve.some(r => r < 1)) { cause = "reserve"; break; }
    if (mode === "reps" ? v.load !== goal.load :
      sign * (goal.load - v.load) <= 0 || point.reps.some(n => n < goal.reps)) {
      cause = mode !== "reps" && !samples.length ? "twoFactors" : "history";
      break;
    }
    samples.unshift(point);
  }
  if (samples.length < 4) return stop(cause);
  const dates = samples.map(p => p.date);
  if (daysBetween(dates[0], dates.at(-1)!) < 14) return stop("history");
  // Ни потеря запаса ради прибавки, ни облегчение двух последних серий не доказывают изменение темпа.
  const first = samples[0];
  const visits = attempts.slice(-samples.length).map(a => a.visit!);
  const inconsistent = (values: number[]) => Math.max(...values) - Math.min(...values) > 1 ||
    values.at(-1)! < Math.max(values[0], values.at(-2)!);
  const changed = first.reserve.some((_, i) => restChanged(visits, i) || inconsistent(samples.map(p => p.reserve[i])) ||
    (mode !== "reps" && inconsistent(samples.map(p => p.reps[i]))));
  if (changed) return stop("conditions");
  const tracks = mode === "reps" ? first.reps.map((_, i) => ({ set: i + 1, target: goal.reps,
    values: samples.map(s => Math.min(goal.reps, s.reps[i])) })) :
    [{ target: sign * goal.load, values: samples.map(s => sign * s.load) }];
  const result = goalPace(dates, tracks, today);
  if (result.kind === "behind") {
    if (samples.slice(-2).some(p => p.reserve.some((r, i) => r !== samples.at(-3)!.reserve[i]) ||
      (mode !== "reps" && p.reps.some((n, i) => n !== samples.at(-3)!.reps[i])))) return stop("conditions");
    if (mode === "assistance") return { ...result, mode, samples, checks: result.checks.map(p => ({ ...p, actual: -p.actual, expected: -p.expected })) };
  }
  return { mode, samples, ...result };
}

/** Общая выборка для сводки и «Силы». Редакции и время отсечены до выбора варианта.
 * В прогноз попадают последние 12 недель, в обычную историю цели — весь выбранный период. */
export function forecastJournal(workouts: Workout[], options: Options, onlyKey?: string) {
  const { now, timeZone, through, from, bodyMassKg } = options;
  const local = localDate(now, timeZone);
  const today = through && through < local ? through : local;
  const journal = adaptationJournal(workouts, today, timeZone, now, from);
  const rows = exerciseResults(journal, { now, timeZone, through: today }, onlyKey);
  const byContext = new Map(rows.map(row => [row.context, row]));
  const recent = addCalendarDays(today, -83);
  const byExercise = new Map<string, Workout[]>();
  for (const w of journal) {
    if (w.date < recent) continue;
    for (const id of new Set(w.exercises.map(e => e.exerciseId))) {
      const group = byExercise.get(id) ?? [];
      group.push(w);
      byExercise.set(id, group);
    }
  }
  function predict(goal: SeriesGoal, paused = false): SeriesForecast | undefined {
    const series = byContext.get(goal.context);
    if (!series) return;
    if (paused) return goalProgress(series, goal).last?.remaining === 0 ? undefined : { kind: "paused", mode: "reps", samples: [] };
    const result = estimate(series, goal, byExercise.get(series.entry.exerciseId) ?? [], today, bodyMassKg);
    if (result?.kind === "range" && result.mode !== "reps" && options.inventory && !series.byLoad.has(goal.load) &&
      !available(series, goal.load, options.inventory)) return { kind: "equipment", mode: result.mode, samples: result.samples };
    return result;
  }
  return { journal, rows, byContext, predict };
}
