import type { Exercise } from "../lib/types";
import { DEFAULT_GYM_INVENTORY, type GymInventory } from "./GymInventory";
import type { E1RMLoadMode } from "./OneRepMaxFormulas";

export type RoundMode = "nearest" | "ceil" | "floor";

export interface ProgressionInventory {
  barbellWeightKg: number;
  minPlateKg: number;
  dumbbellStepsKg?: number[];
  stackStepKg: number;
}

export type StepUpgradeStrategy = "direct" | "ladder_first_set" | "intensify_or_swap";

export interface StepPolicyInput {
  loadMode: E1RMLoadMode;
  currentLoadKg: number;
  bodyMassKg?: number;
  baseRepMin: number;
  baseRepMax: number;
  inventory?: ProgressionInventory;
  /** Явный шаг веса (например, из рутины или теста). */
  stepOverrideKg?: number;
  /** Физиологический потолок повторений (по умолчанию 30; для икр/пресса 35). */
  repCap?: number;
  /** Если true (DUP v2), режимы added/assisted без bodyMassKg не подставляют вес тела и не повышают нагрузку. */
  requireBodyMass?: boolean;
  /** Направление округления при поиске следующего шага вверх без кастомной стойки гантелей. */
  upRoundMode?: "ceil" | "nearest";
}

export interface StepPolicyResult {
  candidateLoadKg: number;
  effectiveBaselineKg: number;
  /** Относительный скачок в промилле (`125` = 12.5%), округлённый к ближайшему целому для отображения; пороги проверяются точным перекрёстным умножением. */
  relJumpPm: number;
  relJump: number;
  repBonus: number;
  effectiveRepMax: number;
  repCap: number;
  /** Максимальный допустимый относительный скачок для прямого/лестничного шага (в промилле и долях). */
  maxJumpPm: number;
  maxJumpRatio: number;
  strategy: StepUpgradeStrategy;
  canStepUp: boolean;
}

export const DEFAULT_PHYSIOLOGICAL_REP_CAP = 30;
export const ENDURANCE_MUSCLE_REP_CAP = 35;

export function toProgressionInventory(
  inv: Partial<GymInventory> & Partial<ProgressionInventory> = DEFAULT_GYM_INVENTORY,
): ProgressionInventory {
  return {
    barbellWeightKg: inv.barbellWeightKg ?? inv.barWeightKg ?? DEFAULT_GYM_INVENTORY.barWeightKg,
    minPlateKg: inv.minPlateKg ?? DEFAULT_GYM_INVENTORY.minPlateKg,
    ...(inv.dumbbellStepsKg ? { dumbbellStepsKg: inv.dumbbellStepsKg } : {}),
    stackStepKg: inv.stackStepKg ?? 5,
  };
}

/** Определяет минимальный физический шаг изменения веса для данного типа отягощения и инвентаря зала. */
export function equipmentStepKg(
  currentWeightKg: number,
  loadMode: E1RMLoadMode,
  inventory: ProgressionInventory = toProgressionInventory(),
): number {
  switch (loadMode) {
    case "total_external":
      return Math.max(0.5, inventory.minPlateKg * 2);
    case "per_implement": {
      const steps = inventory.dumbbellStepsKg;
      if (steps && steps.length >= 2) {
        const sorted = [...steps].sort((a, b) => a - b);
        const next = sorted.find((v) => v > currentWeightKg + 1e-6);
        if (next !== undefined) {
          return Math.max(0.5, Math.round((next - currentWeightKg) * 100) / 100);
        }
        return Math.max(0.5, sorted[sorted.length - 1] - sorted[sorted.length - 2]);
      }
      if (currentWeightKg <= 10) return 1.0;
      if (currentWeightKg <= 30) return 2.0;
      return 2.5;
    }
    case "machine_stack":
      return Math.max(0.5, inventory.stackStepKg || 5);
    case "added_bodyweight":
      return Math.max(0.5, inventory.minPlateKg);
    case "assisted_bodyweight":
      return Math.max(0.5, inventory.stackStepKg || 5);
    default:
      return Math.max(0.5, inventory.minPlateKg * 2);
  }
}

/**
 * Детерминированное округление сырого веса под реальный инвентарь зала.
 */
export function roundToEquipment(
  rawWeightKg: number,
  loadMode: E1RMLoadMode,
  inventory: ProgressionInventory = toProgressionInventory(),
  roundMode: RoundMode = "nearest",
): number {
  if (!Number.isFinite(rawWeightKg) || rawWeightKg <= 0) {
    if (loadMode === "total_external") return inventory.barbellWeightKg;
    return 0;
  }
  if (loadMode === "bodyweight" || loadMode === "legacy_unspecified") {
    return Math.round(rawWeightKg * 100) / 100;
  }

  if (loadMode === "per_implement" && inventory.dumbbellStepsKg?.length) {
    const sorted = [...inventory.dumbbellStepsKg].sort((a, b) => a - b);
    if (rawWeightKg <= sorted[0]) return sorted[0];
    if (rawWeightKg >= sorted[sorted.length - 1]) return sorted[sorted.length - 1];
    if (roundMode === "ceil") {
      return sorted.find((v) => v >= rawWeightKg - 1e-6) ?? sorted[sorted.length - 1];
    }
    if (roundMode === "floor") {
      for (let i = sorted.length - 1; i >= 0; i--) {
        if (sorted[i] <= rawWeightKg + 1e-6) return sorted[i];
      }
      return sorted[0];
    }
    let best = sorted[0];
    let bestDiff = Math.abs(rawWeightKg - best);
    for (const v of sorted) {
      const d = Math.abs(rawWeightKg - v);
      if (d < bestDiff) {
        best = v;
        bestDiff = d;
      }
    }
    return best;
  }

  const step = equipmentStepKg(rawWeightKg, loadMode, inventory);
  const minWeight =
    loadMode === "total_external"
      ? inventory.barbellWeightKg
      : loadMode === "added_bodyweight" || loadMode === "assisted_bodyweight"
        ? 0
        : step;

  const fn =
    roundMode === "ceil" ? Math.ceil : roundMode === "floor" ? Math.floor : Math.round;
  const snapped = fn(rawWeightKg / step) * step;
  return Math.round(Math.max(minWeight, snapped) * 100) / 100;
}

export function roundDownToEquipment(
  rawWeightKg: number,
  ceilingWeightKg: number,
  loadMode: E1RMLoadMode,
  inventory: ProgressionInventory = toProgressionInventory(),
  roundMode: RoundMode = "floor",
): number {
  if (!Number.isFinite(rawWeightKg) || rawWeightKg <= 0) {
    if (loadMode === "total_external") {
      return Math.min(ceilingWeightKg, inventory.barbellWeightKg);
    }
    return 0;
  }
  if (loadMode === "total_external" && ceilingWeightKg < inventory.barbellWeightKg) {
    const step = equipmentStepKg(rawWeightKg, loadMode, inventory);
    const fn = roundMode === "ceil" ? Math.ceil : roundMode === "floor" ? Math.floor : Math.round;
    const snapped = Math.max(step, fn(rawWeightKg / step) * step);
    return Math.round(Math.min(ceilingWeightKg, snapped) * 100) / 100;
  }
  return Math.min(ceilingWeightKg, roundToEquipment(rawWeightKg, loadMode, inventory, roundMode));
}

/**
 * Единая каноническая политика шага инвентаря для двойной прогрессии (`LaidV2Progression`, `ProgressionEngine`,
 * `buildAuxProgressionHint`, `TrainingProgram`).
 *
 * Все пороги проверяются в точной целочисленной арифметике (сантиграммы `kg * 100` и перекрёстное умножение)
 * для побитового совпадения со спецификацией `PeriodizationSpec.lean`.
 */
export class EquipmentStepPolicy {
  static repCapForExercise(def?: Pick<Exercise, "primary"> | null): number {
    if (def?.primary?.some((m) => m === "calves" || m === "core")) {
      return ENDURANCE_MUSCLE_REP_CAP;
    }
    return DEFAULT_PHYSIOLOGICAL_REP_CAP;
  }

  /**
   * Чистая целочисленная классификация относительного скачка (`deltaCg` vs `baselineCg`)
   * и расчёт потолка повторений + стратегии апгрейда.
   * Совпадает 1-в-1 с `resolveStepTier` в `PeriodizationSpec.lean`.
   */
  static classifyJumpCg(
    deltaCg: number,
    baselineCg: number,
    baseRepMin: number,
    baseRepMax: number,
    repCap = DEFAULT_PHYSIOLOGICAL_REP_CAP,
  ): {
    relJumpPm: number;
    repBonus: number;
    effectiveRepMax: number;
    maxJumpPm: number;
    strategy: StepUpgradeStrategy;
  } {
    const cleanMin = Math.max(1, Math.trunc(baseRepMin));
    const cleanMax = Math.max(cleanMin, Math.trunc(baseRepMax));
    const cleanCap = Math.max(cleanMax, Math.trunc(repCap));
    if (deltaCg <= 0 || baselineCg <= 0) {
      return {
        relJumpPm: 0,
        repBonus: 0,
        effectiveRepMax: cleanMax,
        maxJumpPm: 100,
        strategy: "direct",
      };
    }

    const relJumpPm = Math.floor((deltaCg * 1000) / baselineCg);

    // Tier 0: <= 10% (exact integer cross-multiplication)
    if (deltaCg * 1000 <= 100 * baselineCg) {
      return {
        relJumpPm,
        repBonus: 0,
        effectiveRepMax: cleanMax,
        maxJumpPm: 100,
        strategy: "direct",
      };
    }

    // Tier 1: (10%, 25%] -> +2 reps (clamped to repCap), direct upgrade
    if (deltaCg * 1000 <= 250 * baselineCg) {
      const effectiveRepMax = Math.min(cleanCap, cleanMax + 2);
      return {
        relJumpPm,
        repBonus: effectiveRepMax - cleanMax,
        effectiveRepMax,
        maxJumpPm: 250,
        strategy: "direct",
      };
    }

    // Tier 2: (25%, 50%] -> analytical rep trigger so Set 1 after jump still lands >= repMin @ RIR 1
    // ceil(((baselineCg + deltaCg) * (30 + repMin + 1)) / baselineCg) - 32
    if (deltaCg * 1000 <= 500 * baselineCg) {
      const numer = (baselineCg + deltaCg) * (30 + cleanMin + 1);
      const ceilRatio = Math.floor((numer + baselineCg - 1) / baselineCg);
      const analytical = ceilRatio > 32 ? ceilRatio - 32 : cleanMax;
      const needed = Math.max(cleanMax + 4, analytical);
      if (needed <= cleanCap) {
        const strategy: StepUpgradeStrategy =
          deltaCg * 1000 <= 350 * baselineCg ? "direct" : "ladder_first_set";
        return {
          relJumpPm,
          repBonus: needed - cleanMax,
          effectiveRepMax: needed,
          maxJumpPm: 500,
          strategy,
        };
      }
      return {
        relJumpPm,
        repBonus: cleanCap - cleanMax,
        effectiveRepMax: cleanCap,
        maxJumpPm: 100,
        strategy: "intensify_or_swap",
      };
    }

    // Tier 3: > 50% -> physiological cap, never climb to 200 reps; suggest micro-load / tempo / cable variant
    return {
      relJumpPm,
      repBonus: cleanCap - cleanMax,
      effectiveRepMax: cleanCap,
      maxJumpPm: 100,
      strategy: "intensify_or_swap",
    };
  }

  /** Вычисляет следующий доступный физический шаг вверх (усложнение нагрузки) без лимита скачка. */
  static nextHarderCandidateKg(
    currentLoadKg: number,
    loadMode: E1RMLoadMode,
    inv: ProgressionInventory,
    options?: { stepOverrideKg?: number; upRoundMode?: "ceil" | "nearest" },
  ): number {
    if (loadMode === "bodyweight" || loadMode === "legacy_unspecified") return currentLoadKg;
    const isAssisted = loadMode === "assisted_bodyweight";
    const step =
      options?.stepOverrideKg !== undefined && options.stepOverrideKg > 0
        ? options.stepOverrideKg
        : equipmentStepKg(currentLoadKg, loadMode, inv);
    if (isAssisted) {
      if (currentLoadKg <= 0) return 0;
      if (options?.stepOverrideKg !== undefined && options.stepOverrideKg > 0) {
        return Math.max(0, Math.round((currentLoadKg - step) * 100) / 100);
      }
      const next = roundToEquipment(Math.max(0, currentLoadKg - step), loadMode, inv, "floor");
      return next < currentLoadKg ? next : currentLoadKg;
    }
    if (options?.stepOverrideKg !== undefined && options.stepOverrideKg > 0) {
      return Math.round((currentLoadKg + step) * 100) / 100;
    }
    if (loadMode === "per_implement" && inv.dumbbellStepsKg?.length) {
      const sorted = [...inv.dumbbellStepsKg].sort((a, b) => a - b);
      const found = sorted.find((v) => v > currentLoadKg + 1e-6);
      return found ?? currentLoadKg;
    }
    const mode = options?.upRoundMode ?? "ceil";
    const next = roundToEquipment(Math.max(0, currentLoadKg + step), loadMode, inv, mode);
    return next > currentLoadKg ? next : currentLoadKg;
  }

  static resolve(input: StepPolicyInput): StepPolicyResult {
    const inv = input.inventory ?? toProgressionInventory();
    const cleanMin = Math.max(1, Math.round(input.baseRepMin));
    const cleanMax = Math.max(cleanMin, Math.round(input.baseRepMax));
    const repCap = Math.max(cleanMax, Math.round(input.repCap ?? DEFAULT_PHYSIOLOGICAL_REP_CAP));
    const current = Math.max(0, Number.isFinite(input.currentLoadKg) ? input.currentLoadKg : 0);
    const isAssisted = input.loadMode === "assisted_bodyweight";
    const isAdded = input.loadMode === "added_bodyweight";

    const candidateLoadKg = EquipmentStepPolicy.nextHarderCandidateKg(current, input.loadMode, inv, {
      stepOverrideKg: input.stepOverrideKg,
      upRoundMode: input.upRoundMode,
    });

    const hasBw = input.bodyMassKg !== undefined && Number.isFinite(input.bodyMassKg) && input.bodyMassKg > 0;
    let baselineKg = 0;
    if (isAssisted) {
      baselineKg = hasBw ? Math.max(0, input.bodyMassKg! - current) : 0;
    } else if (isAdded) {
      baselineKg = hasBw ? input.bodyMassKg! + current : 0;
    } else if (
      input.loadMode === "total_external" ||
      input.loadMode === "per_implement" ||
      input.loadMode === "machine_stack"
    ) {
      baselineKg = current;
    }

    const currentCg = Math.round(current * 100);
    const candidateCg = Math.round(candidateLoadKg * 100);
    const deltaCg = Math.abs(candidateCg - currentCg);
    const baselineCg = Math.round(baselineKg * 100);

    // No physical step exists (e.g., max dumbbell in rack, bodyweight, or assisted already at 0)
    if (deltaCg === 0) {
      return {
        candidateLoadKg: current,
        effectiveBaselineKg: baselineKg,
        relJumpPm: 0,
        relJump: 0,
        repBonus: 0,
        effectiveRepMax: cleanMax,
        repCap,
        maxJumpPm: 100,
        maxJumpRatio: 0.1,
        strategy: "intensify_or_swap",
        canStepUp: false,
      };
    }

    // Bodyweight-based modes without bodyMassKg:
    // - in strict mode (DUP v2), never fabricate bodyweight -> block weight bump safely
    // - in legacy non-v2 DDP (ProgressionEngine without bodyMassKg), allow standard 1-step progression with 0 relJump
    if ((isAssisted || isAdded) && baselineCg <= 0) {
      if (input.requireBodyMass) {
        return {
          candidateLoadKg: current,
          effectiveBaselineKg: 0,
          relJumpPm: 0,
          relJump: 0,
          repBonus: 0,
          effectiveRepMax: cleanMax,
          repCap,
          maxJumpPm: 100,
          maxJumpRatio: 0.1,
          strategy: "intensify_or_swap",
          canStepUp: false,
        };
      }
      return {
        candidateLoadKg,
        effectiveBaselineKg: 0,
        relJumpPm: 0,
        relJump: 0,
        repBonus: 0,
        effectiveRepMax: cleanMax,
        repCap,
        maxJumpPm: 100,
        maxJumpRatio: 0.1,
        strategy: "direct",
        canStepUp: true,
      };
    }

    const tier = EquipmentStepPolicy.classifyJumpCg(deltaCg, baselineCg, cleanMin, cleanMax, repCap);
    const canStepUp =
      tier.strategy !== "intensify_or_swap" && deltaCg * 1000 <= tier.maxJumpPm * baselineCg;
    return {
      candidateLoadKg,
      effectiveBaselineKg: baselineKg,
      relJumpPm: tier.relJumpPm,
      relJump: baselineKg > 0 ? Math.abs(candidateLoadKg - current) / baselineKg : 0,
      repBonus: tier.repBonus,
      effectiveRepMax: tier.effectiveRepMax,
      repCap,
      maxJumpPm: tier.maxJumpPm,
      maxJumpRatio: tier.maxJumpPm / 1000,
      strategy: tier.strategy,
      canStepUp,
    };
  }
}
