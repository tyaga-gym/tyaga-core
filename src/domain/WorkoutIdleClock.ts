import type { Draft } from "../lib/draft";
import { BackdatedWorkout } from "./BackdatedWorkout";

export type ClockActivity = { at: number; elapsedMs: number };

/** A wall-clock checkpoint is not evidence that the athlete is still training. */
export class WorkoutIdleClock {
  static readonly idleMinutes = 30;
  static readonly minute = 60_000;

  static valid(value: ClockActivity | null | undefined): value is ClockActivity {
    return !!value && Number.isFinite(value.at) && value.at >= 0 &&
      Number.isFinite(value.elapsedMs) && value.elapsedMs >= 0;
  }

  static due(d: Draft, now: number): boolean {
    return !d.editing && !d.manualDuration && !d.retro && d.clock.runningSince !== null &&
      this.valid(d.activity) && now - d.activity.at >= this.idleMinutes * this.minute &&
      !BackdatedWorkout.isBackdated(d, d.workout.timeZone, new Date(now));
  }

  static pause(d: Draft): Draft {
    if (!d.activity) return d;
    return { ...d, clock: { elapsedMs: d.activity.elapsedMs, runningSince: null },
      idleReview: true, restored: false };
  }

  /** Called by editor actions, not heartbeat, visibility events, or re-renders. */
  static edited(previous: Draft, next: Draft, now: number): Draft {
    if (previous.workout.id !== next.workout.id || next.editing || next.manualDuration || next.retro) return next;
    if (previous.idleReview || this.due(previous, now)) {
      // A late keystroke can race a suspended timer. Keep the edit but never charge the gap.
      return this.pause({ ...next, activity: previous.activity });
    }
    if (next.clock.runningSince === null || (next.workout === previous.workout &&
        next.clock.runningSince === previous.clock.runningSince && next.restUntil === previous.restUntil &&
        next.pausedRest === previous.pausedRest)) return next;
    const elapsedMs = next.clock.elapsedMs + Math.max(0, now - next.clock.runningSince);
    return { ...next, clock: { elapsedMs, runningSince: now }, activity: { at: now, elapsedMs } };
  }

  /** Accept the proposed active time or the user's correction; never save/discard a workout here. */
  static resolve(d: Draft, minutes: number, resume: boolean, now: number): Draft {
    if (!d.idleReview || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return d;
    const elapsedMs = minutes * this.minute;
    return {
      ...d,
      idleReview: false,
      restored: false,
      manualDuration: !resume,
      workout: !resume ? { ...d.workout, duration: minutes } : d.workout,
      activity: { at: now, elapsedMs },
      clock: { elapsedMs, runningSince: resume ? now : null },
    };
  }
}
