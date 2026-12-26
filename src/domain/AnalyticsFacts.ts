import { ExecutionIdentity } from "./ExecutionIdentity";
import { LaidV2Log } from "./LaidV2Log";
import { ExecutionProfile } from "./ExecutionProfile";
import { SetCompleteness } from "./SetCompleteness";
import { exerciseForEntry } from "../lib/catalog";
import { isCalendarDate, localDate } from "../lib/calendar";
import type {
  Exercise,
  SetEntry,
  Workout,
  WorkoutExercise,
} from "../lib/types";

export interface FactsOptions {
  from?: string;
  through?: string;
  now?: Date;
  timeZone?: string;
  includeFuture?: boolean;
  setKind?: "working" | "warmup" | "all";
  completedOnly?: boolean;
  /** В архивных упражнениях на время вместо условного одного повтора встречается ноль. По умолчанию учитываем такие секунды. */
  allowTimedZeroReps?: boolean;
  maxRir?: number;
  onRejectedSet?: (fact: SetFact, reason: RejectedSetReason) => void;
}
export type RejectedSetReason = "invalid" | "unchecked" | "setKind";
export interface SetFact {
  workout: Workout;
  entry: WorkoutExercise;
  set: SetEntry;
  exercise?: Exercise;
}
export interface FactsDiagnostics {
  invalidSets: number;
  duplicateSets: number;
  duplicateWorkouts: number;
  invalidDates: number;
}

/** One immutable view of eligible journal facts, shared by all aggregations. */
export class AnalyticsFacts {
  constructor(
    private readonly history: Workout[],
    private readonly options: FactsOptions = {},
  ) {}

  static isTimed(set: Pick<SetEntry, "durationSeconds">, exercise?: Exercise): boolean {
    // В старых записях может не быть снимка или типа записи. Указанный тип приоритетнее.
    const type = exercise?.recording.type;
    return type === "duration" || (type === undefined && SetCompleteness.validDuration(set.durationSeconds));
  }

  static validSet(set: SetEntry, entry?: WorkoutExercise): boolean {
    const finite = (n: number, min: number, max: number) =>
      Number.isFinite(n) && n >= min && n <= max;
    try {
      if (set.execution !== undefined) ExecutionProfile.parse(set.execution);
      if (entry?.execution !== undefined)
        ExecutionProfile.parse(entry.execution);
    } catch {
      return false;
    }
    const spec = entry ? exerciseForEntry(entry)?.recording : undefined;
    return (
      typeof set.id === "string" &&
      set.id.length > 0 &&
      typeof set.done === "boolean" &&
      typeof set.warmup === "boolean" &&
      finite(set.weight, 0, 1000) &&
      finite(set.reps, 1, 200) &&
      Number.isInteger(set.reps) &&
      (set.rir == null || finite(set.rir, 0, 10)) &&
      (set.assistanceKg === undefined || finite(set.assistanceKg, 0, 1000)) &&
      (spec?.type !== "duration" || SetCompleteness.validDuration(set.durationSeconds)) &&
      (set.distanceKm === undefined || finite(set.distanceKm, 0, 1000)) &&
      (set.performedSides === undefined ||
        ["both", "left", "right"].includes(set.performedSides))
    );
  }

  /** Выбираем последнюю редакцию до отбора по датам. Для редактирования оставляем исходный объект. */
  static latest(history: readonly Workout[]): Workout[] {
    const unique = new Map<string, Workout>();
    for (const workout of history) {
      const previous = unique.get(workout.id);
      if (!previous || (workout.revision ?? 0) > (previous.revision ?? 0) ||
          ((workout.revision ?? 0) === (previous.revision ?? 0) && (workout.updatedAt ?? "") > (previous.updatedAt ?? ""))) {
        unique.set(workout.id, workout);
      }
    }
    return [...unique.values()];
  }

  read(): { sets: SetFact[]; diagnostics: FactsDiagnostics } {
    const diagnostics = {
      invalidSets: 0,
      duplicateSets: 0,
      duplicateWorkouts: 0,
      invalidDates: 0,
    };
    const today = localDate(
      this.options.now ?? new Date(),
      this.options.timeZone ??
        (this.history.length === 1 ? this.history[0].timeZone : undefined),
    );
    const through = this.options.includeFuture
      ? this.options.through
      : this.options.through && this.options.through < today
        ? this.options.through
        : today;
    const unique = AnalyticsFacts.latest(this.history);
    diagnostics.duplicateWorkouts = this.history.length - unique.length;
    const sets: SetFact[] = [];
    for (const workout of unique) {
      if (!isCalendarDate(workout.date)) {
        diagnostics.invalidDates++;
        continue;
      }
      if (
        (this.options.from && workout.date < this.options.from) ||
        (through && workout.date > through)
      )
        continue;
      const seen = new Set<string>();
      for (const entry of workout.exercises) {
        const exercise = exerciseForEntry(entry);
        for (const saved of entry.sets) {
          const rawSet = this.options.allowTimedZeroReps !== false && saved.reps === 0 && exercise?.recording.type === "duration"
            ? { ...saved, reps: 1 } : saved;
          // Ноль помощи — осознанное значение. Пропуск нельзя выдавать за него на графике и в рекордах.
          const missingAssistance = rawSet.done && exercise?.recording.loadMode === "assisted_bodyweight" && rawSet.assistanceKg === undefined;
          if (missingAssistance || !AnalyticsFacts.validSet(rawSet, entry)) {
            diagnostics.invalidSets++;
            this.options.onRejectedSet?.({ workout, entry, set: rawSet, exercise }, "invalid");
            continue;
          }
          // У подходов на время нет запаса повторов, даже если в архиве сохранился RIR.
          // В DUP v2 назначение не является фактом.
          const rir = AnalyticsFacts.isTimed(rawSet, exercise)
            ? null
            : LaidV2Log.effectiveRir(rawSet);
          const set = rawSet.rir === rir ? rawSet : { ...rawSet, rir };
          if (seen.has(set.id)) {
            diagnostics.duplicateSets++;
            continue;
          }
          seen.add(set.id);
          const fact = { workout, entry, set, exercise };
          if (this.options.completedOnly !== false && (!set.done || set.droppedBy === "stop_set")) {
            this.options.onRejectedSet?.(fact, "unchecked");
            continue;
          }
          const kind = this.options.setKind ?? "working";
          if (kind !== "all" && (kind === "warmup" ? !set.warmup : set.warmup)) {
            this.options.onRejectedSet?.(fact, "setKind");
            continue;
          }
          if (
            this.options.maxRir !== undefined &&
            (rir === null || rir > this.options.maxRir)
          )
            continue;
          sets.push({ workout, entry, set, exercise });
        }
      }
    }
    return { sets, diagnostics };
  }

  /** ID не доказывает порядок двух записей одного дня. */
  static precedes(a: Pick<Workout, "id" | "date" | "createdAt">, b: Pick<Workout, "id" | "date" | "createdAt">) {
    return a.id !== b.id && (a.date < b.date || (a.date === b.date &&
      Date.parse(a.createdAt ?? "") < Date.parse(b.createdAt ?? "")));
  }

  /** В отличие от сортировки для показа здесь нужен однозначный последний визит. */
  static lastVisit<T>(items: readonly T[], source: (item: T) => Workout): T | undefined {
    if (!items.length) return;
    const last = items.reduce((a, b) => this.precedes(source(a), source(b)) ? b : a);
    if (items.every(item => item === last || this.precedes(source(item), source(last)))) return last;
  }

  /** Те же условия, что у выборки фактов, но объекты журнала остаются полными. */
  originals() {
    return [...new Set(this.sets().map(f => f.workout))];
  }

  sets() {
    return this.read().sets;
  }

  /** Единое правило «тяжёлого» подхода во всех аналитических модулях (RIR=null = неизвестно, не тяжело). */
  static isHard(set: Pick<SetEntry, "rir" | "laidV2">): boolean {
    const rir = LaidV2Log.effectiveRir(set);
    return rir !== null && rir <= 3;
  }

  /** Copies only eligible sets; source records and catalog snapshots stay untouched. */
  workouts(): Workout[] {
    const result = new Map<string, Workout>();
    const byEntryKey = new Map<string, WorkoutExercise>();
    for (const fact of this.sets()) {
      let workout = result.get(fact.workout.id);
      if (!workout) {
        workout = { ...fact.workout, exercises: [] };
        result.set(workout.id, workout);
      }
      const entryKey = `${fact.workout.id}\u0000${ExecutionIdentity.key(fact.entry)}`;
      let entry = byEntryKey.get(entryKey);
      if (!entry) {
        entry = { ...fact.entry, sets: [] };
        byEntryKey.set(entryKey, entry);
        workout.exercises.push(entry);
      }
      entry.sets.push(fact.set);
    }
    return [...result.values()];
  }
}
