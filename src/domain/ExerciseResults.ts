import { entryName, progressKey, recordedLoad } from "../lib/catalog";
import type { RecordingSpec, SetEntry, Workout, WorkoutExercise } from "../lib/types";
import { AnalyticsFacts, type FactsOptions } from "./AnalyticsFacts";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { LaidV2Log } from "./LaidV2Log";
import { LaidV2Progression } from "./LaidV2Progression";
import { SetCompleteness } from "./SetCompleteness";

/** Одна тренировка на одной отметке веса. Порядок подходов — как в журнале, не по числу повторов. */
export type SetVisit = {
  workout: Workout;
  load: number;
  sets: SetEntry[];
  best: SetEntry;
  total: number;
};

export type ExerciseResults = {
  key: string;
  name: string;
  entry: WorkoutExercise;
  spec: RecordingSpec;
  // Максимальный рабочий вес (для гравитрона — минимальная помощь) каждой тренировки.
  top: SetVisit[];
  byLoad: Map<number, SetVisit[]>;
  context: string;
  preferredLoad: number;
};

type Session = {
  workout: Workout;
  entry: WorkoutExercise;
  spec: RecordingSpec;
  context: string;
  loads: Map<number, SetVisit>;
};

type WindowOptions = Pick<FactsOptions, "from" | "through" | "timeZone" | "now"> & {
  /** Ограничить состав серии до группировки, сохранив полную тренировку для перехода к подходу. */
  includeSet?: (entry: WorkoutExercise, set: SetEntry) => boolean;
};

/** Одна выборка для сводки и графика. В источниках остаются полные тренировки, включая разминку и другие упражнения. */
export function exerciseResults(workouts: Workout[], options: WindowOptions = {}, onlyKey?: string) {
  return collect(workouts, options, onlyKey);
}

/** В разборе старой записи будущее не участвует даже в выборе калибровки и варианта.
 * В отличие от графика повторов, здесь нужны и упражнения на время. */
export function sessionResults(workout: Workout, history: readonly Workout[], timeZone?: string) {
  const journal = [workout, ...history.filter(w => w.id !== workout.id)];
  return collect(journal, { through: workout.date, timeZone: timeZone ?? workout.timeZone }, undefined, workout);
}

export function resultContext(entry: WorkoutExercise, set: SetEntry, spec: RecordingSpec) {
  return JSON.stringify([LaidV2Log.context(entry, set), entry.recordingSpecRevision ?? entry.catalogRevision,
    spec.type, spec.implementCount, spec.repsMode, spec.laterality]);
}

export function regularSession(workout: Workout) {
  return LaidV2Progression.regular(workout) && !/\(разгрузка\)/i.test(workout.name);
}

export function regularSet(set: SetEntry) {
  return !set.warmup && (!set.kind || set.kind === "normal") && !set.laidV2?.suppressed &&
    (!set.laidV2?.plan || ["normal", "calibration"].includes(set.laidV2.plan.mode));
}

function collect(workouts: Workout[], options: WindowOptions, onlyKey?: string, anchor?: Workout) {
  const groups = new Map<string, Map<Workout, Session>>();
  const facts = new AnalyticsFacts(workouts, options);
  for (const { workout, entry, exercise, set } of facts.sets()) {
    if (anchor && workout !== anchor && !AnalyticsFacts.precedes(workout, anchor)) continue;
    const spec = exercise?.recording;
    if (!spec || (!anchor && spec.type === "duration") || spec.loadMode === "legacy_unspecified" ||
        !regularSet(set) || SetCompleteness.missing(exercise, set) || !regularSession(workout)) continue;
    if (options.includeSet && !options.includeSet(entry, set)) continue;
    const key = progressKey(entry, set);
    if (onlyKey !== undefined && key !== onlyKey) continue;
    if (anchor && workout !== anchor && !groups.has(key)) continue;
    const context = resultContext(entry, set, spec);
    let sessions = groups.get(key);
    if (!sessions) groups.set(key, sessions = new Map());
    let session = sessions.get(workout);
    if (!session) {
      session = { workout, entry: ExecutionIdentity.forSet(entry, set), spec, context, loads: new Map() };
      sessions.set(workout, session);
    }
    // Не складываем разные калибровки одной станции даже внутри одной записи.
    if (session.context !== context) continue;
    const timed = spec.type === "duration";
    const load = timed || spec.loadMode === "bodyweight" ? 0 : recordedLoad(entry, set);
    let visit = session.loads.get(load);
    if (!visit) {
      visit = { workout, load, sets: [], best: set, total: 0 };
      session.loads.set(load, visit);
    }
    visit.sets.push(set);
    visit.total += timed ? set.durationSeconds! : set.reps;
    if (timed ? set.durationSeconds! > visit.best.durationSeconds! : set.reps > visit.best.reps) visit.best = set;
  }
  const results: ExerciseResults[] = [];
  for (const [key, sessions] of groups) {
    const ordered = [...sessions.values()].sort(({ workout: a }, { workout: b }) =>
      a.date.localeCompare(b.date) || (Date.parse(a.createdAt ?? "") || 0) - (Date.parse(b.createdAt ?? "") || 0) || a.id.localeCompare(b.id));
    const { entry, spec, context } = ordered.at(-1)!;
    const top: SetVisit[] = [];
    const byLoad = new Map<number, SetVisit[]>();
    const choose = (a: SetVisit | undefined, b: SetVisit) =>
      !a || (spec.loadMode === "assisted_bodyweight" ? b.load < a.load : b.load > a.load) ? b : a;
    let preferredLoad: number | undefined;
    for (const session of ordered) {
      if (session.context !== context) continue;
      let best: SetVisit | undefined;
      let repeated: SetVisit | undefined;
      for (const visit of session.loads.values()) {
        const series = byLoad.get(visit.load);
        if (series) {
          series.push(visit);
          repeated = choose(repeated, visit);
        } else byLoad.set(visit.load, [visit]);
        best = choose(best, visit);
      }
      if (best) top.push(best);
      if (repeated) preferredLoad = repeated.load;
    }
    results.push({ key, context, entry, name: entryName(entry), spec, top, byLoad, preferredLoad: preferredLoad ?? top.at(-1)!.load });
  }
  if (anchor) return results;
  return results.sort((a, b) => b.top.at(-1)!.workout.date.localeCompare(a.top.at(-1)!.workout.date) || a.name.localeCompare(b.name, "ru"));
}

/** Не приравниваем добавленный подход к прибавке повторов. Изменения веса и повторов независимы. */
export function compareVisits(before: SetVisit, after: SetVisit) {
  const sameLoad = before.load === after.load;
  const sameCount = before.sets.length === after.sets.length;
  return {
    load: after.load - before.load,
    reps: after.best.reps - before.best.reps,
    total: sameLoad && sameCount && after.sets.length > 1 ? after.total - before.total : null,
    rir: before.best.rir === null || after.best.rir === null ? null : after.best.rir - before.best.rir,
  };
}
