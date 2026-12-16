import { daysBetween } from "../lib/calendar";
import { exerciseForEntry } from "../lib/catalog";
import type { LaidDay, LaidMaxes, RoutinePeriodization, SetEntry, V2SetPlan, Workout, WorkoutExercise } from "../lib/types";
import { LaidV2Log } from "./LaidV2Log";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";
import { equipmentStepKg, roundDownToEquipment, roundToEquipment, type ProgressionInventory } from "./ProgressionEngine";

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
    if (!target || set.laidV2?.plan?.context !== LaidV2Log.context(entry, set)) return false;
    const actual = LaidV2Log.load(entry, set);
    if (actual === target.loadKg) return true;
    // Bodyweight variations and large deviations require their own comparison, not the rep delta.
    const mode = exerciseForEntry(entry)?.recording.loadMode;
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
          const estimate = OneRepMaxFormulas.rirAdjustedEpley(s.weight, s.reps, rir) ?? 0;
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
      const estimatedGain = OneRepMaxFormulas.epley(load, set.reps + reserve) /
        OneRepMaxFormulas.epley(target.loadKg, target.reps + target.rir) - 1;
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

  static lastSlotSets(workouts: readonly Workout[], reference: WorkoutExercise, cycleId: string, slot: LaidDay, scheduledDate: string, today: string): SetEntry[] {
    const key = LaidV2Log.context(reference);
    const relevant = workouts.filter((w) => w.date <= today && (w.programDate ?? w.date) < scheduledDate && this.regular(w))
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
    return set.laidV2?.plan?.mode === "normal" && !set.laidV2.suppressed && LaidV2Log.trustedRest(set) && this.loadComparable(entry, set) && rir !== null && rir >= Math.max(1, (LaidV2Log.target(set)?.rir ?? 2) - 0.5) && rir <= 3;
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

  static nextLoad(entry: WorkoutExercise, current: number, inv: ProgressionInventory, up: boolean): number {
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
    return baseline > 0 && Math.abs(next - current) / baseline <= 0.1 + 1e-9 ? next : current;
  }

  static waveLoad(entry: WorkoutExercise, set: SetEntry, reps: number, inv: ProgressionInventory): number | undefined {
    const mode = exerciseForEntry(entry)?.recording.loadMode;
    if (!mode || !["total_external", "per_implement", "machine_stack"].includes(mode)) return;
    const prev = LaidV2Log.load(entry, set);
    const rir = LaidV2Log.actualRir(set);
    if (!(prev > 0) || rir === null || rir > 3 || set.reps + rir > 15 || !LaidV2Log.trustedRest(set) || !this.loadComparable(entry, set)) return;
    const raw = OneRepMaxFormulas.epley(prev, set.reps + rir) / (1 + (reps + 2) / 30);
    const bounded = Math.max(prev * 0.8, Math.min(prev * 1.2, rir === 0 ? Math.min(prev, raw) : raw));
    const result = roundToEquipment(bounded, mode, inv, "floor");
    return result >= prev * 0.8 && result <= bounded + 1e-9 ? result : prev;
  }

  static restAdvice(entry: WorkoutExercise, set: SetEntry, next: SetEntry): { text: string; rest?: number; decrease?: true } | null {
    const p = set.laidV2?.plan;
    const t = LaidV2Log.target(set), n = LaidV2Log.target(next);
    if (!p || !t || !n || !LaidV2Log.working(entry, set) || p.mode === "deload" || set.laidV2?.suppressed ||
      next.done || next.warmup || next.laidV2?.startedAt !== undefined || next.laidV2?.suppressed ||
      next.laidV2?.plan?.mode === "deload" || p.context !== LaidV2Log.context(entry, set) ||
      p.context !== next.laidV2?.plan?.context || p.context !== LaidV2Log.context(entry, next)) return null;
    const rir = LaidV2Log.actualRir(set);
    const weak = set.reps < t.min || rir === 0;
    const rest = LaidV2Log.restClass(set);
    if (weak && rest === "short") {
      const restSeconds = Math.min(600, n.restSeconds + (rir === 0 ? 60 : 0));
      return { text: rir === 0
        ? "Короткая пауза и ни одного повтора в запасе. Добавь минуту к следующему отдыху или облегчи подход."
        : "Пауза была короткой. Сначала отдохни по плану, вес пока оставь.", rest: restSeconds };
    }
    if (weak && rir !== null && rest === "normal" && p.index < 2 && this.loadComparable(entry, set)) {
      return { text: rir === 0 ? "Запаса не осталось. Можно облегчить следующий подход, не меняя ТМ."
        : "Повторов меньше плана при обычной паузе. Можно облегчить следующий подход.", decrease: true };
    }
    if (rir === 0) return { text: "Запаса не осталось. Не прибавляй вес; остановись раньше в следующем подходе." };
    if (weak && rir === null) return { text: "Повторов меньше плана. Укажи запас, чтобы отличить недобор от отказа." };
    if (set.reps >= t.max && rest === "long" && LaidV2Log.usableTopRest(set) && rir !== null) {
      return { text: "Пауза была длиннее плана. Топ-сет можно учесть при проверке ТМ, но не как пример обычной паузы." };
    }
    if (set.reps >= t.max && (rest === "long" || rir === null)) return { text: rest === "long" ? "Пауза была длиннее плана. Подтверди результат при обычном отдыхе." : "Укажи фактический запас, чтобы сравнить с планом." };
    if (set.reps >= t.max && rir !== null && rir >= t.rir && rest === "normal" && this.loadComparable(entry, set)) return { text: "Подход выполнен с запасом. Остальные — по плану; результат учтётся при следующем расчёте." };
    return null;
  }
}
