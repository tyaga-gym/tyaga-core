import type { EffortPhase, SetEntry } from "../lib/types";

export function canMarkPhase(set: SetEntry) {
  return set.done && !set.warmup && (!set.kind || set.kind === "normal") && !set.droppedBy &&
    !set.laidV2?.suppressed && set.durationSeconds == null && set.reps > 0;
}

export function withoutEffortPhase(set: SetEntry): SetEntry {
  if (!("hardestPhase" in set)) return set;
  const { hardestPhase: _phase, ...rest } = set;
  return rest;
}

export function normalizeEffortPhase(set: SetEntry): SetEntry {
  return isEffortPhase(set.hardestPhase) && canMarkPhase(set) ? set : withoutEffortPhase(set);
}

export const effortPhases = ["start", "early", "middle", "finish", "even"] as const;
export function isEffortPhase(value: unknown): value is EffortPhase {
  return effortPhases.some(phase => phase === value);
}
