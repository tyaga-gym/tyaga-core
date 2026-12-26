import { exerciseForEntry } from "../lib/catalog";
import type {
  Exercise,
  ExerciseTier,
  IdleSegment,
  RestClass,
  RestReliability,
  SessionTimingSummary,
  SetEntry,
  SetTiming,
  Workout,
  WorkoutExercise,
} from "../lib/types";
import { DeloadEngine } from "./DeloadEngine";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { LaidV2Log } from "./LaidV2Log";
import { MuscleTaxonomy } from "./MuscleTaxonomy";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";

const ISOLATION_FAMILIES = new Set([
  "anti-extension",
  "chest-fly",
  "elbow-extension",
  "elbow-flexion",
  "face-pull",
  "knee-extension",
  "knee-flexion",
  "leg-raise",
  "plantarflexion",
  "pullover",
  "reverse-fly",
  "rotation",
  "shoulder-abduction",
  "shrug",
  "trunk-flexion",
]);

interface TierRecoveryParams {
  amplitude: number;
  wsBase: number;
  plannedRestSec: number;
  setupSec: number;
  secPerRep: number;
  eeePerSetKcal: number;
}

export const TIER_PARAMS: Readonly<Record<ExerciseTier, TierRecoveryParams>> = {
  heavy_axial: {
    amplitude: 1.05,
    wsBase: 0.55,
    plannedRestSec: 195,
    setupSec: 12,
    secPerRep: 3.5,
    eeePerSetKcal: 16.5,
  },
  compound: {
    amplitude: 1.0,
    wsBase: 0.5,
    plannedRestSec: 135,
    setupSec: 8,
    secPerRep: 2.8,
    eeePerSetKcal: 12.5,
  },
  machine_compound: {
    amplitude: 0.85,
    wsBase: 0.42,
    plannedRestSec: 90,
    setupSec: 5,
    secPerRep: 2.5,
    eeePerSetKcal: 9.5,
  },
  isolation: {
    amplitude: 0.72,
    wsBase: 0.35,
    plannedRestSec: 75,
    setupSec: 4,
    secPerRep: 2.2,
    eeePerSetKcal: 6.0,
  },
};

export const COLD_GAP_SEC = 720; // 12 min — cooling / PAPE fade threshold in rest matrix
export const REACTIVATION_GAP_SEC = 900; // 15 min — suggest 1 reactivation set on heavy lifts
export const TAIL_IDLE_BUFFER_SEC = 180; // 3 min grace buffer after last done set

export interface RestDropPrediction {
  expectedRepDrop: number;
  expectedE1rmDropPct: number;
  deficitActual: number;
  deficitPlanned: number;
  ws: number;
}

export interface ReactivationAdvice {
  recommended: boolean;
  gapSec: number;
  suggestedWeightKg: number;
  suggestedReps: number;
  suggestedRestAfterSec: number;
  message: string;
}

export interface UserTimingProfile {
  userRestFactor: number;
  userTransitionSec: number;
  recentShortRestSharePct: number;
  sampleSessions: number;
}

export interface DurationEstimate {
  expectedSec: number;
  minSec: number;
  maxSec: number;
  expectedMin: number;
  minMin: number;
  maxMin: number;
}

export interface ManualPauseInterval {
  startedAtMs: number;
  endedAtMs: number | null;
}

export interface ComputeSessionTimingOptions {
  sessionStartedAtMs?: number;
  sessionFinishedAtMs?: number;
  fallbackRestSec?: number;
  inDeload?: boolean;
  bodyweightTrendKg?: number;
  manualPauses?: readonly ManualPauseInterval[];
  idleOverrides?: Readonly<Record<string, boolean>>;
}

const clamp = (val: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, val));
const round1 = (val: number) => Math.round(val * 10) / 10;
const round2 = (val: number) => Math.round(val * 100) / 100;
const round15 = (val: number) => Math.round(val / 15) * 15;

const VALID_REST_CLASSES: ReadonlySet<RestClass> = new Set([
  "first_set",
  "short",
  "normal",
  "extended",
  "super_long",
  "cold_gap",
  "unknown",
]);
const VALID_RELIABILITY: ReadonlySet<RestReliability> = new Set([
  "exact_active",
  "passive_reliable",
  "passive_approx",
  "invalid_batch",
]);

/**
 * Детерминированный O(N) процессор телеметрии отдыха, времени сессии, простоев и чистого EEE (tyaga-core v3).
 * Все временные расчёты опираются на персистентные метки времени (`completedAtMs`), устойчивы к сворачиванию PWA.
 */
export class SessionTelemetry {
  /** Классификация упражнения по требованиям к восстановлению ЦНС/АТФ-КФ. */
  static classifyTier(exercise: Exercise | undefined): ExerciseTier {
    if (!exercise) return "compound";
    if (ISOLATION_FAMILIES.has(exercise.familyId)) return "isolation";
    const axial = DeloadEngine.axialLoadMultiplier(exercise);
    if (axial >= 1.5) return "heavy_axial";
    if (axial >= 1.0) return "compound";
    if (axial >= 0.5) return "machine_compound";
    return "isolation";
  }

  /** Плановый отдых для подхода (с учётом класса, диапазона повторов, разгрузки и разминки/реактивации). */
  static plannedRestSeconds(
    exercise: Exercise | undefined,
    set?: Pick<SetEntry, "reps" | "warmup" | "kind" | "laidV2">,
    options: { fallbackSeconds?: number; inDeload?: boolean } = {},
  ): number {
    if (set?.kind === "reactivation") return 105;
    if (set?.warmup) return 60;
    const v2Target = set ? LaidV2Log.target(set as SetEntry) : undefined;
    if (v2Target?.restSeconds) return v2Target.restSeconds;
    if (!exercise) {
      return clamp(Math.round(options.fallbackSeconds ?? 120), 30, 600);
    }
    const tier = this.classifyTier(exercise);
    const reps = set?.reps ?? 8;
    const isStrengthSet = reps >= 1 && reps <= 5;
    const inDeload = options.inDeload === true;
    switch (tier) {
      case "heavy_axial":
        return inDeload ? 120 : isStrengthSet ? 210 : 180;
      case "compound":
        return inDeload ? 90 : isStrengthSet ? 150 : 120;
      case "machine_compound":
        return inDeload ? 75 : 90;
      case "isolation":
      default:
        return inDeload ? 60 : 75;
    }
  }

  /** Парсер 4-фазного темпа (напр. `3-1-1-0` или `3-0-X-0`, где `X` = 1.0 с). */
  static parseTempoSeconds(tempo: string | undefined): number | null {
    if (!tempo) return null;
    const parts = tempo.trim().split(/[-/\s]+/).filter(Boolean);
    if (parts.length < 3 || parts.length > 4) return null;
    let total = 0;
    for (const part of parts) {
      if (/^x$/i.test(part)) {
        total += 1.0;
        continue;
      }
      const n = Number(part.replace(",", "."));
      if (!Number.isFinite(n) || n < 0 || n > 15) return null;
      total += n;
    }
    return total > 0 ? total : null;
  }

  /** Расчёт длительности выполнения одного подхода `t_hat_set` (сек) для пассивного замера отдыха. */
  static estimateSetDurationSec(
    exercise: Exercise | undefined,
    entry: WorkoutExercise | undefined,
    set: Pick<SetEntry, "reps" | "rir" | "kind" | "durationSeconds" | "execution" | "performedSides">,
  ): number {
    const tier = this.classifyTier(exercise);
    const params = TIER_PARAMS[tier];
    if (exercise?.recording.type === "duration") {
      const dur = set.durationSeconds ?? 30;
      return Math.round(Math.max(5, dur) + params.setupSec);
    }
    const reps = Math.max(1, set.reps || 8);
    const profile = entry ? ExecutionIdentity.profile(entry, set as SetEntry) : set.execution;
    const tempoSec = this.parseTempoSeconds(profile?.tempo);
    const tRep = tempoSec ?? params.secPerRep;
    const rir = set.rir;
    const tSlow =
      rir === null || !Number.isFinite(rir)
        ? 1.5
        : rir <= 0
          ? 4.0
          : rir <= 1
            ? 2.5
            : rir <= 2
              ? 1.0
              : 0;
    const isUnilateralPerSide =
      exercise?.recording.laterality === "unilateral" &&
      exercise.recording.repsMode === "per_side" &&
      (set.performedSides ?? entry?.performedSides ?? "both") === "both";
    const kLat = isUnilateralPerSide ? 2.0 : 1.0;
    const tSideSwitch = isUnilateralPerSide ? 8 : 0;
    const tSpecial = set.kind === "dropset" || set.kind === "myorep" ? 12 : 0;
    return Math.round(params.setupSec + kLat * (reps * tRep + tSlow) + tSideSwitch + tSpecial);
  }

  /** Двухэкспоненциальный дефицит восстановления `D(t; w_s) = (1 - w_s)*e^(-t/32) + w_s*e^(-t/210)`. */
  static recoveryDeficit(restSeconds: number, ws: number): number {
    const t = Math.max(0, restSeconds);
    return (1 - ws) * Math.exp(-t / 32) + ws * Math.exp(-t / 210);
  }

  /**
   * Ожидаемая потеря повторений и `% Δe1RM` при укорочении отдыха ниже планового (Блок 1.1).
   * Положительная (или 0) если `actualRestSec >= plannedRestSec`.
   */
  static predictRestDrop(params: {
    tier: ExerciseTier;
    baseReps: number;
    prevRir: number | null;
    setNumber: number; // k >= 2
    actualRestSec: number;
    plannedRestSec?: number;
  }): RestDropPrediction {
    const tierCfg = TIER_PARAMS[params.tier];
    const tPlan = params.plannedRestSec ?? tierCfg.plannedRestSec;
    const baseReps = Math.max(1, params.baseReps);
    const mRep = baseReps <= 5 ? 0.8 : baseReps <= 12 ? 1.0 : 1.15;
    const deltaWs = baseReps <= 5 ? -0.15 : baseReps <= 12 ? 0 : 0.18;
    const ws = clamp(tierCfg.wsBase + deltaWs, 0.2, 0.75);

    const prevRir = params.prevRir;
    const mRir =
      prevRir === null || !Number.isFinite(prevRir)
        ? 0.65
        : prevRir <= 0
          ? 1.0
          : prevRir <= 1
            ? 0.75
            : prevRir <= 2
              ? 0.55
              : prevRir <= 3
                ? 0.35
                : 0.2;

    const k = Math.max(2, Math.trunc(params.setNumber));
    const setOrderScale = 1 + 0.12 * Math.min(Math.max(k - 2, 0), 3);

    const deficitActual = this.recoveryDeficit(params.actualRestSec, ws);
    const deficitPlanned = this.recoveryDeficit(tPlan, ws);
    const excessDeficit = Math.max(0, deficitActual - deficitPlanned);

    const expectedRepDrop =
      -tierCfg.amplitude * mRep * mRir * setOrderScale * excessDeficit * baseReps;

    // Конвертация Δreps в % Δe1RM через каноническую Anchored Exponential
    const baseEffReps = baseReps + (prevRir ?? 2);
    const reducedEffReps = Math.max(1, baseEffReps + expectedRepDrop);
    const baseFactor = OneRepMaxFormulas.anchoredE1rm(100, baseEffReps);
    const reducedFactor = OneRepMaxFormulas.anchoredE1rm(100, reducedEffReps);
    const expectedE1rmDropPct =
      baseFactor > 0 ? round2(((reducedFactor - baseFactor) / baseFactor) * 100) : 0;

    return {
      expectedRepDrop: round2(expectedRepDrop),
      expectedE1rmDropPct,
      deficitActual: round2(deficitActual),
      deficitPlanned: round2(deficitPlanned),
      ws: round2(ws),
    };
  }

  /** Конкретная прибавка отдыха (округлена до 15 с) для компенсации короткой паузы (Блок 1.3). */
  static extraRestSuggestionSec(actualRestSec: number, plannedRestSec: number): number {
    if (plannedRestSec <= 0) return 30;
    const ratio = clamp(actualRestSec / plannedRestSec, 0, 1);
    const raw = (plannedRestSec - actualRestSec) + 0.35 * plannedRestSec * (1 - ratio);
    return Math.max(30, Math.min(120, round15(clamp(raw, 30, 120))));
  }

  /** Адаптивная граница вероятного простоя `T_idle` (сек). */
  static idleThresholdSec(plannedRestSec: number, isNewExercise = false): number {
    return Math.round(clamp(2.5 * plannedRestSec, 300, 540) + (isNewExercise ? 90 : 0));
  }

  /** Физиологический потолок отдыха при разбиении простоя `T_restCap` (сек). */
  static restCapSec(plannedRestSec: number, isNewExercise = false): number {
    const tIdle = this.idleThresholdSec(plannedRestSec, isNewExercise);
    return Math.round(Math.min(tIdle, 1.5 * plannedRestSec + (isNewExercise ? 60 : 0)));
  }

  /** Классификация класса отдыха по эффективной паузе и плану. */
  static classifyRestClass(
    effectiveRestSec: number | null,
    plannedRestSec: number,
    options: { isFirstWorkingSet?: boolean; heavyWarmupShort?: boolean; reliability?: RestReliability } = {},
  ): RestClass {
    if (options.reliability === "invalid_batch") return "unknown";
    if (options.isFirstWorkingSet) {
      return options.heavyWarmupShort ? "short" : "first_set";
    }
    if (effectiveRestSec === null || !Number.isFinite(effectiveRestSec) || plannedRestSec <= 0) {
      return "unknown";
    }
    if (effectiveRestSec > COLD_GAP_SEC) return "cold_gap";
    const ratio = effectiveRestSec / plannedRestSec;
    if (ratio < 0.75) return "short";
    if (ratio <= 1.35) return "normal";
    if (ratio <= 1.75) return "extended";
    return "super_long";
  }

  /** Аналитический вес подхода `c_rest` в [0..1] (Блок 1.3). */
  static restConfidence(
    restClass: RestClass,
    reliability: RestReliability,
    options: { hasRir?: boolean; underperformed?: boolean } = {},
  ): number {
    if (reliability === "invalid_batch" || restClass === "unknown") {
      return options.hasRir === false ? 0.5 : 0.7;
    }
    switch (restClass) {
      case "first_set":
      case "normal":
        return 1.0;
      case "short":
        return options.underperformed === false ? 1.0 : 0.25;
      case "extended":
        return 0.85;
      case "super_long":
        return options.underperformed ? 1.0 : 0.55;
      case "cold_gap":
        return 0.3;
      default:
        return 0.7;
    }
  }

  /**
   * Чистый энергорасход (net EEE, ккал) одной тренировки по модели Lytle 2019 / ACSM (Блок 2.4).
   * Не показывается как «сожжённые калории» на главном экране — используется внутри фильтра Калмана TDEE.
   */
  static estimateSessionNetEeeKcal(workout: Workout, bwTrendKg = 75): number {
    const bw = Number.isFinite(bwTrendKg) && bwTrendKg > 25 ? bwTrendKg : 75;
    const bwScale = Math.pow(bw / 75, 0.75);
    let workingKcal = 0;
    let warmupSets = 0;

    for (const entry of workout.exercises) {
      const def = exerciseForEntry(entry);
      const tier = this.classifyTier(def);
      const baseKcal = TIER_PARAMS[tier].eeePerSetKcal;
      for (const s of entry.sets) {
        if (!s.done || s.droppedBy === "stop_set") continue;
        if (s.warmup || s.kind === "reactivation") {
          warmupSets++;
          continue;
        }
        const reps = Math.max(1, s.reps || 8);
        const rir = LaidV2Log.effectiveRir(s);
        const fRep = clamp(0.7 + 0.03 * reps, 0.75, 1.35);
        const fRir = rir === null ? 1.0 : clamp(1.0 + 0.06 * (2 - rir), 0.8, 1.15);
        workingKcal += baseKcal * fRep * fRir;
      }
    }
    return Math.round(bwScale * (workingKcal + 4.5 * warmupSets));
  }

  /** Проверка, нужна ли 1 реактивационная серия после долгой паузы >=15 мин (Блок 3.3). */
  static checkReactivation(params: {
    gapSec: number;
    nextExercise: Exercise | undefined;
    nextSet: Pick<SetEntry, "weight" | "reps" | "warmup" | "kind">;
    estimated1RmKg?: number | null;
  }): ReactivationAdvice | null {
    if (params.gapSec < REACTIVATION_GAP_SEC || params.nextSet.warmup || params.nextSet.kind === "reactivation") {
      return null;
    }
    const tier = this.classifyTier(params.nextExercise);
    if (tier === "isolation") return null;
    const loadMode = params.nextExercise?.recording.loadMode;
    const isBw = loadMode === "bodyweight" || loadMode === "added_bodyweight";
    const weight = params.nextSet.weight;
    const reps = params.nextSet.reps;
    const intensity =
      params.estimated1RmKg && params.estimated1RmKg > 0 && weight > 0
        ? weight / params.estimated1RmKg
        : null;
    const isHeavy =
      tier === "machine_compound"
        ? (intensity !== null && intensity >= 0.85) || (reps > 0 && reps <= 5)
        : (intensity !== null && intensity >= 0.8) || (reps > 0 && reps <= 6);
    if (!isHeavy || (!isBw && weight <= 0)) return null;

    const suggestedWeightKg = weight > 0 ? Math.max(2.5, Math.round((weight * 0.65) / 2.5) * 2.5) : 0;
    const mins = Math.round(params.gapSec / 60);
    return {
      recommended: true,
      gapSec: Math.round(params.gapSec),
      suggestedWeightKg,
      suggestedReps: 3,
      suggestedRestAfterSec: 105,
      message:
        suggestedWeightKg > 0
          ? `Пауза ${mins} мин — мышцы могли остыть. Сделай 1 реактивационный подход: 3 повт. с ${suggestedWeightKg} кг без усталости.`
          : `Пауза ${mins} мин — мышцы могли остыть. Сделай 1 реактивационный подход: 3 контролируемых повт. без усталости.`,
    };
  }

  /** Вычисляет β_sys — долю локального отдыха, сохранившуюся несмотря на вклинившийся подход (Блок 1.2). */
  static systemicDiscountBeta(
    targetEx: Exercise | undefined,
    interveningEx: Exercise | undefined,
    overlap: number,
  ): number {
    const interTier = this.classifyTier(interveningEx);
    if (interTier === "heavy_axial") return 0.4;
    if (overlap >= 0.25) return 0.5;
    if (interTier === "isolation") return 0.85;
    return 0.7;
  }

  /**
   * Полный детерминированный пересчёт `SetTiming` и 4-компонентной сводки `SessionTimingSummary`
   * строго по персистентным меткам времени (`completedAtMs`), устойчивый к перезагрузкам PWA.
   * Гарантирует аддитивность: `wallClockSec === workSec + restSec + idlePauseSec + tailIdleSec`.
   */
  static computeSessionTiming(
    workout: Workout,
    options: ComputeSessionTimingOptions = {},
  ): { exercises: WorkoutExercise[]; summary: SessionTimingSummary | null } {
    interface FlatSetRef {
      ei: number;
      si: number;
      entry: WorkoutExercise;
      set: SetEntry;
      exercise: Exercise | undefined;
      completedAtMs: number;
      startedAtMs: number | null;
      estimatedWorkSec: number;
      plannedRestSec: number;
      isWorking: boolean;
      isReactivation: boolean;
    }

    const refs: FlatSetRef[] = [];
    for (let ei = 0; ei < workout.exercises.length; ei++) {
      const entry = workout.exercises[ei];
      const exercise = exerciseForEntry(entry);
      for (let si = 0; si < entry.sets.length; si++) {
        const set = entry.sets[si];
        if (!set.done || set.droppedBy === "stop_set") continue;
        const completedAtMs = set.timing?.completedAtMs ?? set.laidV2?.endedAt;
        if (completedAtMs === undefined || !Number.isFinite(completedAtMs) || completedAtMs <= 0) {
          continue;
        }
        const startedAtMs = set.timing?.startedAtMs ?? set.laidV2?.startedAt ?? null;
        const estimatedWorkSec =
          startedAtMs !== null && completedAtMs > startedAtMs && completedAtMs - startedAtMs <= 600_000
            ? Math.max(3, Math.round((completedAtMs - startedAtMs) / 1000))
            : this.estimateSetDurationSec(exercise, entry, set);
        const plannedRestSec = this.plannedRestSeconds(exercise, set, {
          fallbackSeconds: options.fallbackRestSec ?? workout.restSeconds,
          inDeload: options.inDeload,
        });
        refs.push({
          ei,
          si,
          entry,
          set,
          exercise,
          completedAtMs,
          startedAtMs,
          estimatedWorkSec,
          plannedRestSec,
          isWorking: !set.warmup && set.kind !== "reactivation",
          isReactivation: set.kind === "reactivation",
        });
      }
    }

    if (!refs.length) {
      return { exercises: workout.exercises, summary: null };
    }

    refs.sort((a, b) => a.completedAtMs - b.completedAtMs || a.ei - b.ei || a.si - b.si);

    // Детектор пакетного ввода (`invalid_batch`) по скользящему окну 45 с и коротким дельтам
    const batchFlags = new Array<boolean>(refs.length).fill(false);
    let consecutiveTiny = 0;
    for (let i = 0; i < refs.length; i++) {
      const cur = refs[i];
      if (i > 0) {
        const dtSec = (cur.completedAtMs - refs[i - 1].completedAtMs) / 1000;
        const minPhys = Math.max(12, 0.6 * cur.estimatedWorkSec);
        const isSpecial = cur.set.kind === "dropset" || cur.set.kind === "myorep";
        if (!isSpecial && dtSec < minPhys && cur.startedAtMs === null) {
          batchFlags[i] = true;
        }
        if (!isSpecial && dtSec <= 5) {
          consecutiveTiny++;
          if (consecutiveTiny >= 2) {
            batchFlags[i] = true;
            batchFlags[i - 1] = true;
          }
        } else {
          consecutiveTiny = 0;
        }
      }
      // 3+ обычных рабочих подхода в окне 45 с
      if (cur.isWorking && cur.set.kind !== "dropset" && cur.set.kind !== "myorep") {
        let countIn45 = 0;
        for (let j = i; j >= 0; j--) {
          if (cur.completedAtMs - refs[j].completedAtMs > 45_000) break;
          if (refs[j].isWorking && refs[j].set.kind !== "dropset" && refs[j].set.kind !== "myorep") {
            countIn45++;
          }
        }
        if (countIn45 >= 3) {
          for (let j = i; j >= 0 && cur.completedAtMs - refs[j].completedAtMs <= 45_000; j--) {
            if (refs[j].isWorking && refs[j].set.kind !== "dropset" && refs[j].set.kind !== "myorep") {
              batchFlags[j] = true;
            }
          }
        }
      }
    }

    const firstStartApproxMs = refs[0].startedAtMs ?? refs[0].completedAtMs - refs[0].estimatedWorkSec * 1000;
    const sessionStartedAtMs =
      options.sessionStartedAtMs !== undefined && Number.isFinite(options.sessionStartedAtMs)
        ? Math.min(options.sessionStartedAtMs, firstStartApproxMs)
        : firstStartApproxMs;
    const lastDoneAtMs = refs[refs.length - 1].completedAtMs;
    const rawFinishMs =
      options.sessionFinishedAtMs !== undefined && Number.isFinite(options.sessionFinishedAtMs)
        ? Math.max(options.sessionFinishedAtMs, lastDoneAtMs)
        : lastDoneAtMs;

    const manualPauses = (options.manualPauses ?? [])
      .map((p) => ({
        start: p.startedAtMs,
        end: p.endedAtMs ?? rawFinishMs,
      }))
      .filter((p) => p.end > p.start);

    const manualPauseOverlapSec = (fromMs: number, toMs: number): number => {
      if (toMs <= fromMs || !manualPauses.length) return 0;
      let ms = 0;
      for (const p of manualPauses) {
        const s = Math.max(fromMs, p.start);
        const e = Math.min(toMs, p.end);
        if (e > s) ms += e - s;
      }
      return Math.round(ms / 1000);
    };

    const updatedTimings = new Map<string, SetTiming>();
    const idleSegments: IdleSegment[] = [];
    let workSecTotal = 0;
    let restSecTotal = 0;
    let idlePauseSecTotal = 0;

    // Учитываем стартовый отрезок до первого подхода
    const leadGapSec = Math.max(0, Math.round((refs[0].completedAtMs - sessionStartedAtMs) / 1000) - refs[0].estimatedWorkSec);
    if (leadGapSec > 0) {
      const leadManual = Math.min(leadGapSec, manualPauseOverlapSec(sessionStartedAtMs, refs[0].completedAtMs));
      const leadCap = 300; // 5 мин на разминку/подготовку до 1-го подхода
      const leadAutoIdle = Math.max(0, leadGapSec - leadManual - leadCap);
      idlePauseSecTotal += leadManual + leadAutoIdle;
      restSecTotal += Math.max(0, leadGapSec - leadManual - leadAutoIdle);
    }

    const adherenceRatios: number[] = [];
    let measuredWorkingCount = 0;
    let shortRestWorkingCount = 0;
    let effectiveSetsCount = 0;

    for (let i = 0; i < refs.length; i++) {
      const cur = refs[i];
      const prev = i > 0 ? refs[i - 1] : null;
      const execKey = ExecutionIdentity.key(cur.entry, cur.set);

      // Находим последний завершённый рабочий подход той же мышцы (overlap >= 0.50) или того же упражнения
      let prevLocal: FlatSetRef | null = null;
      let prevWarmupSame: FlatSetRef | null = null;
      let prevReactivationSame = false;
      for (let j = i - 1; j >= 0; j--) {
        const cand = refs[j];
        const sameEx = ExecutionIdentity.key(cand.entry, cand.set) === execKey;
        if (sameEx && cand.isReactivation && !prevLocal) {
          prevReactivationSame = true;
        }
        if (cand.isWorking) {
          if (sameEx || MuscleTaxonomy.directedOverlap(cur.exercise, cand.exercise) >= 0.5) {
            prevLocal = cand;
            break;
          }
        } else if (sameEx && !prevWarmupSame) {
          prevWarmupSame = cand;
        }
      }

      const rawSystemicSec = prev
        ? Math.max(0, Math.round((cur.completedAtMs - prev.completedAtMs) / 1000) - cur.estimatedWorkSec)
        : null;
      const rawLocalSec = prevLocal
        ? Math.max(0, Math.round((cur.completedAtMs - prevLocal.completedAtMs) / 1000) - cur.estimatedWorkSec)
        : null;

      // Разделение последовательного интервала на work / rest / idle
      workSecTotal += cur.estimatedWorkSec;
      let idleGapTrimmedSec = 0;
      const overrideAsRest =
        options.idleOverrides?.[cur.set.id] ?? cur.set.timing?.userOverrodeIdleAsRest ?? false;

      if (prev) {
        const wallSpanSec = Math.max(0, Math.round((cur.completedAtMs - prev.completedAtMs) / 1000));
        // Если сет завершён быстрее, чем estimatedWorkSec (напр. пакетный ввод), поджимаем работу к факту
        const actualWorkThisStep = Math.min(cur.estimatedWorkSec, wallSpanSec);
        if (actualWorkThisStep < cur.estimatedWorkSec) {
          workSecTotal -= cur.estimatedWorkSec - actualWorkThisStep;
        }
        const gapSec = Math.max(0, wallSpanSec - actualWorkThisStep);
        const isNewExercise = prev.entry.exerciseId !== cur.entry.exerciseId;
        const tIdle = this.idleThresholdSec(cur.plannedRestSec, isNewExercise);
        const tCap = this.restCapSec(cur.plannedRestSec, isNewExercise);
        const manualSec = Math.min(gapSec, manualPauseOverlapSec(prev.completedAtMs, cur.completedAtMs));
        const unpausedGap = Math.max(0, gapSec - manualSec);

        let autoIdleSec = 0;
        if (unpausedGap > tIdle && !overrideAsRest) {
          autoIdleSec = Math.max(0, unpausedGap - tCap);
          idleSegments.push({
            afterSetId: prev.set.id,
            beforeSetId: cur.set.id,
            totalGapSec: gapSec,
            classifiedIdleSec: autoIdleSec + manualSec,
            overriddenByUser: false,
          });
        } else if (unpausedGap > tIdle && overrideAsRest) {
          idleSegments.push({
            afterSetId: prev.set.id,
            beforeSetId: cur.set.id,
            totalGapSec: gapSec,
            classifiedIdleSec: manualSec,
            overriddenByUser: true,
          });
        }

        idleGapTrimmedSec = manualSec + autoIdleSec;
        idlePauseSecTotal += idleGapTrimmedSec;
        restSecTotal += Math.max(0, gapSec - idleGapTrimmedSec);
      }

      // Надёжность замера отдыха
      let reliability: RestReliability = "passive_reliable";
      if (batchFlags[i]) {
        reliability = "invalid_batch";
      } else if (cur.startedAtMs !== null) {
        reliability = "exact_active";
      } else if (cur.set.reps > 20 && !ExecutionIdentity.profile(cur.entry, cur.set)?.tempo) {
        reliability = "passive_approx";
      }

      // Эффективный отдых с учётом суперсета / вклинившегося упражнения
      let effectiveRestSec: number | null = rawLocalSec ?? rawSystemicSec;
      if (rawLocalSec !== null && rawSystemicSec !== null && prev && prevLocal && prev.set.id !== prevLocal.set.id) {
        const overlap = MuscleTaxonomy.directedOverlap(cur.exercise, prev.exercise);
        const beta = this.systemicDiscountBeta(cur.exercise, prev.exercise, overlap);
        effectiveRestSec = Math.round(
          Math.min(rawLocalSec, rawSystemicSec + beta * Math.max(0, rawLocalSec - rawSystemicSec)),
        );
      }
      if (reliability === "invalid_batch") {
        effectiveRestSec = null;
      }

      // Проверяем, был ли это 1-й рабочий подход упражнения и была ли тяжёлая разминка <60 с назад
      const isFirstWorkingSet = cur.isWorking && prevLocal === null;
      let heavyWarmupShort = false;
      if (isFirstWorkingSet && prevWarmupSame && !prevReactivationSame && reliability !== "invalid_batch") {
        const wuGap = Math.max(
          0,
          Math.round((cur.completedAtMs - prevWarmupSame.completedAtMs) / 1000) - cur.estimatedWorkSec,
        );
        const heavyWarmup =
          cur.set.weight > 0 &&
          prevWarmupSame.set.weight >= cur.set.weight * 0.8 &&
          prevWarmupSame.set.reps >= 3;
        if (heavyWarmup && wuGap < 60) {
          heavyWarmupShort = true;
          effectiveRestSec = wuGap;
        }
      }

      // Если перед этим рабочим подходом был выполнен подход реактивации (kind === "reactivation"),
      // пауза считается от реактивации и возвращает статус normal (Блок 3.3).
      let restClass: RestClass;
      if (prevReactivationSame && prev?.isReactivation && rawSystemicSec !== null && rawSystemicSec <= 300) {
        effectiveRestSec = rawSystemicSec;
        restClass = "normal";
      } else {
        restClass = this.classifyRestClass(effectiveRestSec, cur.plannedRestSec, {
          isFirstWorkingSet,
          heavyWarmupShort,
          reliability,
        });
      }

      const restRatio =
        effectiveRestSec !== null && cur.plannedRestSec > 0
          ? round2(effectiveRestSec / cur.plannedRestSec)
          : null;
      const overtimeSec =
        effectiveRestSec !== null ? Math.max(0, effectiveRestSec - cur.plannedRestSec) : 0;
      const hasRir = LaidV2Log.effectiveRir(cur.set) !== null;
      const restConfidence = this.restConfidence(restClass, reliability, { hasRir });

      updatedTimings.set(cur.set.id, {
        startedAtMs: cur.startedAtMs,
        completedAtMs: cur.completedAtMs,
        estimatedWorkSec: cur.estimatedWorkSec,
        plannedRestSec: cur.plannedRestSec,
        localRestSec: reliability === "invalid_batch" ? null : rawLocalSec,
        systemicRestSec: reliability === "invalid_batch" ? null : rawSystemicSec,
        effectiveRestSec,
        overtimeSec,
        restRatio,
        restClass,
        reliability,
        restConfidence,
        idleGapTrimmedSec,
        userOverrodeIdleAsRest: overrideAsRest,
      });

      if (cur.isWorking) {
        const rir = LaidV2Log.effectiveRir(cur.set);
        if (rir === null || rir <= 4) effectiveSetsCount++;
        if (!isFirstWorkingSet && restRatio !== null && reliability !== "invalid_batch" && restClass !== "cold_gap") {
          measuredWorkingCount++;
          adherenceRatios.push(restRatio);
          if (restClass === "short") shortRestWorkingCount++;
        }
      }
    }

    // Хвостовой простой после последнего завершённого подхода
    const rawTailSec = Math.max(0, Math.round((rawFinishMs - lastDoneAtMs) / 1000));
    const keptTailSec = Math.min(rawTailSec, TAIL_IDLE_BUFFER_SEC);
    const tailIdleSec = Math.max(0, rawTailSec - keptTailSec);
    restSecTotal += keptTailSec;
    const effectiveFinishAtMs = lastDoneAtMs + keptTailSec * 1000;

    // Гарантируем точное равенство wallClockSec === workSec + restSec + idlePauseSec + tailIdleSec
    const wallClockSec = workSecTotal + restSecTotal + idlePauseSecTotal + tailIdleSec;
    const activeWorkoutSec = workSecTotal + restSecTotal;

    const sortedRatios = [...adherenceRatios].sort((a, b) => a - b);
    const medianRestAdherenceRatio = sortedRatios.length
      ? sortedRatios[Math.floor(sortedRatios.length / 2)]
      : null;
    const effectiveSetsPerActiveHour =
      activeWorkoutSec >= 60 ? round1((effectiveSetsCount * 3600) / activeWorkoutSec) : 0;
    const shortRestSharePct =
      measuredWorkingCount > 0 ? Math.round((shortRestWorkingCount / measuredWorkingCount) * 100) : 0;
    const focusRatio = wallClockSec > 0 ? round2(activeWorkoutSec / wallClockSec) : 1;

    const exercises = workout.exercises.map((entry) => ({
      ...entry,
      sets: entry.sets.map((s) => {
        const t = updatedTimings.get(s.id);
        return t ? { ...s, timing: t } : s;
      }),
    }));

    const estimatedNetEeeKcal = this.estimateSessionNetEeeKcal(
      { ...workout, exercises },
      options.bodyweightTrendKg,
    );

    return {
      exercises,
      summary: {
        sessionStartedAtMs,
        effectiveFinishAtMs,
        wallClockSec,
        workSec: workSecTotal,
        restSec: restSecTotal,
        idlePauseSec: idlePauseSecTotal,
        tailIdleSec,
        activeWorkoutSec,
        effectiveSetsPerActiveHour,
        medianRestAdherenceRatio,
        shortRestSharePct,
        focusRatio,
        estimatedNetEeeKcal,
        idleSegments,
      },
    };
  }

  /** Вычисляет персональный темп атлета (`userRestFactor`, `userTransitionSec`) по последним 8 валидным сессиям (EWMA α=0.25). */
  static computeUserTimingProfile(workouts: readonly Workout[]): UserTimingProfile {
    const valid = [...workouts]
      .filter((w) => w.sessionTiming && w.sessionTiming.medianRestAdherenceRatio !== null)
      .sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt ?? "").localeCompare(b.createdAt ?? ""))
      .slice(-8);

    let restFactor = 1.05;
    let transitionSec = 110;
    let shortShareSum = 0;

    for (const w of valid) {
      const st = w.sessionTiming!;
      const ratio = clamp(st.medianRestAdherenceRatio!, 0.55, 1.85);
      restFactor = 0.25 * ratio + 0.75 * restFactor;
      shortShareSum += st.shortRestSharePct;

      // Оцениваем среднее время переходов между упражнениями по таймингам подходов
      const transitions: number[] = [];
      let prevExId: string | null = null;
      for (const e of w.exercises) {
        for (const s of e.sets) {
          if (!s.done || !s.timing || s.timing.reliability === "invalid_batch") continue;
          if (prevExId && prevExId !== e.exerciseId && s.timing.systemicRestSec !== null) {
            const cleaned = Math.max(0, s.timing.systemicRestSec - s.timing.idleGapTrimmedSec);
            if (cleaned >= 30 && cleaned <= 360) transitions.push(cleaned);
          }
          prevExId = e.exerciseId;
        }
      }
      if (transitions.length) {
        const avgTr = transitions.reduce((a, b) => a + b, 0) / transitions.length;
        transitionSec = 0.25 * avgTr + 0.75 * transitionSec;
      }
    }

    return {
      userRestFactor: round2(restFactor),
      userTransitionSec: Math.round(transitionSec),
      recentShortRestSharePct: valid.length ? Math.round(shortShareSum / valid.length) : 0,
      sampleSessions: valid.length,
    };
  }

  /** Персонализированный прогноз активного времени будущей тренировки ±10% (Блок 3.4). */
  static estimateWorkoutDuration(
    exercises: readonly WorkoutExercise[],
    profile: Pick<UserTimingProfile, "userRestFactor" | "userTransitionSec"> = {
      userRestFactor: 1.05,
      userTransitionSec: 110,
    },
    options: { fallbackRestSec?: number; inDeload?: boolean } = {},
  ): DurationEstimate {
    let totalSec = 0;
    for (const entry of exercises) {
      const def = exerciseForEntry(entry);
      const warmups = entry.sets.filter((s) => s.warmup || s.kind === "reactivation");
      const working = entry.sets.filter((s) => !s.warmup && s.kind !== "reactivation" && !s.droppedBy);
      const kSs = entry.supersetId ? 0.55 : 1.0;
      totalSec += warmups.length * 75;
      for (let i = 0; i < working.length; i++) {
        const s = working[i];
        totalSec += this.estimateSetDurationSec(def, entry, s);
        if (i < working.length - 1) {
          const planRest = this.plannedRestSeconds(def, s, {
            fallbackSeconds: options.fallbackRestSec,
            inDeload: options.inDeload,
          });
          totalSec += planRest * kSs * profile.userRestFactor;
        }
      }
    }
    if (exercises.length > 1) {
      totalSec += (exercises.length - 1) * profile.userTransitionSec;
    }
    const expectedSec = Math.max(60, Math.round(totalSec));
    const minSec = Math.max(60, Math.round(expectedSec * 0.9));
    const maxSec = Math.round(expectedSec * 1.1);
    return {
      expectedSec,
      minSec,
      maxSec,
      expectedMin: Math.max(1, Math.round(expectedSec / 60)),
      minMin: Math.max(1, Math.round(minSec / 60)),
      maxMin: Math.max(1, Math.round(maxSec / 60)),
    };
  }

  /** Безопасный нормализатор `SetTiming` (используется и в клиенте `draft.ts`, и на сервере `validation.ts`). */
  static normalizeSetTiming(raw: unknown): SetTiming | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const v = raw as Record<string, unknown>;
    const num = (x: unknown, lo: number, hi: number): number | undefined =>
      typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi ? x : undefined;
    const completedAtMs = num(v.completedAtMs, 1, 8.64e15);
    if (completedAtMs === undefined) return undefined;
    const startedAtMs = v.startedAtMs === null ? null : (num(v.startedAtMs, 1, completedAtMs) ?? null);
    const estimatedWorkSec = num(v.estimatedWorkSec, 0, 86400) ?? 30;
    const plannedRestSec = num(v.plannedRestSec, 15, 3600) ?? 120;
    const localRestSec = v.localRestSec === null ? null : (num(v.localRestSec, 0, 86400) ?? null);
    const systemicRestSec = v.systemicRestSec === null ? null : (num(v.systemicRestSec, 0, 86400) ?? null);
    const effectiveRestSec = v.effectiveRestSec === null ? null : (num(v.effectiveRestSec, 0, 86400) ?? null);
    const overtimeSec = num(v.overtimeSec, 0, 86400) ?? 0;
    const restRatio = v.restRatio === null ? null : (num(v.restRatio, 0, 100) ?? null);
    const restClass: RestClass =
      typeof v.restClass === "string" && VALID_REST_CLASSES.has(v.restClass as RestClass)
        ? (v.restClass as RestClass)
        : "unknown";
    const reliability: RestReliability =
      typeof v.reliability === "string" && VALID_RELIABILITY.has(v.reliability as RestReliability)
        ? (v.reliability as RestReliability)
        : "passive_reliable";
    const restConfidence = num(v.restConfidence, 0, 1) ?? 0.7;
    const idleGapTrimmedSec = num(v.idleGapTrimmedSec, 0, 86400) ?? 0;
    const userOverrodeIdleAsRest = v.userOverrodeIdleAsRest === true;
    return {
      startedAtMs,
      completedAtMs: Math.trunc(completedAtMs),
      estimatedWorkSec: Math.round(estimatedWorkSec),
      plannedRestSec: Math.round(plannedRestSec),
      localRestSec: localRestSec === null ? null : Math.round(localRestSec),
      systemicRestSec: systemicRestSec === null ? null : Math.round(systemicRestSec),
      effectiveRestSec: effectiveRestSec === null ? null : Math.round(effectiveRestSec),
      overtimeSec: Math.round(overtimeSec),
      restRatio: restRatio === null ? null : round2(restRatio),
      restClass,
      reliability,
      restConfidence: round2(restConfidence),
      idleGapTrimmedSec: Math.round(idleGapTrimmedSec),
      userOverrodeIdleAsRest,
    };
  }

  /** Безопасный нормализатор `SessionTimingSummary` (используется и в клиенте, и в API). */
  static normalizeSessionTiming(raw: unknown): SessionTimingSummary | undefined {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    const v = raw as Record<string, unknown>;
    const num = (x: unknown, lo: number, hi: number): number | undefined =>
      typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi ? x : undefined;
    const sessionStartedAtMs = num(v.sessionStartedAtMs, 1, 8.64e15);
    const effectiveFinishAtMs = num(v.effectiveFinishAtMs, 1, 8.64e15);
    if (sessionStartedAtMs === undefined || effectiveFinishAtMs === undefined) return undefined;
    const workSec = Math.round(num(v.workSec, 0, 86400) ?? 0);
    const restSec = Math.round(num(v.restSec, 0, 86400) ?? 0);
    const idlePauseSec = Math.round(num(v.idlePauseSec, 0, 86400) ?? 0);
    const tailIdleSec = Math.round(num(v.tailIdleSec, 0, 86400) ?? 0);
    const wallClockSec = workSec + restSec + idlePauseSec + tailIdleSec;
    const activeWorkoutSec = workSec + restSec;
    const effectiveSetsPerActiveHour = round1(num(v.effectiveSetsPerActiveHour, 0, 300) ?? 0);
    const medianRestAdherenceRatio =
      v.medianRestAdherenceRatio === null
        ? null
        : num(v.medianRestAdherenceRatio, 0, 50) !== undefined
          ? round2(num(v.medianRestAdherenceRatio, 0, 50)!)
          : null;
    const shortRestSharePct = Math.round(num(v.shortRestSharePct, 0, 100) ?? 0);
    const focusRatio = round2(num(v.focusRatio, 0, 1) ?? (wallClockSec > 0 ? activeWorkoutSec / wallClockSec : 1));
    const estimatedNetEeeKcal = Math.round(num(v.estimatedNetEeeKcal, 0, 5000) ?? 0);
    const idleSegments: IdleSegment[] = Array.isArray(v.idleSegments)
      ? v.idleSegments
          .slice(0, 60)
          .map((item) => {
            if (!item || typeof item !== "object" || Array.isArray(item)) return null;
            const seg = item as Record<string, unknown>;
            if (typeof seg.afterSetId !== "string" || !seg.afterSetId.length || seg.afterSetId.length > 80) return null;
            const totalGapSec = num(seg.totalGapSec, 0, 86400);
            const classifiedIdleSec = num(seg.classifiedIdleSec, 0, 86400);
            if (totalGapSec === undefined || classifiedIdleSec === undefined) return null;
            return {
              afterSetId: seg.afterSetId,
              ...(typeof seg.beforeSetId === "string" && seg.beforeSetId.length <= 80
                ? { beforeSetId: seg.beforeSetId }
                : {}),
              totalGapSec: Math.round(totalGapSec),
              classifiedIdleSec: Math.round(classifiedIdleSec),
              overriddenByUser: seg.overriddenByUser === true,
            };
          })
          .filter((x): x is IdleSegment => x !== null)
      : [];
    return {
      sessionStartedAtMs: Math.trunc(sessionStartedAtMs),
      effectiveFinishAtMs: Math.trunc(effectiveFinishAtMs),
      wallClockSec,
      workSec,
      restSec,
      idlePauseSec,
      tailIdleSec,
      activeWorkoutSec,
      effectiveSetsPerActiveHour,
      medianRestAdherenceRatio,
      shortRestSharePct,
      focusRatio,
      estimatedNetEeeKcal,
      idleSegments,
    };
  }
}
