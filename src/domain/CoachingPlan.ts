import { exerciseForEntry } from "../lib/catalog";
import { adaptiveProgression, progressionBlocked, progressionFits, type AdaptationReport } from "./AdaptiveProgression";
import type { CoachMemory, Lesson } from "./CoachMemory";
import { pauses, pendingTrial } from "./CoachOutcome";
import { parseTrials, type CoachTrial, type TrialChange } from "./CoachTrials";
import type { SetVisit } from "./ExerciseResults";
import { LaidDupPlan } from "./LaidDupPlan";
import type { BlockOptions } from "./Mesocycle";
import type { ProgramReview, ReviewInput } from "./ProgramReview";
import { fades } from "./ResponseHistory";
import { SmartRestPlanner } from "./SmartRestPlanner";
import { TrainingCalendar } from "./TrainingCalendar";
import { weeklyVolume, type WeeklyVolumeAdvice } from "./WeeklyVolume";

type Row = AdaptationReport["rows"][number];
type Option = { trial: CoachTrial; day: string; name: string; unit: string; baseLoad: number; reason: string; lesson?: Lesson };

function longerRest(base: SetVisit, previous: SetVisit | undefined) {
  if (!previous || ![base, previous].every(v => fades(v) && pauses(v).length && v.sets.every(s => s.rir! >= 1)) ||
    previous.load !== base.load || previous.sets.length !== base.sets.length) return;
  const times = [...pauses(previous), ...pauses(base)];
  const high = Math.max(...times);
  if (high - Math.min(...times) > 30 || high < 30) return;
  const exercise = exerciseForEntry(base.workout.exercises.find(e => e.sets.some(s => s.id === base.sets[0].id))!);
  const usual = new SmartRestPlanner().recommend(exercise, base.sets[0]).seconds;
  const seconds = Math.max(usual, Math.ceil(high / 15) * 15 + 15);
  if (seconds <= 240) return { change: { kind: "rest", seconds } as const,
    reason: `Дважды потеряно от двух повторов в конце. Замеры отдыха: ${Math.min(...times)}–${high} с. Проверь более длинную паузу без прибавки веса.` };
}
function changeFor(row: Row, rows: Row[], weekly: WeeklyVolumeAdvice, first: string, last: SetVisit, previous?: SetVisit):
  { change: TrialChange; reason: string } | undefined {
  const a = row.advice;
  if (a.kind === "observe" || a.kind === "recover" || a.kind === "rotate") return;
  if (a.kind === "reduce") return { change: { kind: "reduce" }, reason: a.reason };
  if (a.kind === "hold" && rows.filter(r => r.day === row.day && r.name === row.name).length === 1) {
    const volume = weekly.items.find(({ advice: v }) => "step" in v && v.step.day === row.day && v.step.name === row.name &&
      v.step.date === first && v.step.before === last.sets.length)?.advice;
    if (volume && "step" in volume) return { change: { kind: volume.kind }, reason: volume.reason };
  }
  if (last.sets.some(s => s.rir! < 1 || s.reps < row.range.min || s.reps > row.range.max)) return;
  const rest = longerRest(last, previous);
  if (rest) return rest;
  if (a.kind === "weight") return { change: { kind: "weight", load: a.load, reps: a.reps }, reason: a.reason };
  if (a.kind === "reps") return { change: { kind: "reps", set: a.set, reps: a.reps }, reason: a.reason };
}

/** Один добровольный эксперимент за раз. Берём только действующие безопасные шаги,
 * не смещаем даты вслед за изменениями журнала и не запускаем тренировку. */
export function coachingPlan(input: ReviewInput, plan: ProgramReview, options: BlockOptions, memory: CoachMemory) {
  const { coach } = options;
  const active = memory.history.find(r => pendingTrial(r.status));
  const current = active && memory.series(active.trial.routine, active.trial.exercise);
  const exercise = current && exerciseForEntry(current.entry);
  const changed = active && (!exercise || progressionBlocked(exercise, input, coach) || !progressionFits(exercise, input) ||
    active.caution || options.goals.some(g => g.context === current?.context) ||
    (current && exercise.recording.loadMode.includes("bodyweight") && options.currentBodyweightKg != null &&
      current.attempts.at(-1)?.visit?.workout.exercises.find(e => e.exerciseId === active.trial.exercise)?.bodyMassKg !== options.currentBodyweightKg));
  const pause = plan.alert ?? plan.pause ?? (changed ? "Проверка на паузе. Не повторяй шаг ради результата. Сначала оцени самочувствие и условия занятия."
    : input.readOnly || input.resting || plan.template || plan.concerns.length ||
    input.deloadUntil && input.deloadUntil >= plan.from || coach.silenceActive || (coach.state !== "PEAK_PROGRESSIVE" && coach.state !== "NO_DATA") ||
    coach.detraining.active || coach.deload.status === "pain_reported" || plan.deficit || coach.energyStatus === "deficit"
    ? "Сейчас не предлагаем пробы. Восстановление и ограничения важнее прошлых результатов." : undefined);
  const choices: Option[] = [];
  if (pause || active || coach.state === "NO_DATA") return { pause, active, choices };
  const settings = { ...options, lesson: memory.lesson };
  const progress = adaptiveProgression(input, plan, settings);
  const weekly = weeklyVolume(input, plan, settings, options.volumeReferences, progress);
  for (const row of progress.rows) {
    if (row.hasGoal || row.free || row.samples.length !== 4 || row.trend === "insufficient" || row.advice.kind === "observe" ||
      input.excluded?.has(row.id) || coach.painExerciseIds.has(row.id)) continue;
    const info = memory.series(row.routineId, row.id);
    if (!info || LaidDupPlan.hasPlanWeight(info.entry)) continue;
    const last = info.attempts.at(-1)?.visit;
    if (!last || last.workout.date !== row.samples.at(-1)!.date || last.sets.length !== info.count) continue;
    const date = plan.lines.find(l => l.index === row.index && l.routineId === row.routineId)?.dates.find(d => d > last.workout.date);
    if (!date) continue;
    const slots = TrainingCalendar.onDate([info.day], date);
    const next = TrainingCalendar.next([info.day], date);
    if (slots.length !== 1 || !next || TrainingCalendar.onDate([info.day], next.date).length !== 1 ||
      TrainingCalendar.completed(slots[0], input.workouts) || TrainingCalendar.completed(next, input.workouts)) continue;
    const proposed = changeFor(row, progress.rows, weekly, date, last, info.attempts.at(-2)?.visit ?? undefined);
    if (!proposed) continue;
    const { change, reason } = proposed;
    const trial = parseTrials([{ at: input.nowMs, chosen: plan.from, routine: row.routineId, exercise: row.id,
      base: last.workout.id, baseDate: last.workout.date, revision: last.workout.revision ?? 0, count: info.count,
      min: info.range.min, max: info.range.max, change, first: { date, original: slots[0].originalDate },
      check: { date: next.date, original: next.originalDate } }])?.[0];
    if (!trial || memory.history.some(r => r.trial.exercise === row.id && r.trial.routine === row.routineId &&
      (r.trial.check.date >= date || r.trial.base === trial.base))) continue;
    const step = change.kind === "weight" ? change.load - last.load : change.kind === "rest" ? change.seconds : 0;
    const lesson = memory.lesson(row.routineId, row.id, change.kind, step);
    if (lesson?.level === "pending" || lesson?.level === "wait") continue;
    choices.push({ trial, name: info.name, day: row.day, unit: info.unit, baseLoad: last.load, reason, lesson });
  }
  choices.sort((a, b) => Number(b.trial.change.kind === "reduce") - Number(a.trial.change.kind === "reduce") ||
    Number(b.lesson?.level === "prefer") - Number(a.lesson?.level === "prefer") || a.trial.first.date.localeCompare(b.trial.first.date));
  return { pause, active, choices };
}
