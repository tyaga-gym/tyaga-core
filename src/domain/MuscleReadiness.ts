import { OneRepMaxFormulas } from "./OneRepMaxFormulas";
import { LaidV2Log } from "./LaidV2Log";
import { addCalendarDays, daysBetween, localDate } from "../lib/calendar";
import type { Exercise, Muscle, Workout } from "../lib/model";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { DateText } from "./DateText";
import { setEmphasis } from "./MuscleEmphasis";
import { isStandardBarbellBench, targetVolumeRoles } from "./TargetVolumeRoles";

const MS_PER_HOUR = 3_600_000;
const WINDOW_HOURS = 240;
const UNITS_PER_SET = 6.5;
const ASSISTANT_WEIGHT = 0.45;

export type MuscleReadinessGroupV2Id =
  | "erectors" | "hamstrings" | "quads" | "glutes" | "chest" | "lats_upper_back"
  | "triceps" | "biceps" | "front_delts" | "side_rear_delts" | "calves" | "abs";

export type LocalLoadExposure =
  | { date: string; precision: "exact"; hoursAgo: number }
  | { date: string; precision: "date"; hoursAgo: null };

export interface MuscleReadinessV2Item {
  id: MuscleReadinessGroupV2Id;
  label: string;
  halfLifeHours: number;
  /** Условные единицы по записанной динамической работе; null, если такой работы нет. */
  residualLoadIndex: number | null;
  /** Была хотя бы одна запись о динамической работе или стабилизации. */
  hasRecentLoad: boolean;
  directSets10d: number;
  synergistSets10d: number;
  stabilizationSets10d: number;
  /** Число динамических подходов, где вместо неизвестного RIR использован нейтральный множитель 1. */
  imputedRirSets10d: number;
  /** Уже входят в индекс. Остаток — помощь, другие акценты или неизвестная позиция. */
  emphasis: { lengthened: number; shortened: number; catalogSets: number; recordedSets: number };
  lastExposure: LocalLoadExposure | null;
}

export const READINESS_GROUPS_V2: ReadonlyArray<Pick<MuscleReadinessV2Item, "id" | "label" | "halfLifeHours">> = [
  { id: "erectors", label: "Поясница", halfLifeHours: 42 },
  { id: "hamstrings", label: "Задняя поверхность бедра", halfLifeHours: 38 },
  { id: "quads", label: "Квадрицепс", halfLifeHours: 36 },
  { id: "glutes", label: "Ягодицы", halfLifeHours: 32 },
  { id: "chest", label: "Грудь", halfLifeHours: 32 },
  { id: "lats_upper_back", label: "Спина / широчайшие", halfLifeHours: 28 },
  { id: "triceps", label: "Трицепс", halfLifeHours: 24 },
  { id: "biceps", label: "Бицепс", halfLifeHours: 20 },
  { id: "front_delts", label: "Передняя дельта", halfLifeHours: 20 },
  { id: "side_rear_delts", label: "Средняя / задняя дельта", halfLifeHours: 16 },
  { id: "calves", label: "Икры", halfLifeHours: 16 },
  { id: "abs", label: "Пресс", halfLifeHours: 16 },
];

const HIGH_ECCENTRIC_IDS = new Set([
  "rdl", "db-rdl", "deadlift-stiff", "deadlift-bar", "squat", "front-squat", "bulgarian-split-squat", "lunge-bar",
  "incline-db", "incline-bar", "dip-weighted", "fly", "fly-db", "fly-db-flat", "pullover", "pullover-cable",
  "curl-incline", "curl-incline-db", "overhead-triceps", "extension-overhead-cable", "french-press-cable", "skullcrusher",
  "skullcrusher-ez", "legcurl-seated", "hack-squat",
]);
const LOW_ECCENTRIC_IDS = new Set([
  "lateral", "lateral-machine", "lateral-cable", "lateral-cable-single", "rear-delt-fly", "facepull-er", "legext",
  "leg-extension", "legcurl-prone", "pushdown", "triceps-push", "extension-v-pushdown", "curl", "hammer", "curl-bar",
  "curl-cable", "curl-preacher", "curl-preacher-ez", "calf-standing", "calf-standing-machine", "calf-seated",
  "calf-legpress", "crunch", "crunch-incline-plate", "cable-crunch", "hanging-leg-raise", "plank",
]);

const ANATOMICAL_TO_V2: Record<string, MuscleReadinessGroupV2Id> = {
  "erector-spinae": "erectors",
  "biceps-femoris-long": "hamstrings", "biceps-femoris-short": "hamstrings", semitendinosus: "hamstrings", semimembranosus: "hamstrings",
  "quadriceps-vasti": "quads", "rectus-femoris": "quads",
  "gluteus-maximus": "glutes", "gluteus-medius": "glutes", "adductor-magnus": "glutes",
  "pectoralis-major": "chest", "pectoralis-clavicular": "chest", "pectoralis-sternal": "chest", "pectoralis-abdominal": "chest", "serratus-anterior": "chest",
  "latissimus-dorsi": "lats_upper_back", "teres-major": "lats_upper_back", "trapezius-upper": "lats_upper_back", "trapezius-middle": "lats_upper_back", "trapezius-lower": "lats_upper_back", rhomboids: "lats_upper_back",
  "triceps-brachii": "triceps",
  "biceps-brachii": "biceps", brachialis: "biceps", brachioradialis: "biceps",
  "deltoid-anterior": "front_delts", "deltoid-middle": "side_rear_delts", "deltoid-posterior": "side_rear_delts",
  infraspinatus: "side_rear_delts", "teres-minor": "side_rear_delts", supraspinatus: "side_rear_delts",
  gastrocnemius: "calves", soleus: "calves", "tibialis-anterior": "calves",
  "rectus-abdominis": "abs", obliques: "abs",
};
const COARSE_TO_V2: Record<Muscle, MuscleReadinessGroupV2Id[]> = {
  chest: ["chest"], back: ["lats_upper_back"], shoulders: ["front_delts", "side_rear_delts"],
  biceps: ["biceps"], triceps: ["triceps"], quads: ["quads"], hamstrings: ["hamstrings"],
  glutes: ["glutes"], calves: ["calves"], core: ["abs"],
};

type DynamicRole = "primary" | "assistant";
type GroupRole = { dynamic: DynamicRole | null; stabilizes: boolean };

/** Индекс недавней локальной работы по журналу. Не предсказывает готовность и не управляет планом. */
export type ReadinessGroupId = "chest" | "back" | "legs" | "shoulders" | "arms";
export type ReadinessState = "ready" | "recovering" | "fatigued";
export type ReadinessStatusV2 = "fresh" | "usable" | "recovering" | "fatigued";
export type MuscleReadinessItem = {
  id: ReadinessGroupId;
  label: string;
  daysAgo: number | null;
  lastSets: number;
  lastDate: string | null;
  /** 0..1 визуальная заполненность готовности с учётом объёма и RIR. */
  ratio: number;
  state: ReadinessState;
  statusText: string;
  /** Эффективная усталостная нагрузка последней сессии (учитывает RIR и повторы). */
  effectiveLoad: number;
  /** Средний RIR последней прямой сессии (null, если не заполнялся). */
  avgRir: number | null;
  /** Косвенные (синергистские) подходы за последние 48 ч. */
  synergistSets: number;
};

const GROUPS: Array<{ id: ReadinessGroupId; label: string; muscles: Muscle[]; recoveryDays: number }> = [
  { id: "chest", label: "Грудь", muscles: ["chest"], recoveryDays: 3 },
  { id: "back", label: "Спина", muscles: ["back"], recoveryDays: 3 },
  { id: "legs", label: "Ноги", muscles: ["quads", "hamstrings", "glutes", "calves"], recoveryDays: 3 },
  { id: "shoulders", label: "Плечи", muscles: ["shoulders"], recoveryDays: 2 },
  { id: "arms", label: "Руки", muscles: ["biceps", "triceps"], recoveryDays: 2 },
];

/**
 * Показывает, какие мышечные группы свежие, а какие недавно получили нагрузку.
 * Основано на выполненных рабочих подходах (дедуплицированных через AnalyticsFacts),
 * с модуляцией восстановления по объёму и усилию (RIR + повторения).
 */
export class MuscleReadiness {
  static fromWorkouts(
    workouts: Workout[],
    today: string,
    timeZone?: string,
  ): MuscleReadinessItem[] {
    const windowStart = addCalendarDays(today, -30);
    const facts = new AnalyticsFacts(workouts, {
      from: windowStart,
      through: today,
      includeFuture: true,
      timeZone,
      setKind: "working",
      completedOnly: true,
    }).sets();

    const perDateGroup = new Map<
      string,
      {
        groupId: ReadinessGroupId;
        date: string;
        sets: number;
        fatigueUnits: number;
        rirSum: number;
        rirCount: number;
      }
    >();
    const recentSynergist = new Map<ReadinessGroupId, number>();

    for (const { workout, exercise, set } of facts) {
      if (!exercise || workout.date > today) continue;
      const primaryZones =
        !exercise.primary.length && exercise.custom?.declaredZones?.length
          ? exercise.custom.declaredZones
          : exercise.primary;
      const primarySet = new Set<Muscle>(primaryZones);
      const secondarySet = new Set<Muscle>(
        exercise.secondary.filter((z) => !primarySet.has(z)),
      );
      const effort = OneRepMaxFormulas.setEffortProfile(set.reps, set.rir);

      for (const group of GROUPS) {
        if (group.muscles.some((m) => primarySet.has(m))) {
          const key = `${group.id}:${workout.date}`;
          const cur = perDateGroup.get(key) ?? {
            groupId: group.id,
            date: workout.date,
            sets: 0,
            fatigueUnits: 0,
            rirSum: 0,
            rirCount: 0,
          };
          cur.sets += 1;
          cur.fatigueUnits += effort.fatigue;
          if (set.rir !== null) {
            cur.rirSum += set.rir;
            cur.rirCount += 1;
          }
          perDateGroup.set(key, cur);
        } else if (
          group.muscles.some((m) => secondarySet.has(m)) &&
          daysBetween(workout.date, today) <= 2
        ) {
          recentSynergist.set(group.id, (recentSynergist.get(group.id) ?? 0) + 1);
        }
      }
    }

    const latest = new Map<
      ReadinessGroupId,
      { date: string; sets: number; fatigueUnits: number; avgRir: number | null }
    >();
    for (const entry of perDateGroup.values()) {
      const prev = latest.get(entry.groupId);
      if (!prev || entry.date > prev.date) {
        latest.set(entry.groupId, {
          date: entry.date,
          sets: entry.sets,
          fatigueUnits: entry.fatigueUnits,
          avgRir: entry.rirCount ? Math.round((entry.rirSum / entry.rirCount) * 10) / 10 : null,
        });
      }
    }

    return GROUPS.map((group) => {
      const hit = latest.get(group.id);
      const synergistSets = recentSynergist.get(group.id) ?? 0;
      if (!hit) {
        return {
          id: group.id,
          label: group.label,
          daysAgo: null,
          lastSets: 0,
          lastDate: null,
          ratio: 1,
          state: "ready",
          statusText: "Готовы",
          effectiveLoad: 0,
          avgRir: null,
          synergistSets,
        };
      }

      const daysAgo = Math.max(0, daysBetween(hit.date, today));
      // Модуляция окна восстановления: 1–2 лёгких подхода (fatigueUnits ~1–2) остывают быстрее,
      // а 10+ тяжёлых подходов в отказ (fatigueUnits >= 11) удлиняют восстановление на +1 день.
      const loadShift =
        hit.fatigueUnits >= 10
          ? 0.85
          : hit.fatigueUnits >= 7
            ? 0.4
            : hit.fatigueUnits <= 2.2
              ? -0.5
              : 0;
      const effectiveRecoveryDays = Math.max(1.5, group.recoveryDays + loadShift);
      const ratio = Math.min(1, Math.max(0.18, daysAgo / effectiveRecoveryDays));
      const state: ReadinessState =
        daysAgo >= effectiveRecoveryDays
          ? "ready"
          : daysAgo === 0 || (daysAgo === 1 && hit.fatigueUnits >= 10)
            ? "fatigued"
            : "recovering";
      const statusText =
        daysAgo === 0
          ? "Сегодня"
          : daysAgo === 1
            ? "Вчера"
            : `${daysAgo} дн.`;
      return {
        id: group.id,
        label: group.label,
        daysAgo,
        lastSets: hit.sets,
        lastDate: hit.date,
        ratio: Math.round(ratio * 100) / 100,
        state,
        statusText,
        effectiveLoad: Math.round(hit.fatigueUnits * 10) / 10,
        avgRir: hit.avgRir,
        synergistSets,
      };
    });
  }

  static forNow(workouts: Workout[], timeZone?: string, now = new Date()): MuscleReadinessItem[] {
    return MuscleReadiness.fromWorkouts(workouts, localDate(now, timeZone), timeZone);
  }

  /** Индекс эксцентрического / стретч-повреждения упражнения: high 1.35, moderate 1.0, low 0.65. */
  /** Коэффициент модели по варианту упражнения, а не измерение мышечного повреждения. */
  static eccentricDamageFactor(exercise: Exercise | undefined): number {
    if (!exercise) return 1;
    if (HIGH_ECCENTRIC_IDS.has(exercise.id)) return 1.35;
    if (LOW_ECCENTRIC_IDS.has(exercise.id)) return 0.65;
    if (exercise.familyId === "hip-hinge" || exercise.familyId === "squat") return 1.35;
    if (exercise.recording.loadMode === "machine_stack" && exercise.primary.length === 1 && exercise.secondary.length === 0) return 0.65;
    return 1;
  }

  /** Только один динамический зачёт на группу и отдельная отметка стабилизации, даже при нескольких мышцах. */
  static muscleRolesV2(exercise: Exercise): Map<MuscleReadinessGroupV2Id, GroupRole> {
    const roles = new Map<MuscleReadinessGroupV2Id, GroupRole>();
    const assign = (id: MuscleReadinessGroupV2Id, role: DynamicRole | "stabilizer") => {
      const group = roles.get(id) ?? { dynamic: null, stabilizes: false };
      if (role === "stabilizer") group.stabilizes = true;
      else if (role === "primary" || group.dynamic === null) group.dynamic = role;
      roles.set(id, group);
    };
    const standardBench = isStandardBarbellBench(exercise);
    for (const muscle of exercise.muscles) {
      const group = ANATOMICAL_TO_V2[muscle.muscleId];
      if (!group) continue;
      const ordinaryBenchAssistance = standardBench && muscle.muscleId === "triceps-brachii" && muscle.role === "primary";
      assign(group, ordinaryBenchAssistance ? "assistant" : muscle.role);
    }
    if (roles.size === 0) {
      const { primary, secondary } = targetVolumeRoles(exercise);
      for (const zone of primary) for (const group of COARSE_TO_V2[zone]) assign(group, "primary");
      for (const zone of secondary) for (const group of COARSE_TO_V2[zone]) assign(group, "assistant");
    }
    return roles;
  }

  private static timestamp(value?: string): number {
    // Дата без часов или локальные часы без смещения не задают однозначный момент.
    return value && /T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? Date.parse(value) : NaN;
  }

  /** Импорт с надёжным временем окончания, иначе — метка создания записи на её дату. Не updatedAt. */
  static recordedTime(workout: Workout, timeZone?: string): number | null {
    const workoutTz = workout.timeZone ?? timeZone;
    const wearable = workout.wearable;
    if (wearable?.endedAt) {
      const end = this.timestamp(wearable.endedAt);
      if (Number.isFinite(end)) {
        if (wearable.startedAt) {
          const start = this.timestamp(wearable.startedAt);
          if (Number.isFinite(start) && end >= start && end - start <= 24 * MS_PER_HOUR && localDate(new Date(start), workoutTz) === workout.date) return end;
        } else {
          const endDate = localDate(new Date(end), workoutTz);
          if (endDate === workout.date || endDate === addCalendarDays(workout.date, 1)) return end;
        }
      }
    }
    if (workout.createdAt) {
      const created = this.timestamp(workout.createdAt);
      if (Number.isFinite(created) && localDate(new Date(created), workoutTz) === workout.date) return created;
    }
    return null;
  }

  /** Для превью и ретроспективы: сначала выбираем канонические редакции, потом отсекаем будущие моменты. */
  static journalThrough(workouts: Workout[], today: string, timeZone?: string, now?: Date): Workout[] {
    const eligible = new AnalyticsFacts(workouts, { from: addCalendarDays(today, -41), through: today, includeFuture: true, timeZone }).workouts();
    if (!now) return eligible;
    return eligible.filter((w) => {
      const ms = this.recordedTime(w, timeZone);
      return ms === null || ms <= now.getTime();
    });
  }

  private static occurrence(workout: Workout, today: string, timeZone?: string, now?: Date) {
    const ms = now ? this.recordedTime(workout, timeZone) : null;
    if (ms !== null && now) {
      const hours = (now.getTime() - ms) / MS_PER_HOUR;
      if (!Number.isFinite(hours) || hours < 0 || hours > WINDOW_HOURS) return null;
      const exposure: LocalLoadExposure = { date: localDate(new Date(ms), timeZone ?? workout.timeZone), precision: "exact", hoursAgo: hours };
      return { hours, exposure };
    }
    const hours = daysBetween(workout.date, today) * 24;
    if (hours < 0 || hours > WINDOW_HOURS) return null;
    const exposure: LocalLoadExposure = { date: workout.date, precision: "date", hoursAgo: null };
    return { hours, exposure };
  }

  private static latest(a: LocalLoadExposure | null, b: LocalLoadExposure): LocalLoadExposure {
    if (!a) return b;
    if (a.precision === "exact" && b.precision === "exact") return a.hoursAgo < b.hoursAgo ? a : b;
    if (a.date !== b.date) return a.date > b.date ? a : b;
    // Два воздействия в один день, час одного неизвестен: не выдаём час другого за последний.
    return a.precision === "date" ? a : b;
  }

  static describeExposure(item: Pick<MuscleReadinessV2Item, "lastExposure">): string {
    const last = item.lastExposure;
    if (!last) return "Нет данных";
    if (last.precision === "date") return `${DateText.day(last.date)} · только дата`;
    if (last.hoursAgo < 1) return "менее часа назад";
    return `${Math.floor(last.hoursAgo)} ч назад`;
  }

  static describeSets(item: Pick<MuscleReadinessV2Item, "directSets10d" | "synergistSets10d" | "stabilizationSets10d">): string {
    const parts: string[] = [];
    if (item.directSets10d) parts.push(`прямые: ${item.directSets10d}`);
    if (item.synergistSets10d) parts.push(`косвенные: ${item.synergistSets10d}`);
    if (item.stabilizationSets10d) parts.push(`стабилизация: ${item.stabilizationSets10d}`);
    return parts.join(" · ");
  }

  static describeEmphasis({ emphasis: e }: Pick<MuscleReadinessV2Item, "emphasis">): string {
    if (!e.catalogSets && !e.recordedSets) return "";
    const parts = [];
    if (e.lengthened > 0) parts.push(`в растяжении ${e.lengthened.toLocaleString("ru-RU")}`);
    if (e.shortened > 0) parts.push(`в сокращении ${e.shortened.toLocaleString("ru-RU")}`);
    const source = e.catalogSets && e.recordedSets ? "по записи и каталогу" : e.catalogSets ? "по каталогу" : "по записи";
    return parts.length ? `Из индекса: ${parts.join(", ")} усл. ед. (${source}).` : "";
  }

  static fromWorkoutsV2(workouts: Workout[], today: string, timeZone?: string, now?: Date) {
    // 11 дат до today нужны для окна 240 реальных часов при переходе на летнее время.
    const facts = new AnalyticsFacts(workouts, { from: addCalendarDays(today, -11), through: today, includeFuture: true, timeZone }).sets();
    const items: MuscleReadinessV2Item[] = READINESS_GROUPS_V2.map((group) => ({
      ...group, residualLoadIndex: null, hasRecentLoad: false, directSets10d: 0, synergistSets10d: 0,
      stabilizationSets10d: 0, imputedRirSets10d: 0, lastExposure: null,
      emphasis: { lengthened: 0, shortened: 0, catalogSets: 0, recordedSets: 0 },
    }));
    const byId = new Map(items.map((item) => [item.id, item]));
    const times = new Map<Workout, ReturnType<typeof MuscleReadiness.occurrence>>();
    const rolesByExercise = new Map<Exercise, ReturnType<typeof MuscleReadiness.muscleRolesV2>>();
    for (const { workout, exercise, entry, set } of facts) {
      if (!exercise) continue;
      if (!times.has(workout)) times.set(workout, MuscleReadiness.occurrence(workout, today, timeZone, now));
      const time = times.get(workout);
      if (!time) continue;
      let roles = rolesByExercise.get(exercise);
      if (!roles) {
        roles = MuscleReadiness.muscleRolesV2(exercise);
        rolesByExercise.set(exercise, roles);
      }
      const rir = LaidV2Log.effectiveRir(set);
      const rirFactor = rir === null ? 1 : rir === 0 ? 1.35 : rir <= 2 ? 1 : 0.7;
      const emphasis = setEmphasis(entry, set, exercise);
      const units = UNITS_PER_SET * MuscleReadiness.eccentricDamageFactor(exercise) * rirFactor;
      for (const [id, role] of roles) {
        const item = byId.get(id)!;
        item.hasRecentLoad = true;
        item.lastExposure = MuscleReadiness.latest(item.lastExposure, time.exposure);
        if (role.stabilizes) item.stabilizationSets10d++;
        if (!role.dynamic) continue; // Нагрузка стабилизации зарегистрирована, но её величина не оценена.
        if (role.dynamic === "primary") item.directSets10d++;
        else item.synergistSets10d++;
        if (set.rir === null && !AnalyticsFacts.isTimed(set, exercise)) item.imputedRirSets10d++;
        const roleFactor = role.dynamic === "primary" ? 1 : ASSISTANT_WEIGHT;
        const contribution = units * roleFactor * 0.5 ** (time.hours / item.halfLifeHours);
        item.residualLoadIndex = (item.residualLoadIndex ?? 0) + contribution;
        if (role.dynamic === "primary" && emphasis?.targets.includes(id) &&
            (emphasis.position === "lengthened" || emphasis.position === "shortened")) {
          item.emphasis[emphasis.position] += contribution;
          if (emphasis.source === "catalog") item.emphasis.catalogSets++;
          else item.emphasis.recordedSets++;
        }
      }
    }
    for (const item of items) {
      if (item.residualLoadIndex !== null) item.residualLoadIndex = Math.round(item.residualLoadIndex * 10) / 10;
      // Показанные части не должны в сумме превышать общий индекс из-за округления.
      const both = Math.round((item.emphasis.lengthened + item.emphasis.shortened) * 10);
      const extended = Math.round(item.emphasis.lengthened * 10);
      item.emphasis.lengthened = extended / 10;
      item.emphasis.shortened = (both - extended) / 10;
    }
    return items.map(item => {
      const fatigueLoad = item.residualLoadIndex ?? 0;
      const readinessPct = Math.max(0, Math.min(100, Math.round(100 - fatigueLoad)));
      const status: ReadinessStatusV2 = readinessPct >= 85 ? "fresh" : readinessPct >= 75 ? "usable" : readinessPct >= 50 ? "recovering" : "fatigued";
      return { ...item, fatigueLoad, readinessPct, status, canTrain: readinessPct >= 75, lastHardHoursAgo: item.lastExposure?.hoursAgo ?? null };
    });
  }
}
