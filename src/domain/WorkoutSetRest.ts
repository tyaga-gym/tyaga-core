import { exerciseForEntry } from "../lib/catalog";
import type { RoutinePeriodization, SetEntry, WorkoutExercise } from "../lib/types";
import { LaidDupPlan, type LaidDayPlan } from "./LaidDupPlan";
import { LaidV2Log } from "./LaidV2Log";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { DeloadEngine } from "./DeloadEngine";
import { normalizeEffortPhase } from "./EffortPhase";
import { priorHardWork, type RestLoadHistory } from "./RestLoadHistory";
import { SmartRestPlanner } from "./SmartRestPlanner";

export type WorkoutRestContext = {
  fallbackSeconds: number;
  inDeload: boolean;
  plan?: LaidDayPlan | null;
  periodization?: RoutinePeriodization;
  exercises?: readonly WorkoutExercise[];
  loads?: RestLoadHistory;
  v2?: boolean;
  nextEntry?: WorkoutExercise;
};

/** A checkmark in the editor and an Android notification start precisely the same rest. */
export class WorkoutSetRest {
  /** Время галочки известно точно. Интервал до неё без явного старта — не замер отдыха. */
  static completed(set: SetEntry, at: number, plannedRestSec: number, idleOverride = false): SetEntry {
    const start = set.laidV2?.startedAt;
    const valid = start !== undefined && start <= at && at - start <= 600_000;
    const log = !set.laidV2 || set.laidV2.plan ? set.laidV2 : valid ? { ...set.laidV2, endedAt: at } : undefined;
    return { ...normalizeEffortPhase(set), done: true, ...(set.laidV2 ? { laidV2: log } : {}), timing: {
      startedAtMs: valid ? start : null, completedAtMs: at, estimatedWorkSec: 30, plannedRestSec,
      localRestSec: null, systemicRestSec: null, effectiveRestSec: null, overtimeSec: 0, restRatio: null,
      restClass: "unknown", reliability: valid ? "exact_active" : "passive_reliable", restConfidence: 1,
      idleGapTrimmedSec: 0, userOverrodeIdleAsRest: idleOverride,
    } };
  }

  static forSet(entry: WorkoutExercise, setIndex: number, shortTransition: boolean, context: WorkoutRestContext, next?: SetEntry) {
    if (shortTransition) {
      const axial = DeloadEngine.axialLoadMultiplier(exerciseForEntry(entry)) >= 1 ||
        (!!context.nextEntry && DeloadEngine.axialLoadMultiplier(exerciseForEntry(context.nextEntry)) >= 1);
      const seconds = axial ? 45 : 15;
      return { seconds, label: `Суперсет · ${SmartRestPlanner.formatShort(seconds)}`,
        reason: "Переход к следующему упражнению в том же круге. Полный отдых — после круга." };
    }
    const planned = (seconds: number) => ({
      seconds, label: `План DUP · ${SmartRestPlanner.formatShort(seconds)}`,
      reason: "Пауза задана программой DUP. Поправки за усилие её не меняют.",
    });
    const target = next && LaidV2Log.target(next);
    if (target) return planned(target.restSeconds);
    const set = entry.sets[setIndex];
    const { plan, periodization } = context;
    if (plan && periodization && !set.warmup) {
      const seconds = LaidDupPlan.restSecondsForSet(periodization.day, entry.exerciseId, plan, {
        isTopSet: !entry.sets.slice(0, setIndex).some((other) => !other.warmup),
        reps: set.reps || undefined,
        substitutions: periodization.substitutions,
        deload: context.inDeload,
      });
      return planned(seconds);
    }
    const planner = new SmartRestPlanner(context);
    const exercise = exerciseForEntry(entry);
    const actual = context.v2 || set.laidV2?.plan ? { ...set, rir: LaidV2Log.actualRir(set) } : set;
    if (!exercise || actual.warmup || context.inDeload || AnalyticsFacts.isTimed(actual, exercise) ||
        (actual.kind && actual.kind !== "normal")) return planner.recommend(exercise, actual);
    return planner.recommend(exercise, actual, {
      load: context.loads?.compare(entry, actual, exercise),
      priorWork: priorHardWork(context.exercises ?? [entry], entry, actual, exercise, !!context.v2),
    });
  }
}
