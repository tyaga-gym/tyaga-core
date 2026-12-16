/** Offline-only policy. No synthetic strength, future outcomes or user data as inputs. */
import type { V2TmEvidence } from "../src/domain/LaidV2Progression";
import { LAID_V2_TM_FACTOR } from "../src/domain/laidDupData";

export function classifyIncrease({ pair, improvedOver }: V2TmEvidence, proposed: number) {
  if (improvedOver) return "performance";
  const supported = pair.every(({ weight, reps, rir }) => {
    const conservative = Math.max(0, Math.min(4, rir) - 1);
    return LAID_V2_TM_FACTOR * weight * (1 + (reps + conservative - 1) / 30) >= proposed;
  });
  return supported ? "margin" : "uncertain";
}
