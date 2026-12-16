/** Offline comparison only. Percentages in this file are hypotheses, NOT program defaults. */
import { LaidDupPlan } from "../src/domain/LaidDupPlan";
import { LAID_V2_TM_FACTOR, LAID_V2_WAVE_RIR, type LaidDayPlan, type LaidLift, type LaidStimulus } from "../src/domain/laidDupData";
import { roundToEquipment, toProgressionInventory } from "../src/domain/ProgressionEngine";
import type { GymMinPlate } from "../src/domain/GymInventory";
import type { LaidDay, LaidMaxes, RoutinePeriodization } from "../src/lib/types";

export const variants = ["v2", "report", "buffer", "cautious"] as const;
export type Variant = typeof variants[number];
export const priorK: LaidMaxes = { bench: 29, ohp: 26, squat: 33, deadlift: 31 };

// §6.1 of the supplied report. Each row is waves 1, 2, 3. Percent of estimated
// 1RM, NOT percent of TM. No within-session load drop in this fixed-table arm.
type Row = [topReps: number, topPct: number, backoffReps: number, backoffPct: number];
const report: Record<LaidLift, Record<LaidStimulus, [Row, Row, Row]>> = {
  bench: {
    H: [[6, 79.5, 8, 73.5], [6, 81.5, 8, 74.5], [6, 83, 8, 75.5]],
    M: [[5, 81.5, 6, 77.5], [4, 86.5, 6, 78.5], [4, 88, 5, 81.5]],
    S: [[3, 86.5, 4, 81.5], [3, 89, 4, 83], [2, 93.5, 3, 86.5]],
  },
  ohp: {
    H: [[6, 77.5, 8, 71], [6, 80, 8, 72], [6, 81, 8, 73]],
    M: [[5, 80, 6, 75.5], [4, 85, 6, 76.5], [4, 86.5, 5, 80]],
    S: [[3, 85, 4, 80], [3, 88, 4, 81], [2, 93, 3, 85]],
  },
  squat: {
    H: [[6, 81.5, 8, 76], [6, 83.5, 8, 76.5], [6, 84.5, 8, 77.5]],
    M: [[5, 83.5, 6, 79.5], [4, 88, 6, 80.5], [4, 89, 5, 83.5]],
    S: [[3, 88, 4, 83.5], [3, 90.5, 4, 84.5], [2, 94.5, 3, 88]],
  },
  deadlift: {
    H: [[5, 82.5, 6, 78.5], [5, 84, 6, 79.5], [5, 85, 6, 79.5]],
    M: [[4, 85, 5, 80.5], [4, 86, 5, 81.5], [4, 87.5, 5, 81.5]],
    S: [[3, 87.5, 4, 82.5], [3, 88.5, 4, 84], [2, 92.5, 3, 86]],
  },
};

/** A common v2 calendar, set counts, RIR targets, equipment and peak guard.
 * Only the two rep/load pairs vary. Returned percentages stay in TM units. */
export function resolver(variant: Variant, minPlateKg: GymMinPlate, p: RoutinePeriodization) {
  const cautious = variant === "cautious";
  const inventory = toProgressionInventory({ minPlateKg });
  const round = (kg: number) => LaidDupPlan.roundV2Load(kg,
    (raw, direction) => roundToEquipment(raw, "total_external", inventory, direction));
  return (slot: LaidDay, raw: number, maxes: LaidMaxes): LaidDayPlan => {
    const day = LaidDupPlan.day(slot, raw, maxes, p);
    if (!day.stimulus || day.prescriptionMode !== "percent_1rm") throw Error(`Not a percentage lift: ${slot}`);
    const { wave } = day.position;
    const { heavyTarget, workTarget } = LAID_V2_WAVE_RIR[wave];
    const [top, topPct, back, backPct] = report[day.lift][day.stimulus][wave - 1];
    const load = (reps: number, pct: number, target: number, margin: number) => {
      // Post-hoc sensitivity check: limit assumptions about work capacity on lower-body lifts.
      const k = cautious ? Math.min(priorK[day.lift], 28) : priorK[day.lift];
      const fraction = variant === "report" ? pct / 100 : 1 / (1 + (reps + target + margin - 1) / k);
      const percent = fraction * 100 / LAID_V2_TM_FACTOR;
      return { reps, percent, weightKg: round(day.maxKg * percent / 100) };
    };
    if (variant === "v2" || day.isDeload) {
      day.heavy.weightKg = round(day.maxKg * day.heavy.percent / 100);
      day.work.weightKg = round(day.maxKg * day.work.percent / 100);
    } else {
      Object.assign(day.heavy, load(top, topPct, heavyTarget, 0.5));
      Object.assign(day.work, load(back, backPct, workTarget, cautious ? 1.5 : 1));
    }
    if (!day.heavy.weightKg || !day.work.weightKg) throw Error(`Unattainable load: ${slot}, ${day.maxKg}`);
    return day;
  };
}
