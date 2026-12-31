import { addCalendarDays } from "../lib/calendar";
import { exerciseForEntry, EXERCISES, recordingLabel, recordsLoadedPlates } from "../lib/catalog";
import type { Exercise, Routine, WorkoutExercise } from "../lib/types";
import { adaptationGroups, type AdaptationGroup } from "./AdaptationGroups";
import { adaptationIndex, adaptationJournal, type AdaptationHistory } from "./AdaptationHistory";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { findFits, matchesLimit } from "./ExerciseFit";
import { hasGear } from "./ExerciseGear";
import { nextStep } from "./ExerciseProgress";
import { JointGuardEngine } from "./JointGuardEngine";
import { MuscleReadiness, type MuscleReadinessGroupV2Id } from "./MuscleReadiness";
import type { ProgramReview, ReviewInput } from "./ProgramReview";
import type { GymInventory } from "./GymInventory";
import { EquipmentStepPolicy, toProgressionInventory } from "./ProgressionEngine";
import { resistanceNotes } from "./ResistanceCatalog";
import { workRows, type ReviewLine } from "./ReviewEvidence";
import { SessionTelemetry } from "./SessionTelemetry";
import type { SeriesGoal } from "./SeriesGoals";
import type { SmartCoachV2Summary } from "./SmartCoach";
import { TrainingProgram } from "./TrainingProgram";

export type AdaptationOptions = {
  coach: Pick<SmartCoachV2Summary, "silenceActive" | "stateLabel" | "readiness" | "painExerciseIds" | "energyStatus" | "state">;
  lesson?: import("./CoachMemory").LessonFor;
  inventory: GymInventory; goals: readonly SeriesGoal[]; currentBodyweightKg?: number;
};
type Advice =
  | { kind: "hold" | "observe" | "recover"; reason: string }
  | { kind: "weight"; load: number; reps: number; reason: string }
  | { kind: "reps"; set: number; reps: number; reason: string }
  | { kind: "reduce"; count: number; reason: string }
  | { kind: "rotate"; nextId: string; name: string; reason: string };
const observe = (reason: string): Advice => ({ kind: "observe", reason });
const hold = (reason: string): Advice => ({ kind: "hold", reason });
const recover = (reason: string): Advice => ({ kind: "recover", reason });

function roles(exercise: Exercise) {
  return [...MuscleReadiness.muscleRolesV2(exercise)].filter(([, role]) => role.dynamic);
}

export function progressionBlocked(exercise: Exercise, input: ReviewInput, coach: AdaptationOptions["coach"]) {
  return input.excluded?.has(exercise.id) || coach.painExerciseIds.has(exercise.id) ||
    new JointGuardEngine().evaluateExerciseSafety(exercise.id, input.pain ?? [], input.profile?.longLevers === true, input.nowMs).action !== "allow";
}

export function progressionFits(exercise: Exercise, input: ReviewInput) {
  const notes = resistanceNotes(exercise);
  return hasGear(exercise, input.available) && !input.limits?.some(key => !notes || !matchesLimit(exercise.id, notes.group, key));
}

function decide(day: Routine, entry: WorkoutExercise, exercise: Exercise, history: AdaptationHistory,
  input: ReviewInput, plan: ProgramReview, options: AdaptationOptions, groups: AdaptationGroup[], used: Set<string>): Advice {
  const { coach, goals, currentBodyweightKg } = options;
  const inventory = toProgressionInventory(options.inventory);
  const { series, visits, trend, issue } = history;
  const { pain = [], nowMs, profile, available, limits } = input;
  if (day.cycle || day.periodization || day.eightDayCycle) return observe("Нагрузкой управляет цикл. Следуй его схеме.");
  if (plan.alert || plan.pause || input.readOnly || input.resting) return observe("Подсказки на паузе. Показаны только записи.");
  const blocked = (e: Exercise) => progressionBlocked(e, input, coach);
  if (blocked(exercise)) return observe("Для этого движения есть ограничение. Не предлагаем продолжать или повышать нагрузку.");
  if (!series || issue) return observe(issue ?? "Нужны сопоставимые рабочие подходы.");
  if (!progressionFits(exercise, input)) {
    return observe("Движение не подходит под выбранные ограничения или инвентарь.");
  }
  const last = visits.at(-1)!;
  const previous = visits.at(-2)!;
  const count = last.sets.length;
  const range = new TrainingProgram(day).range(entry);
  const mode = series.spec.loadMode;
  const dynamic = roles(exercise);
  const tired = coach.readiness.filter(r => r.residualLoadIndex !== null && !r.canTrain);
  const fatigue = tired.filter(r => dynamic.some(([id]) => id === r.id)).map(r => r.label).join(", ");
  const goal = goals.find(g => g.context === series.context);
  const deficit = plan.deficit || coach.energyStatus === "deficit";
  if (coach.state === "DELOAD_ACTIVE" || coach.state === "OVERLOAD_WARNING") return recover("Ориентируйся на общий план восстановления, не на отдельную серию.");
  if (mode.includes("bodyweight") && currentBodyweightKg != null && currentBodyweightKg !== series.entry.bodyMassKg) {
    return observe("Текущая масса отличается от записанной в серии. Сначала уточни условия.");
  }
  if (trend === "fewer") {
    const rising = groups.find(g => dynamic.some(([id, r]) => r.dynamic === "primary" && id === g.id) &&
      g.previous.days && g.current.direct > g.previous.direct && g.current.hard > g.previous.hard && !g.current.unknownRir && !g.previous.unknownRir);
    const strained = [previous, last].every(v => v.sets.every(s => s.rir! <= 2));
    if (count >= 2 && strained && (fatigue || rising) && !goal && !coach.silenceActive) {
      const evidence = rising ? `Выросло число прямых и тяжёлых подходов за 7 дней. ${rising.label}: прямые ${rising.previous.direct} → ${rising.current.direct}, тяжёлые ${rising.previous.hard} → ${rising.current.hard}.`
        : `Остаётся заметная нагрузка: ${fatigue}.`;
      return { kind: "reduce", count: count - 1, reason: `${evidence} После отдыха попробуй на один подход меньше только на следующем занятии, затем оцени результат.` };
    }
    return recover("В двух последних сериях меньше повторов. Проверь отдых и технику, не пытайся компенсировать спад прибавкой веса.");
  }
  if (coach.silenceActive) return recover("Дождись восстановления и новой обычной тренировки.");
  if (fatigue) return recover(`Есть остаточная нагрузка: ${fatigue}. Перепроверь самочувствие перед занятием.`);
  if (deficit) return hold("При дефиците энергии удержание результата уже может быть хорошим исходом. Не форсируй прибавку.");
  if (day.progression !== "double") return hold("В программе выбран повтор. Автоматический шаг веса не рассчитываем.");
  if (goal && (goal.count !== count || goal.reps !== range.max || goal.load !== last.load)) {
    return hold("Личная цель и программа различаются. Сначала сверь вес, число подходов и повторы.");
  }
  if (trend === "plateau") {
    if (history.established && !goal && !history.free && SessionTelemetry.classifyTier(exercise) === "isolation") {
      const candidate = findFits({ source: exercise, execution: ExecutionIdentity.profile(entry, workRows(entry)[0]),
        pool: EXERCISES, excluded: used, nowMs, profile, pain }, { available, limits }).items.find(({ exercise: e }) =>
        !blocked(e) && !roles(e).some(([id]) => tired.some(r => r.id === id)));
      if (candidate) return { kind: "rotate", nextId: candidate.exercise.id, name: candidate.exercise.name,
        reason: "Вариант выполняется не менее 6 недель. Четыре тяжёлые серии без изменений. Если отдых и техника сопоставимы, можно сменить вариант. Вес подбери заново." };
    }
    return hold("Четыре серии с теми же повторами и малым запасом. Сначала проверь отдых и диапазон повторов.");
  }
  if (previous.load !== last.load) return hold("Недавно сменилась нагрузка. Сначала повтори серию на новой отметке.");
  if (trend === "variable" || last.sets.some((s, i) => s.reps < previous.sets[i].reps || s.rir! < previous.sets[i].rir!)) {
    return hold("Повторы или запас менялись неоднозначно. Закрепи результат в тех же условиях.");
  }
  if (last.sets.some(s => s.reps < range.min || s.rir! < 1)) return hold("Пока не все подходы в диапазоне с запасом хотя бы в один повтор.");
  const cap = EquipmentStepPolicy.repCapForExercise(exercise);
  if (range.max > cap || last.sets.some(s => s.reps > cap)) return hold("Для такой длинной серии не рассчитываем прибавку.");
  // Достижение потолка подтверждаем повторно. Цель для nextStep существует только в памяти этого расчёта.
  const complete = last.sets.every(s => s.reps >= range.max);
  if (complete && !previous.sets.every(s => s.reps >= range.max && s.rir! >= 1)) return hold("Верх диапазона достигнут один раз. Подтверди его в другой день с запасом.");
  if (complete && (mode === "bodyweight" || (mode === "assisted_bodyweight" && last.load === 0))) {
    return hold("Достигнут верх диапазона со своим весом. Сохрани качество повторов.");
  }
  const stack = mode === "assisted_bodyweight" || (mode === "machine_stack" && !recordsLoadedPlates(exercise.id));
  if (complete && stack && !options.inventory.stackStepKg) return hold("Укажи шаг стека в настройках зала. По одной отметке его не определить.");
  const basis = goal ?? { context: series.context, name: series.name, unit: recordingLabel(entry), count, load: last.load, reps: range.max };
  const step = nextStep(series, last, { today: plan.from, inventory, routines: [day], pause: null, goal: basis },
    { kind: "double", range, count, step: day.incrementKg }, range, false);
  if (step.kind === "hold") return hold(step.reason);
  if (step.kind === "reps") {
    if (step.reps > range.max) return hold("Достигнут верх диапазона. Проверь доступный шаг инвентаря.");
    return { ...step, reason: "Добавь один повтор только в указанном подходе, если сохранится техника и останется запас." };
  }
  if (stack && !Number.isInteger(step.load / inventory.stackStepKg)) return hold("Проверь доступную отметку оборудования.");
  if (mode === "assisted_bodyweight" || mode === "added_bodyweight") {
    const policy = EquipmentStepPolicy.resolve({ loadMode: mode, currentLoadKg: last.load, bodyMassKg: series.entry.bodyMassKg,
      baseRepMin: range.min, baseRepMax: range.max, inventory, requireBodyMass: true,
      stepOverrideKg: mode === "assisted_bodyweight" ? inventory.stackStepKg : day.incrementKg });
    if (!policy.canStepUp || policy.candidateLoadKg !== step.load || policy.repBonus > 0) {
      return hold("Шаг слишком велик относительно нагрузки с учётом массы тела. Проверь меньшую ступень.");
    }
  }
  return { ...step, reason: "В двух последних занятиях весь диапазон закрыт с запасом. Начни с нижней границы повторов, только если техника сохраняется." };
}

/** Данные для просмотра, а не для записи. Ни оригинал тренировки, ни замеры в отчёт не попадают. */
export function adaptiveProgression(input: ReviewInput, plan: ProgramReview, options: AdaptationOptions) {
  const today = plan.from;
  const now = new Date(input.nowMs);
  const journal = adaptationJournal(input.workouts, today, input.timeZone, now, addCalendarDays(today, -55));
  const historyFor = adaptationIndex(journal, today, input.timeZone, now);
  const groups = adaptationGroups(journal, today, input.timeZone, now, options.coach.readiness);
  const used = new Set([...(input.excluded ?? []), ...plan.lines.map(l => l.id)]);
  const rows = plan.template ? [] : plan.lines.flatMap((line: ReviewLine) => {
    const days = input.routines.filter(d => d.id === line.routineId);
    if (days.length !== 1) return [];
    const day = days[0];
    const entry = day.exercises[line.index];
    const exercise = entry && exerciseForEntry(entry);
    if (!exercise || entry.exerciseId !== line.id) return [];
    const history = historyFor(day, entry);
    const primary = roles(exercise).flatMap(([id, role]) => role.dynamic === "primary" ? [id] : []);
    const raw = decide(day, entry, exercise, history, input, plan, options, groups, used);
    let advice = raw;
    if (!history.free && history.series && (raw.kind === "weight" || raw.kind === "reps" || raw.kind === "reduce" || raw.kind === "hold")) {
      const lesson = options.lesson?.(day.id, line.id, raw.kind === "hold" ? "reps" : raw.kind,
        raw.kind === "weight" ? raw.load - history.visits.at(-1)!.load : 0);
      if (lesson?.level === "pending" && raw.kind !== "reduce") advice = observe(lesson.reason);
      else if (lesson?.level === "wait" && raw.kind !== "hold") advice = recover(lesson.reason);
      else if (lesson?.level === "prefer" && raw.kind !== "hold") advice = { ...raw, reason: `${raw.reason} ${lesson.reason}` };
    }
    const hasGoal = options.goals.some(g => g.context === history.series?.context);
    return [{ name: line.name, id: line.id, routineId: day.id, index: line.index, hasGoal, day: line.day, primary, free: history.free, advice,
      trend: history.trend, unit: exercise.recording.loadMode === "bodyweight" ? "" : recordingLabel(entry),
      side: workRows(entry)[0]?.performedSides ?? entry.performedSides,
      perSide: exercise.recording.repsMode === "per_side", range: new TrainingProgram(day).range(entry),
      samples: history.visits.map(v => ({ date: v.workout.date, load: v.load, reps: v.sets.map(s => s.reps), rir: v.sets.map(s => s.rir) })) }];
  });
  function signal(id: MuscleReadinessGroupV2Id): "single" | "improving" | "falling" | "stalled" | "mixed" {
    const direct = rows.filter(row => row.primary.includes(id) && row.trend !== "insufficient");
    if (new Set(direct.map(row => row.id)).size < 2) return "single";
    if (direct.every(row => ["load", "moreReps", "moreReserve"].includes(row.trend))) return "improving";
    if (direct.every(row => row.trend === "fewer")) return "falling";
    if (direct.every(row => row.trend === "plateau")) return "stalled";
    return "mixed";
  }
  return { rows, groups: groups.map(group => ({ ...group, signal: signal(group.id) })),
    pause: !plan.alert && !plan.pause && options.coach.silenceActive ? options.coach.stateLabel : undefined };
}
export type AdaptationReport = ReturnType<typeof adaptiveProgression>;
