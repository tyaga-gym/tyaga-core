import { daysBetween } from "../lib/calendar";
import { exerciseForEntry } from "../lib/catalog";
import type { LaidDay, LaidMaxes, RoutinePeriodization, SetEntry, V2SetPlan, Workout, WorkoutExercise } from "../lib/types";
import {
  EquipmentStepPolicy,
  equipmentStepKg,
  roundDownToEquipment,
  roundToEquipment,
  toProgressionInventory,
  type ProgressionInventory,
  type StepUpgradeStrategy,
} from "./EquipmentStepPolicy";
import { IntraSessionAutoregulator } from "./IntraSessionAutoregulator";
import { LaidV2Log } from "./LaidV2Log";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";

export const V2_LIFT_BY_SLOT: Partial<Record<LaidDay, keyof LaidMaxes>> = { legs1: "squat", legs2: "squat", push1: "bench", push2: "ohp", pull1: "deadlift" };
const WINDOW_DAYS = 28;

export type V2SessionSignal = Pick<V2SetPlan, "wave" | "stimulus" | "context" | "target"> & {
  id: string; date: string; lift: keyof LaidMaxes;
  weight: number; reps: number; rir: number; restSeconds: number; normalRest: boolean;
  delta: number; estimatedGain: number; status: "up" | "down" | "hold";
};

export type V2AnchorPoint = {
  date: string; value: number; comparableCount: number;
  best: { weight: number; reps: number; rir: number; restSeconds: number };
};

type Pair = [V2SessionSignal, V2SessionSignal];
/** Journal facts only. Never persist these as part of a TM stage or treat them as a measured 1RM. */
export type V2TmEvidence = { pair: Pair; improvedOver?: Pair };

export class LaidV2Progression {
  static regular(workout: Workout): boolean {
    return !/\[Разгрузка\]/i.test(workout.name) && !/разгрузочная неделя|активная разгрузка DUP v2|мягкий возврат в DUP v2/i.test(workout.notes);
  }

  static loadComparable(entry: WorkoutExercise, set: SetEntry): boolean {
    const target = LaidV2Log.target(set);
    const plan = set.laidV2?.plan;
    if (!target || plan?.context !== LaidV2Log.context(entry, set)) return false;
    const actual = LaidV2Log.load(entry, set);
    if (actual === target.loadKg) return true;
    const mode = exerciseForEntry(entry)?.recording.loadMode;
    // Initial Week-1 non-percentage sets have loadKg=0 ("pick a weight"); once a real load > 0 is entered, treat it as comparable.
    if (target.loadKg === 0 && plan.tmKg === undefined && actual > 0) {
      return mode === "total_external" || mode === "per_implement" || mode === "machine_stack" ||
        mode === "added_bodyweight" || mode === "assisted_bodyweight";
    }
    // Bodyweight variations and large deviations require their own comparison, not the rep delta.
    return (mode === "total_external" || mode === "per_implement" || mode === "machine_stack") &&
      target.loadKg > 0 && Math.abs(actual - target.loadKg) <= target.loadKg * 0.05;
  }

  /** One value per actual day, a single execution context, never a lifetime max. */
  static anchors(workouts: readonly Workout[], reference: WorkoutExercise, since: string, today: string): V2AnchorPoint[] {
    const key = LaidV2Log.context(reference);
    const mode = exerciseForEntry(reference)?.recording.loadMode;
    if (mode !== "total_external" && mode !== "per_implement" && mode !== "machine_stack") return [];
    const byDate = new Map<string, V2AnchorPoint>();
    for (const w of workouts) {
      if (w.date < since || w.date > today || !this.regular(w)) continue;
      for (const e of w.exercises) {
        if (e.exerciseId !== reference.exerciseId) continue;
        let comparableCount = 0, value = 0;
        let best: V2AnchorPoint["best"] | undefined;
        for (const s of e.sets) {
          const rir = LaidV2Log.actualRir(s);
          const plan = s.laidV2?.plan;
          if (!LaidV2Log.working(e, s) || LaidV2Log.context(e, s) !== key || !plan || s.laidV2?.suppressed || plan.context !== key ||
            !["normal", "calibration"].includes(plan.mode) || !LaidV2Log.trustedRest(s) || rir === null || rir < 1 || rir > 3 ||
            s.weight <= 0 || s.reps + rir > 12 || (plan.mode === "normal" && !this.loadComparable(e, s))) continue;
          comparableCount++;
          const estimate = OneRepMaxFormulas.rirAdjustedAnchored(s.weight, s.reps, rir, 12) ?? 0;
          if (estimate > value) {
            value = estimate;
            best = { weight: s.weight, reps: s.reps, rir, restSeconds: LaidV2Log.measuredSeconds(s)! };
          }
        }
        if (best) {
          const old = byDate.get(w.date);
          if (!old || old.comparableCount < comparableCount || (old.comparableCount === comparableCount && old.value < value)) byDate.set(w.date, { date: w.date, value, comparableCount, best });
        }
      }
    }
    return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
  }

  static aggregate(points: readonly { date: string; value: number }[], today: string): number | null {
    if (!points.length) return null;
    const useful = points.slice(0, 6).sort((a, b) => b.value - a.value).slice(0, 3).reverse();
    const weights = useful.map((s) => Math.pow(0.5, Math.max(0, daysBetween(s.date, today)) / 60));
    const half = weights.reduce((sum, w) => sum + w, 0) / 2;
    let total = 0;
    const result = useful.find((_, i) => (total += weights[i]) >= half)?.value ?? useful[useful.length - 1].value;
    return OneRepMaxFormulas.round(Math.min(result, points[0].value * 1.02));
  }

  static delta(reps: number, rir: number, target: { reps: number; rir: number }): number {
    const d = rir - target.rir;
    const roundedTargetError = !Number.isInteger(target.rir) && Math.abs(d) <= 0.5 ? 0 : d;
    return Math.round((reps - target.reps + (reps > 12 || rir >= 4 ? 0.4 : 0.7) * roundedTargetError) * 100) / 100;
  }

  static signals(p: RoutinePeriodization, workouts: readonly Workout[], today: string, lift: keyof LaidMaxes, exerciseId: string, tm: number, minWeek: number, consumed: ReadonlySet<string>): V2SessionSignal[] {
    const results: V2SessionSignal[] = [];
    const ids = new Set<string>();
    const occurrences = new Set<string>();
    const sorted = [...workouts].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.id.localeCompare(b.id) || (b.revision ?? 0) - (a.revision ?? 0));
    for (const w of sorted) {
      if (ids.has(w.id)) continue;
      ids.add(w.id);
      if (w.date > today || daysBetween(w.date, today) > WINDOW_DAYS || w.date < p.startMonday || !this.regular(w)) continue;
      const entry = w.exercises.find((e) => e.exerciseId === exerciseId);
      if (!entry) continue;
      const set = entry.sets.find((s) => s.laidV2?.plan?.role === "top");
      const plan = set?.laidV2?.plan;
      if (!set || !plan || plan.cycleId !== p.cycleId || plan.scheduledDate < p.startMonday || plan.scheduledDate > today ||
          plan.scheduledDate !== (w.programDate ?? w.date) || V2_LIFT_BY_SLOT[plan.slot] !== lift || plan.week < minWeek ||
          plan.effective || plan.tmKg !== tm || plan.target.loadKg <= 0 || set.laidV2?.suppressed || plan.mode !== "normal" || plan.index !== 0 || !LaidV2Log.working(entry, set) ||
          !LaidV2Log.usableTopRest(set) || !this.loadComparable(entry, set) || set.reps > 12) continue;
      const occurrence = `${plan.slot}:${plan.scheduledDate}`;
      if (occurrences.has(occurrence)) continue;
      occurrences.add(occurrence);
      // A repeated save or split copy does not create another exposure for the same occurrence.
      const id = occurrence;
      if (consumed.has(id)) continue;
      const rir = LaidV2Log.actualRir(set);
      if (rir === null) continue;
      const target = plan.target;
      const reserve = Math.min(rir, 4);
      const delta = this.delta(set.reps, reserve, target);
      const load = LaidV2Log.load(entry, set);
      // A reported large reserve is evidence of ease, not a precise number of extra reps.
      // Compare against this day's target, not a lifetime best or the previous wave's load.
      const estimatedGain = OneRepMaxFormulas.anchoredE1rm(load, set.reps + reserve) /
        OneRepMaxFormulas.anchoredE1rm(target.loadKg, target.reps + target.rir) - 1;
      const extraReps = set.reps > target.reps && delta >= 1.5 && rir >= target.rir - 0.5;
      const extraReserve = set.reps >= target.reps && reserve - target.rir >= 1;
      const up = load >= target.loadKg && rir > 0 && estimatedGain > 0 && (extraReps || extraReserve);
      const status = up ? "up" : delta < -1 && load <= target.loadKg * 1.01 ? "down" : "hold";
      results.push({
        id, date: w.date, lift, stimulus: plan.stimulus, wave: plan.wave, context: plan.context, target,
        weight: load, reps: set.reps, rir, restSeconds: LaidV2Log.measuredSeconds(set)!, normalRest: LaidV2Log.trustedRest(set),
        delta, estimatedGain, status,
      });
    }
    return results;
  }

  static confirmed(signals: readonly V2SessionSignal[]): Pair | null {
    const [a, b] = signals.slice(-2);
    if (!a || !b || a.lift !== b.lift || a.context !== b.context || a.status !== b.status || b.status === "hold") return null;
    if (Math.max(a.target.restSeconds, b.target.restSeconds) > 1.35 * Math.min(a.target.restSeconds, b.target.restSeconds)) return null;
    const gap = daysBetween(a.date, b.date);
    return gap >= 1 && gap <= WINDOW_DAYS ? [a, b] : null;
  }

  /** Compare actual performance separately from meeting a plan. `signals` already
   * enforces the same TM, cycle, reset boundary and 28-day window. Match the
   * latest eligible dates BEFORE testing improvement; never cherry-pick a low. */
  static evidence(signals: readonly V2SessionSignal[], pair: Pair): V2TmEvidence {
    const [a, b] = pair;
    if (b.status !== "up" || !a.normalRest || !b.normalRest) return { pair };
    const newest = [...signals].reverse();
    const previous = (current: V2SessionSignal, exclude?: string) => newest.find(s =>
      s.date < a.date && s.date !== exclude && daysBetween(s.date, current.date) >= 7 &&
      s.lift === current.lift && s.context === current.context && s.stimulus === current.stimulus && s.normalRest);
    const priorB = previous(b);
    const priorA = previous(a, priorB?.date);
    const better = (now: V2SessionSignal, before: V2SessionSignal) =>
      now.rir >= before.rir && now.weight >= before.weight && now.reps >= before.reps &&
      (now.weight > before.weight || now.reps > before.reps);
    return priorA && priorB && better(a, priorA) && better(b, priorB)
      ? { pair, improvedOver: [priorA, priorB] } : { pair };
  }

  private static dedupeWorkouts(workouts: readonly Workout[]): Workout[] {
    const unique = new Map<string, Workout>();
    for (const w of workouts) {
      const prev = unique.get(w.id);
      if (
        !prev ||
        (w.revision ?? 0) > (prev.revision ?? 0) ||
        ((w.revision ?? 0) === (prev.revision ?? 0) && (w.updatedAt ?? "") > (prev.updatedAt ?? ""))
      ) {
        unique.set(w.id, w);
      }
    }
    return [...unique.values()];
  }

  static lastSlotSets(workouts: readonly Workout[], reference: WorkoutExercise, cycleId: string, slot: LaidDay, scheduledDate: string, today: string): SetEntry[] {
    const key = LaidV2Log.context(reference);
    const relevant = this.dedupeWorkouts(workouts).filter((w) => w.date <= today && (w.programDate ?? w.date) < scheduledDate && this.regular(w))
      .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || b.id.localeCompare(a.id));
    for (const w of relevant) {
      const e = w.exercises.find((e) => e.exerciseId === reference.exerciseId && LaidV2Log.context(e) === key);
      if (!e) continue;
      const sets = e.sets.filter((s) => {
        const p = s.laidV2?.plan;
        return p?.cycleId === cycleId && p.slot === slot && p.context === key && p.mode === "normal" && !s.laidV2?.suppressed && LaidV2Log.working(e, s) && LaidV2Log.context(e, s) === key;
      });
      if (sets.length) return sets;
    }
    return [];
  }

  static upgradeAllowed(entry: WorkoutExercise, set: SetEntry): boolean {
    const rir = LaidV2Log.actualRir(set);
    return set.laidV2?.plan?.mode === "normal" && !set.laidV2.suppressed && LaidV2Log.trustedRest(set) &&
      this.loadComparable(entry, set) && rir !== null && rir >= Math.max(1, (LaidV2Log.target(set)?.rir ?? 2) - 0.5);
  }

  static stepExtension(
    entry: WorkoutExercise,
    current: number,
    inv: ProgressionInventory,
    options?: { baseRepMin?: number; baseRepMax?: number },
  ): {
    candidate: number;
    relJump: number;
    relJumpPm: number;
    repBonus: number;
    effectiveRepMax: number;
    repCap: number;
    maxJumpRatio: number;
    strategy: StepUpgradeStrategy;
    canStepUp: boolean;
  } {
    const def = exerciseForEntry(entry);
    const mode = def?.recording.loadMode ?? "legacy_unspecified";
    const baseRepMin = options?.baseRepMin ?? entry.repMin ?? 8;
    const baseRepMax = options?.baseRepMax ?? entry.repMax ?? Math.max(baseRepMin, 12);
    const policy = EquipmentStepPolicy.resolve({
      loadMode: mode,
      currentLoadKg: current,
      bodyMassKg: entry.bodyMassKg,
      baseRepMin,
      baseRepMax,
      inventory: inv,
      repCap: EquipmentStepPolicy.repCapForExercise(def),
      requireBodyMass: true,
      upRoundMode: "ceil",
    });
    return {
      candidate: policy.candidateLoadKg,
      relJump: policy.relJump,
      relJumpPm: policy.relJumpPm,
      repBonus: policy.repBonus,
      effectiveRepMax: policy.effectiveRepMax,
      repCap: policy.repCap,
      maxJumpRatio: policy.maxJumpRatio,
      strategy: policy.strategy,
      canStepUp: policy.canStepUp,
    };
  }

  static comfortLoad(entry: WorkoutExercise, set: SetEntry, fraction: number, inv: ProgressionInventory): number {
    const mode = exerciseForEntry(entry)?.recording.loadMode;
    const load = LaidV2Log.load(entry, set);
    if (!mode || mode === "bodyweight" || mode === "legacy_unspecified") return load;
    if (mode === "assisted_bodyweight") {
      const available = entry.bodyMassKg === undefined ? undefined : entry.bodyMassKg - load;
      if (available === undefined || available <= 0) return load;
      const next = roundToEquipment(load + available * (1 - fraction), mode, inv, "ceil");
      return next >= entry.bodyMassKg! ? load : next;
    }
    return load > 0 ? roundDownToEquipment(load * fraction, load, mode, inv) : load;
  }

  static nextLoad(entry: WorkoutExercise, current: number, inv: ProgressionInventory, up: boolean, maxJumpRatio = 0.1): number {
    const mode = exerciseForEntry(entry)?.recording.loadMode;
    if (!mode || mode === "bodyweight" || mode === "legacy_unspecified") return current;
    const invert = mode === "assisted_bodyweight";
    const increaseValue = invert ? !up : up;
    const step = equipmentStepKg(current, mode, inv);
    const rack = mode === "per_implement" && inv.dumbbellStepsKg?.length ? [...inv.dumbbellStepsKg].sort((a, b) => a - b) : null;
    const next = rack ? (increaseValue ? rack.find((v) => v > current) : [...rack].reverse().find((v) => v < current)) ?? current
      : roundToEquipment(Math.max(0, current + (increaseValue ? step : -step)), mode, inv, increaseValue ? "ceil" : "floor");
    if (increaseValue ? next <= current : next >= current) return current;
    if (!up) return invert && entry.bodyMassKg !== undefined && next >= entry.bodyMassKg ? current : next;
    const baseline = invert || mode === "added_bodyweight"
      ? (entry.bodyMassKg === undefined ? 0 : entry.bodyMassKg + (invert ? -current : current))
      : current;
    return baseline > 0 && Math.abs(next - current) / baseline <= maxJumpRatio + 1e-9 ? next : current;
  }

  /**
   * Кусочно-рациональный коэффициент `PW_45` в десятых долях повторений (`r10 = reps * 10`).
   * До 10 повт. совпадает с Эпли (`900 + 3*r10`), выше 10 повт. демпфирует наклон (`1000 + 2*r10`),
   * непрерывно стыкуясь в точке `r10 = 100` (`1200`). Совпадает 1-в-1 с `pw45Factor10` в Lean 4.
   */
  static pw45Factor10(r10: number): number {
    const clean = Math.max(0, Math.trunc(r10));
    return clean <= 100 ? 900 + 3 * clean : 1000 + 2 * clean;
  }

  /**
   * Чистый целочисленный расчёт волнового веса (сантиграммы `kg * 100`) без float64-дрейфа.
   * Совпадает побитово с `waveLoadSpec` в `PeriodizationSpec.lean`.
   */
  static waveLoadIntegerCg(params: {
    prevCg: number;
    prevReps: number;
    rir10: number;
    targetReps: number;
    targetRir10: number;
    stepCg: number;
    minLoadCg: number;
  }): { clampedNum: number; clampedDen: number; snappedCg: number } {
    const prevCg = Math.max(0, Math.trunc(params.prevCg));
    const stepCg = Math.max(1, Math.trunc(params.stepCg));
    const minLoadCg = Math.max(0, Math.trunc(params.minLoadCg));
    const rir10 = Math.max(0, Math.trunc(params.rir10));
    const reserve10 = Math.min(rir10, 40);
    const effPrev10 = Math.min(220, Math.max(0, Math.trunc(params.prevReps)) * 10 + reserve10);
    const effTarg10 = Math.max(10, Math.max(0, Math.trunc(params.targetReps)) * 10 + Math.max(0, Math.trunc(params.targetRir10)));

    let num = LaidV2Progression.pw45Factor10(effPrev10);
    const den = LaidV2Progression.pw45Factor10(effTarg10);
    if (rir10 === 0 && num > den) {
      num = den;
    }

    // Exact cross-multiplied clamp into [18/25, 5/4] = [0.72, 1.25]
    let clampedNum = num;
    let clampedDen = den;
    if (25 * num < 18 * den) {
      clampedNum = 18;
      clampedDen = 25;
    } else if (4 * num > 5 * den) {
      clampedNum = 5;
      clampedDen = 4;
    }

    const k = Math.floor((prevCg * clampedNum) / (clampedDen * stepCg));
    const floorCg = k * stepCg;
    const minBounded = minLoadCg > 0 && floorCg < minLoadCg ? minLoadCg : floorCg;
    // Never climb above the bounded target due to minLoadCg (e.g. sub-barbell EZ-bar weights)
    const snappedCg =
      minBounded * clampedDen <= prevCg * clampedNum && 25 * minBounded >= 18 * prevCg
        ? minBounded
        : floorCg >= 0 && 25 * floorCg >= 18 * prevCg && floorCg * clampedDen <= prevCg * clampedNum
          ? floorCg
          : prevCg;
    return { clampedNum, clampedDen, snappedCg };
  }

  static waveLoad(
    entry: WorkoutExercise,
    set: SetEntry,
    reps: number,
    inv: ProgressionInventory,
    targetRirOverride?: number,
  ): number | undefined {
    const mode = exerciseForEntry(entry)?.recording.loadMode;
    if (!mode || !["total_external", "per_implement", "machine_stack"].includes(mode)) return;
    const prev = LaidV2Log.load(entry, set);
    const rir = LaidV2Log.actualRir(set);
    if (!(prev > 0) || rir === null || set.reps <= 0 || set.reps > 40 || !LaidV2Log.trustedRest(set) || !this.loadComparable(entry, set)) return;

    const prevCg = Math.round(prev * 100);
    const rir10 = Math.max(0, Math.round(rir * 10));
    const targetRir = targetRirOverride ?? LaidV2Log.target(set)?.rir ?? 2;
    const targetRir10 = Math.max(0, Math.round(targetRir * 10));

    const reserve10 = Math.min(rir10, 40);
    const effPrev10 = Math.min(220, Math.trunc(set.reps) * 10 + reserve10);
    const effTarg10 = Math.max(10, Math.trunc(reps) * 10 + targetRir10);
    let num = LaidV2Progression.pw45Factor10(effPrev10);
    const den = LaidV2Progression.pw45Factor10(effTarg10);
    if (rir10 === 0 && num > den) num = den;

    let clampedNum = num;
    let clampedDen = den;
    if (25 * num < 18 * den) {
      clampedNum = 18;
      clampedDen = 25;
    } else if (4 * num > 5 * den) {
      clampedNum = 5;
      clampedDen = 4;
    }

    let resultCg = prevCg;
    if (mode === "per_implement" && inv.dumbbellStepsKg?.length) {
      const rackCg = [...inv.dumbbellStepsKg].map((v) => Math.round(v * 100)).sort((a, b) => a - b);
      let bestCg = rackCg[0];
      for (let i = rackCg.length - 1; i >= 0; i--) {
        if (rackCg[i] * clampedDen <= prevCg * clampedNum) {
          bestCg = rackCg[i];
          break;
        }
      }
      if (25 * bestCg >= 18 * prevCg && bestCg * clampedDen <= prevCg * clampedNum) {
        resultCg = bestCg;
      }
    } else {
      const approxTargetKg = (prevCg * clampedNum) / (clampedDen * 100);
      const stepCg = Math.max(50, Math.round(equipmentStepKg(approxTargetKg, mode, inv) * 100));
      const minLoadCg =
        mode === "total_external" && prevCg >= Math.round(inv.barbellWeightKg * 100)
          ? Math.round(inv.barbellWeightKg * 100)
          : stepCg;
      resultCg = LaidV2Progression.waveLoadIntegerCg({
        prevCg,
        prevReps: set.reps,
        rir10,
        targetReps: reps,
        targetRir10,
        stepCg,
        minLoadCg,
      }).snappedCg;
    }

    // If flooring left weight unchanged despite >= +12.5% bounded increase and clean RIR >= 1, step up once within +25%
    if (resultCg === prevCg && rir10 >= 10 && 8 * clampedNum >= 9 * clampedDen) {
      const stepped = this.nextLoad(entry, prev, inv, true, 0.25);
      const steppedCg = Math.round(stepped * 100);
      if (steppedCg > prevCg && 4 * steppedCg <= 5 * prevCg) {
        return stepped;
      }
    }
    return resultCg / 100;
  }

  /**
   * 5-состоячная машина отдыха для внутритренировочной авторегуляции:
   * различает 1-й рабочий подход (`first_set`, где межсетовой паузы ещё не было)
   * от пропущенного таймера на подходах >= 2 (`unknown`).
   */
  static restState(set: SetEntry): "first_set" | "normal" | "short" | "long" | "unknown" {
    const rest = LaidV2Log.restClass(set);
    if (rest !== "unknown") return rest;
    return set.laidV2?.plan?.index === 0 ? "first_set" : "unknown";
  }

  static restAdvice(
    entry: WorkoutExercise,
    set: SetEntry,
    next: SetEntry,
    inv: ProgressionInventory = toProgressionInventory(),
  ): { text: string; rest?: number; decrease?: true; increase?: number; targetReps?: number } | null {
    const p = set.laidV2?.plan;
    const t = LaidV2Log.target(set), n = LaidV2Log.target(next);
    if (!p || !t || !n || !LaidV2Log.working(entry, set) || p.mode === "deload" || set.laidV2?.suppressed ||
      next.done || next.warmup || next.laidV2?.startedAt !== undefined || next.laidV2?.suppressed ||
      next.laidV2?.plan?.mode === "deload" || p.context !== LaidV2Log.context(entry, set) ||
      p.context !== next.laidV2?.plan?.context || p.context !== LaidV2Log.context(entry, next)) return null;
    const rir = LaidV2Log.actualRir(set);
    const weak = set.reps < t.min || rir === 0;
    const state = LaidV2Progression.restState(set);
    if (weak && state === "short") {
      const restSeconds = Math.min(600, n.restSeconds + (rir === 0 ? 60 : 0));
      return { text: rir === 0
        ? "Короткая пауза и ни одного повтора в запасе. Добавь минуту к следующему отдыху или облегчи подход."
        : "Пауза была короткой. Сначала отдохни по плану, вес пока оставь.", rest: restSeconds };
    }
    if (weak && rir !== null && state === "normal" && p.index < 2 && this.loadComparable(entry, set)) {
      return { text: rir === 0 ? "Запаса не осталось. Можно облегчить следующий подход, не меняя ТМ."
        : "Повторов меньше плана при обычной паузе. Можно облегчить следующий подход.", decrease: true };
    }
    if (rir === 0) return { text: "Запаса не осталось. Не прибавляй вес; остановись раньше в следующем подходе." };
    if (weak && rir === null) return { text: "Повторов меньше плана. Укажи запас, чтобы отличить недобор от отказа." };
    if (set.reps >= t.max && state === "long" && LaidV2Log.usableTopRest(set) && rir !== null) {
      return { text: "Пауза была длиннее плана. Топ-сет можно учесть при проверке ТМ, но не как пример обычной паузы." };
    }
    if (set.reps >= t.max && (state === "long" || rir === null)) return { text: state === "long" ? "Пауза была длиннее плана. Подтверди результат при обычном отдыхе." : "Укажи фактический запас, чтобы сравнить с планом." };

    if (p.tmKg === undefined && state !== "short" && state !== "long" && rir !== null && rir >= 2) {
      const def = exerciseForEntry(entry);
      const repCap = Math.max(t.max, EquipmentStepPolicy.repCapForExercise(def));
      const dev100 = Math.round((set.reps - t.max + (rir - t.rir)) * 100);
      const intraStatus = IntraSessionAutoregulator.classifyStatus(1, Math.max(10, t.max), dev100).status;
      const strongUnderload =
        (set.reps >= t.max + 3 && rir >= t.rir + 1) ||
        (set.reps >= t.max && rir >= 4) ||
        (intraStatus === "high_performance" && set.reps >= t.max);
      const cappedTargetReps = Math.min(repCap, set.reps);

      if (state === "first_set" && strongUnderload) {
        const currentLoad = LaidV2Log.load(entry, set);
        const nextKg = currentLoad > 0 ? this.nextLoad(entry, currentLoad, inv, true, 0.15) : currentLoad;
        if (nextKg !== currentLoad) {
          return { text: "Первый подход выполнен заметно легче плана. Можно скорректировать вес на следующий подход.", increase: nextKg };
        }
        if (cappedTargetReps > n.reps) {
          return { text: `Подход выполнен с хорошим запасом. На следующий подход можно целиться в ${cappedTargetReps} повт.`, targetReps: cappedTargetReps };
        }
      } else if (state === "normal" && strongUnderload) {
        const currentLoad = LaidV2Log.load(entry, set);
        const nextKg = currentLoad > 0 ? this.nextLoad(entry, currentLoad, inv, true, 0.15) : currentLoad;
        if (nextKg !== currentLoad) {
          return { text: "Подход выполнен заметно легче плана при обычной паузе. Можно изменить вес на следующий подход.", increase: nextKg };
        }
        if (cappedTargetReps > n.reps) {
          return { text: `Подход выполнен с хорошим запасом. На следующий подход можно целиться в ${cappedTargetReps} повт.`, targetReps: cappedTargetReps };
        }
      } else if (state === "unknown" && strongUnderload) {
        // На подходах >= 2 без замеренной паузы никогда не предлагаем автокнопку повышения веса:
        // без таймера легко спутать недоотдых или 8-минутную паузу с лёгким весом.
        const currentLoad = LaidV2Log.load(entry, set);
        const softKg = currentLoad > 0 ? this.nextLoad(entry, currentLoad, inv, true, 0.125) : currentLoad;
        const stepHint = softKg !== currentLoad ? ` Ориентир шага — ${softKg} кг.` : "";
        return {
          text: `Подход выполнен с большим запасом, но пауза не замерена — запусти таймер для точной авторегуляции.${stepHint}`,
          ...(cappedTargetReps > n.reps ? { targetReps: cappedTargetReps } : {}),
        };
      }
    }
    if (set.reps >= t.max && rir !== null && rir >= t.rir && state === "normal" && this.loadComparable(entry, set)) return { text: "Подход выполнен с запасом. Остальные — по плану; результат учтётся при следующем расчёте." };
    return null;
  }
}
