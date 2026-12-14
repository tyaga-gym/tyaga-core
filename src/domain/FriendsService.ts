import type { TrainingMeetup } from "./TrainingMeetups";
import type { SharedProgram } from "./SharedProgram";
import { TrainingVolume } from "./TrainingVolume";
import { addCalendarDays, localDate, weekStart } from "../lib/calendar";
import {
  MUSCLES,
  entryName,
  exerciseForEntry,
  exerciseById,
  recordingNote,
  volumeSummary,
  workingSets,
} from "../lib/model";
import type { SetKind, Workout, WorkoutExercise } from "../lib/types";

export interface GymStatus {
  gym: string;
  focus: string;
  activeUntil: number;
}
export interface ProfilePrivacy {
  publicLink: boolean;
  acceptRequests: boolean;
  shareHistory: boolean;
  sharePresence: boolean;
  shareFocus: boolean;
}
export interface ProfileCard {
  id: string;
  displayName: string;
  canRequest: boolean;
}
export interface LiveFriends {
  serverTime: number;
  friends: (GymStatus & Pick<Athlete, "id" | "displayName">)[];
}
export type Relationship = "none" | "incoming" | "outgoing" | "friends";
export interface Athlete extends GymStatus {
  historyHidden?: boolean;
  id: string;
  displayName: string;
  weeklyTarget?: number;
  weekWorkouts: number;
}
export interface FriendRequest {
  id: string;
  displayName: string;
  direction: "incoming" | "outgoing";
}
export interface FriendWorkout {
  id: string;
  athleteId: string;
  displayName: string;
  name: string;
  date: string;
  duration: number;
  setsCount: number;
  volumeKg: number;
  kudosCount: number;
  hasGivenKudos: boolean;
}
export interface FriendWorkoutSet {
  weightKg: number;
  reps: number;
  durationSeconds?: number;
  assistanceKg?: number;
  rir: number | null;
  warmup: boolean;
  kind?: SetKind;
  sides?: "both" | "left" | "right";
}
export interface FriendWorkoutMovement {
  exerciseId: string;
  name: string;
  muscles: string[];
  loadHint: string;
  workingSets: number;
  warmupSets: number;
  tonnageKg: number;
  bestE1rmKg: number | null;
  sets: FriendWorkoutSet[];
}
export interface FriendWorkoutBreakdown {
  workout: FriendWorkout;
  movements: FriendWorkoutMovement[];
}
export interface FriendAthleteWorkouts {
  relationship?: Relationship;
  publicLink?: boolean;
  canRequest?: boolean;
  athlete: Athlete;
  workouts: FriendWorkout[];
  serverTime: number;
}
export interface FriendsData {
  me: Athlete & { inviteCode: string };
  friends: Athlete[];
  requests: FriendRequest[];
  feed: FriendWorkout[];
  weekStart: string;
  today: string;
  meetups?: TrainingMeetup[];
  sharedPrograms?: SharedProgram[];
  serverTime: number;
}

const MUSCLE_SHORT_BY_ID = new Map<string, string>(
  MUSCLES.map((m) => [m.id, m.short]),
);
const FREE_WEIGHT_LOAD_MODES = new Set(["total_external", "per_implement"]);

/** Shared social rules. No synthetic athletes, presence or workout history. */
export class FriendsService {
  static readonly gymSessionMs = 2 * 60 * 60 * 1000;
  static readonly workoutPresenceMs = 6 * 60 * 1000;
  static readonly weeklyTarget = 3;

  /** Normalizes a copied code or invitation URL; never performs a network lookup. */
  static inviteCode(value: string): string | null {
    let code = value.trim();
    try {
      if (/^https?:\/\//i.test(code))
        code = new URL(code).searchParams.get("friend") ?? "";
    } catch {
      return null;
    }
    code = code.replace(/[\s\-\u2010-\u2015]/g, "").toUpperCase();
    return /^[A-F0-9]{12}$/.test(code) ? code : null;
  }

  /** Uses the viewer’s calendar for weekly and 30-day social ranges. */
  static week(now: Date, timeZone: string) {
    const today = localDate(now, timeZone);
    return {
      today,
      start: weekStart(now, timeZone),
      feedStart: addCalendarDays(today, -29),
    };
  }

  /** Whether an athlete is currently marked as training online. */
  static isOnline(status: Pick<GymStatus, "activeUntil">, nowMs: number): boolean {
    return status.activeUntil > nowMs;
  }

  /** Compact live status label for friend cards from an active workout draft. */
  static liveFocusLabel(workout: Workout): string {
    const working = workout.exercises.flatMap((entry) =>
      entry.sets.filter((set) => !set.warmup && set.kind !== "warmup"),
    );
    const done = working.filter((set) => set.done).length;
    return working.length > 0 ? `Тренировка · ${done}/${working.length} подх.` : "Тренируется сейчас";
  }

  /** Next scheduled movement, never a private draft title, snapshot or custom exercise name. */
  static liveMovement(workout: Workout, next?: {exerciseId: string; setId: string}): string {
    const planned = workout.exercises.find(e => e.exerciseId === next?.exerciseId &&
      e.sets.some(s => s.id === next.setId && !s.done)) ??
      workout.exercises.find(e => e.sets.some(s => !s.done && !s.warmup && s.kind !== "warmup"));
    const summary = this.liveFocusLabel(workout);
    if (!planned || !summary.includes(" · ")) return summary;
    const movement = exerciseById(planned.exerciseId, planned.catalogRevision);
    if (!movement || movement.custom || planned.externalDefinition) return summary;
    const label = summary.replace("Тренировка · ", `По плану: ${movement.name} · `);
    return label.length <= 80 ? label : summary;
  }

  /** Reduces a workout to completed work and supported free-weight volume. */
  static workout(workout: Workout) {
    return {
      setsCount: workingSets([workout]),
      volumeKg: volumeSummary([workout]).total,
    };
  }

  /** Sanitizes a friend workout into an inspectable exercise/set breakdown without private notes or body mass. */
  static workoutBreakdown(
    workout: Workout,
    meta: Pick<FriendWorkout, "id" | "athleteId" | "displayName" | "kudosCount" | "hasGivenKudos">,
  ): FriendWorkoutBreakdown {
    const summary: FriendWorkout = {
      ...meta,
      name: workout.name,
      date: workout.date,
      duration: workout.duration,
      ...this.workout(workout),
    };
    const movements: FriendWorkoutMovement[] = [];
    for (const entry of workout.exercises) {
      const movement = this.movementBreakdown(entry);
      if (movement) movements.push(movement);
    }
    return { workout: summary, movements };
  }

  private static movementBreakdown(entry: WorkoutExercise): FriendWorkoutMovement | null {
    const completed = entry.sets.filter((set) => set.done);
    if (!completed.length) return null;
    const exercise = exerciseForEntry(entry);
    const loadMode = exercise?.recording.loadMode ?? "legacy_unspecified";
    const isTimed = exercise?.recording.type === "duration";
    const trackTonnage = !isTimed && FREE_WEIGHT_LOAD_MODES.has(loadMode);
    const primaryZones = exercise?.custom?.declaredZones?.length
      ? exercise.custom.declaredZones
      : (exercise?.primary ?? []);
    const muscles = Array.from(
      new Set(
        primaryZones
          .map((id) => MUSCLE_SHORT_BY_ID.get(id))
          .filter((label): label is string => Boolean(label)),
      ),
    );

    let workingSetsCount = 0;
    let warmupSetsCount = 0;
    let tonnageKg = 0;
    let bestE1rmKg: number | null = null;
    const sets: FriendWorkoutSet[] = [];

    for (const set of completed) {
      const warmup = Boolean(set.warmup || set.kind === "warmup");
      if (warmup) {
        warmupSetsCount += 1;
      } else {
        workingSetsCount += 1;
        if (trackTonnage) {
          tonnageKg += TrainingVolume.setLoadVolume(entry, set);
        }
        const e1rm = TrainingVolume.e1rm(set, entry);
        if (e1rm !== null) {
          bestE1rmKg = bestE1rmKg === null ? e1rm : Math.max(bestE1rmKg, e1rm);
        }
      }
      const sides = set.performedSides ?? entry.performedSides;
      sets.push({
        weightKg: set.weight,
        reps: set.reps,
        ...(typeof set.durationSeconds === "number" ? { durationSeconds: set.durationSeconds } : {}),
        ...(typeof set.assistanceKg === "number" ? { assistanceKg: set.assistanceKg } : {}),
        rir: set.rir ?? null,
        warmup,
        ...(set.kind && set.kind !== "normal" ? { kind: set.kind } : {}),
        ...(sides && sides !== "both" ? { sides } : {}),
      });
    }

    return {
      exerciseId: entry.exerciseId,
      name: entryName(entry),
      muscles,
      loadHint: recordingNote(entry),
      workingSets: workingSetsCount,
      warmupSets: warmupSetsCount,
      tonnageKg: Math.round(tonnageKg * 10) / 10,
      bestE1rmKg: bestE1rmKg === null ? null : Math.round(bestE1rmKg * 10) / 10,
      sets,
    };
  }

  /** Caps each contribution so one athlete cannot fill another’s weekly target. */
  static teamProgress(athletes: Athlete[]) {
    const target = athletes.reduce(
      (n, a) => n + (a.weeklyTarget ?? this.weeklyTarget),
      0,
    );
    const done = athletes.reduce(
      (sum, athlete) =>
        sum +
        Math.min(
          athlete.weeklyTarget ?? this.weeklyTarget,
          athlete.weekWorkouts,
        ),
      0,
    );
    return {
      done,
      target,
      percent: target ? Math.round((100 * done) / target) : 0,
    };
  }
}
