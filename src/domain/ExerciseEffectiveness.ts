import { addCalendarDays, daysBetween, localDate } from "../lib/calendar";
import { exerciseForEntry, progressKey } from "../lib/catalog";
import type { ExecutionProfile, SetEntry, Workout, WorkoutExercise } from "../lib/types";
import { adaptationJournal } from "./AdaptationHistory";
import { loggedDeload } from "./BlockCalendar";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { needsStation, sameMass } from "./ExerciseProgress";
import { exerciseResults, resultContext, type ExerciseResults, type SetVisit } from "./ExerciseResults";
import { editorialTechnique } from "./LowerBodyTechnique";
import { linked, resultChange } from "./ResponseHistory";
import { restChanged } from "./SeriesForecast";

// Последние шесть попыток, не шесть самых удачных. Неизвестный RIR и разрывы
// не удаляем из середины ряда. Одна строка графика = один вариант техники.
const order = { gain: 0, plateau: 1, loss: 2, reserve: 3, steady: 4, mixed: 5, blocked: 6 };
export type Outcome = keyof typeof order;
type Attempt = { workout: Workout; entry: WorkoutExercise; sets: SetEntry[] };
type Day = { date: string; attempts: Attempt[] };
function attemptsByVariant(journal: Workout[]) {
  const index = new Map<string, Map<string, Attempt[]>>();
  for (const workout of journal) for (const entry of workout.exercises) {
    if (entry.externalDefinition || !editorialTechnique(exerciseForEntry(entry))) continue;
    const byKey = new Map<string, SetEntry[]>();
    for (const set of entry.sets) {
      if (set.warmup) continue;
      const key = progressKey(entry, set);
      const sets = byKey.get(key) ?? [];
      sets.push(set);
      byKey.set(key, sets);
    }
    for (const [key, sets] of byKey) {
      const days = index.get(key) ?? new Map<string, Attempt[]>();
      const group = days.get(workout.date) ?? [];
      group.push({ workout, entry, sets });
      days.set(workout.date, group);
      index.set(key, days);
    }
  }
  return index;
}

// Сверяем с полными записями: в графике могли остаться только верхняя нагрузка
// и последняя калибровка. Нельзя принять такой остаток за исходную серию.
function issueFor(day: Day, visit: SetVisit | undefined, series: ExerciseResults) {
  if (day.attempts.length !== 1) return "duplicate";
  const [{ entry, workout, sets }] = day.attempts;
  if (loggedDeload(workout)) return "deload";
  if (entry.supersetId || sets.some(s => s.laidV2?.plan || (s.kind && s.kind !== "normal"))) return "special";
  if (sets.some(s => !ExecutionIdentity.supportsMax(entry, s))) return "rom";
  if (resultContext(entry, sets[0], series.spec) !== series.context) return "calibration";
  if (!visit || visit.workout !== workout || sets.length !== visit.sets.length ||
    sets.some((s, i) => s.id !== visit.sets[i].id || !s.done || s.droppedBy)) return "incomplete";
  if (visit.sets.some(s => s.rir == null)) return "rir";
  if (series.spec.loadMode.includes("bodyweight") && !sameMass(series, [visit])) return "mass";
  if (series.spec.loadMode === "assisted_bodyweight" && visit.load >= series.entry.bodyMassKg!) return "assistance";
}

// Не сравниваем свежий первый подход с тем же хватом после нескольких
// рабочих подходов другого варианта. Разминка не сдвигает рабочую позицию.
function positions({ workout, sets }: SetVisit, id: string) {
  const ids = new Set(sets.map(s => s.id));
  const work = workout.exercises.filter(e => e.exerciseId === id && !e.externalDefinition)
    .flatMap(e => e.sets.filter(s => !s.warmup && s.done && !s.droppedBy && !s.laidV2?.suppressed));
  return work.flatMap((s, i) => ids.has(s.id) ? [i] : []).join(",");
}

function seriesIssue(visits: SetVisit[], id: string) {
  const last = visits.at(-1)!;
  if (visits.some(v => v.workout.routineId !== last.workout.routineId)) return "routine";
  if (visits.some(v => v.sets.length !== last.sets.length)) return "count";
  if (visits.some((v, i) => i && !linked(visits[i - 1], v))) return "interval";
  const order = positions(last, id);
  if (visits.some(v => positions(v, id) !== order)) return "position";
  if (visits.some(v => v.sets.some((s, i) => i > 0 && s.timing && s.timing.restConfidence < 0.7))) return "unreliableRest";
  if (last.sets.some((_, i) => restChanged(visits, i))) return "rest";
}

const span = (visits: SetVisit[]) => daysBetween(visits[0].workout.date, visits.at(-1)!.workout.date);
const nearLimit = (v: SetVisit) => v.sets.every(s => s.rir! <= 1);
export type EffectIssue = NonNullable<ReturnType<typeof issueFor> | ReturnType<typeof seriesIssue>> | "history" | "stale" | "station";
export type EffectRow = {
  series: ExerciseResults; visits: SetVisit[]; kind: Outcome; issue?: EffectIssue; stoppedOn?: string;
  steps: ReturnType<typeof resultChange>[];
};

export function gainCount(row: EffectRow) {
  return row.steps.filter(step => step === "gain").length;
}

function assess(series: ExerciseResults, days: Day[], today: string): EffectRow {
  const byWorkout = new Map(series.top.map(v => [v.workout, v]));
  const six = days.slice(-6);
  const visits = six.flatMap(d => d.attempts.map(a => byWorkout.get(a.workout)).filter((v): v is SetVisit => !!v));
  const stop = (issue: EffectIssue, stoppedOn?: string): EffectRow => ({ series, visits: [...new Set(visits)], kind: "blocked", steps: [], issue, stoppedOn });
  if (needsStation(series)) return stop("station");
  for (let i = six.length - 1; i >= 0; i--) {
    const d = six[i];
    const issue = issueFor(d, byWorkout.get(d.attempts[0].workout), series);
    if (issue) return stop(issue, d.date);
  }
  if (daysBetween(six.at(-1)!.date, today) >= 14) return stop("stale");
  const problem = seriesIssue(visits, series.entry.exerciseId);
  if (problem) return stop(problem);
  if (visits.length < 6 || span(visits) < 14) return stop("history");
  const assisted = series.spec.loadMode === "assisted_bodyweight";
  const change = (a: SetVisit, b: SetVisit) => resultChange(a, b, assisted);
  const steps = visits.slice(1).map((v, i) => change(visits[i], v));
  const row = (kind: Outcome, proof = visits): EffectRow => ({ series, visits: proof, kind, steps });
  if (steps.every(step => step === "same")) {
    // Для застоя нужны не две перекрывающиеся четвёрки, а шесть недель
    // непрерывной неизменной работы с малым запасом, включая каждое звено.
    if (!visits.every(nearLimit)) return row("steady");
    const proof = [...visits];
    for (let i = days.length - 7; i >= 0; i--) {
      const d = days[i];
      const v = byWorkout.get(d.attempts[0].workout);
      if (!v || issueFor(d, v, series) || seriesIssue([v, ...proof], series.entry.exerciseId) || change(v, proof[0]) !== "same") break;
      proof.unshift(v);
    }
    return span(proof) >= 42 ? row("plateau", proof) : row("steady");
  }
  // Не считаем 8→10, 8→10, 8→10 устойчивым ростом. Последние две даты должны
  // подтвердить сдвиг к ОБЕИМ первым и ни один соседний шаг не должен его опровергнуть.
  const ends = visits.slice(0, 2).flatMap(a => visits.slice(-2).map(b => change(a, b)));
  if (ends.every(c => c === "gain") && steps.every(c => c === "gain" || c === "same" || c === "reserve")) return row("gain");
  if (ends.every(c => c === "loss") && steps.every(c => c === "loss" || c === "same" || c === "strain")) return row("loss");
  if (ends.every(c => c === "reserve") && steps.every(c => c === "same" || c === "reserve")) return row("reserve");
  return row("mixed");
}

/** Сначала отсекаем будущие редакции по времени записи, потом собираем все
 * попытки варианта, включая оборванные. Исходные Workout нужны для переходов. */
export function exerciseEffectiveness(workouts: Workout[], options: { today: string; timeZone: string; now: Date }) {
  const { now, timeZone, today } = options;
  const local = localDate(now, timeZone);
  const through = today < local ? today : local;
  const from = addCalendarDays(through, -83);
  const journal = adaptationJournal(workouts, through, timeZone, now, from);
  const index = attemptsByVariant(journal);
  const series = exerciseResults(journal.filter(w => !loggedDeload(w)), { through, timeZone, now,
    includeSet: entry => !entry.externalDefinition && editorialTechnique(exerciseForEntry(entry)) });
  const rows = series.map(s => {
    const days = Array.from(index.get(s.key)!, ([date, attempts]) => ({ date, attempts })).sort((a, b) => a.date.localeCompare(b.date));
    return assess(s, days, through);
  }).sort((a, b) => order[a.kind] - order[b.kind] || (a.kind === "gain" ? gainCount(b) - gainCount(a) : 0));
  return { rows, from, through, comparable: rows.filter(r => !r.issue).length };
}

const fields: Record<keyof ExecutionProfile, string> = {
  gripWidthCm: "Ширина хвата", grip: "Хват", stance: "Стойка", attachment: "Рукоять", benchAngle: "Угол скамьи",
  elbowPath: "Траектория локтей", pressElbows: "Разведение локтей", elbowFlexionDeg: "Сгибание локтя", torsoAngle: "Наклон корпуса",
  squatDepth: "Глубина приседа", pressDepth: "Глубина жима", footHeight: "Высота стоп", rdlKnee: "Сгибание коленей", calfKnee: "Положение коленей",
  startAngle: "Начальный угол", endAngle: "Конечный угол", tempo: "Темп", rom: "Амплитуда",
};
function withoutTechnique({ entry, spec }: ExerciseResults) {
  return resultContext({ ...entry, execution: undefined }, { ...entry.sets[0], execution: undefined }, spec);
}

// Динамику сравниваем внутри варианта, а удержание повторов — только при одной
// задаче. Один подход с потерей повторов нельзя компенсировать другим в тот же день.
export function compareTechnique(a: EffectRow, b: EffectRow) {
  const fail = (issue: string) => ({ issue } as const);
  if (a.issue || b.issue) return fail("Сначала нужны шесть сопоставимых дней для каждого варианта.");
  if (withoutTechnique(a.series) !== withoutTechnique(b.series)) return fail("Различаются упражнение, сторона, станция или правило записи нагрузки.");
  const left = a.series.entry.execution ?? {}, right = b.series.entry.execution ?? {};
  const differences = (Object.keys(fields) as (keyof ExecutionProfile)[]).filter(k => left[k] !== right[k]);
  const key = differences[0];
  if (differences.length !== 1 || left[key] == null || right[key] == null || !String(left[key]).trim() || !String(right[key]).trim()) {
    return fail("Нужен один отличающийся параметр техники, явно записанный в обоих вариантах.");
  }
  const normalized = (s: string) => s.trim().toLocaleLowerCase("ru-RU");
  if (normalized(String(left[key])) === normalized(String(right[key])) ||
    (!["tempo", "startAngle", "endAngle"].includes(key) && ExecutionIdentity.describe(a.series.entry) === ExecutionIdentity.describe(b.series.entry))) {
    return fail("По этим отметкам нельзя различить варианты техники упражнения.");
  }
  const x = a.visits.slice(-6), y = b.visits.slice(-6);
  if (x.some((v, i) => Math.abs(daysBetween(v.workout.date, y[i].workout.date)) > 3)) return fail("Даты не совпали по периоду: допускаем до трёх дней между соответствующими занятиями.");
  if (x[0].workout.routineId !== y[0].workout.routineId) return fail("Варианты взяты из разных дней программы или свободных тренировок.");
  if (a.series.spec.loadMode.includes("bodyweight") && a.series.entry.bodyMassKg !== b.series.entry.bodyMassKg) return fail("Масса тела между вариантами различается.");
  const all = [...x, ...y];
  if (all.some(v => v.load !== x[0].load || v.sets.length !== x[0].sets.length)) return fail("Для сравнения техники нужны один вес или уровень помощи и одинаковое число подходов во все дни.");
  if (positions(x[0], a.series.entry.exerciseId) !== positions(y[0], b.series.entry.exerciseId)) {
    return fail("Варианты выполнялись на разных местах в упражнении. Не сравниваем первые подходы с последними.");
  }
  if (all.some(v => v.sets.some((s, i) => s.rir !== x[0].sets[i].rir)) || x[0].sets.some((_, i) => restChanged(all, i))) {
    return fail("Запас повторов или отмеченный отдых различаются. Сравнение техники ненадёжно.");
  }
  if (x[0].sets.some((s, i) => s.reps !== y[0].sets[i].reps)) return fail("В первых сериях разное число повторов. Для прямого сравнения нужна общая исходная точка.");
  const held = (vs: SetVisit[]) => vs.slice(1).map((v, i) => v.sets.every((s, j) => s.reps >= vs[i].sets[j].reps));
  return { field: fields[key], left: held(x), right: held(y) } as const;
}
