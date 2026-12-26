import { addCalendarDays, localDate, type Exercise, type Muscle, type Workout } from "../lib/model";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { LaidV2Log } from "./LaidV2Log";
import {
  ANATOMICAL_TO_READINESS_V2,
  COARSE_TO_READINESS_V2,
  type ReadinessGroupIdV2,
} from "./MuscleTaxonomy";

const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;
function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / MS_PER_DAY,
  );
}

export type MuscleReadinessGroupV2Id = ReadinessGroupIdV2;

export type ReadinessStatusV2 = "fresh" | "usable" | "recovering" | "fatigued";

export interface MuscleReadinessV2Item {
  id: MuscleReadinessGroupV2Id;
  label: string;
  halfLifeHours: number;
  fatigueLoad: number;
  readinessPct: number;
  status: ReadinessStatusV2;
  canTrain: boolean;
  hasRecentLoad: boolean;
  directSets10d: number;
  synergistSets10d: number;
}

export const READINESS_GROUPS_V2: ReadonlyArray<{
  id: MuscleReadinessGroupV2Id;
  label: string;
  halfLifeHours: number;
}> = [
  { id: "erectors", label: "Поясница", halfLifeHours: 42 },
  { id: "hamstrings", label: "Бицепс бедра", halfLifeHours: 38 },
  { id: "quads", label: "Квадрицепс", halfLifeHours: 36 },
  { id: "glutes", label: "Ягодицы", halfLifeHours: 32 },
  { id: "chest", label: "Грудь", halfLifeHours: 32 },
  { id: "lats_upper_back", label: "Спина / шир.", halfLifeHours: 28 },
  { id: "triceps", label: "Трицепс", halfLifeHours: 24 },
  { id: "biceps", label: "Бицепс", halfLifeHours: 20 },
  { id: "front_delts", label: "Передн. дельта", halfLifeHours: 20 },
  { id: "side_rear_delts", label: "Средн./задн. дельта", halfLifeHours: 16 },
  { id: "calves", label: "Икры", halfLifeHours: 16 },
  { id: "abs", label: "Пресс", halfLifeHours: 16 },
];

const HIGH_ECCENTRIC_IDS = new Set([
  "rdl",
  "db-rdl",
  "deadlift-stiff",
  "deadlift-bar",
  "squat",
  "front-squat",
  "bulgarian-split-squat",
  "lunge-bar",
  "incline-db",
  "incline-bar",
  "dip-weighted",
  "fly",
  "fly-db",
  "fly-db-flat",
  "pullover",
  "pullover-cable",
  "curl-incline",
  "curl-incline-db",
  "overhead-triceps",
  "extension-overhead-cable",
  "skullcrusher",
  "skullcrusher-ez",
  "legcurl-seated",
  "hack-squat",
]);

const LOW_ECCENTRIC_IDS = new Set([
  "lateral",
  "lateral-machine",
  "lateral-cable",
  "lateral-cable-single",
  "rear-delt-fly",
  "facepull-er",
  "legext",
  "leg-extension",
  "legcurl-prone",
  "pushdown",
  "triceps-push",
  "extension-v-pushdown",
  "curl",
  "hammer",
  "curl-bar",
  "curl-cable",
  "curl-preacher",
  "curl-preacher-ez",
  "calf-standing",
  "calf-standing-machine",
  "calf-seated",
  "calf-legpress",
  "crunch",
  "crunch-incline-plate",
  "cable-crunch",
  "hanging-leg-raise",
  "plank",
]);

const ANATOMICAL_TO_V2: Readonly<Record<string, MuscleReadinessGroupV2Id>> = ANATOMICAL_TO_READINESS_V2;
const COARSE_TO_V2: Readonly<Record<Muscle, readonly MuscleReadinessGroupV2Id[]>> = COARSE_TO_READINESS_V2;

const SET_DAMAGE_CONSTANT = 6.5;
const SYNERGIST_ROLE_WEIGHT = 0.45;

/**
 * Модель 12-групповой готовности мышц (tyaga-core v2/v3) с экспоненциальным распадом усталости за 10 дней (240 ч),
 * учётом ролей синергистов (0.45×), эксцентрического профиля и продлением полураспада при отказах (RIR 0).
 */
export class MuscleReadiness {

  /** Индекс эксцентрического / стретч-повреждения упражнения: high 1.35, moderate 1.0, low 0.65. */
  static eccentricDamageFactor(exercise: Exercise | undefined): number {
    if (!exercise) return 1.0;
    if (HIGH_ECCENTRIC_IDS.has(exercise.id)) return 1.35;
    if (LOW_ECCENTRIC_IDS.has(exercise.id)) return 0.65;
    if (exercise.familyId === "hip-hinge" || exercise.familyId === "squat") return 1.35;
    if (
      exercise.recording.loadMode === "machine_stack" &&
      exercise.primary.length === 1 &&
      exercise.secondary.length === 0
    ) {
      return 0.65;
    }
    return 1.0;
  }

  /** Определяет роли 12 физиологических групп для упражнения (primary = 1.0, synergist = 0.45). */
  static muscleRolesV2(exercise: Exercise): Map<MuscleReadinessGroupV2Id, number> {
    const roles = new Map<MuscleReadinessGroupV2Id, number>();
    const assign = (group: MuscleReadinessGroupV2Id, weight: number) => {
      const prev = roles.get(group) ?? 0;
      if (weight > prev) roles.set(group, weight);
    };

    if (exercise.muscles && exercise.muscles.length > 0) {
      for (const m of exercise.muscles) {
        const group = ANATOMICAL_TO_V2[m.muscleId];
        if (!group) continue;
        if (m.role === "primary") {
          assign(group, 1.0);
        } else {
          assign(group, SYNERGIST_ROLE_WEIGHT);
        }
      }
    }

    // Fallback для кастомных/устаревших упражнений без детальной таблицы muscles
    if (roles.size === 0) {
      const primaryZones =
        !exercise.primary.length && exercise.custom?.declaredZones?.length
          ? exercise.custom.declaredZones
          : exercise.primary;
      for (const z of primaryZones) {
        for (const g of COARSE_TO_V2[z] ?? []) assign(g, 1.0);
      }
      for (const z of exercise.secondary) {
        for (const g of COARSE_TO_V2[z] ?? []) assign(g, SYNERGIST_ROLE_WEIGHT);
      }
    }

    return roles;
  }

  static hasRecentLoad(
    item: Pick<MuscleReadinessV2Item, "directSets10d" | "synergistSets10d">,
  ): boolean {
    return item.directSets10d + item.synergistSets10d > 0;
  }

  private static reliableOccurrenceMs(workout: Workout, timeZone?: string): number | null {
    const workoutTz = workout.timeZone ?? timeZone;
    if (workout.wearable?.endedAt) {
      const endMs = Date.parse(workout.wearable.endedAt);
      const startMs = workout.wearable.startedAt ? Date.parse(workout.wearable.startedAt) : Number.NaN;
      if (Number.isFinite(endMs)) {
        if (Number.isFinite(startMs) && endMs >= startMs && endMs - startMs <= MS_PER_DAY) {
          if (localDate(new Date(startMs), workoutTz) === workout.date) return endMs;
        } else {
          const endDate = localDate(new Date(endMs), workoutTz);
          if (endDate === workout.date || endDate === addCalendarDays(workout.date, 1)) return endMs;
        }
      }
    }
    if (workout.createdAt) {
      const createdMs = Date.parse(workout.createdAt);
      if (Number.isFinite(createdMs) && localDate(new Date(createdMs), workoutTz) === workout.date) {
        return createdMs;
      }
    }
    return null;
  }

  /**
   * Модуль 5 (v2): гранулярная готовность 12 групп мышц с мультидневным экспоненциальным
   * распадом за последние 10 дней (240 ч), учётом синергистов (0.45×), эксцентрики и RIR.
   */
  static fromWorkoutsV2(
    workouts: Workout[],
    today: string,
    timeZone?: string,
    now?: Date,
  ): MuscleReadinessV2Item[] {
    // 11-day calendar prefilter avoids dropping a <240h session across a DST spring-forward boundary.
    const windowStart = addCalendarDays(today, -11);
    const facts = new AnalyticsFacts(workouts, {
      from: windowStart,
      through: today,
      includeFuture: true,
      timeZone,
      setKind: "working",
      completedOnly: true,
    }).sets();

    const fatigueByGroup = new Map<MuscleReadinessGroupV2Id, number>();
    const directSets = new Map<MuscleReadinessGroupV2Id, number>();
    const synergistSets = new Map<MuscleReadinessGroupV2Id, number>();
    const halfLifeByGroup = new Map<MuscleReadinessGroupV2Id, number>(
      READINESS_GROUPS_V2.map((g) => [g.id, g.halfLifeHours]),
    );

    for (const { workout, exercise, set } of facts) {
      if (!exercise || workout.date > today) continue;
      let deltaHours: number;
      if (now) {
        const occurrenceMs = MuscleReadiness.reliableOccurrenceMs(workout, timeZone);
        if (occurrenceMs !== null) {
          if (occurrenceMs > now.getTime()) continue;
          deltaHours = (now.getTime() - occurrenceMs) / MS_PER_HOUR;
        } else {
          const calDays = daysBetween(workout.date, today);
          if (calDays < 0) continue;
          deltaHours = calDays * 24;
        }
      } else {
        const calDays = daysBetween(workout.date, today);
        if (calDays < 0) continue;
        deltaHours = calDays * 24;
      }
      if (deltaHours > 240) continue;

      const roles = MuscleReadiness.muscleRolesV2(exercise);
      const eDmg = MuscleReadiness.eccentricDamageFactor(exercise);
      const rir = LaidV2Log.effectiveRir(set);
      const mRir =
        rir === 0
          ? 1.35
          : rir !== null && Number.isFinite(rir) && rir <= 2
            ? 1.0
            : 0.7;

      for (const [groupId, roleWeight] of roles) {
        const baseHalfLife = halfLifeByGroup.get(groupId) ?? 24;
        // Отказные подходы (RIR 0) удлиняют период полураспада усталости на +25% (Refalo 2023 / Vieira 2021)
        const halfLife = rir === 0 ? baseHalfLife * 1.25 : baseHalfLife;
        const unitDamage = SET_DAMAGE_CONSTANT * roleWeight * eDmg * mRir;
        const decayed = unitDamage * Math.pow(0.5, deltaHours / halfLife);
        fatigueByGroup.set(groupId, (fatigueByGroup.get(groupId) ?? 0) + decayed);
        if (roleWeight >= 1.0) {
          directSets.set(groupId, (directSets.get(groupId) ?? 0) + 1);
        } else {
          synergistSets.set(groupId, (synergistSets.get(groupId) ?? 0) + 1);
        }
      }
    }

    return READINESS_GROUPS_V2.map((g) => {
      const direct = directSets.get(g.id) ?? 0;
      const synergist = synergistSets.get(g.id) ?? 0;
      const hasRecentLoad = direct + synergist > 0;
      const fatigueLoad = Math.round((fatigueByGroup.get(g.id) ?? 0) * 10) / 10;
      const readinessPct = Math.max(0, Math.min(100, Math.round(100 - fatigueLoad)));
      const status: ReadinessStatusV2 =
        readinessPct >= 85
          ? "fresh"
          : readinessPct >= 75
            ? "usable"
            : readinessPct >= 50
              ? "recovering"
              : "fatigued";
      return {
        id: g.id,
        label: g.label,
        halfLifeHours: g.halfLifeHours,
        fatigueLoad,
        readinessPct,
        status,
        canTrain: readinessPct >= 75,
        hasRecentLoad,
        directSets10d: direct,
        synergistSets10d: synergist,
      };
    });
  }
}
