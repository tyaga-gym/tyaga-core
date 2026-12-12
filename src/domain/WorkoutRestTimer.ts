import type { Draft } from "../lib/draft";

type RestTime = Pick<Draft, "restUntil" | "pausedRest">;
type RestFocus = Draft["restFocus"];

/** A running rest uses a deadline; a paused rest stores only seconds left. */
export class WorkoutRestTimer {
  static normalize(until: unknown, paused: unknown): RestTime {
    if (typeof paused === "number" && Number.isFinite(paused)) {
      return { restUntil: null, pausedRest: paused > 0 ? Math.ceil(paused) : null };
    }
    return { restUntil: typeof until === "number" && Number.isFinite(until) ? until : null, pausedRest: null };
  }

  static remaining(timer: RestTime, now: number): number {
    return timer.pausedRest ?? Math.max(0, Math.ceil(((timer.restUntil ?? now) - now) / 1000));
  }

  static start(draft: Draft, seconds: number, now: number, focus?: RestFocus): Draft {
    return { ...draft, restUntil: now + seconds * 1000, pausedRest: null, restFocus: focus };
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
    return deadline <= now ? this.stop(draft) : { ...draft, restUntil: deadline };
  }

  static togglePause(draft: Draft, now: number): Draft {
    const remaining = this.remaining(draft, now);
    if (remaining === 0) return draft;
    return draft.pausedRest === null
      ? { ...draft, restUntil: null, pausedRest: remaining }
      : this.start(draft, remaining, now, draft.restFocus);
  }

  static stop(draft: Draft): Draft {
    return draft.restUntil === null && draft.pausedRest === null
      ? draft
      : { ...draft, restUntil: null, pausedRest: null };
  }
}
