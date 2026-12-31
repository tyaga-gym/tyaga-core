import { LaidV2Log } from "../domain/LaidV2Log";
import { SessionTelemetry, type ManualPauseInterval } from "../domain/SessionTelemetry";
import { WorkoutIdleClock, type ClockActivity } from "../domain/WorkoutIdleClock";
import { WorkoutRestTimer } from "../domain/WorkoutRestTimer";
import { WorkoutUndo, type WorkoutRemoval } from "../domain/WorkoutUndo";
import {
  exerciseForEntry,
  makeWorkout,
  normalizeWorkoutEntry,
  type Workout,
  type WorkoutExercise,
} from "./model";
type SetLocation = { exerciseId: string; setId: string };
export type ExerciseNoteDraft = SetLocation & { machineInstanceId?: string; value: string };
export type DraftRestRecommendation = { seconds: number; label: string; reason?: string };
export type Draft = {
  removals?: WorkoutRemoval[];
  manualSetEdits?: import("../domain/ManualSetEdits").ManualSetEdit[];
  meetupId?: string;
  meetupGym?: string;
  workout: Workout;
  startedAt: number;
  editing: boolean;
  clock: { elapsedMs: number; runningSince: number | null };
  activity?: ClockActivity;
  idleReview?: boolean;
  /** Opt-in within this workout only. An absent key never repeats effort. */
  repeatRir?: boolean;
  effortFloor?: number;
  restSourceSetId?: string;
  /** Последняя галочка обычной тренировки. Не меняется при продлении или остановке таймера. */
  lastSetEnd?: { setId: string; at: number };
  /** Последние назначения A → B, в том числе после остановки таймера. Только в черновике. */
  setPauses?: { source: string; next: string; at: number; seconds: number }[];
  /** Original recommendation for this set, independent of later +/- time edits. */
  restRecommendation?: DraftRestRecommendation;
  restFocus?: SetLocation;
  /** Last edit in this draft; independent of a notification's next-set destination. */
  resumeSet?: SetLocation & { note?: true };
  /** Not a saved exercise preference and never part of a submitted workout. */
  exerciseNote?: ExerciseNoteDraft;
  restUntil: number | null;
  pausedRest: number | null;
  /** Timestamp when the current rest started (used for seamless overtime tracking after 00:00). */
  restStartedAt?: number | null;
  /** Planned duration in seconds of the current rest interval. */
  restPlannedSec?: number | null;
  /** Manual pause windows recorded by toggling the workout clock. */
  manualPauses?: ManualPauseInterval[];
  /** Per-set overrides where the athlete chose "Засчитать как отдых" on an auto-trimmed idle gap. */
  idleOverrides?: Record<string, boolean>;
  manualDuration: boolean;
  /** Начата через «Записать тренировку»: в шапке видна дата записи (R07-REQ04). */
  retro?: boolean;
  restored?: boolean;
  /** R11-REQ02: окно (вкладка), которое сейчас пишет этот черновик, и момент, когда оно стало основным. Ставятся только при записи. */
  owner?: string;
  claim?: number;
};
export type PersistenceStatus = "saved" | "failed" | "pending";
export const DRAFT_KEY = "tyaga-draft-v1";
export function newDraft(
  workout = makeWorkout(),
  editing = false,
  now = Date.now(),
): Draft {
  return {
    workout,
    startedAt: now,
    editing,
    clock: { elapsedMs: 0, runningSince: editing ? null : now },
    ...(editing ? {} : { activity: { at: now, elapsedMs: 0 } }),
    restUntil: null,
    pausedRest: null,
    manualDuration: editing,
  };
}
/** Разрыв до 2 часов считаем обычной паузой в зале (экран погас, переключили приложение). */
const ACTIVE_GAP_LIMIT_MS = 2 * 60 * 60 * 1000;
/** Если тренировку забыли открытой дольше 2 часов — не накручиваем лишние часы. */
const ABANDONED_TAIL_MS = 60_000;

export function elapsedMs(draft: Draft, now = Date.now()) {
  if (WorkoutIdleClock.due(draft, now)) return draft.activity!.elapsedMs;
  if (draft.clock.runningSince === null) return draft.clock.elapsedMs;
  const gap = Math.max(0, now - draft.clock.runningSince);
  return (
    draft.clock.elapsedMs +
    (gap > ACTIVE_GAP_LIMIT_MS ? ABANDONED_TAIL_MS : gap)
  );
}
export function checkpointDraft(
  draft: Draft,
  now = Date.now(),
  pause = false,
): Draft {
  if (draft.clock.runningSince === null) return draft;
  if (WorkoutIdleClock.due(draft, now)) return WorkoutIdleClock.pause(draft);
  const gap = Math.max(0, now - draft.clock.runningSince);
  const abandoned = gap > ACTIVE_GAP_LIMIT_MS;
  return {
    ...draft,
    clock: {
      elapsedMs:
        draft.clock.elapsedMs + (abandoned ? ABANDONED_TAIL_MS : gap),
      runningSince: pause || abandoned ? null : now,
    },
  };
}
export function parseDraft(text: string | null, mode: "restore" | "handoff" = "restore", now = Date.now()): Draft | null {
  try {
    const d = JSON.parse(text ?? "null");
    if (
      !d?.workout ||
      !Array.isArray(d.workout.exercises) ||
      d.workout.exercises.length > 30 ||
      typeof d.workout.id !== "string" ||
      typeof d.workout.name !== "string" ||
      typeof d.workout.date !== "string" ||
      typeof d.workout.notes !== "string" ||
      !Number.isFinite(d.workout.duration) ||
      !Number.isFinite(d.startedAt) ||
      typeof d.editing !== "boolean"
    )
      return null;
    if (
      d.workout.exercises.some((e: WorkoutExercise) => {
        const exercise = e && exerciseForEntry(e);
        return (
          !exercise ||
          (e.catalogRevision !== undefined &&
            exercise.catalogRevision !== e.catalogRevision) ||
          !Array.isArray(e.sets) ||
          e.sets.length < 1 ||
          e.sets.length > 30 ||
          e.sets.some(
            (s) =>
              !s ||
              typeof s.id !== "string" ||
              !Number.isFinite(s.weight) ||
              !Number.isFinite(s.reps) ||
              (s.rir !== null && !Number.isFinite(s.rir)) ||
              typeof s.done !== "boolean" ||
              typeof s.warmup !== "boolean",
          )
        );
      })
    )
      return null;
    const clockValid =
      d.clock && Number.isFinite(d.clock.elapsedMs) && d.clock.elapsedMs >= 0;
    const normalizedExercises = (d.workout.exercises as WorkoutExercise[]).map((e) =>
      normalizeWorkoutEntry(
        e.sets.some((s) => s.laidV2 !== undefined || s.timing !== undefined)
          ? {
              ...e,
              sets: e.sets.map((s) => {
                const nextLaid = s.laidV2 === undefined ? undefined : LaidV2Log.normalize(s.laidV2);
                const nextTiming = s.timing === undefined ? undefined : SessionTelemetry.normalizeSetTiming(s.timing);
                if (nextLaid === s.laidV2 && nextTiming === s.timing) return s;
                return {
                  ...s,
                  ...(nextLaid !== undefined ? { laidV2: nextLaid } : {}),
                  ...(nextTiming !== undefined ? { timing: nextTiming } : {}),
                };
              }),
            }
          : e,
      ),
    );
    const normalizedSessionTiming =
      d.workout.sessionTiming === undefined
        ? undefined
        : SessionTelemetry.normalizeSessionTiming(d.workout.sessionTiming);
    const exercisesChanged =
      normalizedExercises.some((e, i) => e !== d.workout.exercises[i]) ||
      normalizedSessionTiming !== d.workout.sessionTiming;
    const manualPauses: ManualPauseInterval[] | undefined = Array.isArray(d.manualPauses)
      ? d.manualPauses
          .slice(0, 60)
          .filter(
            (p: unknown): p is ManualPauseInterval =>
              !!p &&
              typeof p === "object" &&
              typeof (p as ManualPauseInterval).startedAtMs === "number" &&
              Number.isFinite((p as ManualPauseInterval).startedAtMs) &&
              ((p as ManualPauseInterval).endedAtMs === null ||
                (typeof (p as ManualPauseInterval).endedAtMs === "number" &&
                  Number.isFinite((p as ManualPauseInterval).endedAtMs))),
          )
      : undefined;
    const idleOverrides: Record<string, boolean> | undefined =
      d.idleOverrides && typeof d.idleOverrides === "object" && !Array.isArray(d.idleOverrides)
        ? Object.fromEntries(
            Object.entries(d.idleOverrides as Record<string, unknown>)
              .filter(([k, v]) => typeof k === "string" && k.length > 0 && k.length <= 80 && typeof v === "boolean")
              .slice(0, 120),
          ) as Record<string, boolean>
        : undefined;
    const rest = WorkoutRestTimer.normalize(d.restUntil, d.pausedRest);
    const hasRest = rest.restUntil !== null || rest.pausedRest !== null;
    const parsed: Draft = {
      ...d,
      ...(exercisesChanged
        ? {
            workout: {
              ...d.workout,
              exercises: normalizedExercises,
              ...(normalizedSessionTiming !== undefined ? { sessionTiming: normalizedSessionTiming } : {}),
            },
          }
        : {}),
      activity: WorkoutIdleClock.valid(d.activity) ? { at: d.activity.at, elapsedMs: d.activity.elapsedMs } : undefined,
      idleReview: d.idleReview === true && WorkoutIdleClock.valid(d.activity) && !d.editing && !d.manualDuration && !d.retro,
      removals: Array.isArray(d.removals)
        ? d.removals
            .filter((value: unknown) => WorkoutUndo.valid(value))
            .slice(-10)
        : [],
      meetupGym:
        typeof d.meetupGym === "string" ? d.meetupGym.slice(0, 60) : undefined,
      meetupId:
        typeof d.meetupId === "string" && d.meetupId.length <= 80
          ? d.meetupId
          : undefined,
      clock: {
        elapsedMs: clockValid ? d.clock.elapsedMs : 0,
        runningSince: clockValid && Number.isFinite(d.clock.runningSince) ? d.clock.runningSince : null,
      },
      repeatRir: d.repeatRir === true ? true : undefined,
      effortFloor: typeof d.effortFloor === "number" && d.effortFloor >= 0 && d.effortFloor <= 10 ? d.effortFloor : undefined,
      lastSetEnd: Number.isSafeInteger(d.lastSetEnd?.at) && d.lastSetEnd.at >= d.startedAt && d.lastSetEnd.at <= now &&
        normalizedExercises.some(e => e.sets.some(s => s.id === d.lastSetEnd.setId && s.done && !s.warmup))
        ? { setId: d.lastSetEnd.setId, at: d.lastSetEnd.at } : undefined,
      restSourceSetId: hasRest && typeof d.restSourceSetId === "string" && d.restSourceSetId.length <= 80 ? d.restSourceSetId : undefined,
      restFocus:
        hasRest && d.restFocus &&
        typeof d.restFocus.exerciseId === "string" &&
        typeof d.restFocus.setId === "string"
          ? { exerciseId: d.restFocus.exerciseId, setId: d.restFocus.setId }
          : undefined,
      ...rest,
      ...(typeof d.restStartedAt === "number" && Number.isFinite(d.restStartedAt)
        ? { restStartedAt: d.restStartedAt }
        : {}),
      ...(typeof d.restPlannedSec === "number" && Number.isFinite(d.restPlannedSec) && d.restPlannedSec > 0
        ? { restPlannedSec: Math.round(d.restPlannedSec) }
        : {}),
      ...(manualPauses?.length ? { manualPauses } : {}),
      ...(idleOverrides && Object.keys(idleOverrides).length ? { idleOverrides } : {}),
      manualDuration: d.editing || !!d.manualDuration,
      retro: d.retro === true ? true : undefined,
      owner: typeof d.owner === "string" && d.owner.length <= 80 ? d.owner : undefined,
      claim: Number.isFinite(d.claim) ? d.claim : undefined,
      restored: mode === "restore" || d.restored === true ? true : undefined,
    };
    if (d.setPauses !== undefined) {
      const rows = new Map(normalizedExercises.flatMap(e => e.sets.map(s => [s.id, s] as const)));
      parsed.setPauses = Array.isArray(d.setPauses) ? d.setPauses.slice(-3).flatMap((p: NonNullable<Draft["setPauses"]>[number]) => {
        const source = rows.get(p?.source);
        return source?.done && !source.droppedBy && source.timing?.completedAtMs === p.at &&
          Number.isSafeInteger(p.at) && p.at >= d.startedAt && p.at <= now && rows.has(p.next) &&
          Number.isInteger(p.seconds) && p.seconds >= 1 && p.seconds <= 600
          ? [{ source: p.source, next: p.next, at: p.at, seconds: p.seconds }] : [];
      }) : undefined;
    }
    if (d.restRecommendation !== undefined) {
      // The editor starts rest just before recording the checkmark; only a saved draft must already contain it.
      const source = parsed.restSourceSetId;
      const hint = source && normalizedExercises.some(e => e.sets.some(s => s.id === source && s.done))
        ? WorkoutRestTimer.normalizeRecommendation(d.restRecommendation) : undefined;
      if (hint) parsed.restRecommendation = hint;
      else delete parsed.restRecommendation;
    }
    if (parsed.idleReview || (mode === "restore" && WorkoutIdleClock.due(parsed, now))) return WorkoutIdleClock.pause(parsed);
    if (mode === "restore") {
      if (parsed.activity && parsed.clock.runningSince === null && d.restored === false) parsed.restored = false;
      parsed.clock.runningSince = null;
    }
    return parsed;
  } catch {
    return null;
  }
}
/** id тренировки в сохранённом черновике; null, если записи нет или она не читается. */
export function storedDraftId(raw: string | null): string | null {
  const draft = parseDraft(raw);
  return draft ? draft.workout.id : null;
}
type DraftStore = Pick<Storage, "getItem" | "removeItem">;
export type DraftRecord = { id: string; startedAt: number; owner?: string; claim?: number };

export function draftRecord(draft: Draft): DraftRecord {
  return { id: draft.workout.id, startedAt: draft.startedAt, owner: draft.owner, claim: draft.claim };
}

export function matchesDraft(draft: Draft, record: DraftRecord): boolean {
  return draft.workout.id === record.id && draft.startedAt === record.startedAt;
}

export function matchesDraftRecord(draft: Draft, record: DraftRecord): boolean {
  return matchesDraft(draft, record) && draft.owner === record.owner && draft.claim === record.claim;
}

/** Do not remove another editing attempt or a newer claim, even if the workout ID matches. */
export function removeDraftRecord(getStorage: () => DraftStore, key: string, record: DraftRecord): "removed" | "changed" | "failed" {
  try {
    const storage = getStorage();
    const raw = storage.getItem(key);
    const stored = parseDraft(raw);
    if (!stored || !matchesDraftRecord(stored, record)) return "changed";
    storage.removeItem(key);
    return "removed";
  } catch {
    return "failed";
  }
}

/**
 * Сохраняет черновик или убирает его ключ. `ownId` — тренировка, которую эта вкладка вела до сих пор:
 * ключ общий для всех вкладок, и устаревшая вкладка не должна стирать черновик другой тренировки, начатой в соседней (R09-QA-08).
 */
export function persistDraft(
  storage: Pick<Storage, "setItem" | "removeItem"> & Partial<Pick<Storage, "getItem">>,
  draft: Draft | null,
  key = DRAFT_KEY,
  ownId: string | null = null,
  owner?: string,
): PersistenceStatus {
  try {
    if (draft) storage.setItem(key, JSON.stringify(draft));
    else {
      const stored = ownId && storage.getItem ? parseDraft(storage.getItem(key)) : null;
      if (!stored || (stored.workout.id === ownId && (!owner || !stored.owner || stored.owner === owner))) storage.removeItem(key);
    }
    return "saved";
  } catch {
    return "failed";
  }
}
export function readDraft(key = DRAFT_KEY): Draft | null {
  try {
    return parseDraft(localStorage.getItem(key));
  } catch {
    return null;
  }
}
