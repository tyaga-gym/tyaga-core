import { addCalendarDays } from "../lib/calendar";
import type { Workout } from "../lib/types";
import { LaidDupPlan, LAID_WEEKS } from "./LaidDupPlan";
import { LaidV2Progression } from "./LaidV2Progression";

/** An invitation to review the next week, not a fatigue diagnosis or an automatic change.
 * Require repeated difficulty at the current TM in more than one movement. */
export function v2RecoveryReview(state: ReturnType<typeof LaidDupPlan.cycleState>, workouts: readonly Workout[], today: string) {
  const { first: p, rawWeek, position, isCurrentDeload } = state;
  const next = rawWeek + 1;
  const scheduled = p.deloadWeeks ?? [];
  if (p.version !== "v2" || position.beforeStart || position.finished || isCurrentDeload ||
    next >= state.totalWeeks || position.week >= LAID_WEEKS - 1 || scheduled.length >= 3 ||
    scheduled.some(w => w >= rawWeek - 1 && w <= next + 1)) return null;

  const monday = addCalendarDays(p.startMonday, rawWeek * 7);
  const since = addCalendarDays(today, -13);
  const history = LaidDupPlan.uniqueWorkouts(workouts);
  const days = new Set<string>();
  const pairs = [];
  for (const lift of ["squat", "bench", "deadlift", "ohp"] as const) {
    const signals = LaidDupPlan.v2LiftSignals(p, history, today, lift, position.week);
    const pair = LaidV2Progression.confirmed(signals);
    if (!pair || pair[1].status !== "down" || pair[0].date < since || pair[1].date < monday) continue;
    pair.forEach(s => days.add(s.date));
    pairs.push({ lift, dates: pair.map(s => s.date) });
  }
  if (pairs.length < 2 || days.size < 3) return null;
  return { next, pairs, starts: addCalendarDays(monday, 7) };
}
