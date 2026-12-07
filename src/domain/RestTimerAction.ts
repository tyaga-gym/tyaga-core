import type { Draft } from "../lib/draft";
import type { RestAction } from "../services/RestTimerService";
export class RestTimerAction {
  static matches(draft: Draft | null, accountId: string, action: RestAction): draft is Draft {
    if (!draft || draft.editing || action.accountId !== accountId || action.workoutId !== draft.workout.id ||
        draft.pausedRest !== null || draft.restUntil === null || !Number.isFinite(action.until)) return false;
    if (action.previousUntil !== undefined) {
      return action.until > action.previousUntil &&
        (draft.restUntil === action.previousUntil || draft.restUntil === action.until);
    }
    if (action.type === "open") return draft.restUntil === action.until;
    return action.until >= draft.restUntil; // Совместимость с более ранней Android-сборкой.
  }

  static apply(draft: Draft | null, accountId: string, action: RestAction): Draft | null {
    if (!this.matches(draft, accountId, action) || draft.restUntil === action.until) return draft;
    return {
      ...draft,
      restUntil: action.until,
      pausedRest: null,
      restFocus:
        action.exerciseId && action.setId
          ? { exerciseId: action.exerciseId, setId: action.setId }
          : draft.restFocus,
    };
  }
}
