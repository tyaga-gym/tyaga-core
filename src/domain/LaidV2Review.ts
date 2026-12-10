import { exerciseForEntry } from "../lib/catalog";
import type { SetEntry, Workout, WorkoutExercise } from "../lib/types";
import { LaidV2Log } from "./LaidV2Log";
import { LaidV2Progression } from "./LaidV2Progression";
import { ProgressionEngine } from "./ProgressionEngine";

/** Read-only replay. No telemetry leaves the diary and no counterfactual is treated as an outcome. */
export class LaidV2Review {
  static summarize(workouts: readonly Workout[], cycleId: string) {
    const result = { sets: 0, explicit: 0, measured: 0, comparable: 0, zeroRir: 0, legacyBumps: 0, withheldBumps: 0 };
    const unique = new Map<string, Workout>();
    for (const w of workouts) if (!unique.has(w.id) || (w.revision ?? 0) > (unique.get(w.id)?.revision ?? 0)) unique.set(w.id, w);
    for (const w of unique.values()) {
      for (const e of w.exercises) {
        const def = exerciseForEntry(e);
        if (!def) continue;
        for (const s of e.sets) {
          const p = s.laidV2?.plan;
          if (!p || p.cycleId !== cycleId || !LaidV2Log.working(e, s)) continue;
          const rir = LaidV2Log.actualRir(s);
          result.sets++;
          if (rir !== null) result.explicit++;
          if (rir === 0) result.zeroRir++;
          if (s.laidV2?.rest?.source === "measured") result.measured++;
          if (LaidV2Log.trustedRest(s)) result.comparable++;
          if (p.role !== "aux" || p.mode !== "normal") continue;
          const legacy = ProgressionEngine.recommendDdpSets({
            previousSets: [{ reps: s.reps, rir, weight: LaidV2Log.load(e, s) }],
            repMin: p.target.min, repMax: p.target.max, loadMode: def.recording.loadMode,
          })[0];
          if (legacy.action !== "increase_weight") continue;
          result.legacyBumps++;
          if (!LaidV2Progression.upgradeAllowed(e, s)) result.withheldBumps++;
        }
      }
    }
    return result;
  }

  /** A descriptive range, not a maximum and never a seconds-to-reps conversion. */
  static observedRange(workouts: readonly Workout[], entry: WorkoutExercise, set: SetEntry, date: string): [number, number] | null {
    const plan = set.laidV2?.plan;
    const target = LaidV2Log.target(set);
    if (!plan || plan.mode !== "normal" || !target || target.min === target.max) return null;
    const days = new Map<string, number>();
    const sorted = [...workouts].filter((w) => w.date < date && LaidV2Progression.regular(w)).sort((a, b) => b.date.localeCompare(a.date) || (b.revision ?? 0) - (a.revision ?? 0));
    for (const w of sorted) {
      if (days.has(w.date)) continue;
      const e = w.exercises.find((e) => e.exerciseId === entry.exerciseId);
      if (!e) continue;
      const match = e.sets.find((s) => {
        const p = s.laidV2?.plan, t = LaidV2Log.target(s), rir = LaidV2Log.actualRir(s);
        return p?.cycleId === plan.cycleId && p.slot === plan.slot && p.role === plan.role && p.index === plan.index && p.stimulus === plan.stimulus &&
          p.mode === "normal" && !s.laidV2?.suppressed && p.context === plan.context && LaidV2Log.working(e, s) && LaidV2Progression.loadComparable(e, s) &&
          LaidV2Log.trustedRest(s) && !!t && t.restSeconds === target.restSeconds && LaidV2Log.load(e, s) === target.loadKg && rir !== null && Math.abs(rir - target.rir) <= 0.5;
      });
      if (match) days.set(w.date, Math.min(target.max, match.reps));
      if (days.size >= 5) break;
    }
    if (days.size < 3) return null;
    return [Math.min(...days.values()), Math.max(...days.values())];
  }
}
