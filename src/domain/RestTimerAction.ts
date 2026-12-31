import type { Draft } from "../lib/draft";
import type { RestAction } from "../lib/restAction";
export class RestTimerAction {
  static matches(draft: Draft | null, accountId: string, action: RestAction): draft is Draft {
    if (!draft || draft.editing || action.accountId !== accountId || action.workoutId !== draft.workout.id ||
        draft.pausedRest !== null || draft.restUntil === null || !Number.isSafeInteger(action.until) || action.until <= 0 ||
        (action.startedAt !== undefined && action.startedAt !== draft.startedAt) ||
        (action.sourceSetId !== undefined && action.sourceSetId !== (draft.restSourceSetId ?? ""))) return false;
    if (action.previousDeadlines !== undefined) {
      const chain = action.previousDeadlines;
      if (!Array.isArray(chain) || !chain.length || chain.length > 240 || action.previousUntil !== chain[chain.length - 1]) return false;
      // A killed WebView may already have saved any prefix of this chain, but not acknowledged it.
      // Never accept a deadline merely because it lies in between two extensions.
      for (let i = 0; i < chain.length; i++) {
        if (!Number.isSafeInteger(chain[i]) || chain[i] <= 0 || (chain[i + 1] ?? action.until) - chain[i] < 30_000) return false;
      }
      return draft.restUntil === action.until || chain.includes(draft.restUntil);
    }
    if (action.previousUntil !== undefined) {
      return action.until > action.previousUntil &&
        (draft.restUntil === action.previousUntil || draft.restUntil === action.until);
    }
    if (action.type === "open") return draft.restUntil === action.until;
    return action.startedAt === undefined && action.sourceSetId === undefined && action.until >= draft.restUntil; // Только старый APK.
  }

  static apply(draft: Draft | null, accountId: string, action: RestAction): Draft | null {
    if (!this.matches(draft, accountId, action) || draft.restUntil === action.until) return draft;
    return {
      ...draft,
      restUntil: action.until,
      pausedRest: null,
      restFocus:
        action.exerciseId && action.setId && !draft.workout.exercises.some(e => e.sets.some(s => s.id === action.setId && s.droppedBy))
          ? { exerciseId: action.exerciseId, setId: action.setId }
          : draft.restFocus,
    };
  }
}
