import type { Draft, DraftRestRecommendation } from "../lib/draft";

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

  /** Persist display data only, not planner internals or a reference to a mutable result. */
  static normalizeRecommendation(value: unknown): DraftRestRecommendation | undefined {
    if (!value || typeof value !== "object") return;
    const { seconds, label, reason } = value as Partial<DraftRestRecommendation>;
    if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 1 || seconds > 600 ||
        typeof label !== "string" || label.length > 80 || !label.trim() ||
        (reason !== undefined && (typeof reason !== "string" || reason.length > 240 || !reason.trim()))) return;
    return { seconds, label, ...(reason === undefined ? {} : { reason }) };
  }

  /** A replacement never inherits the previous set's advice. */
  private static replace(draft: Draft, timer: RestTime & Pick<Draft, "restFocus" | "restSourceSetId">,
    recommendation?: DraftRestRecommendation): Draft {
    const next = { ...draft, ...timer };
    const hint = next.restSourceSetId && this.normalizeRecommendation(recommendation);
    if (hint) next.restRecommendation = hint;
    else delete next.restRecommendation;
    return next;
  }

  static start(draft: Draft, seconds: number, now: number, focus?: RestFocus, sourceSetId?: string,
    recommendation?: DraftRestRecommendation): Draft {
    return this.replace(draft, {
      restUntil: now + seconds * 1000,
      pausedRest: null,
      restFocus: focus,
      restSourceSetId: sourceSetId,
    }, recommendation);
  }

  /** A suggestion applies to the next set only; it must not shorten or unpause its current rest. */
  static ensureMinimum(draft: Draft, seconds: number, now: number, focus: NonNullable<RestFocus>): Draft {
    if (draft.restFocus?.exerciseId !== focus.exerciseId || draft.restFocus.setId !== focus.setId) {
      return this.start(draft, seconds, now, focus);
    }
    if (draft.pausedRest !== null) {
      return draft.pausedRest >= seconds ? draft : this.replace(draft, { restUntil: null, pausedRest: seconds, restFocus: focus, restSourceSetId: draft.restSourceSetId });
    }
    return (draft.restUntil ?? -Infinity) >= now + seconds * 1000 ? draft : this.start(draft, seconds, now, focus, draft.restSourceSetId);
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
      : { ...draft, restUntil: now + remaining * 1000, pausedRest: null };
  }

  static stop(draft: Draft): Draft {
    const { restUntil, pausedRest, restFocus, restSourceSetId, restRecommendation } = draft;
    return restUntil === null && pausedRest === null && restFocus === undefined && restSourceSetId === undefined && restRecommendation === undefined
      ? draft
      : this.replace(draft, { restUntil: null, pausedRest: null, restFocus: undefined, restSourceSetId: undefined });
  }
}
