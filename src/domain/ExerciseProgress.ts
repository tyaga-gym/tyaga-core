import { addCalendarDays, daysBetween } from "../lib/calendar";
import { recordsLoadedPlates } from "../lib/catalog";
import type { Routine } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";
import type { SeriesGoal } from "./SeriesGoals";
import { LaidV2Log } from "./LaidV2Log";
import { equipmentStepKg, ProgressionEngine, type ProgressionInventory } from "./ProgressionEngine";
import type { ExerciseResults, SetVisit } from "./ExerciseResults";

export function needsStation(series: ExerciseResults) {
  const { entry, spec } = series;
  return (spec.loadMode === "machine_stack" || spec.loadMode === "assisted_bodyweight") &&
    !entry.machineInstanceId && !entry.equipmentNote?.trim();
}

// Для упражнений с собственным весом равная отметка ещё не означает равную нагрузку.
export function sameMass(series: ExerciseResults, visits: SetVisit[]) {
  const kg = series.entry.bodyMassKg;
  if (!kg || !Number.isFinite(kg) || kg < 20 || kg > 500) return false;
  return visits.every(({ workout, sets }) => {
    const ids = new Set(sets.map(set => set.id));
    return workout.exercises.every(entry => entry.bodyMassKg === kg || !entry.sets.some(set => ids.has(set.id)));
  });
}

/** В обеих новых сериях проверяем каждую позицию против обеих предыдущих:
 * сумма может скрыть перестановку повторов. Один прирост показываем только на графике. */
function direction(visits: SetVisit[]) {
  const previous = visits.slice(0, 2), latest = visits.slice(2);
  const everyPair = (check: (a: SetVisit, b: SetVisit) => boolean) => latest.every(b => previous.every(a => check(a, b)));
  const dominates = (a: SetVisit, b: SetVisit) => a.sets.every((set, i) =>
    set.reps >= b.sets[i].reps && set.rir! >= b.sets[i].rir!);
  if (everyPair((a, b) => a.total > b.total && dominates(a, b))) {
    return latest.every(v => v.sets.every(AnalyticsFacts.isHard)) ? "fewer" : "reserve";
  }
  if (everyPair((a, b) => a.total < b.total && dominates(b, a))) return "moreReps";
  if (everyPair((a, b) => a.total === b.total && dominates(b, a))) {
    if (everyPair((a, b) => b.sets.some((set, i) => set.rir! > a.sets[i].rir!))) return "moreReserve";
    if (everyPair(dominates)) return latest.every(v => v.sets.reduce((sum, s) => sum + s.rir!, 0) <= v.sets.length) ? "plateau" : "reserve";
  }
  return "variable";
}

/** A flat best set alone isn't a plateau. Require a sustained effort at the same mark,
 * and don't lose a gain in later sets or in reserve. Multiple sessions on a day count once. */
export function exerciseTrend(series: ExerciseResults, visits: readonly SetVisit[], today: string) {
  const from = addCalendarDays(today, -34);
  const days = new Map<string, SetVisit[]>();
  for (const visit of visits) {
    const date = visit.workout.date;
    if (date < from || date > today) continue;
    const day = days.get(date);
    if (day) day.push(visit);
    else days.set(date, [visit]);
  }
  // Если порядок неизвестен, сохраняем даты для показа, но не выводим динамику.
  const window = [...days.values()].slice(-4);
  const recent = window.map(day => day.at(-1)!);
  const last = recent.at(-1);
  const span = last ? daysBetween(recent[0].workout.date, last.workout.date) : 0;
  const result = <T extends string>(kind: T, sustained = true) => ({ kind, recent, span, sustained });
  if (needsStation(series)) return result("station");
  if (!last || daysBetween(last.workout.date, today) >= 14) return result("stale");
  if (recent.length < 4 || span < 14) return result("insufficient");
  if (window.some(day => !AnalyticsFacts.lastVisit(day, v => v.workout))) {
    // В разборе оставляем обе записи, не назначая одну из них последней по ID.
    return { ...result("ambiguous", false), recent: window.flat() };
  }
  if (recent.some(v => v.load !== last.load)) return result("mixedLoad");
  if (recent.some(v => v.sets.length !== last.sets.length)) return result("mixedCount");
  if (recent.some(v => v.sets.some(s => s.rir === null))) return result("unknownEffort");
  if (series.spec.loadMode.includes("bodyweight") && !sameMass(series, recent)) return result("bodyMass");
  const sustained = direction(recent);
  if (sustained !== "variable") return result(sustained);
  const reserve = recent.map(v => v.sets.reduce((sum, s) => sum + s.rir!, 0) / v.sets.length);
  const best = recent.map(v => v.best.reps);
  const totals = recent.map(v => v.total);
  const better = (values: number[]) => Math.max(values[2], values[3]) > Math.max(values[0], values[1]);
  if (better(best) || better(totals)) return result("moreReps", false);
  if (new Set(best).size === 1 && new Set(totals).size === 1 && better(reserve)) return result("moreReserve", false);
  return result("variable");
}

export function repChange(visit: SetVisit) {
  if (visit.sets.length < 2) return null;
  const first = visit.sets[0];
  const last = visit.sets.at(-1)!;
  const delta = last.reps - first.reps;
  return { first, last, delta, percent: delta * 100 / first.reps };
}

export type RepRange = { min: number; max: number };
export type ProgressContext = {
  today: string;
  inventory: ProgressionInventory;
  routines: readonly Routine[];
  pause: string | null;
  lesson?: import("./CoachMemory").LessonFor;
  goal?: SeriesGoal;
};

export function progressionPlan(series: ExerciseResults, routines: readonly Routine[]) {
  const latest = series.top.at(-1)!;
  const id = latest.workout.routineId;
  const routine = routines.find(r => r.id === id);
  const entries = routine?.exercises.filter(e => LaidV2Log.context(e) === LaidV2Log.context(series.entry));
  const plan = entries?.length === 1 ? entries[0] : undefined;
  if (latest.sets.some(s => s.laidV2?.plan) || (id && (!routine || !plan || routine.periodization || routine.progression !== "double"))) {
    return { kind: "program" } as const;
  }
  if (routine && plan) {
    const min = plan.repMin ?? routine.repMin;
    return { kind: "double", range: { min, max: plan.repMax ?? Math.max(min, routine.repMax) },
      step: routine.incrementKg, count: plan.sets.filter(s => !s.warmup).length } as const;
  }
  const { repMin, repMax } = series.entry;
  if (repMin && repMax && repMin <= repMax) return { kind: "record", range: { min: repMin, max: repMax } } as const;
  return { kind: "free" } as const;
}

export type NextStep =
  | { kind: "hold"; reason: string }
  | { kind: "weight"; load: number; reps: number }
  | { kind: "reps"; set: number; reps: number; largeStep: boolean };

/** На новой отметке цель остаётся верхней границей, а не стартовыми повторами.
 * Без внешнего веса новая цель возможна только после выполнения всей серии. */
export function proposedGoal(goal: SeriesGoal, visit: SetVisit, step: NextStep): SeriesGoal | undefined {
  if (step.kind === "hold" || visit.load !== goal.load || visit.sets.length < goal.count) return;
  const lowest = Math.min(...visit.sets.slice(0, goal.count).map(s => s.reps));
  if (lowest < goal.reps) return;
  if (step.kind === "weight") return { ...goal, load: step.load };
  if (lowest < 200) return { ...goal, reps: lowest + 1 };
}

// Уверенное выполнение: либо запас 2+ во всех целевых подходах, либо
// повторение с запасом 1+ в разные дни. Между ними не должно быть срыва.
function confirmed(series: ExerciseResults, goal: SeriesGoal, last: SetVisit, today: string) {
  if (last.sets.slice(0, goal.count).every(s => s.rir !== null && s.rir >= 2)) return true;
  const attempts = series.byLoad.get(goal.load)!;
  for (let i = series.top.length - 2, j = attempts.length - 2; i >= 0; i--, j--) {
    const prior = attempts[j];
    if (!prior || prior.workout !== series.top[i].workout || daysBetween(prior.workout.date, today) >= 28 || prior.sets.length < goal.count ||
        prior.sets.slice(0, goal.count).some(s => s.reps < goal.reps || s.rir === null || s.rir < 1)) return false;
    if (prior.workout.date !== last.workout.date) return true;
  }
  return false;
}

/** A suggestion for a single working mark, never a modification of the diary or the prescribed session. */
export function nextStep(series: ExerciseResults, visit: SetVisit, context: ProgressContext,
  plan: ReturnType<typeof progressionPlan>, freeRange: RepRange, plateau: boolean): NextStep {
  const { load, workout } = visit;
  const { inventory, pause, today, goal } = context;
  const hold = (reason: string): NextStep => ({ kind: "hold", reason });
  if (pause) return hold(pause);
  if (!AnalyticsFacts.lastVisit(series.top, v => v.workout)) return hold("Последние записи нельзя упорядочить. Для подсказки нужна новая тренировка.");
  if (visit.workout !== series.top.at(-1)!.workout || (!goal && visit !== series.top.at(-1))) {
    return hold("Это не основной вес последней тренировки. Для подсказки выбери последнюю рабочую отметку.");
  }
  if (daysBetween(workout.date, today) >= 14) return hold("С последней записи прошло не меньше двух недель. Сначала запиши свежий результат.");
  if (needsStation(series)) return hold("Укажи тренажёр, чтобы сравнивать нагрузку на одной станции.");
  if (plan.kind === "program") return hold("Сверься со следующим занятием программы: свободная прогрессия не заменяет план.");
  if (plan.kind === "double" && plan.count !== visit.sets.length) return hold("Число подходов на этой отметке не совпадает с планом. Проверь выполнение программы.");
  if (goal) {
    if (goal.context !== series.context || goal.load !== load) return hold("Цель и основная нагрузка последней тренировки различаются. Прибавку пока не рассчитываем.");
    if (plan.range && (plan.range.max !== goal.reps || (plan.kind === "double" && goal.count !== plan.count))) {
      return hold("Цель отличается от плана. Ориентируйся на число подходов и диапазон повторов программы.");
    }
    if (visit.sets.length < goal.count) return hold(`Сначала выполни серию целиком. Записано подходов: ${visit.sets.length} из ${goal.count}.`);
  }
  if (visit.sets.some(s => s.rir === null)) return hold("Отметь запас (RIR) каждого рабочего подхода. Без него не предлагаем прибавку.");
  if (plateau) return hold("Не повышай нагрузку автоматически. Сверь отдых и технику, затем пересмотри диапазон повторов.");
  if (visit.sets.some(s => s.rir! < 1)) return hold("Есть подход без запаса. Сначала попробуй закончить подходы с запасом хотя бы в один повтор.");
  const sets = goal ? visit.sets.slice(0, goal.count) : visit.sets;
  const { min, max } = plan.range ?? (goal ? { min: Math.max(1, goal.reps - 2), max: goal.reps } : freeRange);
  const mode = series.spec.loadMode;
  const platesOnly = mode === "machine_stack" && recordsLoadedPlates(series.entry.exerciseId);
  const equipmentStep = platesOnly ? inventory.minPlateKg : equipmentStepKg(load, mode, inventory);
  const step = plan.kind === "double" && mode !== "assisted_bodyweight" ? plan.step : equipmentStep;
  const repsOnly = mode === "bodyweight" || (mode === "assisted_bodyweight" && load === 0);
  const largeStep = !repsOnly && mode !== "assisted_bodyweight" && load > 0 && step / load > 0.12;
  const complete = goal && sets.every(s => s.reps >= goal.reps);
  if (complete && !repsOnly) {
    if (!confirmed(series, goal, visit, today)) return hold("Серия выполнена. Повтори её в другой день с запасом хотя бы в один повтор. Для прибавки с первой попытки нужен RIR от 2 во всех подходах.");
    if (mode === "per_implement" && !inventory.dumbbellStepsKg?.length) return hold("Укажи доступные гантели в настройках инвентаря зала. Не будем угадывать следующий вес.");
    if (largeStep) return hold("Шаг инвентаря больше 12% веса. Пока сохрани нагрузку или подбери меньший шаг.");
  }
  const recs = ProgressionEngine.recommendDdpSets({
    previousSets: sets.map(s => ({ weight: load, reps: s.reps, rir: s.rir })),
    repMin: min, repMax: max, loadMode: mode, inventory, stepOverrideKg: step,
  });
  if (!repsOnly && recs.every(r => r.action === "increase_weight")) {
    const next = recs[0].recommendedWeight;
    const availableSteps = inventory.dumbbellStepsKg;
    const unavailable = mode === "per_implement" && availableSteps?.length
      ? !availableSteps.includes(next)
      : mode === "total_external"
        ? load < inventory.barbellWeightKg || !Number.isInteger(step / equipmentStep) || !Number.isInteger((next - inventory.barbellWeightKg) / equipmentStep)
        : (mode === "machine_stack" || mode === "added_bodyweight") && !Number.isInteger(step / equipmentStep);
    if (largeStep || unavailable || next === load || next > 1000 || step <= 0 || !Number.isFinite(next)) return hold("Шаг слишком большой или не подходит к инвентарю. Проверь настройки зала и выбери меньший шаг.");
    return { kind: "weight", load: next, reps: min };
  }
  // Add just one rep to the least complete set that still had reserve, not to every set at once.
  const ceiling = goal && complete ? Math.min(...sets.map(s => s.reps)) + 1 : goal?.reps;
  const candidates = sets.map((s, i) => ({ ...s, index: i }))
    .filter(s => s.rir! >= 2 && s.reps < 200 && (ceiling === undefined || s.reps < ceiling) &&
      (repsOnly || s.reps < recs[s.index].effectiveRepMax))
    .sort((a, b) => a.reps - b.reps || b.rir! - a.rir!);
  const target = candidates[0];
  if (!target) return hold("Повтори результат. Для прибавки одного повтора нужен запас хотя бы в два в нужном подходе.");
  return { kind: "reps", set: target.index + 1, reps: target.reps + 1, largeStep };
}

/** Тренер и экран силы используют один расчёт. Личная цель привязана к весу, а не
 * к максимуму тренировки: после тяжёлого одиночного может идти целая рабочая серия. */
export function seriesGuidance(series: ExerciseResults, context: ProgressContext,
  visits: SetVisit[] = series.top, freeRange: RepRange = { min: 8, max: 12 }) {
  const { goal, today, routines } = context;
  const current = series.top.at(-1)!;
  const plan = progressionPlan(series, routines);
  const topTrend = exerciseTrend(series, series.top, today);
  const evaluate = (history: SetVisit[], basis = goal) => {
    const last = history.at(-1)!;
    const trend = history === series.top ? topTrend : exerciseTrend(series, history, today);
    const blocked = [trend, topTrend].some(t => t.kind === "plateau" || t.kind === "fewer");
    const raw = nextStep(series, last, { ...context, goal: basis }, plan, freeRange, blocked);
    const id = last.workout.routineId;
    const lesson = id && raw.kind !== "hold" && context.lesson?.(id, series.entry.exerciseId, raw.kind,
      raw.kind === "weight" ? raw.load - last.load : 0);
    const step: NextStep = lesson && (lesson.level === "pending" || lesson.level === "wait") ? { kind: "hold", reason: lesson.reason } : raw;
    return { last, trend, plan, step };
  };
  const target = goal && series.byLoad.get(goal.load);
  if (goal && target && target.at(-1)?.workout === current.workout) {
    const result = evaluate(target);
    return { ...result, proposal: proposedGoal(goal, result.last, result.step) };
  }
  // После смены цели показываем стартовые повторы только если последняя
  // тренировка действительно давала этот шаг. Поднимать цель ещё раз нельзя.
  if (goal && goal.context === series.context && !context.pause) {
    for (const [load, attempts] of series.byLoad) {
      if (attempts.at(-1)?.workout !== current.workout) continue;
      const result = evaluate(attempts, { ...goal, load });
      if (result.step.kind === "weight" && result.step.load === goal.load) return { ...result, proposal: undefined };
    }
  }
  return { ...evaluate(goal ? series.top : visits), proposal: undefined };
}
