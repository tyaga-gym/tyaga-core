import type { E1RMLoadMode } from "./OneRepMaxFormulas";
import {
  equipmentStepKg,
  roundDownToEquipment,
  roundToEquipment,
  toProgressionInventory,
  type ProgressionInventory,
} from "./ProgressionEngine";

export type PreSessionReadiness = "normal" | "worse" | "hard";

export interface PreSessionAdjustmentResult {
  weightMultiplier: number;
  adjustedWeight: number;
  targetSetsCount: number;
  targetRirFloor: number | null;
}

export interface IntraSessionInput {
  exerciseId: string;
  isCompoundAxial: boolean;
  loadMode?: E1RMLoadMode;
  bodyMassKg?: number;
  plannedWeight: number;
  targetReps: number;
  targetRIR: number;
  actualReps: number;
  actualRIR: number | null;
  remainingSetsCount: number;
  inventory?: ProgressionInventory;
}

export interface IntraSessionAdjustment {
  shouldNotify: boolean;
  status: "high_performance" | "deadzone" | "fatigued" | "severe_drop";
  deviation: number;
  adjustedWeight: number;
  loadDropPct: number;
  repCap: number | null;
  dropLastSet: boolean;
  messageShort: string;
}

/**
 * Модуль 3: Внутритренировочная авторегуляция.
 * 1) Дифференцированная предтренировочная коррекция (осевая база vs подсобка/изоляция).
 * 2) Реакция на 1-й рабочий / топ-сет в реальном времени с мёртвой зоной тишины [-1.0 .. +2.5)
 *    и правилом Stop-Set при критической просадке.
 */
export class IntraSessionAutoregulator {
  private static assistedIncreaseTarget(
    plannedWeight: number,
    bodyMassKg: number | undefined,
    netMultiplier: number,
    loadMode: E1RMLoadMode,
    inv: ProgressionInventory,
    step: number,
  ): number {
    if (bodyMassKg !== undefined && Number.isFinite(bodyMassKg) && bodyMassKg > 0) {
      const net = Math.max(0, bodyMassKg - plannedWeight);
      const scaledAssist = Math.max(0, bodyMassKg - net * netMultiplier);
      return roundToEquipment(Math.max(plannedWeight + step, scaledAssist), loadMode, inv, "ceil");
    }
    return roundToEquipment(plannedWeight + step, loadMode, inv, "ceil");
  }

  private static forcedEquipmentDrop(
    plannedWeight: number,
    candidateWeight: number,
    step: number,
    loadMode: E1RMLoadMode,
    inv: ProgressionInventory,
  ): { weight: number; capped: boolean } {
    if (plannedWeight <= 0 || candidateWeight < plannedWeight) {
      return { weight: candidateWeight, capped: false };
    }
    const forcedDrop = roundDownToEquipment(
      Math.max(0, plannedWeight - step),
      plannedWeight,
      loadMode,
      inv,
      "floor",
    );
    return forcedDrop < plannedWeight
      ? { weight: forcedDrop, capped: false }
      : { weight: plannedWeight, capped: true };
  }

  /** 1. Предтренировочный модификатор готовности с учётом типа движения и инвентаря. */
  static preSessionAdjustment(params: {
    status: PreSessionReadiness;
    isCompoundAxial: boolean;
    plannedWeight: number;
    plannedSetsCount: number;
    loadMode: E1RMLoadMode;
    bodyMassKg?: number;
    inventory?: ProgressionInventory;
  }): PreSessionAdjustmentResult {
    const inv = params.inventory ?? toProgressionInventory();
    if (params.status === "normal") {
      return {
        weightMultiplier: 1.0,
        adjustedWeight: params.plannedWeight,
        targetSetsCount: params.plannedSetsCount,
        targetRirFloor: null,
      };
    }

    const weightMultiplier =
      params.status === "worse"
        ? params.isCompoundAxial
          ? 0.95
          : 0.975
        : params.isCompoundAxial
          ? 0.9
          : 0.95;

    const step = equipmentStepKg(params.plannedWeight, params.loadMode, inv);
    const adjustedWeight =
      params.loadMode === "assisted_bodyweight"
        ? IntraSessionAutoregulator.assistedIncreaseTarget(
            params.plannedWeight,
            params.bodyMassKg,
            weightMultiplier,
            params.loadMode,
            inv,
            step,
          )
        : params.plannedWeight > 0
          ? roundDownToEquipment(
              params.plannedWeight * weightMultiplier,
              params.plannedWeight,
              params.loadMode,
              inv,
              "floor",
            )
          : params.plannedWeight;

    const targetSetsCount =
      params.status === "hard" && params.plannedSetsCount >= 3
        ? Math.max(2, Math.min(params.plannedSetsCount - 1, Math.round(params.plannedSetsCount * 0.75)))
        : params.plannedSetsCount;

    return {
      weightMultiplier,
      adjustedWeight,
      targetSetsCount,
      targetRirFloor: params.status === "worse" ? 2 : 3,
    };
  }

  /** 2. Автокоррекция оставшихся подходов после выполнения 1-го рабочего или топ-сета. */
  static evaluate(input: IntraSessionInput): IntraSessionAdjustment {
    const inv = input.inventory ?? toProgressionInventory();
    const loadMode: E1RMLoadMode = input.loadMode ?? "total_external";
    const deltaReps = input.actualReps - input.targetReps;
    const effectiveRir =
      input.actualRIR === null && input.actualReps < input.targetReps
        ? Math.min(input.targetRIR, 0.5)
        : input.actualRIR;
    const deltaRir = (effectiveRir ?? input.targetRIR) - input.targetRIR;
    const deviation = Math.round((deltaReps + deltaRir) * 100) / 100;

    // Если оставшихся подходов нет — тишина
    if (input.remainingSetsCount <= 0) {
      return {
        shouldNotify: false,
        status: "deadzone",
        deviation,
        adjustedWeight: input.plannedWeight,
        loadDropPct: 0,
        repCap: null,
        dropLastSet: false,
        messageShort: "",
      };
    }

    // Пороги масштабируются на многоповторке (>10 повт.), сохраняя [-1.0 .. +2.5) на базе
    const repScale = input.targetReps > 10 ? Math.sqrt(input.targetReps / 10) : 1;
    const deadLow = -1.0 * repScale;
    const deadHigh = 2.5 * repScale;
    const severeCut = -2.5 * repScale;

    if (deviation >= deadLow && deviation < deadHigh) {
      return {
        shouldNotify: false,
        status: "deadzone",
        deviation,
        adjustedWeight: input.plannedWeight,
        loadDropPct: 0,
        repCap: null,
        dropLastSet: false,
        messageShort: "",
      };
    }

    const step = equipmentStepKg(input.plannedWeight, loadMode, inv);
    const isAssisted = loadMode === "assisted_bodyweight";
    const hasBw = isAssisted && input.bodyMassKg !== undefined && Number.isFinite(input.bodyMassKg) && input.bodyMassKg > 0;

    // High Performance: deviation >= deadHigh (+2.5 * repScale)
    if (deviation >= deadHigh) {
      if (isAssisted) {
        const net = hasBw ? Math.max(0, input.bodyMassKg! - input.plannedWeight) : 0;
        const rawTarget = hasBw ? Math.max(0, input.bodyMassKg! - net * 1.025) : Math.max(0, input.plannedWeight - step);
        const nextAssist =
          input.plannedWeight > 0
            ? roundToEquipment(Math.min(Math.max(0, input.plannedWeight - step), rawTarget), loadMode, inv, "floor")
            : 0;
        const lowered = nextAssist < input.plannedWeight;
        return {
          shouldNotify: true,
          status: "high_performance",
          deviation,
          adjustedWeight: nextAssist,
          loadDropPct: lowered ? 0.025 : 0,
          repCap: null,
          dropLastSet: false,
          messageShort: lowered
            ? `Идёт легко: можно снизить помощь до ${nextAssist} кг на оставшиеся ${input.remainingSetsCount}`
            : "Идёт легко: можешь добавить +1–2 повтора с тем же весом",
        };
      }
      const relStep = input.plannedWeight > 0 ? step / input.plannedWeight : 1;
      const canBump = input.plannedWeight > 0 && relStep <= 0.05;
      const nextWeight = canBump
        ? roundToEquipment(input.plannedWeight * 1.025, loadMode, inv, "ceil")
        : input.plannedWeight;
      const bumped = nextWeight > input.plannedWeight;
      return {
        shouldNotify: true,
        status: "high_performance",
        deviation,
        adjustedWeight: nextWeight,
        loadDropPct: bumped ? 0.025 : 0,
        repCap: null,
        dropLastSet: false,
        messageShort: bumped
          ? `Идёт легко: можно поднять до ${nextWeight} кг (+2,5 %) на оставшиеся ${input.remainingSetsCount}`
          : "Идёт легко: можешь добавить +1–2 повтора с тем же весом",
      };
    }

    const assistedDropTarget = (pct: number) =>
      IntraSessionAutoregulator.assistedIncreaseTarget(
        input.plannedWeight,
        input.bodyMassKg,
        1 + pct,
        loadMode,
        inv,
        step,
      );

    // Критическая просадка: deviation <= severeCut (-2.5 * repScale)
    if (deviation <= severeCut) {
      const pct = input.isCompoundAxial ? -0.1 : -0.075;
      let nextWeight = isAssisted
        ? assistedDropTarget(pct)
        : input.plannedWeight > 0
          ? roundDownToEquipment(input.plannedWeight * (1 + pct), input.plannedWeight, loadMode, inv, "nearest")
          : input.plannedWeight;
      let repCap: number | null = Math.max(1, input.targetReps - 1);

      if (!isAssisted) {
        const drop = IntraSessionAutoregulator.forcedEquipmentDrop(input.plannedWeight, nextWeight, step, loadMode, inv);
        nextWeight = drop.weight;
        if (drop.capped) repCap = Math.max(1, input.targetReps - 2);
      }

      // Stop-Set Rule: убираем последний подход только если останется минимум 1 оставшийся (итого ≥2 рабочих с уже сделанным)
      const dropLastSet = input.remainingSetsCount >= 2;
      const setsAfterDrop = dropLastSet ? input.remainingSetsCount - 1 : input.remainingSetsCount;
      const pctLabel = Math.round(Math.abs(pct) * 100);
      const dropText = dropLastSet ? ` и убрать 1 подход (останется ${setsAfterDrop})` : "";

      return {
        shouldNotify: true,
        status: "severe_drop",
        deviation,
        adjustedWeight: nextWeight,
        loadDropPct: pct,
        repCap,
        dropLastSet,
        messageShort: isAssisted
          ? `Высокая усталость: увеличить помощь до ${nextWeight} кг${dropText}`
          : nextWeight < input.plannedWeight
            ? `Высокая усталость: снизить до ${nextWeight} кг (−${pctLabel} %)${dropText}`
            : `Высокая усталость: стоп на ${repCap} повт. (RIR 2)${dropText}`,
      };
    }

    // Умеренная просадка (fatigued): снижаем вес БЕЗ одновременного урезания повторов;
    // repCap вводим только если шаг оборудования не позволяет снизить вес.
    const pct = -0.05;
    let nextWeight = isAssisted
      ? assistedDropTarget(pct)
      : input.plannedWeight > 0
        ? roundDownToEquipment(input.plannedWeight * (1 + pct), input.plannedWeight, loadMode, inv, "nearest")
        : input.plannedWeight;
    let repCap: number | null = null;

    if (!isAssisted) {
      const drop = IntraSessionAutoregulator.forcedEquipmentDrop(input.plannedWeight, nextWeight, step, loadMode, inv);
      nextWeight = drop.weight;
      if (drop.capped) repCap = Math.max(1, input.targetReps - 1);
    } else if (nextWeight <= input.plannedWeight) {
      repCap = Math.max(1, input.targetReps - 1);
    }

    return {
      shouldNotify: true,
      status: "fatigued",
      deviation,
      adjustedWeight: nextWeight,
      loadDropPct: pct,
      repCap,
      dropLastSet: false,
      messageShort: isAssisted
        ? repCap !== null
          ? `Усталость: держи потолок ${repCap} повт. на оставшиеся ${input.remainingSetsCount}`
          : `Усталость: увеличить помощь до ${nextWeight} кг на оставшиеся ${input.remainingSetsCount}`
        : nextWeight < input.plannedWeight
          ? `Усталость: снизить оставшиеся ${input.remainingSetsCount} до ${nextWeight} кг (−5 %)`
          : `Усталость: держи потолок ${repCap} повт. на оставшиеся ${input.remainingSetsCount}`,
    };
  }
}
