import { addCalendarDays, daysBetween, localDate } from "../lib/calendar";
import { entryName, exerciseForEntry, progressKey, recordingLabel } from "../lib/catalog";
import type { Workout } from "../lib/types";
import { adaptationJournal } from "./AdaptationHistory";
import { loggedDeload } from "./BlockCalendar";
import { coachOutcome, pendingTrial } from "./CoachOutcome";
import { memoryDays, parseTrials, type CoachTrial, type TrialChange } from "./CoachTrials";
import { exerciseResults } from "./ExerciseResults";
import { comparable } from "./ResponseHistory";
import { workRows } from "./ReviewEvidence";
import { TrainingCalendar } from "./TrainingCalendar";
import { TrainingProgram } from "./TrainingProgram";

export type MemoryInput = Pick<import("./ProgramReview").ReviewInput, "routines" | "workouts" | "timeZone" | "nowMs">;
export type TrialRecord = ReturnType<typeof coachOutcome> & { trial: CoachTrial; name: string; day: string; unit: string };
export type Lesson = { level: "pending" | "wait" | "prefer" | "mixed"; reason: string };
export type LessonFor = (routine: string, exercise: string, kind: TrialChange["kind"], step?: number) => Lesson | undefined;

function seriesFor(input: MemoryInput, today: string) {
  const { workouts, timeZone, routines } = input;
  const now = new Date(input.nowMs);
  let journal: Workout[] | undefined;
  const load = (id: string) => {
    journal ??= adaptationJournal(workouts, today, timeZone, now, addCalendarDays(today, -memoryDays - 14));
    const records = journal.filter(w => w.routineId === id);
    const easy = new Set(records.filter(w => loggedDeload(w) || w.exercises.some(e => e.sets.some(s => s.done && s.laidV2?.plan?.mode === "deload"))));
    const series = new Map(exerciseResults(records, { timeZone, now, through: today }).map(s => [s.key, s]));
    return { records, easy, series };
  };
  const cache = new Map<string, ReturnType<typeof load>>();
  return (id: string, exercise: string) => {
    const days = routines.filter(d => d.id === id);
    const day = days[0];
    if (days.length !== 1 || day.cycle || day.periodization || day.eightDayCycle || day.progression !== "double") return;
    const entries = day.exercises.filter(e => e.exerciseId === exercise);
    const entry = entries[0];
    if (entries.length !== 1 || !exerciseForEntry(entry)) return;
    const group = cache.get(id) ?? load(id);
    cache.set(id, group);
    const work = workRows(entry);
    const series = group.series.get(progressKey(entry, work[0]));
    const { attempts } = comparable(entry, series, group.records, group.easy);
    const mode = exerciseForEntry(entry)!.recording.loadMode;
    const side = work[0]?.performedSides ?? entry.performedSides;
    const suffix = side === "left" ? " · слева" : side === "right" ? " · справа" : series?.spec.repsMode === "per_side" ? " · на сторону" : "";
    return { attempts, day, entry, range: new TrainingProgram(day).range(entry), count: work.length, context: series?.context,
      name: entryName(entry) + suffix, assisted: mode === "assisted_bodyweight", unit: mode === "bodyweight" ? "" : recordingLabel(entry) };
  };
}

/** Ровно тот же день, вариант, диапазон и шаг. История не разрешает больший шаг и не отменяет запреты. */
function lessons(history: TrialRecord[], today: string): LessonFor {
  return (routine, exercise, kind, step = 0) => {
    const own = history.filter(r => r.trial.routine === routine && r.trial.exercise === exercise);
    if (own.some(r => pendingTrial(r.status))) return { level: "pending", reason: "Идёт проверка у личного тренера. Не совмещай её с новой прибавкой." };
    const rows = own.filter(r => r.trial.change.kind === kind && (kind !== "weight" || r.step === Math.round(step * 1000) / 1000) &&
      (kind !== "rest" || r.trial.change.kind === "rest" && r.trial.change.seconds === step) &&
      (r.status === "confirmed" || r.status === "cost" || r.status === "mixed")).slice(0, 3);
    if (!rows.length) return;
    const good = rows.filter(r => r.status === "confirmed").length;
    const bad = rows.filter(r => r.status === "cost").length;
    const latest = rows[0];
    const delay = bad >= 2 ? 42 : 14;
    if (latest.status === "cost" && daysBetween(latest.trial.check.date, today) < delay) {
      return { level: "wait", reason: `После такого шага был спад или малый запас. До ${addCalendarDays(latest.trial.check.date, delay).split("-").reverse().join(".")} не повторяем его. Сначала проверь восстановление.` };
    }
    if (good >= 2 && !bad && latest.status === "confirmed") {
      return { level: "prefer", reason: `В твоём журнале этот шаг подтвердился в ${good} из ${rows.length} проверок. Не увеличивай его сверх указанного.` };
    }
    return { level: "mixed", reason: `Из ${rows.length} проверок этого шага подтверждено: ${good}. Для приоритета нужны два подтверждения без спада.` };
  };
}

export function coachMemory(input: MemoryInput, saved: readonly CoachTrial[]) {
  const today = localDate(new Date(input.nowMs), input.timeZone);
  const series = seriesFor(input, today);
  const history: TrialRecord[] = [];
  for (const trial of parseTrials(saved) ?? []) {
    if (trial.at > input.nowMs || trial.chosen > today || daysBetween(trial.chosen, today) > memoryDays ||
      localDate(new Date(trial.at), input.timeZone) !== trial.chosen) continue;
    const info = series(trial.routine, trial.exercise);
    const same = info && info.count === trial.count && info.range.min === trial.min && info.range.max === trial.max;
    const result = coachOutcome(trial, same ? info.attempts : [], today, input.timeZone, !!info?.assisted);
    const moved = info && pendingTrial(result.status) && [trial.first, trial.check].some(slot => {
      if (result.samples.some(s => s.date === slot.date)) return false;
      const scheduled = TrainingCalendar.onDate([info.day], slot.date);
      return scheduled.length !== 1 || scheduled[0].originalDate !== slot.original;
    });
    const outcome = moved ? { ...result, status: "different" as const, reason: "Расписание изменилось. Не переносим совет на другое занятие без твоего выбора." } : result;
    history.push({ trial, name: info?.name ?? "Упражнение недоступно", day: info?.day.name ?? "День изменён", unit: info?.unit ?? "", ...outcome });
  }
  return { today, history, series, lesson: lessons(history, today) };
}
export type CoachMemory = ReturnType<typeof coachMemory>;

/** Только для нового черновика назначенного дня. Не меняем программу, не применяем
 * дозу автоматически. Снимаем повторную прибавку и просим фактический запас. */
export function trialPrefill(memory: CoachMemory, routine: string, date: string, original = date) {
  if (date !== memory.today) return;
  for (const { trial, status } of memory.history) {
    if (trial.routine !== routine || !pendingTrial(status)) continue;
    const slot = status === "chosen" ? trial.first : trial.check;
    if (slot.date !== date || slot.original !== original) continue;
    return {
      exercise: trial.exercise,
      referenceDate: status === "chosen" ? trial.baseDate : trial.first.date,
      allowedIncrease: status === "chosen" && trial.change.kind === "weight" ? trial.change.load : undefined,
    };
  }
}
