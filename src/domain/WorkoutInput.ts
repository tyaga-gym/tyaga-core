import type { Draft } from "../lib/draft";
import type { SetEntry, Workout } from "../lib/types";
import { SetPropagation, type SetFollowers } from "./SetPropagation";
import { WorkoutRestTimer } from "./WorkoutRestTimer";

/** A prescription or an old set is not a measurement of today's effort. */
export class WorkoutInput {
  /** Only for new rows, plan adjustments and history shortcuts. Never run on restore or undo. */
  static proposal(workout: Workout, previous?: Workout): Workout {
    const sameWorkout = previous?.id === workout.id;
    if (sameWorkout && previous?.exercises === workout.exercises) return workout;
    const prior = new Map(previous?.exercises.flatMap(e => e.sets.map(set => [set.id, { exerciseId: e.exerciseId, set }] as const)));
    return {
      ...workout,
      exercises: workout.exercises.map(entry => ({
        ...entry,
        sets: entry.sets.map(set => {
          const old = prior.get(set.id);
          const previousSet = old?.exerciseId === entry.exerciseId ? old.set : undefined;
          const rir = previousSet?.rir ?? null;
          const row = SetPropagation.edited(sameWorkout ? previousSet : undefined, set);
          return row.done || row.rir === rir ? row : { ...row, rir };
        }),
      })),
    };
  }

  static edit(sets: SetEntry[], index: number, patch: Partial<SetEntry>, propagate: boolean,
    repeatRir: boolean, snapshot?: SetFollowers | null): SetEntry[] {
    if (!propagate) return sets.map((set, i) => i === index ? SetPropagation.edited(set, { ...set, ...patch }) : set);
    if (repeatRir || !("rir" in patch)) return SetPropagation.apply(sets, index, patch, snapshot);
    const followers = snapshot?.setId === sets[index].id ? snapshot : SetPropagation.followers(sets, index);
    return SetPropagation.apply(sets, index, patch, followers && {
      ...followers, byField: { ...followers.byField, rir: [] },
    });
  }

  static shiftLoad(value: number, delta: number): number {
    return Math.max(0, Math.min(1000, Math.round((value + delta) * 1000) / 1000));
  }

  /** Undoing an earlier set must not stop another set's countdown, even when paused. */
  static uncheckRest(draft: Draft, setId: string): Partial<Draft> {
    if (draft.restSourceSetId !== setId) return {};
    const { restUntil, pausedRest, restFocus, restSourceSetId } = WorkoutRestTimer.stop(draft);
    return { restUntil, pausedRest, restFocus, restSourceSetId,
      ...(draft.restRecommendation ? { restRecommendation: undefined } : {}) };
  }
}
