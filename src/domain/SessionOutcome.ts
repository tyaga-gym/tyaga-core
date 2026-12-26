import { calendarWeek, isCalendarDate } from "../lib/calendar";
import { entryName, exerciseForEntry, recordedLoad, recordsLoadedPlates } from "../lib/catalog";
import { fmt } from "../lib/model";
import type { SetEntry, Settings, Workout, WorkoutExercise } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { needsStation, sameMass } from "./ExerciseProgress";
import type { ExerciseResults, SetVisit } from "./ExerciseResults";
import { sessionMuscleLoad } from "./SessionMuscleLoad";
import { TrainingVolume } from "./TrainingVolume";

/** Измерение от окончания предыдущего рабочего подхода до явного старта следующего. */
export function measuredPause(set: SetEntry): number | null {
  const rest = set.laidV2?.rest;
  if (rest?.source !== "measured" || rest.interveningWork ||
      (rest.globalSeconds !== undefined && rest.globalSeconds !== rest.sameSeconds)) return null;
  const n = rest.sameSeconds;
  return n !== undefined && Number.isInteger(n) && n >= 0 && n <= 3600 ? n : null;
}

export function workSummary(workouts: Workout[], timeZone?: string) {
  const facts = new AnalyticsFacts(workouts, { timeZone }).sets();
  const ids = new Set<string>();
  let reps = 0, seconds = 0, pauses = 0, pauseSum = 0, perSide = false;
  for (const { entry, set, exercise } of facts) {
    ids.add(entry.exerciseId);
    if (AnalyticsFacts.isTimed(set, exercise)) seconds += set.durationSeconds ?? 0;
    else {
      reps += set.reps;
      if (exercise?.recording.repsMode === "per_side") perSide = true;
    }
    const pause = measuredPause(set);
    if (pause !== null) { pauses++; pauseSum += pause; }
  }
  return { facts, reps, seconds, perSide, exercises: ids.size, sets: facts.length,
    kg: TrainingVolume.aggregate(facts).total, pauses, rest: pauses ? Math.round(pauseSum / pauses) : null };
}

type Work = ReturnType<typeof workSummary>;

export function workLines(work: Work) {
  return [
    work.kg > 0 ? `Рабочий тоннаж свободных весов: ${fmt(work.kg)} кг` : "",
    work.reps ? `Рабочие повторы: ${work.reps}${work.perSide ? " (как записано, без удвоения)" : ""}` : "",
    work.seconds ? `Подходы на время: ${work.seconds} с` : "",
  ].filter(Boolean);
}

/** На изображении у каждого упражнения своя единица. Помощь и внешняя нагрузка направлены противоположно. */
export function storyRows(work: Work) {
  const rows = new Map<WorkoutExercise, SetEntry[]>();
  for (const { entry, set } of work.facts) {
    const sets = rows.get(entry);
    if (sets) sets.push(set);
    else rows.set(entry, [set]);
  }
  return Array.from(rows, ([entry, sets]) => {
    const exercise = exerciseForEntry(entry);
    const mode = exercise?.recording.loadMode;
    const loads = sets.map(s => recordedLoad(entry, s));
    const max = Math.max(...loads);
    const seconds = sets.reduce((n, s) => n + (AnalyticsFacts.isTimed(s, exercise) ? s.durationSeconds ?? 0 : 0), 0);
    const reps = sets.reduce((n, s) => n + (AnalyticsFacts.isTimed(s, exercise) ? 0 : s.reps), 0);
    let mark = `${reps} повт.`;
    if (seconds) mark = [reps ? mark : "", `${seconds} с`].filter(Boolean).join(" · ");
    else if (mode === "assisted_bodyweight") mark = `${fmt(Math.min(...loads))} кг помощи`;
    else if (mode === "machine_stack" && max) mark = `${fmt(max)} кг ${recordsLoadedPlates(entry.exerciseId) ? "блинов" : "на трен."}`;
    else if (mode === "per_implement" && max) mark = `${fmt(max)} кг/шт.`;
    else if (mode === "added_bodyweight" && max) mark = `+${fmt(max)} кг`;
    else if (mode === "total_external" && max) mark = `${fmt(max)} кг`;
    return { name: entryName(entry), count: sets.length, mark };
  });
}

export function weeklyLoad(workout: Workout, history: Workout[], settings: Settings) {
  if (!isCalendarDate(workout.date)) return [];
  const timeZone = workout.timeZone ?? settings.timeZone;
  // Фильтруем по дате только после отбора последней версии, чтобы не воскресить перенесённую запись.
  const prior = new AnalyticsFacts(history, { timeZone, from: calendarWeek(workout.date).from, through: workout.date })
    .originals().filter(w => AnalyticsFacts.precedes(w, workout));
  return sessionMuscleLoad(workout, prior, settings).zones.filter(z => z.direct || z.indirect);
}

/** Только для хронологической серии sessionResults с выбранной тренировкой в конце. */
export function achievements(series: ExerciseResults) {
  const { top, spec, byLoad, entry } = series;
  const current = top.at(-1)!;
  const past = top.slice(0, -1);
  const labels: string[] = [];
  let best: { set: SetEntry; value: number } | undefined;
  let previousMax = 0;
  const result = () => ({ labels, best, bestAtLoad,
    recordSet: !labels.length ? undefined : bestAtLoad || weightRecord || spec.type === "duration" ? current.best : best?.set });
  let bestAtLoad = false, weightRecord = false;
  if (needsStation(series)) return result();
  if (spec.type === "duration") {
    if (past.length && past.every(v => v.best.durationSeconds! < current.best.durationSeconds!)) labels.push("Рекорд времени");
    return result();
  }
  for (const visits of byLoad.values()) for (const visit of visits) {
    for (const set of visit.sets) {
      const value = TrainingVolume.e1rm(set, entry);
      if (value === null) continue;
      if (visit.workout !== current.workout) previousMax = Math.max(previousMax, value);
      else if (!best || value > best.value) best = { set, value };
    }
  }
  const priorAtLoad = byLoad.get(current.load)!.slice(0, -1);
  bestAtLoad = priorAtLoad.length > 0 && priorAtLoad.every(v => current.best.reps > v.best.reps);
  if (bestAtLoad) labels.push("Рекорд повторов");
  const assisted = spec.loadMode === "assisted_bodyweight";
  weightRecord = past.length > 0 && spec.loadMode !== "bodyweight" &&
    past.every(v => assisted ? v.load > current.load : v.load < current.load);
  if (weightRecord) labels.push(assisted ? "Минимальная помощь" : "Рекорд веса");
  if (best && previousMax > 0 && best.value > previousMax + 0.05) labels.push("Рекорд расчётного 1ПМ");
  return result();
}

/** Только общие варианты двух тренировок. Учитываем и облегчённые серии после основного веса. */
export function commonVolume(series: ExerciseResults[], previous?: Workout) {
  if (!previous) return null;
  let before = 0, after = 0, count = 0;
  for (const s of series) {
    if (s.spec.type === "duration" || !["total_external", "per_implement"].includes(s.spec.loadMode)) continue;
    const current = s.top.at(-1)!.workout;
    let a = 0, b = 0;
    for (const visits of s.byLoad.values()) for (const visit of visits) {
      if (visit.workout !== current && visit.workout !== previous) continue;
      const kg = visit.sets.reduce((sum, set) => sum + TrainingVolume.setLoadVolume(s.entry, set), 0);
      if (visit.workout === current) b += kg;
      else a += kg;
    }
    if (a > 0 && b > 0) { count++; before += a; after += b; }
  }
  return count ? { before, after, count, delta: Math.round((after - before) * 10) / 10 } : null;
}

/** Сравнение субъективного усилия отдельно от изменения результата. */
export function sameEffortChange(series: ExerciseResults, a: SetVisit, b: SetVisit) {
  if (needsStation(series) || series.spec.type === "duration" || a.load !== b.load || a.sets.length !== b.sets.length) return null;
  if (series.spec.loadMode.includes("bodyweight") && !sameMass(series, [a, b])) return null;
  if (a.sets.some((s, i) => s.rir == null || b.sets[i].rir == null)) return null;
  const sameReps = a.sets.every((s, i) => s.reps === b.sets[i].reps);
  const reserve = a.sets.map((s, i) => b.sets[i].rir! - s.rir!);
  if (sameReps && reserve.every(n => n >= 0) && reserve.some(n => n > 0)) return "Больше запаса при той же серии — по твоей оценке.";
  if (sameReps && reserve.every(n => n <= 0) && reserve.some(n => n < 0)) return "Та же серия с меньшим запасом.";
  if (reserve.every(n => n === 0) && b.total !== a.total) return `${b.total > a.total ? "Больше" : "Меньше"} повторов при одинаковом RIR.`;
  return null;
}

/** Восстанавливаем порядок всех рабочих отметок этого варианта, не сортируем по весу. */
export function orderedSets(series: ExerciseResults, workout: Workout) {
  const selected = new Map<string, SetEntry>();
  for (const visits of series.byLoad.values()) {
    const v = visits.find(t => t.workout === workout);
    if (v) for (const s of v.sets) selected.set(s.id, s);
  }
  const sets: SetEntry[] = [];
  for (const e of workout.exercises) for (const s of e.sets) {
    const valid = selected.get(s.id);
    if (valid) { sets.push(valid); selected.delete(s.id); }
  }
  return sets;
}
