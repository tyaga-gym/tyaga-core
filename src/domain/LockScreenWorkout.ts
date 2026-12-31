import { entryName, exerciseForEntry, recordingLabel } from "../lib/catalog";
import { isCalendarDate, validTimeZone } from "../lib/calendar";
import type { Draft } from "../lib/draft";
import type { Routine, Settings, Workout } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { BackdatedWorkout } from "./BackdatedWorkout";
import { BiomechanicsProfileStore } from "./BiomechanicsProfile";
import { DeloadEngine } from "./DeloadEngine";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { LaidDupPlan } from "./LaidDupPlan";
import { LaidV2Log } from "./LaidV2Log";
import { RestLoadHistory } from "./RestLoadHistory";
import { SetCompleteness } from "./SetCompleteness";
import { WorkoutFlow, type WorkoutSetPosition } from "./WorkoutFlow";
import { WorkoutIdleClock } from "./WorkoutIdleClock";
import { WorkoutRestTimer } from "./WorkoutRestTimer";
import { WorkoutSetRest, type WorkoutRestContext } from "./WorkoutSetRest";

/** Only these exact values can be confirmed. Neither receiver plans sets or fills in gaps. */
export type LockScreenStep = {
  exerciseId: string; setId: string; label: string; detail: string; signature: string; restSeconds: number;
  /** Optional display copy only. Neither field participates in applying a checkmark or timing the rest. */
  restLabel?: string; restReason?: string;
};
export type LockScreenPlan = {
  accountId: string; workoutId: string; startedAt: number; expiresAt: number; steps: LockScreenStep[];
  waiting?: boolean; clockStart?: number; restUntil?: number | null;
};
export type LockCardOpen = Omit<LockScreenPlan, "steps"> & { id: string; step?: LockScreenStep };
export type LockScreenCompletion = Pick<LockScreenPlan, "accountId" | "workoutId" | "startedAt"> & {
  id: string; completedAt: number; step: LockScreenStep;
};
export type LockScreenOptions = {
  /** Keep a navigation-only card when the selected set is still incomplete. */
  includeWaiting?: boolean;
  settings: Pick<Settings, "restSeconds" | "timeZone">; history?: readonly Workout[]; routines?: Routine[]; selectedSetId?: string | null;
};
export type LockScreenApplyResult = { draft: Draft | null; rejectedIds: string[] };

const windowMs = WorkoutIdleClock.idleMinutes * WorkoutIdleClock.minute;
const idValid = (id: string, limit = 80) => typeof id === "string" && id.length > 0 && id.length <= limit;
const timeValid = (n: number) => Number.isSafeInteger(n) && n >= 0 && n < 8.64e15;
// No rounded display: e.g. 21.25 kg is not the same confirmation as 21.3 kg.
const number = (n: number) => String(n).replace(".", ",");

export class LockScreenWorkout {
  static readonly maxSteps = 64;

  private static live(d: Draft, now: number, zone = d.workout.timeZone) {
    return !d.editing && !d.manualDuration && !d.retro && timeValid(d.startedAt) && timeValid(now) &&
      now >= d.startedAt && isCalendarDate(d.workout.date) && (!zone || validTimeZone(zone)) &&
      !BackdatedWorkout.isBackdated(d, zone, new Date(now));
  }

  private static restContext(w: Workout, accountId: string, options: LockScreenOptions): WorkoutRestContext {
    const routines = options.routines ?? [];
    const routine = w.routineId ? routines.find((r) => r.id === w.routineId) : undefined;
    const periodization = LaidDupPlan.periodizationOf(routine);
    const plan = periodization && routine ? LaidDupPlan.planFor(routine, w.programDate ?? w.date, {
      workouts: options.history ?? [], cycle: LaidDupPlan.cycleOf(routines, routine), accountId,
      longLevers: BiomechanicsProfileStore.read(undefined, accountId).longLevers,
    }) : null;
    return { plan, periodization, fallbackSeconds: w.restSeconds ?? options.settings.restSeconds,
      inDeload: DeloadEngine.isDeloadName(w.name) || /Разгрузочная неделя/i.test(w.notes) || !!plan?.isDeload };
  }

  private static usesV2(w: Workout) {
    return w.exercises.some(({ sets }) => sets.some((s) => !!s.laidV2?.plan));
  }

  private static step(p: WorkoutSetPosition, restSeconds: number, v2: boolean): LockScreenStep | null {
    const { entry, set } = p;
    const exercise = exerciseForEntry(entry);
    if (set.droppedBy || !exercise?.recording || !idValid(entry.exerciseId) || !idValid(set.id) || !Number.isInteger(restSeconds) ||
        restSeconds < 1 || restSeconds > 600 || !AnalyticsFacts.validSet(set, entry) || SetCompleteness.missing(exercise, set)) return null;
    const spec = exercise.recording;
    const { loadMode } = spec;
    // Missing assistance/time isn't zero. Legacy rows don't tell us what the weight means.
    if (loadMode === "legacy_unspecified" || (loadMode === "assisted_bodyweight") !== (set.assistanceKg !== undefined) ||
        ((loadMode === "bodyweight" || loadMode === "assisted_bodyweight") && set.weight !== 0) ||
        (set.kind !== undefined && (!["warmup", "normal", "myorep", "dropset"].includes(set.kind) || (set.kind === "warmup") !== set.warmup))) return null;
    const sides = set.performedSides ?? entry.performedSides;
    if (spec.laterality === "unilateral" ? !sides || !["left", "right", "both"].includes(sides) : sides !== undefined) return null;
    const timed = spec.type === "duration";
    if (timed ? set.weight !== 0 || set.reps !== 1 || set.assistanceKg !== undefined :
        set.durationSeconds !== undefined || set.distanceKm !== undefined) return null;
    const details: string[] = [];
    if (timed) {
      details.push(`${set.durationSeconds} с`);
      if (set.distanceKm !== undefined) details.push(`${number(set.distanceKm)} км`);
    } else {
      const load = loadMode === "bodyweight" ? "свой вес" :
        `${number(loadMode === "assisted_bodyweight" ? set.assistanceKg! : set.weight)} ${recordingLabel(entry)}`;
      details.push(`${load} × ${set.reps} повт.${spec.repsMode === "per_side" ? " на сторону" : ""}`);
    }
    if (sides) details.push(sides === "left" ? "левая" : sides === "right" ? "правая" : "обе стороны");
    const rir = v2 ? LaidV2Log.actualRir(set) : set.rir;
    if (rir != null) details.push(`RIR ${number(rir)}`);
    const kind = set.warmup ? "разминка" : set.kind === "myorep" ? "мио-подход" : set.kind === "dropset" ? "дроп-сет" : "подход";
    const label = `${entryName(entry)} · ${kind} ${p.number}/${p.count}`;
    const detail = details.join(" · ");
    // Equality, not a short collision-prone hash. Preserve identity, row revisions, numbers and rest shown when tapped.
    const signature = JSON.stringify([1, entry.exerciseId, set.id, ExecutionIdentity.key(entry, set), entry.bodyMassKg,
      entry.recordingSpecRevision, entry.supersetId, p.exerciseIndex, p.setIndex, set.weight, set.reps, set.assistanceKg, set.durationSeconds, set.distanceKm, rir,
      label, detail, restSeconds, ...(v2 ? ["DUP v2"] : [])]);
    if (signature.length > 2048 || label.length > 200 || detail.length > 240) return null;
    return { exerciseId: entry.exerciseId, setId: set.id, label, detail, signature, restSeconds };
  }

  static plan(draft: Draft | null, accountId: string, options: LockScreenOptions, now = Date.now()): LockScreenPlan | null {
    if (!draft || !idValid(accountId, 160) || !idValid(draft.workout.id) || !this.live(draft, now, draft.workout.timeZone ?? options.settings.timeZone) ||
        draft.idleReview || draft.clock.runningSince === null || !WorkoutIdleClock.valid(draft.activity) ||
        draft.activity.at < draft.startedAt || draft.activity.at > now || now >= draft.activity.at + windowMs) return null;
    // Simulate only the checked flags on private rows. WorkoutFlow.after reads these references as each round completes.
    const exercises = draft.workout.exercises.map((e) => ({ ...e, sets: e.sets.map((s) => ({ ...s })) }));
    const flow = new WorkoutFlow(exercises);
    if (new Set(flow.positions.map((p) => p.set.id)).size !== flow.positions.length) return null;
    const pending = flow.positions.filter((p) => !p.set.done && !p.set.droppedBy);
    let position: WorkoutSetPosition | undefined = pending.find((p) => p.set.id === options.selectedSetId) ??
      pending.find((p) => p.set.id === draft.restFocus?.setId && p.entry.exerciseId === draft.restFocus.exerciseId) ?? pending[0];
    if (!position) return null;
    const { workout } = draft;
    const v2 = this.usesV2(workout);
    const context: WorkoutRestContext = {
      ...this.restContext(workout, accountId, options), exercises, v2,
      loads: new RestLoadHistory(options.history ?? [], {
        id: workout.id, date: workout.date, timeZone: workout.timeZone ?? options.settings.timeZone,
      }),
    };
    const steps: LockScreenStep[] = [];
    while (position && steps.length < this.maxSteps) {
      const transition = flow.after(position.set.id);
      const rest = WorkoutSetRest.forSet(position.entry, position.setIndex, !!transition?.shortTransition, { ...context, nextEntry: transition?.position.entry }, transition?.position.set);
      const step = this.step(position, rest.seconds, v2);
      if (!step) break; // No skipping past a blank row to a different exercise.
      steps.push({ ...step, restLabel: rest.label, restReason: rest.reason });
      position.set.done = true;
      position = transition?.position;
    }
    if (!steps.length && !options.includeWaiting) return null;
    return { accountId, workoutId: draft.workout.id, startedAt: draft.startedAt,
      expiresAt: draft.activity.at + windowMs, steps, ...(steps.length ? {} : { waiting: true }),
      clockStart: Math.max(draft.startedAt, draft.clock.runningSince - draft.clock.elapsedMs),
      restUntil: draft.pausedRest === null ? draft.restUntil : null };
  }

  /** The card opens a workout, never checks a row. A stale selection must not focus a recycled ID. */
  static cardTarget(draft: Draft, accountId: string, open: LockCardOpen, now = Date.now()) {
    if (!idValid(open.id) || open.accountId !== accountId || draft.workout.id !== open.workoutId || draft.startedAt !== open.startedAt ||
        !this.live(draft, now) || draft.idleReview || !timeValid(open.expiresAt) || open.expiresAt <= now ||
        open.expiresAt > now + windowMs || (draft.clock.runningSince === null && !draft.restored)) return null;
    const flow = new WorkoutFlow(draft.workout.exercises);
    if (new Set(flow.positions.map(p => p.set.id)).size !== flow.positions.length) return null;
    const step = open.step;
    let target: WorkoutSetPosition | undefined;
    if (step) {
      target = flow.positions.find(p => p.set.id === step.setId && p.entry.exerciseId === step.exerciseId);
      if (!target || target.set.done || this.step(target, step.restSeconds, this.usesV2(draft.workout))?.signature !== step.signature) return null;
    } else {
      // The final prepared row can precede an unfilled one; focus it, not the finished set.
      target = flow.positions.find(p => !p.set.done && !p.set.droppedBy && p.set.id === draft.restFocus?.setId && p.entry.exerciseId === draft.restFocus.exerciseId)
        ?? flow.positions.find(p => !p.set.done && !p.set.droppedBy);
    }
    return { focus: target ? { exerciseId: target.entry.exerciseId, setId: target.set.id, id: open.id } : null };
  }

  /** A duplicate is consumed without touching timers. An incompatible/stale event never marks a replacement row. */
  static applyResult(draft: Draft | null, accountId: string, events: readonly LockScreenCompletion[], now = Date.now()): LockScreenApplyResult {
    let next = draft;
    const rejectedIds = new Set<string>();
    for (const event of [...events].sort((a, b) => a.completedAt - b.completedAt)) {
      const result = next && this.replayOne(next, accountId, event, now);
      if (result) next = result;
      else rejectedIds.add(event.id);
    }
    // Re-evaluate only after all click timestamps have been replayed; a 50-minute absence may contain 3 valid sets.
    if (next && next !== draft && WorkoutIdleClock.due(next, now)) next = WorkoutIdleClock.pause(next);
    return { draft: next, rejectedIds: [...rejectedIds] };
  }

  static apply(draft: Draft | null, accountId: string, events: readonly LockScreenCompletion[], now = Date.now()): Draft | null {
    return this.applyResult(draft, accountId, events, now).draft;
  }

  private static replayOne(d: Draft, accountId: string, event: LockScreenCompletion, now: number): Draft | null {
    const { completedAt: at, step } = event;
    if (!idValid(event.id) || !idValid(accountId, 160) || !step || event.accountId !== accountId ||
        event.workoutId !== d.workout.id || event.startedAt !== d.startedAt || !timeValid(now) || at > now || !this.live(d, at)) return null;
    const flow = new WorkoutFlow(d.workout.exercises);
    const matches = flow.positions.filter((p) => p.set.id === step.setId);
    const p = matches[0];
    if (matches.length !== 1 || p.entry.exerciseId !== step.exerciseId) return null;
    const v2 = this.usesV2(d.workout);
    const current = this.step(p, step.restSeconds, v2);
    if (!current || current.signature !== step.signature || current.label !== step.label || current.detail !== step.detail) return null;
    if (p.set.done) return d;
    const activity = d.activity;
    if (!WorkoutIdleClock.valid(activity) || activity.at < d.startedAt || at < activity.at || at >= activity.at + windowMs ||
        (d.clock.runningSince === null && !d.restored && !d.idleReview)) return null;
    const position = flow.after(p.set.id)?.position;
    const { hardestPhase: _hardestPhase, ...set } = p.set;
    // The tap records the end, not the beginning. Do not use this shortcut to adapt TM: it has no readiness check.
    const laidV2 = v2 ? LaidV2Log.normalize({ ...set.laidV2, endedAt: at, suppressed: true }) : set.laidV2;
    const completed = v2 ? { ...set, done: true, rir: LaidV2Log.actualRir(set), laidV2 } :
      WorkoutSetRest.completed(set, at, step.restSeconds);
    const workout = { ...d.workout, exercises: d.workout.exercises.map((e, ei) => ei !== p.exerciseIndex ? e : {
      ...e, sets: e.sets.map((s, si) => si !== p.setIndex ? s : completed),
    }) };
    // On cold restore, a heartbeat may already have checkpointed/prompted *after* a tap.
    // Rebuild active time from the last real action, not the heartbeat or the time the phone was unlocked.
    const elapsedMs = activity.elapsedMs + at - activity.at;
    return WorkoutRestTimer.start({ ...d, workout, restored: false, idleReview: false,
      lastSetEnd: !v2 && !set.warmup ? { setId: set.id, at } : undefined,
      activity: { at, elapsedMs }, clock: { elapsedMs, runningSince: at },
    }, step.restSeconds, at, position ? { exerciseId: position.entry.exerciseId, setId: position.set.id } : undefined, set.id,
    step.restLabel ? { seconds: step.restSeconds, label: step.restLabel, reason: step.restReason } : undefined);
  }
}
