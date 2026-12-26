import type { Exercise } from "../lib/types";

export type E1RMLoadMode =
  | "total_external"
  | "per_implement"
  | "machine_stack"
  | "bodyweight"
  | "added_bodyweight"
  | "assisted_bodyweight"
  | "legacy_unspecified";

export interface E1RMInput {
  weight: number;
  reps: number;
  rir: number | null;
  loadMode: E1RMLoadMode;
  implementCount?: number;
  currentBodyweightKg?: number;
  assistanceKg?: number;
  isWarmup: boolean;
  e1rmEligible: boolean;
  /** Optional exercise metadata for biomechanical k_bm scaling on bodyweight movements. */
  exerciseId?: string;
  familyId?: string;
  bodyweightFactor?: number;
  /** Optional rest-quality weight c_rest in [0..1] from SessionTelemetry. */
  restConfidence?: number;
  /** Maximum effective reps allowed for trend inclusion (default 15; PR/S1 callers may pass 12). */
  maxEffectiveReps?: number;
}

export interface E1RMResult {
  e1rm: number;
  effectiveWeight: number;
  effectiveReps: number;
  confidence: number;
  isFallbackRIR: boolean;
  isExcludedFromTrend: boolean;
}

/**
 * Канонический движок расчёта 1ПМ и оценки усилия (tyaga-core v3):
 * - Основная кривая: Anchored Exponential `ret(n) = 39.0 + 61.0 * exp(-0.0635 * (n - 1))`,
 *   гарантирующая строгие 100.0% на сингле (`100 кг × 1 @ RIR 0 === 100.0`) без скачков.
 * - Потолок тренда `effectiveReps <= 15`, без искусственного сжатия RIR > 3 (гашение через cRir).
 * - Классическая `epley` сохранена для обратной совместимости и экспорта.
 */
export class OneRepMaxFormulas {
  static readonly PRIMARY = "AnchoredExp" as const;

  /** Доля перемещаемой массы тела k_bm (Suprak 2011 / биомеханические дефолты). */
  static bodyweightLoadFactor(exerciseId?: string, familyId?: string): number {
    const id = (exerciseId ?? "").toLowerCase();
    const fam = (familyId ?? "").toLowerCase();
    if (id.includes("knee-pushup") || id.includes("pushup-knee")) return 0.58;
    if (id.includes("incline-pushup") || id.includes("pushup-incline")) return 0.5;
    if (id.includes("decline-pushup") || id.includes("pushup-decline")) return 0.73;
    if (id.includes("pushup") || id.includes("push-up") || fam === "pushup") return 0.72;
    if (id.includes("inverted-row") || id.includes("australian")) return 0.62;
    if (
      id.includes("pistol") ||
      id.includes("bulgarian") ||
      id.includes("split-squat") ||
      id.includes("lunge")
    ) {
      return 0.85;
    }
    return 1.0;
  }

  /** Вычисляет эффективную механическую нагрузку W_eff с учётом тренда массы тела и k_bm. */
  static effectiveLoadKg(params: {
    weight: number;
    loadMode: E1RMLoadMode;
    implementCount?: number;
    bodyweightTrendKg?: number;
    assistanceKg?: number;
    exerciseId?: string;
    familyId?: string;
    bodyweightFactor?: number;
  }): number | null {
    const { weight, loadMode } = params;
    if (!Number.isFinite(weight) || weight < 0) return null;
    const bw = params.bodyweightTrendKg;
    const kBm =
      params.bodyweightFactor !== undefined && Number.isFinite(params.bodyweightFactor) && params.bodyweightFactor > 0
        ? params.bodyweightFactor
        : OneRepMaxFormulas.bodyweightLoadFactor(params.exerciseId, params.familyId);

    switch (loadMode) {
      case "total_external":
      case "machine_stack":
        return weight > 0 ? weight : null;
      case "per_implement":
        return weight > 0 ? weight * Math.max(1, params.implementCount ?? 2) : null;
      case "bodyweight":
        return bw !== undefined && Number.isFinite(bw) && bw > 0
          ? Math.max(5, kBm * bw)
          : null;
      case "added_bodyweight":
        return bw !== undefined && Number.isFinite(bw) && bw > 0
          ? Math.max(5, kBm * bw + weight)
          : null;
      case "assisted_bodyweight": {
        if (bw === undefined || !Number.isFinite(bw) || bw <= 0) return null;
        const assist = params.assistanceKg ?? weight;
        if (!Number.isFinite(assist) || assist < 0) return null;
        const net = kBm * bw - assist;
        return net > 0 ? Math.max(5, net) : null;
      }
      default:
        return null;
    }
  }

  /**
   * Каноническая Anchored Exponential кривая удержания 1ПМ:
   * `ret(n) = 39.0 + 61.0 * exp(-0.0635 * (n - 1))`.
   * Даёт ровно 100.0% при `n = 1` и ошибку <= 0.6% в диапазоне 1–20RM.
   */
  static anchoredRetention(reps: number): number {
    const n = Math.max(1, reps);
    return 39.0 + 61.0 * Math.exp(-0.0635 * (n - 1));
  }

  static anchoredE1rm(weight: number, reps: number): number {
    if (!Number.isFinite(weight) || weight <= 0 || !Number.isFinite(reps) || reps < 1) return 0;
    if (reps === 1) return weight;
    return (weight * 100) / OneRepMaxFormulas.anchoredRetention(reps);
  }

  /** Аллометрическая относительная сила `e1RM / BW^(2/3)` (Vanderburgh 1995/1999). */
  static allometricStrength(e1rmKg: number, bwTrendKg: number | null | undefined): number | null {
    if (
      !Number.isFinite(e1rmKg) ||
      e1rmKg <= 0 ||
      bwTrendKg === null ||
      bwTrendKg === undefined ||
      !Number.isFinite(bwTrendKg) ||
      bwTrendKg <= 0
    ) {
      return null;
    }
    return Math.round((e1rmKg / Math.pow(bwTrendKg, 2 / 3)) * 100) / 100;
  }

  /**
   * Канонический RIR-нормализованный расчёт e1RM и доверительного веса (tyaga-core v3).
   * - Anchored Exponential без бага анкеровки на сингле (`n = 1`).
   * - Неизвестный RIR не фабрикует запас (cRir = 0.50).
   * - Без сжатия `0.75*(rir-3)`: уверенность резко падает при RIR >= 4 (`cRir(4) = 0.25`, `cRir(5+) = 0`).
   * - Потолок тренда `effectiveReps <= 15` (или `maxEffectiveReps`).
   */
  static estimateV2(input: E1RMInput): E1RMResult {
    const empty: E1RMResult = {
      e1rm: 0,
      effectiveWeight: 0,
      effectiveReps: 0,
      confidence: 0,
      isFallbackRIR: false,
      isExcludedFromTrend: true,
    };
    if (
      input.isWarmup ||
      !input.e1rmEligible ||
      !Number.isFinite(input.reps) ||
      input.reps <= 0 ||
      !Number.isFinite(input.weight) ||
      input.weight < 0
    ) {
      return empty;
    }

    const effectiveWeight = OneRepMaxFormulas.effectiveLoadKg({
      weight: input.weight,
      loadMode: input.loadMode,
      implementCount: input.implementCount,
      bodyweightTrendKg: input.currentBodyweightKg,
      assistanceKg: input.assistanceKg,
      exerciseId: input.exerciseId,
      familyId: input.familyId,
      bodyweightFactor: input.bodyweightFactor,
    });

    if (effectiveWeight === null || !Number.isFinite(effectiveWeight) || effectiveWeight <= 0) {
      return empty;
    }

    const isFallbackRIR = input.rir === null || !Number.isFinite(input.rir);
    const clampedRawRir = isFallbackRIR ? null : Math.max(0, Math.min(10, input.rir!));
    const effectiveReps = Math.round((input.reps + (clampedRawRir ?? 0)) * 100) / 100;
    const cap = input.maxEffectiveReps ?? 15;
    const cRir = isFallbackRIR
      ? 0.5
      : clampedRawRir! <= 2
        ? 1.0
        : clampedRawRir! <= 3
          ? 0.85
          : clampedRawRir! <= 4
            ? 0.25
            : 0.0;

    const isExcludedFromTrend = effectiveReps > cap || cRir === 0;
    const rawE1rm = isExcludedFromTrend ? 0 : OneRepMaxFormulas.anchoredE1rm(effectiveWeight, effectiveReps);

    const cBase =
      input.reps <= 6 ? 1.0 : input.reps <= 10 ? 0.85 : input.reps <= 15 ? 0.6 : 0.25;
    const cRest =
      input.restConfidence !== undefined && Number.isFinite(input.restConfidence)
        ? Math.max(0, Math.min(1, input.restConfidence))
        : 1.0;

    const confidence = isExcludedFromTrend
      ? 0
      : Math.max(0.05, Math.min(1.0, Math.round(cBase * cRir * cRest * 1000) / 1000));

    return {
      e1rm: isExcludedFromTrend ? 0 : OneRepMaxFormulas.round(rawE1rm),
      effectiveWeight: OneRepMaxFormulas.round(effectiveWeight),
      effectiveReps,
      confidence,
      isFallbackRIR,
      isExcludedFromTrend,
    };
  }

  /** Каноническая гладкая кривая (Anchored Exponential, 100.0% на 1 повторении). */
  static smoothE1rm(weight: number, reps: number): number {
    return OneRepMaxFormulas.anchoredE1rm(weight, reps);
  }

  /** Эпли без округления (сохранена для обратной совместимости/экспорта; 1 повтор = сам вес). */
  static epley(weight: number, reps: number): number {
    return reps === 1 ? weight : weight * (1 + reps / 30);
  }
  static brzycki(weight: number, reps: number): number {
    return reps === 1 ? weight : reps < 37 ? weight * (36 / (37 - reps)) : OneRepMaxFormulas.epley(weight, reps);
  }
  static lombardi(weight: number, reps: number): number {
    return reps === 1 ? weight : weight * Math.pow(reps, 0.1);
  }
  /**
   * Потенциальный 1ПМ с поправкой на RIR (запас повторений, модель Helms / Zourdos):
   * effectiveReps = reps + rir. При rir === 0 совпадает с базовой формулой.
   * Ограничено диапазоном rir 0..6 и effectiveReps <= 15.
   */
  static rirAdjustedEpley(weight: number, reps: number, rir: number | null): number | null {
    if (!Number.isFinite(weight) || weight <= 0 || !Number.isFinite(reps) || reps < 1) return null;
    if (rir === null || !Number.isFinite(rir) || rir < 0) return reps <= 12 ? OneRepMaxFormulas.epley(weight, reps) : null;
    if (rir > 6) return null;
    const effectiveReps = reps + rir;
    if (effectiveReps > 15) return null;
    return OneRepMaxFormulas.epley(weight, effectiveReps);
  }

  /** RIR-корректированный 1ПМ по канонической Anchored Exponential кривой (потолок effectiveReps <= 15). */
  static rirAdjustedAnchored(weight: number, reps: number, rir: number | null, maxEffectiveReps = 15): number | null {
    if (!Number.isFinite(weight) || weight <= 0 || !Number.isFinite(reps) || reps < 1) return null;
    if (rir === null || !Number.isFinite(rir) || rir < 0) {
      return reps <= Math.min(12, maxEffectiveReps) ? OneRepMaxFormulas.anchoredE1rm(weight, reps) : null;
    }
    if (rir > 4) return null;
    const effectiveReps = reps + rir;
    if (effectiveReps > maxEffectiveReps) return null;
    return OneRepMaxFormulas.anchoredE1rm(weight, effectiveReps);
  }

  /**
   * Расчётный 1ПМ с уровнем уверенности по диапазону эффективных повторений (reps + RIR):
   * - 1–5 повт.: high
   * - 6–10 повт.: moderate
   * - 11–15 повт.: low
   * - >15 повт.: null
   */
  static e1rmWithConfidence(
    weight: number,
    reps: number,
    rir: number | null = null,
  ): { value: number; confidence: "high" | "moderate" | "low"; effectiveReps: number } | null {
    if (!Number.isFinite(weight) || weight <= 0 || !Number.isFinite(reps) || reps < 1) return null;
    const hasRir = rir !== null && Number.isFinite(rir) && rir >= 0;
    if (hasRir && rir! > 4) return null;
    const effectiveReps = hasRir ? reps + rir! : reps;
    if (effectiveReps > 15) return null;
    const value = OneRepMaxFormulas.round(OneRepMaxFormulas.anchoredE1rm(weight, effectiveReps));
    const confidence: "high" | "moderate" | "low" =
      effectiveReps <= 5 ? "high" : effectiveReps <= 10 ? "moderate" : "low";
    return { value, confidence, effectiveReps };
  }

  /**
   * Вклад одного рабочего подхода в гипертрофический стимул и локальную/системную усталость.
   * Исправление v3: штраф ×1.15 для <=4 повт. применяется ТОЛЬКО при RIR <= 1 (субмаксимальные синглы
   * на RIR 2–3 не несут двойного метаболического штрафа сверх axialLoadMultiplier).
   */
  static setEffortProfile(reps: number, rir: number | null): {
    stimulus: number;
    fatigue: number;
    repZone: "strength" | "hypertrophy" | "endurance";
  } {
    const repZone = reps <= 5 ? "strength" : reps <= 15 ? "hypertrophy" : "endurance";
    const repFactor = reps >= 5 && reps <= 30 ? 1 : reps < 5 ? 0.75 : 0.65;
    let rirStimulus = 0.9;
    let rirFatigue = 1.0;
    if (rir !== null && Number.isFinite(rir)) {
      if (rir <= 0) {
        rirStimulus = 1.0;
        rirFatigue = 1.35;
      } else if (rir <= 1) {
        rirStimulus = 1.0;
        rirFatigue = 1.15;
      } else if (rir <= 2) {
        rirStimulus = 0.95;
        rirFatigue = 1.0;
      } else if (rir <= 3) {
        rirStimulus = 0.85;
        rirFatigue = 0.85;
      } else if (rir <= 4) {
        rirStimulus = 0.65;
        rirFatigue = 0.65;
      } else {
        rirStimulus = 0.35;
        rirFatigue = 0.45;
      }
    }
    const heavyMaximalFactor = reps <= 4 && rir !== null && Number.isFinite(rir) && rir <= 1 ? 1.15 : 1.0;
    return {
      stimulus: Math.round(repFactor * rirStimulus * 100) / 100,
      fatigue: Math.round(rirFatigue * heavyMaximalFactor * 100) / 100,
      repZone,
    };
  }

  /** Извлекает канонический k_bm для объекта Exercise. */
  static exerciseBodyweightFactor(exercise: Exercise | undefined): number {
    return OneRepMaxFormulas.bodyweightLoadFactor(exercise?.id, exercise?.familyId);
  }

  /** До 0,1 кг. */
  static round(value: number): number {
    return Math.round(value * 10) / 10;
  }
}
