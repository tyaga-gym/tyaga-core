import { addCalendarDays } from "../lib/calendar";
import { exerciseForEntry } from "../lib/catalog";
import type { EffortPhase, SetEntry, Workout } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";
import type { ArmProfile } from "./ArmGuide";
import { loggedDeload } from "./BlockCalendar";
import { canMarkPhase, effortPhases, isEffortPhase } from "./EffortPhase";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { fitCue } from "./ExerciseFitCues";
import { needsStation, sameMass } from "./ExerciseProgress";
import type { ExerciseResults, SetVisit } from "./ExerciseResults";
import { setEmphasis } from "./MuscleEmphasis";
import { phaseExperiment, phaseMovement } from "./PhaseMovement";

type Source = { workout: Workout; set: SetEntry; load: number };
type PhaseDay = { date: string; phase: EffortPhase | "mixed" | "missing"; sources: Source[] };
type Options = { today: string; load?: number; profile?: ArmProfile; pause?: string };

// Знак «равномерно» — ответ, пропуск — нет. Смешанные ответы не разрешаем голосованием:
// лишний подход или вторая запись в тот же день не должны усиливать вывод.
function summarize(date: string, rows: Source[]): PhaseDay {
  const sources = rows.filter(row => isEffortPhase(row.set.hardestPhase));
  const phases = new Set(sources.map(row => row.set.hardestPhase));
  if (!sources.length) return { date, phase: "missing", sources: rows.slice(0, 1) };
  return { date, phase: phases.size === 1 ? sources[0].set.hardestPhase! : "mixed", sources };
}

// Порог показа подсказки, не тест силы: минимум три разных дня и ≥ 3/4 окна,
// включая последний день. Пропуски не отбрасываем из знаменателя.
function recurring(days: PhaseDay[]) {
  const phase = days.at(-1)?.phase;
  if (!isEffortPhase(phase)) return;
  const count = days.filter(d => d.phase === phase).length;
  if (count >= 3 && count * 4 >= days.length * 3) return { phase, count };
}

// Отдельная проверка «три дня до / три после». Не угадываем дату эксперимента
// и не подбираем удачные подходы: нужен один ответ в день в той же позиции.
function compareTriples(series: ExerciseResults, days: PhaseDay[], visits: SetVisit[]) {
  if (days.length !== 6 || days.some(d => !isEffortPhase(d.phase) || d.sources.length !== 1)) return;
  const phase = days[0].phase;
  if (!isEffortPhase(phase) || phase === "even" || !days.slice(0, 3).every(d => d.phase === phase)) return;
  if (visits.length !== 6 || (series.spec.loadMode.includes("bodyweight") && !sameMass(series, visits))) return;
  const position = ({ workout, set }: Source) => {
    const entries = workout.exercises.filter(e => e.exerciseId === series.entry.exerciseId);
    if (entries.length !== 1 || entries[0].supersetId) return -1;
    return entries[0].sets.filter(s => !s.warmup && s.done && !s.droppedBy).findIndex(s => s.id === set.id);
  };
  const first = days[0].sources[0];
  const index = position(first);
  if (index < 0 || !days.every(({ sources: [s] }) => s.load === first.load && s.set.reps === first.set.reps &&
    s.set.rir === first.set.rir && position(s) === index)) return;
  return { phase, after: days.slice(-3).filter(d => d.phase === phase).length, first: days[0] };
}

const accents = { lengthened: "в растянутом положении", mid: "в середине движения", shortened: "в сокращённом положении", flat: "по всей амплитуде" };

/** Берём все нагрузки выбранного варианта (не только лучший подход), а на графике
 * повторов — только выбранную. ExerciseResults уже разделил технику, сторону,
 * калибровку и способ записи, проверил редакции, полноту и фактический RIR. */
function phaseWindow(series: ExerciseResults, { today, load }: Pick<Options, "today" | "load">) {
  const { entry, spec } = series;
  const sample = entry.sets[0];
  const exercise = exerciseForEntry(entry);
  const movement = sample && phaseMovement(entry, sample);
  if (!exercise || !movement) return;
  const from = addCalendarDays(today, -83);
  const groups = new Map<string, Source[]>();
  const visits: SetVisit[] = [];
  let other = 0;
  for (const [weight, list] of series.byLoad) {
    if (load !== undefined && weight !== load) continue;
    for (const visit of list) {
      const { workout } = visit;
      if (workout.date < from || workout.date > today || loggedDeload(workout)) continue;
      const hard = visit.sets.filter(s => canMarkPhase(s) && AnalyticsFacts.isHard(s));
      other += visit.sets.filter(s => isEffortPhase(s.hardestPhase) && !AnalyticsFacts.isHard(s)).length;
      if (!hard.length) continue;
      visits.push({ ...visit, sets: hard });
      const rows = groups.get(workout.date) ?? [];
      for (const set of hard) rows.push({ workout, set, load: weight });
      groups.set(workout.date, rows);
    }
  }
  const window = [...groups.keys()].sort().slice(-6).map(date => summarize(date, groups.get(date)!));
  const days = window.slice(-5);
  const marked = days.filter(d => d.phase !== "missing").length;
  if (!marked && !other) return;
  const counts = effortPhases.map(phase => ({ phase, label: movement.labels[phase], count: days.filter(d => d.phase === phase).length }));
  const common = { days, marked, other, counts, labels: movement.labels, technique: ExecutionIdentity.describe(entry) };
  const recent = visits.filter(v => v.workout.date >= days[0]?.date);
  const body = spec.loadMode.includes("bodyweight");
  const paired = recent.some(v => v.workout.exercises.some(e => e.supersetId && e.exerciseId === entry.exerciseId &&
    e.sets.some(s => v.sets.some(t => t.id === s.id))));
  const issue = !ExecutionIdentity.supportsMax(entry, sample) ? "Для неполной или своей амплитуды показываем только отметки."
    : paired ? "В выборке есть суперсет. Усталость от второго упражнения может менять ощущение."
    : needsStation(series) ? "Укажи тренажёр или пометку о нём, чтобы сравнивать одну станцию."
    : body && !sameMass(series, recent) ? "Для сравнения нужна одинаковая записанная масса тела."
    : spec.loadMode === "assisted_bodyweight" && recent.some(v => v.load >= entry.bodyMassKg!) ? "Проверь помощь: она должна быть меньше массы тела." : undefined;
  const repeat = !issue ? recurring(days) : undefined;
  const comparison = !issue && window.length === 6 ? compareTriples(series, window, visits.filter(v => v.workout.date >= window[0].date)) : undefined;
  return { result: { ...common, issue, repeat, comparison }, exercise, movement, sample, recent };
}

/** Только наблюдения: для паспорта не подбираем эксперименты и не читаем рекомендации. */
export function phaseObservations(series: ExerciseResults, today: string) {
  return phaseWindow(series, { today })?.result;
}

export function phaseHistory(series: ExerciseResults, { today, load, profile, pause }: Options) {
  const window = phaseWindow(series, { today, load });
  if (!window) return;
  const { entry, spec } = series;
  const { result, exercise, movement, sample, recent } = window;
  const { repeat } = result;
  if (!repeat || repeat.phase === "even" || pause) return { ...result, pause, trial: undefined };
  const variable = new Set(recent.map(v => v.load)).size > 1;
  const emphasis = setEmphasis(entry, sample, exercise);
  const accent = emphasis?.source === "catalog" && !["machine_stack", "assisted_bodyweight"].includes(spec.loadMode)
    ? accents[emphasis.position] : undefined;
  const personal = profile && fitCue(exercise, profile, entry.execution)?.text;
  const trial = { control: movement.control, personal, accent, variable, drill: phaseExperiment(movement, repeat.phase) };
  return { ...result, pause: undefined, trial };
}
