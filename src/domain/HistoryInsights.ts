import { AnalyticsFacts, type SetFact } from "./AnalyticsFacts";
import { TrainingVolume } from "./TrainingVolume";
import { DeloadEngine } from "./DeloadEngine";
import { LaidV2Log } from "./LaidV2Log";
import {
  entryName,
  estimatedOneRepMax,
  fmt,
  type SetEntry,
  type Workout,
  type WorkoutExercise,
} from "../lib/model";

/** Лучший рабочий подход упражнения по расчётному 1ПМ (Anchored Exponential). */
export type BestSet = { setId: string; e1rm: number };

export type ExerciseInsight = {
  best: BestSet | null;
  /** Лучший расчётный 1ПМ этого упражнения в прошлый раз, когда оно было в журнале. */
  previousBest: number | null;
  previousDate: string | null;
  /** Расчётный 1ПМ выше всех прежних записей упражнения (первое появление — точка отсчёта, не рекорд). */
  record: boolean;
};

export type HistoryTotals = { tonnage: number; omittedSets: number; minutes: number; sets: number };

const WEEKDAYS = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const EPS = 0.05;

/** Только порядок показа. Совпадающие или отсутствующие времена не разрешаем по ID при сравнении. */
const chrono = (a: Workout, b: Workout) =>
  a.date.localeCompare(b.date) || (Date.parse(a.createdAt ?? "") || 0) - (Date.parse(b.createdAt ?? "") || 0) || a.id.localeCompare(b.id);

const variant = (entry: WorkoutExercise, set: SetEntry) =>
  `${entry.recordingSpecRevision ?? entry.catalogRevision ?? 1}:${LaidV2Log.context(entry, set)}`;
const estimate = (entry: WorkoutExercise, set: SetEntry) =>
  (set.kind && set.kind !== "normal") || set.laidV2?.suppressed ? null : estimatedOneRepMax(set, entry);

/** Не объединяем исходные упражнения в копию: вариант и калибровка могут меняться между подходами. */
function bestByWorkout(facts: SetFact[], anchor?: Workout) {
  const result = new Map<Workout, Map<string, { entry: WorkoutExercise; e1rm: number }>>();
  for (const { workout, entry, set } of facts) {
    if (anchor && !AnalyticsFacts.precedes(workout, anchor)) continue;
    const e1rm = estimate(entry, set);
    if (e1rm === null) continue;
    let best = result.get(workout);
    if (!best) result.set(workout, best = new Map());
    const key = variant(entry, set);
    if (e1rm > (best.get(key)?.e1rm ?? 0)) best.set(key, { entry, e1rm });
  }
  return result;
}

type Last<T> = { workout: Workout; value: T | null };

/** Из нескольких кандидатов без установленного порядка нельзя произвольно выбирать «прошлый раз». */
function last<T>(prior: Last<T> | undefined, workout: Workout, value: T): Last<T> {
  if (!prior || AnalyticsFacts.precedes(prior.workout, workout)) return { workout, value };
  if (AnalyticsFacts.precedes(workout, prior.workout)) return prior;
  // Неизвестное время исключает выбор до следующей даты; равные отметки — до следующей отметки.
  return { workout: Number.isFinite(Date.parse(workout.createdAt ?? "")) ? prior.workout : workout, value: null };
}

function mergeHighs(into: Map<string, number>, pending: Map<string, number>) {
  for (const [key, value] of pending) into.set(key, Math.max(into.get(key) ?? 0, value));
  pending.clear();
}

/**
 * Факты для «Истории»: рекорды, лучший подход, сравнение с прошлой такой же тренировкой и итоги месяца.
 * Всё считается из записанных подходов, без оценок «хорошо/плохо».
 */
export class HistoryInsights {
  static newestFirst(workouts: Workout[]) {
    // В списке оставляем даже записи без годных для статистики строк: их можно исправить вручную.
    return AnalyticsFacts.latest(workouts).sort((a, b) => chrono(b, a));
  }

  /** Только для показа. Оригиналы по-прежнему доступны для редактирования и повторения. */
  static rows(workout: Workout, timeZone = workout.timeZone) {
    const rows = new Map<WorkoutExercise, SetEntry[]>();
    const facts = new AnalyticsFacts([workout], { setKind: "all", timeZone }).sets();
    for (const { entry, set } of facts) {
      const sets = rows.get(entry);
      if (sets) sets.push(set);
      else rows.set(entry, [set]);
    }
    return rows;
  }

  /** «пн» … «вс» по календарной строке ГГГГ-ММ-ДД, без часовых поясов. */
  static weekday(date: string) {
    const d = new Date(`${date.slice(0, 10)}T12:00:00Z`);
    return Number.isFinite(d.getTime()) ? WEEKDAYS[d.getUTCDay()] : "";
  }

  static bestSet(entry: WorkoutExercise, sets = entry.sets): BestSet | null {
    let best: BestSet | null = null;
    const seen = new Set<string>();
    for (const set of sets) {
      if (seen.has(set.id) || !AnalyticsFacts.validSet(set, entry)) continue;
      seen.add(set.id);
      const e1rm = estimate(entry, set);
      if (e1rm !== null && (!best || e1rm > best.e1rm)) best = { setId: set.id, e1rm };
    }
    return best;
  }

  /** Тренировка → названия упражнений, где побит прежний расчётный максимум. */
  static records(workouts: Workout[], timeZone?: string): Map<string, string[]> {
    const best = bestByWorkout(new AnalyticsFacts(workouts, { timeZone }).sets());
    const previousDays = new Map<string, number>(), day = new Map<string, number>();
    const earlier = new Map<string, number>(), simultaneous = new Map<string, number>();
    const result = new Map<string, string[]>();
    let date = "", stamp = NaN;
    // Один проход после сортировки. Без времени известна только принадлежность к дню;
    // в пределах дня публикуем результаты группы лишь при переходе к более поздней отметке.
    for (const w of [...best.keys()].sort(chrono)) {
      if (date !== w.date) {
        mergeHighs(previousDays, day);
        earlier.clear();
        simultaneous.clear();
        date = w.date;
        stamp = NaN;
      }
      const at = Date.parse(w.createdAt ?? ""), known = Number.isFinite(at);
      if (known && at !== stamp) {
        mergeHighs(earlier, simultaneous);
        stamp = at;
      }
      const names = new Set<string>();
      for (const [key, { entry, e1rm }] of best.get(w)!) {
        const before = Math.max(previousDays.get(key) ?? 0, known ? earlier.get(key) ?? 0 : 0);
        if (before > 0 && e1rm > before + EPS) names.add(entryName(entry));
        day.set(key, Math.max(day.get(key) ?? 0, e1rm));
        if (known) simultaneous.set(key, Math.max(simultaneous.get(key) ?? 0, e1rm));
      }
      if (names.size) result.set(w.id, [...names]);
    }
    return result;
  }

  /** Прошлая тренировка того же типа («Ноги» и «Ноги [Разгрузка]» — один тип). */
  static previous(workout: Workout, workouts: Workout[], timeZone = workout.timeZone): Workout | null {
    const type = DeloadEngine.baseName(workout.name);
    let found: Last<Workout> | undefined;
    const originals = new AnalyticsFacts(workouts, { timeZone, through: workout.date, setKind: "all" }).originals();
    for (const w of originals) {
      if (!AnalyticsFacts.precedes(w, workout) || DeloadEngine.baseName(w.name) !== type) continue;
      found = last(found, w, w);
    }
    return found?.value ?? null;
  }

  /** По упражнениям тренировки (в том же порядке): лучший подход, прошлый раз и рекорд. */
  static exercises(workout: Workout, workouts: Workout[], timeZone = workout.timeZone, rows = this.rows(workout, timeZone)): ExerciseInsight[] {
    const facts = new AnalyticsFacts(workouts, { timeZone, through: workout.date }).sets();
    const past = new Map<string, { previous: Last<number>; max: number }>();
    for (const [w, scores] of bestByWorkout(facts, workout)) {
      for (const [key, { e1rm }] of scores) {
        const prior = past.get(key);
        past.set(key, { previous: last(prior?.previous, w, e1rm), max: Math.max(prior?.max ?? 0, e1rm) });
      }
    }
    return workout.exercises.map(entry => {
      const sets = rows.get(entry) ?? [];
      const best = this.bestSet(entry, sets);
      const set = best && sets.find(s => s.id === best.setId);
      const prior = set && past.get(variant(entry, set));
      return { best, previousBest: prior?.previous.value ?? null, previousDate: prior?.previous.value != null ? prior.previous.workout.date : null,
        record: !!best && !!prior && best.e1rm > prior.max + EPS };
    });
  }

  static totals(workouts: Workout[], timeZone?: string): HistoryTotals {
    const facts = new AnalyticsFacts(workouts, { timeZone, setKind: "all" }).sets();
    const volume = TrainingVolume.aggregate(facts);
    const sessions = new Set<Workout>();
    let minutes = 0, sets = 0;
    for (const { workout, set } of facts) {
      if (!set.warmup) sets++;
      if (sessions.has(workout)) continue;
      sessions.add(workout);
      if (Number.isFinite(workout.duration) && workout.duration > 0) minutes += workout.duration;
    }
    return { tonnage: volume.total, omittedSets: volume.omittedSets, minutes, sets };
  }

  /** «50 мин», «1 ч 40 мин», «12 ч». */
  static duration(minutes: number) {
    const m = Math.max(0, Math.round(minutes));
    if (m < 60) return `${m} мин`;
    const h = Math.floor(m / 60);
    const rest = m % 60;
    return rest && h < 10 ? `${h} ч ${rest} мин` : `${h} ч`;
  }

  /** Коротко для плитки: «50 мин», «3,3 ч». */
  static hours(minutes: number) {
    const m = Math.max(0, Math.round(minutes));
    return m < 60 ? `${m} мин` : `${fmt(Math.round(m / 6) / 10)} ч`;
  }
}
