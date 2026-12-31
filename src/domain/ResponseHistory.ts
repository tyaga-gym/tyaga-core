import { addCalendarDays, calendarWeek, daysBetween } from "../lib/calendar";
import { exerciseForEntry, progressKey, recordingLabel } from "../lib/catalog";
import type { Workout, WorkoutExercise } from "../lib/types";
import { adaptationJournal } from "./AdaptationHistory";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { loggedDeload } from "./BlockCalendar";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { needsStation, sameMass } from "./ExerciseProgress";
import { exerciseResults, regularSet, resultContext, type ExerciseResults, type SetVisit } from "./ExerciseResults";
import type { ProgramReview, ReviewInput } from "./ProgramReview";
import { workRows } from "./ReviewEvidence";
import { SetCompleteness } from "./SetCompleteness";

// null сохраняет разрыв: нельзя выбросить неподходящую попытку и склеить соседние результаты.
export type Attempt = { date: string; visit: SetVisit | null };
export type MovementLog = { name: string; day: string; unit: string; assisted: boolean; perSide: boolean;
  attempts: Attempt[]; issue?: string };

export function comparable(entry: WorkoutExercise, series: ExerciseResults | undefined, records: Workout[], easy: Set<Workout>) {
  const rows = workRows(entry);
  const spec = exerciseForEntry(entry)?.recording;
  const stop = (issue: string) => ({ attempts: [] as Attempt[], issue });
  if (!spec || spec.type === "duration" || spec.loadMode === "legacy_unspecified" || !rows.length) {
    return stop("Нужны рабочие подходы с повторами и известным правилом веса.");
  }
  const context = resultContext(entry, rows[0], spec);
  if (entry.supersetId || rows.some(s => s.laidV2?.plan || !regularSet(s) || !ExecutionIdentity.supportsMax(entry, s) ||
    resultContext(entry, s, spec) !== context)) return stop("Сложную схему или разную технику не сравниваем как одну серию.");
  if (!series || series.context !== context) return stop("Нет обычных серий этого дня с теми же условиями выполнения.");
  if (needsStation(series)) return stop("Укажи тренажёр, чтобы сравнивать одну станцию.");
  const body = spec.loadMode.includes("bodyweight");
  const visits = new Map(series.top.map(v => [v.workout, v]));
  const attempts = new Map<string, Attempt>();
  for (const w of records) {
    const v = visits.get(w);
    const entries = w.exercises.filter(e => e.exerciseId === entry.exerciseId);
    const actual = entries[0];
    const all = actual?.sets.filter(s => !s.warmup) ?? [];
    // В отличие от прогрессии, историческое число подходов может отличаться от сегодняшнего.
    // Но внутри занятия должны совпасть ВСЕ строки, не только его лучший подход.
    const valid = v && !attempts.has(w.date) && !easy.has(w) && entries.length === 1 && !actual.supersetId &&
      all.length === v.sets.length && all.every((s, i) => s.id === v.sets[i].id && !s.droppedBy && !s.laidV2?.plan &&
        (!s.timing || s.timing.restConfidence >= 0.7) && v.sets[i].rir != null && ExecutionIdentity.supportsMax(actual, s) &&
        resultContext(actual, s, spec) === context) &&
      (!body || (sameMass(series, [v]) && (spec.loadMode !== "assisted_bodyweight" || v.load < series.entry.bodyMassKg!)));
    attempts.set(w.date, { date: w.date, visit: valid ? v : null });
  }
  return { attempts: [...attempts.values()].sort((a, b) => a.date.localeCompare(b.date)) };
}

/** Внутренний индекс на 24 закрытые недели и текущую. Исходные тренировки не выходят в UI. */
export function responseHistory(input: ReviewInput, plan: ProgramReview) {
  const today = plan.from;
  const monday = calendarWeek(today).from;
  const from = addCalendarDays(monday, -24 * 7);
  const now = new Date(input.nowMs);
  const { timeZone } = input;
  const ids = new Set(plan.template ? [] : plan.lines.map(line => line.routineId));
  const journal = adaptationJournal(input.workouts, today, timeZone, now, from).filter(w => w.routineId && ids.has(w.routineId));
  const easy = new Set<Workout>();
  const active = new Set<Workout>();
  for (const { workout, set, exercise } of new AnalyticsFacts(journal, { now, timeZone, through: today }).sets()) {
    if (!exercise || set.laidV2?.suppressed || SetCompleteness.missing(exercise, set)) continue;
    if (!active.has(workout) && loggedDeload(workout)) easy.add(workout);
    if (set.laidV2?.plan?.mode === "deload") easy.add(workout);
    active.add(workout);
  }
  const weeks = Array.from({ length: 24 }, (_, i) => ({ ...calendarWeek(addCalendarDays(from, i * 7)), work: 0, easy: 0 }));
  for (const w of active) {
    if (w.date >= monday) continue;
    const week = weeks[Math.floor(daysBetween(from, w.date) / 7)];
    if (easy.has(w)) week.easy++; else week.work++;
  }
  const movements: MovementLog[] = [];
  for (const id of ids) {
    const routines = input.routines.filter(r => r.id === id);
    if (routines.length !== 1) continue;
    const records = journal.filter(w => w.routineId === id);
    const series = new Map(exerciseResults(records, { now, timeZone, through: today }).map(s => [s.key, s]));
    for (const line of plan.lines.filter(l => l.routineId === id)) {
      const entry = routines[0].exercises[line.index];
      if (!entry || entry.exerciseId !== line.id) continue;
      const spec = exerciseForEntry(entry)?.recording;
      const first = workRows(entry)[0];
      const side = first?.performedSides ?? entry.performedSides;
      const name = line.name + (side === "left" ? " · слева" : side === "right" ? " · справа" : "");
      const history = routines[0].exercises.filter(e => e.exerciseId === line.id).length !== 1
        ? { attempts: [], issue: "Упражнение повторяется в одном дне. Серии не объединяем." }
        : comparable(entry, series.get(progressKey(entry, first)), records, easy);
      movements.push({ name, day: line.day, unit: spec?.loadMode === "bodyweight" ? "" : recordingLabel(entry),
        perSide: spec?.repsMode === "per_side", assisted: spec?.loadMode === "assisted_bodyweight", ...history });
    }
  }
  return { from, today, weeks, movements };
}
export type ResponseHistory = ReturnType<typeof responseHistory>;

export function linked(a: SetVisit, b: SetVisit) {
  const days = daysBetween(a.workout.date, b.workout.date);
  return days >= 2 && days < 14 && a.sets.length === b.sets.length;
}

// Увеличение числа подходов не является прогрессом. На гравитроне меньшая помощь — выше нагрузка.
export type ResultChange = "gain" | "loss" | "same" | "reserve" | "strain" | "mixed";
export function resultChange(a: SetVisit, b: SetVisit, assisted: boolean): ResultChange {
  const load = (b.load - a.load) * (assisted ? -1 : 1);
  const noLoss = b.sets.every((s, i) => s.reps >= a.sets[i].reps && s.rir! >= a.sets[i].rir!);
  const noGain = b.sets.every((s, i) => s.reps <= a.sets[i].reps && s.rir! <= a.sets[i].rir!);
  if (load >= 0 && noLoss && (load > 0 || b.total > a.total)) return "gain";
  if (load <= 0 && noGain && (load < 0 || b.total < a.total) && b.sets.every(AnalyticsFacts.isHard)) return "loss";
  if (!load && a.total === b.total && noLoss) return noGain ? "same" : "reserve";
  if (!load && a.total === b.total && noGain) return "strain";
  return "mixed";
}

export function fades(v: SetVisit) {
  const first = v.sets[0], last = v.sets.at(-1)!;
  return first.reps - last.reps >= 2 && last.rir! <= first.rir!;
}
