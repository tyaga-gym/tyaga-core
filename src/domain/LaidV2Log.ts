import { exerciseForEntry } from "../lib/catalog";
import { isCalendarDate } from "../lib/calendar";
import type { SetEntry, V2Rest, V2RestClass, V2SetLog, V2SetMode, V2SetPlan, V2SetTarget, Workout, WorkoutExercise } from "../lib/types";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { PeriodizationRules } from "./PeriodizationRules";

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const enumValue = <T extends string>(value: unknown, values: readonly T[]): value is T => values.some((v) => v === value);
const numberIn = (v: unknown, low: number, high: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= low && v <= high;
const intIn = (v: unknown, low: number, high: number): v is number => numberIn(v, low, high) && Number.isInteger(v);
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const MAX_REST = 3600;

/** Optional, version-specific facts; malformed optional metadata never prevents saving the diary. */
export class LaidV2Log {
  static modes = ["normal", "calibration", "deload", "return", "readiness", "adjusted"] as const;

  static context(entry: WorkoutExercise, set?: SetEntry): string {
    const spec = exerciseForEntry(entry)?.recording;
    const identity = ExecutionIdentity.key(entry, set);
    const station = entry.machineSnapshot?.calibration;
    return JSON.stringify([identity, spec?.loadMode, station?.stackRatio ?? null, station?.pulleyRatio ?? null]);
  }

  static load(entry: WorkoutExercise, set: SetEntry): number {
    return exerciseForEntry(entry)?.recording.loadMode === "assisted_bodyweight" ? (set.assistanceKg ?? 0) : set.weight;
  }

  static withLoad(entry: WorkoutExercise, set: SetEntry, loadKg: number): SetEntry {
    return exerciseForEntry(entry)?.recording.loadMode === "assisted_bodyweight" ? { ...set, assistanceKg: loadKg } : { ...set, weight: loadKg };
  }

  static target(set: SetEntry): V2SetTarget | undefined {
    return set.laidV2?.plan?.effective ?? set.laidV2?.plan?.target;
  }

  static actualRir(set: Pick<SetEntry, "rir" | "laidV2">): number | null {
    return set.laidV2?.rirSource === "explicit" && numberIn(set.rir, 0, 10) ? set.rir : null;
  }

  /** Плановый RIR требует подтверждения. У обычной записи замер отдыха не меняет RIR. */
  static effectiveRir(set: Pick<SetEntry, "rir" | "laidV2">): number | null {
    const log = set.laidV2;
    if (!log) return set.rir ?? null;
    // Free workouts write only timestamps and a same-exercise measured pause.
    if (!log.plan && !log.rirSource && !log.suppressed && log.startedAt !== undefined &&
        log.rest?.source === "measured" && log.rest.sameSeconds !== undefined && log.rest.sameSeconds === log.rest.globalSeconds &&
        !log.rest.interveningWork) return set.rir ?? null;
    return this.actualRir(set);
  }

  static working(entry: WorkoutExercise, set: SetEntry): boolean {
    const rom = ExecutionIdentity.profile(entry, set)?.rom;
    return set.done && !set.warmup && (!set.kind || set.kind === "normal") && set.reps > 0 &&
      (rom === undefined || rom === "full") && exerciseForEntry(entry)?.recording.type !== "duration";
  }

  static mod(entry: WorkoutExercise, set: SetEntry, patch: { loadKg?: number; reps?: number; rir?: number; restSeconds?: number }, mode: V2SetMode): SetEntry {
    if (set.done || set.warmup || set.laidV2?.startedAt !== undefined) return set;
    const plan = set.laidV2?.plan;
    if (!plan) return set;
    const current = plan.effective ?? plan.target;
    const { reps, loadKg } = patch;
    const effective: V2SetTarget = {
      ...current, ...patch,
      ...(reps !== undefined && reps < current.min ? { min: reps } : {}),
      ...(reps !== undefined && reps > current.max ? { max: reps } : {}),
    };
    const next = loadKg === undefined ? set : this.withLoad(entry, set, loadKg);
    return {
      ...next, ...(reps === undefined ? {} : { reps }),
      laidV2: { ...set.laidV2, plan: { ...plan, effective, mode: mode === "adjusted" && plan.mode !== "normal" ? plan.mode : mode } },
    };
  }

  static measuredSeconds(set: SetEntry): number | undefined {
    const rest = set.laidV2?.rest;
    const plan = set.laidV2?.plan;
    if (rest?.source !== "measured" || !plan) return;
    if (plan.index === 0) return rest.warmupSeconds ?? rest.sameSeconds ?? (plan.role !== "top" ? rest.globalSeconds : undefined);
    return rest.sameSeconds;
  }

  static restClass(set: SetEntry): V2RestClass | "unknown" {
    const rest = set.laidV2?.rest;
    const target = this.target(set);
    if (!rest || !target) return "unknown";
    if (rest.source === "manual") return rest.category;
    if (rest.interveningWork) return "unknown";
    const seconds = this.measuredSeconds(set);
    if (seconds === undefined) return "unknown";
    return seconds < target.restSeconds * 0.75 ? "short" : seconds > target.restSeconds * 1.35 ? "long" : "normal";
  }

  static trustedRest(set: SetEntry): boolean {
    return set.laidV2?.rest?.source === "measured" && this.restClass(set) === "normal";
  }

  /** A top set can still inform a trend after a longer rest. Do not loosen
   * matching for historical rep ranges, calibration or accessory upgrades. */
  static usableTopRest(set: SetEntry): boolean {
    const seconds = this.measuredSeconds(set);
    const plan = set.laidV2?.plan;
    if (seconds === undefined || !plan || plan.role !== "top" || set.laidV2?.rest?.source !== "measured" || set.laidV2.rest.interveningWork) return false;
    return this.restClass(set) !== "short" && seconds <= plan.target.restSeconds * 2;
  }

  /** Вне DUP достаточно одной метки из черновика — последней галочки перед явным стартом. */
  static beginAfter(endedAt: number, now: number): V2SetLog | undefined {
    if (!intIn(endedAt, 1, now) || now - endedAt > MAX_REST * 1000) return;
    const sameSeconds = Math.round((now - endedAt) / 1000);
    return { startedAt: now, rest: { source: "measured", sameSeconds, globalSeconds: sameSeconds } };
  }

  /** Invoked by an explicit start tap. Timer deadlines and done→done gaps are never used. */
  static begin(workout: Workout, entry: WorkoutExercise, set: SetEntry, now: number): V2SetLog {
    const prior = workout.exercises.flatMap((e) => e.sets.flatMap((s) =>
      s.id !== set.id && s.done && s.laidV2?.endedAt !== undefined && s.laidV2.endedAt <= now
        ? [{ entry: e, set: s, end: s.laidV2.endedAt }] : [],
    )).sort((a, b) => b.end - a.end);
    const key = this.context(entry, set);
    const same = prior.find((p) => !p.set.warmup && this.context(p.entry, p.set) === key);
    const warmup = !same ? prior.find((p) => p.set.warmup && this.context(p.entry, p.set) === key) : undefined;
    const global = prior[0];
    if (global && prior[1] && global.end - prior[1].end < 3_000) return { ...set.laidV2, startedAt: now, rest: undefined };
    const seconds = (end: number | undefined) => {
      if (end === undefined || now - end > MAX_REST * 1000) return undefined;
      return Math.round((now - end) / 1000);
    };
    const sameSeconds = seconds(same?.end), warmupSeconds = seconds(warmup?.end), globalSeconds = seconds(global?.end);
    const baseline = same?.end ?? warmup?.end;
    const currentMuscles = new Set(exerciseForEntry(entry)?.primary ?? []);
    const overlaps = (e: WorkoutExercise) => {
      const ex = exerciseForEntry(e);
      return !ex || !currentMuscles.size || ex.primary.some((m) => currentMuscles.has(m));
    };
    const interveningWork = baseline !== undefined && prior.some((p) => p.end > baseline && !p.set.warmup &&
      this.context(p.entry, p.set) !== key && overlaps(p.entry));
    const rest = sameSeconds !== undefined || warmupSeconds !== undefined || globalSeconds !== undefined
      ? { source: "measured" as const, ...(sameSeconds === undefined ? {} : { sameSeconds }), ...(warmupSeconds === undefined ? {} : { warmupSeconds }), ...(globalSeconds === undefined ? {} : { globalSeconds }), ...(interveningWork ? { interveningWork: true as const } : {}) }
      : undefined;
    return { ...set.laidV2, startedAt: now, rest: set.laidV2?.rest?.source === "manual" ? set.laidV2.rest : rest };
  }

  static normalize(value: unknown): V2SetLog | undefined {
    if (!record(value)) return;
    const target = (raw: unknown): V2SetTarget | undefined => {
      if (!record(raw) || !numberIn(raw.loadKg, 0, 1000) || !intIn(raw.min, 1, 200) || !intIn(raw.max, raw.min, 200) || !intIn(raw.reps, raw.min, raw.max) || !numberIn(raw.rir, 0, 10) || !intIn(raw.restSeconds, 15, 600)) return;
      return { loadKg: raw.loadKg, reps: raw.reps, min: raw.min, max: raw.max, rir: raw.rir, restSeconds: raw.restSeconds };
    };
    const p = value.plan;
    const base = record(p) ? target(p.target) : undefined;
    let plan: V2SetPlan | undefined;
    if (base && record(p) && text(p.cycleId, 80) && typeof p.scheduledDate === "string" && isCalendarDate(p.scheduledDate) && enumValue(p.slot, PeriodizationRules.DAYS) &&
      intIn(p.week, 0, 12) && (p.wave === 1 || p.wave === 2 || p.wave === 3) && enumValue(p.stimulus, ["H", "M", "S"]) &&
      enumValue(p.role, ["top", "backoff", "wave", "aux"]) && intIn(p.index, 0, 29) && text(p.context, 1024) && enumValue(p.mode, this.modes)) {
      const effective = target(p.effective);
      plan = { cycleId: p.cycleId, scheduledDate: p.scheduledDate, slot: p.slot, week: p.week, wave: p.wave, stimulus: p.stimulus, role: p.role, index: p.index, context: p.context, target: base, mode: p.mode, ...(effective ? { effective } : {}), ...(numberIn(p.tmKg, 1, 500) ? { tmKg: p.tmKg } : {}) };
    }
    const endedAt = intIn(value.endedAt, 1, 8.64e15) ? value.endedAt : undefined;
    const startedAt = intIn(value.startedAt, 1, endedAt ?? 8.64e15) ? value.startedAt : undefined;
    const r = value.rest;
    let rest: V2Rest | undefined;
    if (record(r) && r.source === "manual" && enumValue(r.category, ["short", "normal", "long"])) rest = { source: "manual", category: r.category };
    if (record(r) && r.source === "measured") {
      const { sameSeconds, globalSeconds, warmupSeconds } = r;
      rest = { source: "measured", ...(intIn(sameSeconds, 0, MAX_REST) ? { sameSeconds } : {}), ...(intIn(globalSeconds, 0, MAX_REST) ? { globalSeconds } : {}), ...(intIn(warmupSeconds, 0, MAX_REST) ? { warmupSeconds } : {}), ...(r.interveningWork === true ? { interveningWork: true } : {}) };
    }
    const rirSource = value.rirSource === "explicit" ? value.rirSource : undefined;
    const suppressed = value.suppressed === true;
    return plan || rest || startedAt || endedAt || rirSource || suppressed
      ? { ...(plan ? { plan } : {}), ...(rest ? { rest } : {}), ...(startedAt ? { startedAt } : {}), ...(endedAt ? { endedAt } : {}), ...(rirSource ? { rirSource } : {}), ...(suppressed ? { suppressed: true } : {}) }
      : undefined;
  }
}
