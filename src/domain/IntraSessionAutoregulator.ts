import type { ExerciseTier, RestClass } from "../lib/types";
import type { E1RMLoadMode } from "./OneRepMaxFormulas";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";
import {
  equipmentStepKg,
  roundDownToEquipment,
  roundToEquipment,
  toProgressionInventory,
  type ProgressionInventory,
} from "./ProgressionEngine";
import { SessionTelemetry } from "./SessionTelemetry";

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
  /** v3 rest-aware & multi-set fields (optional — preserves legacy callers when omitted). */
  tier?: ExerciseTier;
  setNumber?: number; // 1..N
  baseWeight?: number;
  baseReps?: number;
  baseRIR?: number | null;
  prevRIR?: number | null;
  actualRestSec?: number | null;
  plannedRestSec?: number;
  restClass?: RestClass;
  /** Number of consecutive underperforming normal-rest sets (for k>=2 hysteresis). */
  consecutiveFatigueDrops?: number;
  /** Active joint pain severity >= 1 blocks load increases. */
  hasJointPain?: boolean;
  /** Superset / circuit mode disables short systemic rest penalties. */
  isCircuit?: boolean;
}

export interface IntraSessionAdjustment {
  shouldNotify: boolean;
  status:
    | "high_performance"
    | "deadzone"
    | "fatigued"
    | "severe_drop"
    | "short_rest"
    | "super_long_guard"
    | "cold_gap";
  deviation: number;
  /** Relative `% Δe1RM` deviation (v3 invariant scale). */
  deltaE1rmPct?: number;
  adjustedWeight: number;
  loadDropPct: number;
  repCap: number | null;
  dropLastSet: boolean;
  /** Suggested extra rest seconds (rounded to 15s) when rest was short or on 1st k>=2 fatigue hit. */
  extraRestSec?: number;
  /** Suggested target total rest seconds for the next set. */
  recommendedRestSec?: number;
  /** Alternative compact action when user is short on time ("Спешу"). */
  rushAlternative?: { label: string; adjustedWeight?: number; repCap?: number };
  /** Analytics confidence c_rest in [0..1] for downstream Deload/Plateau weighting. */
  restConfidence?: number;
  messageShort: string;
}

/**
 * Модуль 3: Внутритренировочная авторегуляция (tyaga-core v3).
 * 1) Дифференцированная предтренировочная коррекция (осевая база vs подсобка/изоляция).
 * 2) Побитово-верифицированный `classifyStatus` (сохранён для паритета с `PeriodizationSpec.lean`).
 * 3) Единый rest-aware движок `evaluateV3` для подходов `1..N` в инвариантных `% Δe1RM`:
 *    - при коротком отдыхе (`short`) НЕ предлагает снижать вес и НЕ включает Stop-Set;
 *    - при длинной паузе (`super_long`) защищает от ложного повышения веса (Super-Rest Guard);
 *    - при холодной паузе (`cold_gap`, >12 мин) объясняет остывание/потерю PAPE без штрафа;
 *    - НЕ фабрикует `RIR = 0.5` при `actualRIR === null` (использует расширенную мёртвую зону −4.5%).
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

  /**
   * Бескорневая целочисленная классификация статуса (побитово совпадает с `intraStatusAndStopSet`
   * в `tyaga-verified-core/lean/TyagaVerifier/PeriodizationSpec.lean`).
   */
  static classifyStatus(
    remainingSetsCount: number,
    targetReps: number,
    dev100: number,
  ): { status: "high_performance" | "deadzone" | "fatigued" | "severe_drop"; shouldNotify: boolean; dropLastSet: boolean } {
    if (remainingSetsCount <= 0) {
      return { status: "deadzone", shouldNotify: false, dropLastSet: false };
    }
    const scaleNum = Math.max(10, Math.round(targetReps));
    const lhs = 10 * dev100 * dev100;
    const highCutSq = 250 * 250 * scaleNum;
    const lowCutSq = 100 * 100 * scaleNum;
    if (dev100 >= 0) {
      if (lhs >= highCutSq) {
        return { status: "high_performance", shouldNotify: true, dropLastSet: false };
      }
      return { status: "deadzone", shouldNotify: false, dropLastSet: false };
    }
    if (lhs <= lowCutSq) {
      return { status: "deadzone", shouldNotify: false, dropLastSet: false };
    }
    if (lhs >= highCutSq) {
      return { status: "severe_drop", shouldNotify: true, dropLastSet: remainingSetsCount >= 2 };
    }
    return { status: "fatigued", shouldNotify: true, dropLastSet: false };
  }

  private static formatMMSS(sec: number): string {
    const s = Math.max(0, Math.round(sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  /**
   * Единый rest-aware движок v3 для подходов `1..N` в инвариантных `% Δe1RM` (Блок 1.3).
   */
  static evaluateV3(input: IntraSessionInput): IntraSessionAdjustment {
    const inv = input.inventory ?? toProgressionInventory();
    const loadMode: E1RMLoadMode = input.loadMode ?? "total_external";
    const step = equipmentStepKg(input.plannedWeight, loadMode, inv);
    const isAssisted = loadMode === "assisted_bodyweight";
    const hasBw =
      isAssisted &&
      input.bodyMassKg !== undefined &&
      Number.isFinite(input.bodyMassKg) &&
      input.bodyMassKg > 0;
    const setNumber = Math.max(1, Math.trunc(input.setNumber ?? 1));
    const tier: ExerciseTier = input.tier ?? (input.isCompoundAxial ? "heavy_axial" : "compound");
    const plannedRestSec = input.plannedRestSec ?? (tier === "heavy_axial" ? 195 : tier === "compound" ? 135 : tier === "machine_compound" ? 90 : 75);

    const silent = (
      deltaE1rmPct: number,
      deviation: number,
      restConfidence = 1.0,
    ): IntraSessionAdjustment => ({
      shouldNotify: false,
      status: "deadzone",
      deviation,
      deltaE1rmPct,
      adjustedWeight: input.plannedWeight,
      loadDropPct: 0,
      repCap: null,
      dropLastSet: false,
      restConfidence,
      messageShort: "",
    });

    if (input.remainingSetsCount <= 0) {
      return silent(0, 0, 1.0);
    }

    // 1. Вычисляем % Δe1RM (без фабрикации RIR = 0.5 при actualRIR === null)
    const hasExplicitRir = input.actualRIR !== null && Number.isFinite(input.actualRIR);
    const rirForCompare = hasExplicitRir ? input.actualRIR! : input.targetRIR;
    const baseRir = input.baseRIR ?? input.targetRIR;
    const baseReps = input.baseReps ?? input.targetReps;
    const baseWeight = input.baseWeight ?? input.plannedWeight;

    const effActualLoad =
      isAssisted && hasBw
        ? Math.max(5, input.bodyMassKg! - input.plannedWeight)
        : Math.max(1, input.plannedWeight || 100);
    const effBaseLoad =
      isAssisted && hasBw
        ? Math.max(5, input.bodyMassKg! - baseWeight)
        : Math.max(1, baseWeight || 100);

    const lambdaDecay =
      (input.prevRIR ?? baseRir) <= 0 ? 0.012 : (input.prevRIR ?? baseRir) <= 2 ? 0.007 : 0.003;
    const decayFactor = setNumber > 1 ? 1 - lambdaDecay * (setNumber - 1) : 1;

    const actualE1rm = OneRepMaxFormulas.anchoredE1rm(effActualLoad, Math.max(1, input.actualReps + rirForCompare));
    const expectedE1rm = OneRepMaxFormulas.anchoredE1rm(effBaseLoad, Math.max(1, baseReps + baseRir)) * decayFactor;
    const deltaE1rmPct =
      expectedE1rm > 0 ? Math.round(((actualE1rm - expectedE1rm) / expectedE1rm) * 1000) / 10 : 0;

    const deltaReps = input.actualReps - input.targetReps;
    const deltaRir = hasExplicitRir ? input.actualRIR! - input.targetRIR : 0;
    const deviation = Math.round((deltaReps + deltaRir) * 100) / 100;

    // Пороги мёртвой зоны (при null RIR нижняя граница расширяется до -4.5%, чтобы не фабриковать отказ)
    const lowDeadzonePct = hasExplicitRir ? -2.8 : -4.5;
    const highDeadzonePct = 3.5;

    // 2. Определяем класс отдыха
    const restClass: RestClass =
      input.restClass ??
      (setNumber === 1
        ? "first_set"
        : input.actualRestSec !== undefined && input.actualRestSec !== null
          ? SessionTelemetry.classifyRestClass(input.actualRestSec, plannedRestSec)
          : "unknown");

    // Helper for load reduction
    const assistedDropTarget = (pct: number) =>
      IntraSessionAutoregulator.assistedIncreaseTarget(
        input.plannedWeight,
        input.bodyMassKg,
        1 + pct,
        loadMode,
        inv,
        step,
      );

    const computeReducedLoad = (pct: number, fallbackCapDelta: number) => {
      let nextWeight = isAssisted
        ? assistedDropTarget(pct)
        : input.plannedWeight > 0
          ? roundDownToEquipment(input.plannedWeight * (1 + pct), input.plannedWeight, loadMode, inv, "nearest")
          : input.plannedWeight;
      let repCap: number | null = fallbackCapDelta > 0 ? Math.max(1, input.targetReps - fallbackCapDelta) : null;
      if (!isAssisted) {
        const drop = IntraSessionAutoregulator.forcedEquipmentDrop(input.plannedWeight, nextWeight, step, loadMode, inv);
        nextWeight = drop.weight;
        if (drop.capped) repCap = Math.max(1, input.targetReps - Math.max(1, fallbackCapDelta));
      } else if (nextWeight <= input.plannedWeight) {
        repCap = Math.max(1, input.targetReps - 1);
      }
      return { nextWeight, repCap };
    };

    // 3. Ветка `cold_gap` (> 12 мин) при недоборе: остывание мышц / потеря PAPE — НЕ снижать вес и НЕ Stop-Set
    if (restClass === "cold_gap" && deltaE1rmPct < lowDeadzonePct) {
      return {
        shouldNotify: true,
        status: "cold_gap",
        deviation,
        deltaE1rmPct,
        adjustedWeight: input.plannedWeight,
        loadDropPct: 0,
        repCap: null,
        dropLastSet: false,
        restConfidence: 0.3,
        messageShort:
          "Длинная пауза (>12 мин): спад вероятен из-за остывания мышц. Вес снижать не нужно — продолжай в обычном темпе.",
      };
    }

    // 4. Ветка `short` (r < 0.75) на подходах k >= 2 (отключена для круговых)
    if (restClass === "short" && setNumber >= 2 && !input.isCircuit) {
      if (deltaE1rmPct >= lowDeadzonePct) {
        // Сделал не хуже плана вопреки короткой паузе — отличный сигнал, c_rest = 1.0
        return silent(deltaE1rmPct, deviation, 1.0);
      }

      const actualRest = input.actualRestSec ?? Math.round(plannedRestSec * 0.6);
      const pred = SessionTelemetry.predictRestDrop({
        tier,
        baseReps,
        prevRir: input.prevRIR ?? input.targetRIR,
        setNumber,
        actualRestSec: actualRest,
        plannedRestSec,
      });
      const extraRest = SessionTelemetry.extraRestSuggestionSec(actualRest, plannedRestSec);
      const nextRestTotal = Math.min(600, plannedRestSec + Math.round(extraRest * 0.5));
      const { nextWeight: rushWeight } = computeReducedLoad(-0.05, 0);
      const rushCap = Math.max(1, input.targetReps - 1);
      const isMixedSevere = deltaE1rmPct < pred.expectedE1rmDropPct - 4.0;

      // Даже при критическом провале после короткой паузы: сначала вернуть полный отдых;
      // снижение веса предлагать только при повторе (гистерезис).
      if (isMixedSevere && (input.consecutiveFatigueDrops ?? 0) >= 1) {
        const { nextWeight, repCap } = computeReducedLoad(-0.05, 0);
        return {
          shouldNotify: true,
          status: "short_rest",
          deviation,
          deltaE1rmPct,
          adjustedWeight: nextWeight,
          loadDropPct: -0.05,
          repCap,
          dropLastSet: false,
          extraRestSec: extraRest,
          recommendedRestSec: plannedRestSec + 30,
          restConfidence: 0.45,
          messageShort: `Короткая пауза (${this.formatMMSS(actualRest)}) + накопленная усталость: верни полный отдых (${this.formatMMSS(plannedRestSec + 30)}) или снизь до ${nextWeight} кг.`,
        };
      }

      return {
        shouldNotify: true,
        status: "short_rest",
        deviation,
        deltaE1rmPct,
        adjustedWeight: input.plannedWeight,
        loadDropPct: 0,
        repCap: null,
        dropLastSet: false,
        extraRestSec: extraRest,
        recommendedRestSec: isMixedSevere ? plannedRestSec + 30 : nextRestTotal,
        restConfidence: isMixedSevere ? 0.45 : 0.25,
        rushAlternative:
          rushWeight < input.plannedWeight
            ? { label: `Спешу: ${rushWeight} кг`, adjustedWeight: rushWeight }
            : { label: `Спешу: цель ${rushCap} повт.`, repCap: rushCap },
        messageShort: `Отдых был короче плана (${this.formatMMSS(actualRest)} вместо ${this.formatMMSS(plannedRestSec)}) — вероятно неполное восстановление. Вес оставь, добавь +${extraRest} с к паузе.`,
      };
    }

    // 5. Ветка `super_long` (r > 1.75 до 12 мин) и `cold_gap` (> 12 мин) при высоком результате: Super-Rest Guard
    if ((restClass === "super_long" || restClass === "cold_gap") && deltaE1rmPct > highDeadzonePct) {
      const mins = Math.max(3, Math.round((input.actualRestSec ?? plannedRestSec * 2) / 60));
      return {
        shouldNotify: true,
        status: "super_long_guard",
        deviation,
        deltaE1rmPct,
        adjustedWeight: input.plannedWeight,
        loadDropPct: 0,
        repCap: null,
        dropLastSet: false,
        restConfidence: restClass === "cold_gap" ? 0.3 : 0.55,
        messageShort: `Отличный подход после длинной паузы (~${mins} мин). Подтверди этот вес при обычном отдыхе перед повышением.`,
      };
    }

    // 6. Ветка `extended` (1.35..1.75×) при высоком результате: принимаем, но вес внутри сессии не поднимаем
    if (restClass === "extended" && deltaE1rmPct > highDeadzonePct) {
      return silent(deltaE1rmPct, deviation, 0.85);
    }

    // 7. Ветка `unknown` на k >= 2: подавляем жёсткие советы про усталость/Stop-Set и автоподъём
    if (restClass === "unknown" && setNumber >= 2) {
      return silent(deltaE1rmPct, deviation, hasExplicitRir ? 0.7 : 0.5);
    }

    // 8. Мёртвая зона тишины
    if (deltaE1rmPct >= lowDeadzonePct && deltaE1rmPct <= highDeadzonePct) {
      return silent(deltaE1rmPct, deviation, restClass === "extended" ? 0.85 : 1.0);
    }

    // 9. High Performance (deltaE1rmPct > +3.5% и достаточный запас RIR, без боли в суставе)
    if (deltaE1rmPct > highDeadzonePct) {
      const sufficientRir = !hasExplicitRir || input.actualRIR! >= input.targetRIR + 1.5;
      if (!sufficientRir || input.hasJointPain) {
        return silent(deltaE1rmPct, deviation, 1.0);
      }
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
          deltaE1rmPct,
          adjustedWeight: nextAssist,
          loadDropPct: lowered ? 0.025 : 0,
          repCap: null,
          dropLastSet: false,
          restConfidence: 1.0,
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
        deltaE1rmPct,
        adjustedWeight: nextWeight,
        loadDropPct: bumped ? 0.025 : 0,
        repCap: null,
        dropLastSet: false,
        restConfidence: 1.0,
        messageShort: bumped
          ? `Идёт легко: можно поднять до ${nextWeight} кг (+2,5 %) на оставшиеся ${input.remainingSetsCount}`
          : "Идёт легко: можешь добавить +1–2 повтора с тем же весом",
      };
    }

    // 10. Высокая усталость (`deltaE1rmPct < -6.0%`) при `normal` / `first_set` / `super_long`
    const severeCutPct = hasExplicitRir ? -6.0 : -8.5;
    if (deltaE1rmPct < severeCutPct) {
      const pct = input.isCompoundAxial ? -0.1 : -0.075;
      const { nextWeight, repCap } = computeReducedLoad(pct, 1);
      const dropLastSet = input.remainingSetsCount >= 2;
      const setsAfterDrop = dropLastSet ? input.remainingSetsCount - 1 : input.remainingSetsCount;
      const pctLabel = Math.round(Math.abs(pct) * 100);
      const dropText = dropLastSet ? ` и убрать 1 подход (останется ${setsAfterDrop})` : "";

      return {
        shouldNotify: true,
        status: "severe_drop",
        deviation,
        deltaE1rmPct,
        adjustedWeight: nextWeight,
        loadDropPct: pct,
        repCap,
        dropLastSet,
        restConfidence: 1.0,
        messageShort: isAssisted
          ? `Высокая усталость: увеличить помощь до ${nextWeight} кг${dropText}`
          : nextWeight < input.plannedWeight
            ? `Высокая усталость: снизить до ${nextWeight} кг (−${pctLabel} %)${dropText}`
            : `Высокая усталость: стоп на ${repCap} повт. (RIR 2)${dropText}`,
      };
    }

    // 11. Умеренная усталость (`-6.0% <= deltaE1rmPct < -2.8%`):
    // Для k >= 2 на первом попадании предлагаем +30 с отдыха; снижение −5% — на k=1 или 2 сетах подряд.
    if (setNumber >= 2 && (input.consecutiveFatigueDrops ?? 0) < 1) {
      return {
        shouldNotify: true,
        status: "fatigued",
        deviation,
        deltaE1rmPct,
        adjustedWeight: input.plannedWeight,
        loadDropPct: 0,
        repCap: null,
        dropLastSet: false,
        extraRestSec: 30,
        recommendedRestSec: Math.min(600, plannedRestSec + 30),
        restConfidence: 1.0,
        messageShort: `Умеренный спад на подходе ${setNumber}: добавь +30 с отдыха перед следующим подходом, вес пока оставь.`,
      };
    }

    const pct = -0.05;
    const { nextWeight, repCap } = computeReducedLoad(pct, 0);
    return {
      shouldNotify: true,
      status: "fatigued",
      deviation,
      deltaE1rmPct,
      adjustedWeight: nextWeight,
      loadDropPct: pct,
      repCap,
      dropLastSet: false,
      restConfidence: 1.0,
      messageShort: isAssisted
        ? repCap !== null
          ? `Усталость: держи потолок ${repCap} повт. на оставшиеся ${input.remainingSetsCount}`
          : `Усталость: увеличить помощь до ${nextWeight} кг на оставшиеся ${input.remainingSetsCount}`
        : nextWeight < input.plannedWeight
          ? `Усталость: снизить оставшиеся ${input.remainingSetsCount} до ${nextWeight} кг (−5 %)`
          : `Усталость: держи потолок ${repCap} повт. на оставшиеся ${input.remainingSetsCount}`,
    };
  }

  /**
   * 2. Автокоррекция оставшихся подходов.
   * Если переданы поля отдыха или `setNumber >= 2`, делегирует в rest-aware движок `evaluateV3`.
   * Для прямых вызовов 1-го подхода без `restClass` убрана фабрикация `RIR = 0.5` при `actualRIR === null`.
   */
  static evaluate(input: IntraSessionInput): IntraSessionAdjustment {
    if (
      input.restClass !== undefined ||
      input.actualRestSec !== undefined ||
      (input.setNumber !== undefined && input.setNumber >= 2)
    ) {
      return IntraSessionAutoregulator.evaluateV3(input);
    }

    const inv = input.inventory ?? toProgressionInventory();
    const loadMode: E1RMLoadMode = input.loadMode ?? "total_external";
    const deltaReps = input.actualReps - input.targetReps;
    // Исправление v3: при actualRIR === null НЕ фабрикуем RIR = 0.5 (не приписываем отказ).
    const deltaRir =
      input.actualRIR !== null && Number.isFinite(input.actualRIR)
        ? input.actualRIR - input.targetRIR
        : 0;
    const dev100 = Math.round((deltaReps + deltaRir) * 100);
    const deviation = dev100 / 100;

    // Бескорневая целочисленная проверка мёртвой зоны и Stop-Set (паритет с PeriodizationSpec.lean)
    const classified = IntraSessionAutoregulator.classifyStatus(
      input.remainingSetsCount,
      input.targetReps,
      dev100,
    );

    if (classified.status === "deadzone") {
      return {
        shouldNotify: false,
        status: "deadzone",
        deviation,
        adjustedWeight: input.plannedWeight,
        loadDropPct: 0,
        repCap: null,
        dropLastSet: false,
        restConfidence: input.actualRIR === null ? 0.5 : 1.0,
        messageShort: "",
      };
    }

    const step = equipmentStepKg(input.plannedWeight, loadMode, inv);
    const isAssisted = loadMode === "assisted_bodyweight";
    const hasBw = isAssisted && input.bodyMassKg !== undefined && Number.isFinite(input.bodyMassKg) && input.bodyMassKg > 0;

    if (classified.status === "high_performance") {
      if (input.hasJointPain) {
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

    if (classified.status === "severe_drop") {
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

      const dropLastSet = classified.dropLastSet;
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
