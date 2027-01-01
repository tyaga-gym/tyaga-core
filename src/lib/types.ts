import type { AnatomicalMuscle, Muscle } from "../data/muscles";
export type { Muscle, AnatomicalMuscle } from "../data/muscles";
export type Equipment = "gym" | "dumbbells" | "bodyweight";
export type LegacyExercise = {
  id: string;
  name: string;
  primary: Muscle[];
  secondary: Muscle[];
  equipment: Equipment;
  tip: string;
  bodyweight?: boolean;
};
export type RecordingSpec = {
  type?: "reps" | "duration";
  loadMode:
    | "total_external"
    | "per_implement"
    | "machine_stack"
    | "bodyweight"
    | "added_bodyweight"
    | "assisted_bodyweight"
    | "legacy_unspecified";
  implementCount: 1 | 2;
  laterality: "bilateral" | "unilateral";
  repsMode: "total" | "per_side";
  e1rmEligible: boolean;
};
export type MuscleRole = {
  muscleId: AnatomicalMuscle;
  role: "primary" | "assistant" | "stabilizer";
  confidence: "high" | "moderate";
  basis: "anatomical-inference";
  sources: string[];
};
export type Exercise = LegacyExercise & {
  aliases?: string[];
  custom?: { familyId: string; declaredZones: Muscle[]; origin?: string; basedOnExerciseId?: string };
  catalogRevision: 1 | 2 | 3;
  familyId: string;
  nameEn: string;
  variant: string;
  jointActions: string[];
  recording: RecordingSpec;
  muscles: MuscleRole[];
  evidence: string[];
  limitations: string;
  provenance: {
    curator: string;
    reviewedAt: string | null;
    license: string;
    reviewStatus: "editorial" | "legacy-unreviewed" | "source-unreviewed" | "user-declared";
  };
  source?: {
    provider: "wger";
    release: string;
    importedAt: string;
    record: import("../domain/WgerExercise").WgerRecord;
  };
};
export type SetKind = "normal" | "warmup" | "dropset" | "myorep" | "reactivation";

export type ExerciseTier = "heavy_axial" | "compound" | "machine_compound" | "isolation";
export type RestClass =
  | "first_set"
  | "short"
  | "normal"
  | "extended"
  | "super_long"
  | "cold_gap"
  | "unknown";
export type RestReliability =
  | "exact_active"
  | "passive_reliable"
  | "passive_approx"
  | "invalid_batch";

export interface SetTiming {
  startedAtMs: number | null;
  completedAtMs: number;
  estimatedWorkSec: number;
  plannedRestSec: number;
  localRestSec: number | null;
  systemicRestSec: number | null;
  effectiveRestSec: number | null;
  overtimeSec: number;
  restRatio: number | null;
  restClass: RestClass;
  reliability: RestReliability;
  restConfidence: number;
  idleGapTrimmedSec: number;
  userOverrodeIdleAsRest: boolean;
}

export interface IdleSegment {
  afterSetId: string;
  beforeSetId?: string;
  totalGapSec: number;
  classifiedIdleSec: number;
  overriddenByUser: boolean;
}

export interface SessionTimingSummary {
  sessionStartedAtMs: number;
  effectiveFinishAtMs: number;
  wallClockSec: number;
  workSec: number;
  restSec: number;
  idlePauseSec: number;
  tailIdleSec: number;
  activeWorkoutSec: number;
  effectiveSetsPerActiveHour: number;
  medianRestAdherenceRatio: number | null;
  shortRestSharePct: number;
  focusRatio: number;
  estimatedNetEeeKcal: number;
  idleSegments: IdleSegment[];
}

export type V2RestClass = "short" | "normal" | "long";
export type V2Rest =
  | { source: "manual"; category: V2RestClass }
  | { source: "measured"; sameSeconds?: number; globalSeconds?: number; warmupSeconds?: number; interveningWork?: true };
export type V2SetTarget = { loadKg: number; reps: number; min: number; max: number; rir: number; restSeconds: number };
export type V2SetMode = "normal" | "calibration" | "deload" | "return" | "readiness" | "adjusted";
export type V2SetPlan = {
  cycleId: string;
  scheduledDate: string;
  slot: LaidDay;
  week: number;
  wave: 1 | 2 | 3;
  stimulus: "H" | "M" | "S";
  role: "top" | "backoff" | "wave" | "aux";
  index: number;
  context: string;
  tmKg?: number;
  target: V2SetTarget;
  effective?: V2SetTarget;
  mode: V2SetMode;
};
export type V2SetLog = {
  plan?: V2SetPlan;
  rirSource?: "explicit";
  suppressed?: true;
  startedAt?: number;
  endedAt?: number;
  rest?: V2Rest;
};

export type EffortPhase = "start" | "early" | "middle" | "finish" | "even";
export type SetEntry = {
  /** Где труднее всего на рабочей фазе повтора, со слов спортсмена. Не оценка мышцы или техники. */
  hardestPhase?: EffortPhase;
  id: string;
  weight: number;
  reps: number;
  rir: number | null;
  warmup: boolean;
  done: boolean;
  kind?: SetKind;
  assistanceKg?: number;
  durationSeconds?: number;
  distanceKm?: number;
  performedSides?: "both" | "left" | "right";
  execution?: ExecutionProfile;
  laidV2?: V2SetLog;
  timing?: SetTiming;
  droppedBy?: "stop_set";
};
export type WorkoutExercise = {
  exerciseId: string;
  sets: SetEntry[];
  supersetId?: string;
  /** Planned rep range for this movement. Overrides the routine-wide range. */
  repMin?: number;
  repMax?: number;
  catalogRevision?: 1 | 2 | 3;
  recordingSpecRevision?: 1 | 2 | 3;
  muscleMappingRevision?: 1 | 2 | 3;
  muscleModelRevision?: 1;
  externalDefinition?: Exercise;
  displayNameSnapshot?: string;
  equipmentNote?: string;
  performedSides?: "both" | "left" | "right";
  bodyMassKg?: number;
  progressionNote?: string;
  machineInstanceId?: string;
  machineSnapshot?: MachineInstance;
  execution?: ExecutionProfile;
};
export type Workout = {
  id: string;
  name: string;
  date: string;
  duration: number;
  notes: string;
  exercises: WorkoutExercise[];
  revision?: number;
  timeZone?: string;
  createdAt?: string;
  updatedAt?: string;
  analysisVersion?: 1 | 2;
  routineId?: string;
  /** Original date of a scheduled occurrence; date is when it was actually performed. */
  programDate?: string;
  restSeconds?: number;
  sessionTiming?: SessionTimingSummary;
  wearable?: WearableSummary;
};
export type WearableSummary = {
  provider: "apple-health";
  sourceName: string;
  activityType: "HKWorkoutActivityTypeTraditionalStrengthTraining" | "HKWorkoutActivityTypeFunctionalStrengthTraining";
  startedAt: string;
  endedAt: string;
  importedAt: string;
  caloriesKcal?: number;
  energyKind?: "active" | "reported";
  heartRateAverage?: number;
  heartRateMin?: number;
  heartRateMax?: number;
  heartRateSamples: number;
};
/**
 * A repeating block of weeks with one deload week. Week indexes are 0-based and
 * counted from the first saved workout of the routine, so a missed week still
 * advances the cycle instead of stretching it.
 */
export type RoutineCycle = {
  weeks: number;
  deloadWeek: number;
  setFactor: number;
  weightFactor: number;
  deloadRir: number;
};
/** Один из шести дней программы Лейда: «Ноги 1», «Жим 1», «Тяга 1», «Ноги 2», «Жим 2», «Тяга 2». */
export type LaidDay = "legs1" | "push1" | "pull1" | "legs2" | "push2" | "pull2";
/** Четыре максимума (1ПМ, кг), от которых считаются веса. */
export type LaidMaxes = { squat: number; bench: number; deadlift: number; ohp: number };
/** Auto stages overlay, but do not replace, manual TM history. Weeks are working-week indices. */
export type V2TmStage = { lift: keyof LaidMaxes; fromWeek: number; kg: number; evidence: string[] };
export type V2TmAnchor = { mode: "estimated" | "tested" | "manual"; kg: number };
/**
 * Волнообразная периодизация: общая настройка шести программ одного цикла. Недели считаются по календарю от `startMonday`
 * (понедельник первой недели), а не от первой тренировки. `maxes` действуют с недели `maxesFromWeek` (0-based),
 * прежние — в `earlier` по возрастанию `fromWeek`: пересчёт максимумов не переписывает уже пройденные недели.
 */
export type RoutinePeriodization = {
  kind: "laid-dup";
  /** Версия шаблона: `v1` (оригинал Лейда) или `v2` («Умный DUP v2»). */
  version?: "v1" | "v2";
  /** Общий для шести программ цикла: по нему находятся остальные дни и обновляются максимумы. */
  cycleId: string;
  day: LaidDay;
  startMonday: string;
  maxes: LaidMaxes;
  maxesFromWeek: number;
  earlier?: { fromWeek: number; maxes: LaidMaxes }[];
  v2TmStages?: V2TmStage[];
  v2TmAnchors?: Partial<Record<keyof LaidMaxes, V2TmAnchor>>;
  v2TmResetWeeks?: Partial<Record<keyof LaidMaxes, number>>;
  /** Блок «добавлено к оригиналу»: задняя и средняя дельта, пресс. */
  extras: boolean;
  /** «Облегчённо»: вместо одного повторения — три (не по оригиналу). */
  light: boolean;
  /** Замены упражнений на весь цикл: исходный exerciseId → новый exerciseId (например, при травме). */
  substitutions?: Record<string, string>;
  /** Базовые лифты в режиме калибровки (без фиктивных % 1ПМ до накопления собственной истории). */
  calibrationLifts?: (keyof LaidMaxes)[];
  /** Базовые лифты с пометкой дискомфорта/боли: блокирует автоповышение 1ПМ и синглы 95%. */
  painFlags?: (keyof LaidMaxes)[];
  /** Разрешить тихое автоповышение 1ПМ посреди цикла при росте +5 % (по умолчанию выкл. — только ручная подсказка). */
  autoEscalate?: boolean;
  /** Счёт недель: календарный от понедельника старта (`calendar`) или плавающий по факту закрытия 6 дней (`rolling`). */
  weekMode?: "calendar" | "rolling";
  /** Встроенные или вставленные разгрузочные недели цикла (0-based индексы недель, например `[6]` — разгрузка после волны 2). */
  deloadWeeks?: number[];
};
/** One adjustment to the recurring schedule. A null destination skips that occurrence. */
export type RoutineOccurrenceOverride = { from: string; to: string | null };
export type Routine = {
  id: string;
  name: string;
  notes: string;
  days: number[];
  occurrenceOverrides?: RoutineOccurrenceOverride[];
  /** One-based day in a rolling 8-day schedule. Mutually exclusive with weekly days. */
  eightDayCycle?: { start: string; day: number };
  /** Keep, for example, the heavy and volume bench slots independent. */
  historyScope?: "routine";
  exercises: WorkoutExercise[];
  cycle?: RoutineCycle;
  periodization?: RoutinePeriodization;
  restSeconds: number;
  progression: "repeat" | "double";
  repMin: number;
  repMax: number;
  incrementKg: number;
  revision: number;
  updatedAt?: string;
};
export type ProductData = {
  machines?: MachineInstance[];
  routines: Routine[];
  customExercises: Exercise[];
  favorites: string[];
  favoriteDefinitions?: Exercise[];
};
export type Settings = {
  goals: Record<Muscle, number>;
  equipment: Equipment;
  restSeconds: number;
  timeZone?: string;
  revision?: number;
  /** Безопасный подростковый режим (до 18 лет): отключает авто-синглы 95–97,5% и автоэскалацию 1ПМ. */
  minorMode?: boolean;
  volumeReferences?: import("../domain/VolumeReferences").VolumeReferenceOverrides;
};
export type MuscleLoad = {
  id: Muscle;
  name: string;
  short: string;
  direct: number;
  indirect: number;
  stabilizing: number;
  total: number;
  goal: number;
  ratio: number;
};

export type ExecutionProfile = {
  rom?: "full" | "lengthened_partial" | "shortened_partial" | "custom";
  grip?: string;
  stance?: string;
  attachment?: string;
  benchAngle?: number;
  /** Направление движения локтей к корпусу или в стороны, не угол сгибания сустава. */
  elbowPath?: "tucked" | "flared";
  /** Разведение плеча в жиме независимо от траектории локтей в тяге. */
  pressElbows?: "tucked" | "moderate" | "flared";
  /** Между центрами кистей; не ширина плеч спортсмена. */
  gripWidthCm?: number;
  /** Внизу жима или в конце тяги. Ноль — разогнутый локоть. */
  elbowFlexionDeg?: number;
  torsoAngle?: number;
  squatDepth?: "above" | "parallel" | "below";
  pressDepth?: "shallow" | "moderate" | "deep";
  footHeight?: "low" | "mid" | "high";
  rdlKnee?: "slight" | "bent";
  calfKnee?: "straight" | "bent";
  startAngle?: number;
  endAngle?: number;
  tempo?: string;
};
export type MachineModel = {
  id: string;
  manufacturer: string;
  model: string;
  mechanism: "selectorized" | "plate_loaded" | "cable" | "lever" | "smith" | "other";
  loadSemantics: "stack_marking" | "plates_added" | "total_external";
};
export type MachineInstance = {
  id: string;
  model: MachineModel;
  gym: string;
  nickname: string;
  stationId?: string;
  aliases: string[];
  calibration?: { stackRatio?: number; pulleyRatio?: number; notes?: string };
  revision: number;
};

export type ExerciseFamily = { id: string; name: string; variantIds: string[] };
export type ExerciseVariant = { id: string; familyId: string; catalogRevision: Exercise["catalogRevision"]; definition: Exercise };
export type MuscleInvolvement = {
  exerciseVariantId: string;
  catalogRevision: Exercise["catalogRevision"];
  muscleId: AnatomicalMuscle;
  role: MuscleRole["role"];
  confidence: "high" | "moderate" | "low" | "unknown";
  evidenceLevel: "longitudinal" | "biomechanical" | "emg" | "anatomical" | "editorial";
  context?: ExecutionProfile;
  evidenceIds: string[];
  modelRevision: number;
};
