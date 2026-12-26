import type { Draft } from "../lib/draft";
import { SessionTelemetry } from "./SessionTelemetry";

type RestTime = Pick<Draft, "restUntil" | "pausedRest" | "restStartedAt" | "restPlannedSec">;
type RestFocus = Draft["restFocus"];

export type RestOvertimePhase = "idle" | "countdown" | "overtime_mild" | "overtime_long" | "idle_detected";

/**
 * A running rest uses a deadline (`restUntil`); a paused rest stores only seconds left (`pausedRest`).
 * After reaching 00:00, `overtime()` seamlessly tracks elapsed overtime until the next set is completed or stopped.
 */
export class WorkoutRestTimer {
  static normalize(until: unknown, paused: unknown): Pick<Draft, "restUntil" | "pausedRest"> {
    if (typeof paused === "number" && Number.isFinite(paused)) {
      return { restUntil: null, pausedRest: paused > 0 ? Math.ceil(paused) : null };
    }
    return { restUntil: typeof until === "number" && Number.isFinite(until) ? until : null, pausedRest: null };
  }

  static remaining(timer: RestTime, now: number): number {
    return timer.pausedRest ?? Math.max(0, Math.ceil(((timer.restUntil ?? now) - now) / 1000));
  }

  /** Seconds elapsed past the planned rest deadline (`0` while still counting down or paused/stopped). */
  static overtime(timer: RestTime, now: number): number {
    if (timer.pausedRest !== null || timer.restUntil === null) return 0;
    const diffMs = now - timer.restUntil;
    return diffMs > 0 ? Math.floor(diffMs / 1000) : 0;
  }

  /** Total seconds elapsed since the rest started (countdown + overtime). */
  static elapsedSinceStart(timer: RestTime, now: number): number {
    if (timer.pausedRest !== null) {
      const planned = timer.restPlannedSec ?? timer.pausedRest;
      return Math.max(0, planned - timer.pausedRest);
    }
    if (timer.restStartedAt && Number.isFinite(timer.restStartedAt) && now >= timer.restStartedAt) {
      return Math.floor((now - timer.restStartedAt) / 1000);
    }
    if (timer.restUntil !== null) {
      const planned = timer.restPlannedSec ?? 0;
      return Math.max(0, Math.floor((now - (timer.restUntil - planned * 1000)) / 1000));
    }
    return 0;
  }

  /** Visual phase for seamless countdown -> overtime_mild -> overtime_long -> idle_detected transitions. */
  static phase(timer: RestTime, now: number, isNewExercise = false): RestOvertimePhase {
    if (timer.pausedRest !== null) return "countdown";
    if (timer.restUntil === null) return "idle";
    if (timer.restUntil > now) return "countdown";
    const overtimeSec = this.overtime(timer, now);
    const planned = Math.max(30, timer.restPlannedSec ?? 120);
    const totalElapsed = planned + overtimeSec;
    const tIdle = SessionTelemetry.idleThresholdSec(planned, isNewExercise);
    if (totalElapsed >= tIdle) return "idle_detected";
    if (overtimeSec >= planned * 0.5) return "overtime_long";
    return "overtime_mild";
  }

  static start(draft: Draft, seconds: number, now: number, focus?: RestFocus): Draft {
    return {
      ...draft,
      restUntil: now + seconds * 1000,
      pausedRest: null,
      restStartedAt: now,
      restPlannedSec: Math.max(1, Math.round(seconds)),
      restFocus: focus,
    };
  }

  /** A suggestion applies to the next set only; it must not shorten or unpause its current rest. */
  static ensureMinimum(draft: Draft, seconds: number, now: number, focus: NonNullable<RestFocus>): Draft {
    if (draft.restFocus?.exerciseId !== focus.exerciseId || draft.restFocus.setId !== focus.setId) {
      return this.start(draft, seconds, now, focus);
    }
    if (draft.pausedRest !== null) {
      return draft.pausedRest >= seconds ? draft : { ...draft, pausedRest: seconds };
    }
    return (draft.restUntil ?? -Infinity) >= now + seconds * 1000 ? draft : this.start(draft, seconds, now, focus);
  }

  static shift(draft: Draft, seconds: number, now: number): Draft {
    if (seconds === 0) return draft;
    const { restUntil, pausedRest } = draft;
    if (pausedRest !== null) {
      const remaining = pausedRest + seconds;
      return remaining <= 0 ? this.stop(draft) : { ...draft, pausedRest: remaining };
    }
    if (restUntil === null || (seconds < 0 && restUntil <= now)) return draft;
    // +30 can still be clicked just after expiry, before the next screen tick.
    const deadline = Math.max(now, restUntil) + seconds * 1000;
    const planned = Math.max(1, (draft.restPlannedSec ?? 0) + seconds);
    return deadline <= now ? this.stop(draft) : { ...draft, restUntil: deadline, restPlannedSec: planned };
  }

  static togglePause(draft: Draft, now: number): Draft {
    const remaining = this.remaining(draft, now);
    if (remaining === 0) return draft;
    return draft.pausedRest === null
      ? { ...draft, restUntil: null, pausedRest: remaining }
      : this.start(draft, remaining, now, draft.restFocus);
  }

  static stop(draft: Draft): Draft {
    return draft.restUntil === null && draft.pausedRest === null && !draft.restStartedAt
      ? draft
      : { ...draft, restUntil: null, pausedRest: null, restStartedAt: null, restPlannedSec: null };
  }
}
