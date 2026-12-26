import { AnalyticsFacts, type RejectedSetReason, type SetFact } from "./AnalyticsFacts";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";
import { TrainingVolume } from "./TrainingVolume";
import { browserTimeZone, isCalendarDate, localDate, trailingWindow } from "../lib/calendar";
import type { Exercise, RecordingSpec, Workout, WorkoutExercise } from "../lib/types";

export type PatternKey = "bench" | "row" | "ohp" | "vpull" | "squat" | "hinge";

export type BalanceAxisId =
  | "row_vs_bench"
  | "ohp_vs_bench"
  | "vpull_vs_bench"
  | "squat_vs_bench"
  | "hinge_vs_squat"
  | "row_vs_ohp";

export type AxisStatus = "balanced" | "lagging" | "dominant" | "missing";

export type EvidenceExclusion = "time" | "highReps" | "unknownUnits" | "partialRom" | "oneSide" | "bodyMass" | "assistance"
  | "effectiveLoad" | "invalidWeight" | "invalidReps" | "invalidSet" | "unchecked" | "warmup";

export interface WeakLinkSource {
  workout: Workout;
  setId: string;
}

interface RejectedSource {
  source: WeakLinkSource;
  exerciseName: string;
  reason: EvidenceExclusion;
}

export interface PatternEvidence {
  source: WeakLinkSource;
  date: string;
  weightKg: number;
  reps: number;
  loadMode: RecordingSpec["loadMode"];
  effectiveLoadKg: number;
  variantFactor: number;
  implementCount: number;
  sideFactor: number;
  machineFactor: number;
  machineName?: string;
  assistanceKg?: number;
  bodyMass?: { kg: number; source: "workout" | "current" };
}

export interface PatternBest {
  key: PatternKey;
  label: string;
  e1rmKg: number | null;
  sourceName: string | null;
  estimated: boolean;
  evidence: PatternEvidence | null;
  sessions: number;
  exclusions: EvidenceExclusion[];
  rejectedSource: RejectedSource | null;
}

export interface BalanceAxis {
  id: BalanceAxisId;
  label: string;
  shortLabel: string;
  numeratorKey: PatternKey;
  denominatorKey: PatternKey;
  numeratorE1rm: number | null;
  denominatorE1rm: number | null;
  ratio: number | null;
  targetMin: number;
  targetIdeal: number;
  targetMax: number;
  /** Нормализованный балл 0..100; null означает отсутствие данных, не нулевую силу. */
  score: number | null;
  laggingKey: PatternKey | null;
  status: AxisStatus;
  diagnosis: string;
  fixHint: string;
  recommendedExerciseIds: string[];
}

export interface WeakLinkReport {
  symmetryScore: number | null;
  window: { from: string; through: string };
  measuredAxes: number;
  totalAxes: number;
  longLeversAdjusted: boolean;
  patterns: Record<PatternKey, PatternBest>;
  axes: BalanceAxis[];
  primaryWeakLink: BalanceAxis | null;
  headline: string;
}

const PATTERN_LABELS: Record<PatternKey, string> = {
  bench: "Жим лёжа",
  row: "Тяга в горизонте",
  ohp: "Жим стоя",
  vpull: "Подтягивания / тяга сверху",
  squat: "Присед",
  hinge: "Становая / РДЛ",
};

export const WEAK_LINK_WINDOW_DAYS = 120;
const keys = Object.keys(PATTERN_LABELS) as PatternKey[];
const validMass = (kg: number | null | undefined): kg is number =>
  typeof kg === "number" && Number.isFinite(kg) && kg >= 20 && kg <= 500;

interface PatternMatch {
  pattern: PatternKey;
  scale: number;
  estimated: boolean;
  priority: number; // higher = more direct canonical lift
}

/**
 * ООП-анализатор биомеханических пропорций силы и детектор слабых звеньев.
 * Оценивает 6 ключевых соотношений по e1RM с поправкой на длинные рычаги.
 */
export class WeakLinkAnalyzer {
  private readonly workouts: readonly Workout[];
  private readonly timeZone: string;
  private readonly today: string;
  private readonly bodyMassKg: number | null;
  private readonly longLevers: boolean;
  private readonly now: Date;

  constructor(
    workouts: readonly Workout[],
    options: {
      timeZone?: string;
      today?: string;
      bodyMassKg?: number | null;
      longLevers?: boolean;
      now?: Date;
    } = {},
  ) {
    this.workouts = workouts;
    this.timeZone = options.timeZone ?? browserTimeZone();
    this.now = options.now ?? new Date();
    const localToday = localDate(this.now, this.timeZone);
    this.today = options.today && isCalendarDate(options.today) && options.today < localToday ? options.today : localToday;
    this.bodyMassKg = validMass(options.bodyMassKg) ? options.bodyMassKg : null;
    this.longLevers = options.longLevers === true;
  }

  /** Матчит упражнение на один из 6 базовых паттернов движения с коэффициентом пересчёта. */
  private static matchPattern(entry: WorkoutExercise, def: Exercise): PatternMatch | null {
    const id = entry.exerciseId;
    const fam = def.familyId;

    // 1. Жим лёжа
    if (id === "bench") return { pattern: "bench", scale: 1.0, estimated: false, priority: 3 };
    if (id === "incline-bar") return { pattern: "bench", scale: 1.15, estimated: true, priority: 2 };
    if (id === "flat-db-press" || id === "incline-db") {
      const perHand = def.recording.loadMode === "per_implement";
      return { pattern: "bench", scale: perHand ? 1.075 : 1.1, estimated: true, priority: 1 };
    }

    // 2. Горизонтальная тяга
    if (id === "row-bent-bar" || id === "row-yates") {
      return { pattern: "row", scale: 1.0, estimated: false, priority: 3 };
    }
    if (id === "row" || id === "row-v-grip" || id === "row-cable" || id === "row-chest-supported") {
      return { pattern: "row", scale: 1.0, estimated: false, priority: 2 };
    }
    if (id === "row-single-cable") {
      return { pattern: "row", scale: 1, estimated: true, priority: 2 };
    }
    if (fam === "horizontal-row") {
      return { pattern: "row", scale: 1, estimated: true, priority: 1 };
    }

    // 3. Жим стоя
    if (id === "ohp-bar" || id === "ohp") {
      const perHand = def.recording.loadMode === "per_implement";
      return { pattern: "ohp", scale: perHand ? 1.025 : 1.0, estimated: perHand, priority: perHand ? 2 : 3 };
    }
    if (fam === "overhead-press") {
      const perHand = def.recording.loadMode === "per_implement";
      return { pattern: "ohp", scale: perHand ? 1.025 : 0.95, estimated: true, priority: 1 };
    }

    // 4. Вертикальная тяга / подтягивания
    if (id === "pullup-weighted" || id === "pullup" || id === "chinup") {
      return { pattern: "vpull", scale: 1.0, estimated: false, priority: 3 };
    }
    if (id === "lat-pulldown" || fam === "vertical-pull") {
      return { pattern: "vpull", scale: 1.0, estimated: id !== "lat-pulldown", priority: 2 };
    }

    // 5. Присед
    if (id === "squat") return { pattern: "squat", scale: 1.0, estimated: false, priority: 3 };
    if (id === "hack-squat") return { pattern: "squat", scale: 0.9, estimated: true, priority: 2 };
    if (id === "legpress") return { pattern: "squat", scale: 0.55, estimated: true, priority: 1 };

    // 6. Задняя цепь (Становая / РДЛ)
    if (id === "deadlift-bar" || id === "deadlift" || id === "trap-bar-deadlift") {
      return { pattern: "hinge", scale: 1.0, estimated: false, priority: 3 };
    }
    if (id === "rdl" || id === "deadlift-stiff") {
      return { pattern: "hinge", scale: 1.22, estimated: true, priority: 2 };
    }
    if (id === "db-rdl") {
      const perHand = def.recording.loadMode === "per_implement";
      return { pattern: "hinge", scale: perHand ? 1.175 : 1.25, estimated: true, priority: 1 };
    }

    return null;
  }

  private loadEvidence({ workout, entry, set }: SetFact, { recording }: Exercise, scale: number): PatternEvidence | EvidenceExclusion {
    if (recording.type === "duration") return "time";
    if (set.reps > 15) return "highReps";
    if (recording.loadMode === "legacy_unspecified") return "unknownUnits";
    const rom = set.execution?.rom ?? entry.execution?.rom;
    if (rom === "shortened_partial" || rom === "lengthened_partial") return "partialRom";
    const sides = set.performedSides ?? entry.performedSides;
    if (recording.laterality === "unilateral" && (sides !== "both" || recording.repsMode !== "per_side")) return "oneSide";

    const loadMode = recording.loadMode;
    const implementCount = loadMode === "per_implement" ? recording.implementCount : 1;
    const sideFactor = recording.laterality === "unilateral" ? 2 : 1;
    const usesMachine = loadMode === "machine_stack" || loadMode === "assisted_bodyweight";
    const machineFactor = usesMachine ? TrainingVolume.machineEffectiveFactor(entry) : 1;
    const machineName = usesMachine ? entry.machineSnapshot?.nickname : undefined;
    let effectiveLoadKg = set.weight * implementCount * machineFactor;
    let bodyMass: PatternEvidence["bodyMass"];
    let assistanceKg: number | undefined;
    if (loadMode === "bodyweight" || loadMode === "added_bodyweight" || loadMode === "assisted_bodyweight") {
      if (validMass(entry.bodyMassKg)) bodyMass = { kg: entry.bodyMassKg, source: "workout" };
      else if (this.bodyMassKg !== null) bodyMass = { kg: this.bodyMassKg, source: "current" };
      else return "bodyMass";
      effectiveLoadKg = bodyMass.kg;
      if (loadMode === "added_bodyweight") effectiveLoadKg += set.weight;
      if (loadMode === "assisted_bodyweight") {
        if (set.assistanceKg === undefined) return "assistance";
        assistanceKg = set.assistanceKg;
        effectiveLoadKg -= assistanceKg * machineFactor;
      }
    }
    if (!Number.isFinite(effectiveLoadKg) || effectiveLoadKg <= 0) return "effectiveLoad";
    return {
      source: { workout, setId: set.id }, date: workout.date,
      weightKg: set.weight, reps: set.reps, loadMode, effectiveLoadKg,
      variantFactor: scale, implementCount, sideFactor, machineFactor, machineName, bodyMass, assistanceKg,
    };
  }

  private extractPatterns(window: WeakLinkReport["window"]): Record<PatternKey, PatternBest> {
    const best = new Map<PatternKey, {
      e1rmKg: number; priority: number; sourceName: string; estimated: boolean; evidence: PatternEvidence;
    }>();
    const sessions = new Map<PatternKey, Set<string>>();
    const exclusions = new Map<PatternKey, Set<EvidenceExclusion>>();

    const rejectedSources = new Map<PatternKey, RejectedSource>();
    const noteExclusion = (key: PatternKey, reason: EvidenceExclusion, { workout, entry, set, exercise }: SetFact) => {
      const excluded = exclusions.get(key) ?? new Set<EvidenceExclusion>();
      excluded.add(reason);
      exclusions.set(key, excluded);
      // The workout dialog shows recorded sets only. Do not point to an unmarked row.
      if (set.done !== true || typeof set.id !== "string" || set.id === "") return;
      const previous = rejectedSources.get(key);
      if (!previous || previous.source.workout.date < workout.date ||
        (previous.source.workout.date === workout.date && previous.reason === "warmup" && reason !== "warmup")) {
        rejectedSources.set(key, {
          source: { workout, setId: set.id },
          exerciseName: entry.displayNameSnapshot ?? exercise?.name ?? entry.exerciseId,
          reason,
        });
      }
    };
    const rejectedReason = ({ set, exercise }: SetFact, reason: RejectedSetReason): EvidenceExclusion => {
      if (reason === "unchecked" || set.done === false) return "unchecked";
      if (reason === "setKind" || set.warmup === true) return "warmup";
      if (!Number.isFinite(set.weight) || set.weight < 0 || set.weight > 1000) return "invalidWeight";
      if (!Number.isInteger(set.reps) || set.reps < 1 || set.reps > 200) return "invalidReps";
      if (exercise?.recording.loadMode === "assisted_bodyweight" && set.assistanceKg === undefined) return "assistance";
      return "invalidSet";
    };
    const source = new AnalyticsFacts([...this.workouts], {
      ...window,
      now: this.now,
      timeZone: this.timeZone,
      setKind: "working",
      onRejectedSet: (fact, reason) => {
        if (!fact.exercise) return;
        const match = WeakLinkAnalyzer.matchPattern(fact.entry, fact.exercise);
        if (match) noteExclusion(match.pattern, rejectedReason(fact, reason), fact);
      },
    }).sets();

    for (const fact of source) {
      const { entry, exercise, workout } = fact;
      if (!exercise) continue;
      const match = WeakLinkAnalyzer.matchPattern(entry, exercise);
      if (!match) continue;
      const evidence = this.loadEvidence(fact, exercise, match.scale);
      if (typeof evidence === "string") {
        noteExclusion(match.pattern, evidence, fact);
        continue;
      }
      const patternSessions = sessions.get(match.pattern) ?? new Set<string>();
      patternSessions.add(workout.id);
      sessions.set(match.pattern, patternSessions);
      const e1rmKg = OneRepMaxFormulas.epley(evidence.effectiveLoadKg, evidence.reps) *
        evidence.sideFactor * evidence.variantFactor;
      const prior = best.get(match.pattern);
      if (!prior || match.priority > prior.priority ||
        (match.priority === prior.priority && (e1rmKg > prior.e1rmKg ||
          (e1rmKg === prior.e1rmKg && evidence.date > prior.evidence.date)))) {
        best.set(match.pattern, {
          e1rmKg,
          priority: match.priority,
          sourceName: entry.displayNameSnapshot ?? exercise.name,
          estimated: match.estimated || evidence.sideFactor !== 1 || evidence.bodyMass?.source === "current" ||
            evidence.loadMode === "machine_stack" || evidence.loadMode === "assisted_bodyweight",
          evidence,
        });
      }
    }

    return Object.fromEntries(keys.map((key) => {
      const found = best.get(key);
      const pattern: PatternBest = {
        key,
        label: PATTERN_LABELS[key],
        e1rmKg: found?.e1rmKg ?? null,
        sourceName: found?.sourceName ?? null,
        estimated: found?.estimated ?? false,
        evidence: found?.evidence ?? null,
        sessions: sessions.get(key)?.size ?? 0,
        exclusions: [...(exclusions.get(key) ?? [])],
        rejectedSource: rejectedSources.get(key) ?? null,
      };
      return [key, pattern];
    })) as Record<PatternKey, PatternBest>;
  }

  /** Преобразует соотношение в балл 0..100 (100 в коридоре [min..max], мягкий спад при отклонении). */
  private static scoreRatio(ratio: number, min: number, ideal: number, max: number): { score: number; status: AxisStatus } {
    // Tiny floating point error at an exact edge isn't evidence of an imbalance.
    const epsilon = 4 * Number.EPSILON * Math.max(1, ratio, max);
    if (ratio >= min - epsilon && ratio <= max + epsilon) {
      // Внутри ориентира: 88..100
      const dist = Math.abs(ratio - ideal) / Math.max(0.05, Math.max(ideal - min, max - ideal));
      return { score: Math.round(100 - dist * 12), status: "balanced" };
    }
    if (ratio < min) {
      const deficitPct = (min - ratio) / Math.max(0.1, min);
      return {
        score: Math.max(22, Math.round(84 - deficitPct * 120)),
        status: "lagging",
      };
    }
    // Превышение верхней границы: доминирует числитель (значит знаменатель отстаёт)
    const excessPct = (ratio - max) / Math.max(0.1, max);
    return {
      score: Math.max(30, Math.round(86 - excessPct * 95)),
      status: "dominant",
    };
  }

  build(): WeakLinkReport {
    const window = trailingWindow(this.today, WEAK_LINK_WINDOW_DAYS);
    const patterns = this.extractPatterns(window);
    const ll = this.longLevers;

    const specs: Array<{
      id: BalanceAxisId;
      label: string;
      shortLabel: string;
      num: PatternKey;
      den: PatternKey;
      min: number;
      ideal: number;
      max: number;
      lagFix: string;
      lagIds: string[];
      domFix: string;
      domIds: string[];
    }> = [
      {
        id: "row_vs_bench",
        label: "Тяга к поясу / Жим лёжа",
        shortLabel: "Тяга / Жим",
        num: "row",
        den: "bench",
        min: 0.8,
        ideal: 0.9,
        max: 1.05,
        lagFix: "Сверь прогресс в тяге к поясу на сопоставимых подходах.",
        lagIds: ["row", "row-v-grip", "facepull-er"],
        domFix: "Сделай упор на жим лёжа и жим гантелей на наклонной.",
        domIds: ["bench", "incline-db"],
      },
      {
        id: "ohp_vs_bench",
        label: "Жим стоя / Жим лёжа",
        shortLabel: "Плечи / Жим",
        num: "ohp",
        den: "bench",
        min: ll ? 0.57 : 0.6,
        ideal: ll ? 0.63 : 0.66,
        max: 0.74,
        lagFix: "Подключи армейский жим и жим на наклонной 30°.",
        lagIds: ["ohp-bar", "incline-db", "lateral"],
        domFix: "Усиль жим лёжа с паузой и сведения на грудь.",
        domIds: ["bench", "high-cable-fly"],
      },
      {
        id: "vpull_vs_bench",
        label: "Тяга сверху / Жим лёжа",
        shortLabel: "Тяга сверху",
        num: "vpull",
        den: "bench",
        min: 0.85,
        ideal: 0.95,
        max: 1.15,
        lagFix: "Прогрессируй в подтягиваниях с весом или тяге верхнего блока.",
        lagIds: ["pullup", "lat-pulldown"],
        domFix: "Поддерживай объём спины и сфокусируйся на прогрессии в жимах.",
        domIds: ["bench", "dip-weighted"],
      },
      {
        id: "squat_vs_bench",
        label: "Присед / Жим лёжа",
        shortLabel: "Ноги / Верх",
        num: "squat",
        den: "bench",
        min: ll ? 1.18 : 1.25,
        ideal: ll ? 1.27 : 1.35,
        max: 1.5,
        lagFix: "Сверь прогресс в приседе; жим ногами даёт только приблизительную замену для сравнения.",
        lagIds: ["squat", "legpress", "bulgarian-split-squat"],
        domFix: "Добавь объём на грудь и трицепс, чтобы подтянуть жимовую базу.",
        domIds: ["bench", "incline-db", "dip-weighted"],
      },
      {
        id: "hinge_vs_squat",
        label: "Становая (РДЛ) / Присед",
        shortLabel: "Задняя цепь",
        num: "hinge",
        den: "squat",
        min: ll ? 1.2 : 1.15,
        ideal: ll ? 1.3 : 1.23,
        max: ll ? 1.45 : 1.35,
        lagFix: "Усиль румынскую тягу и сгибания ног сидя в полной амплитуде.",
        lagIds: ["rdl", "legcurl-seated", "barbell-hip-thrust"],
        domFix: "Добавь присед с паузой, болгарские выпады или жим ногами в глубокую амплитуду.",
        domIds: ["squat", "bulgarian-split-squat", "leg-extension"],
      },
      {
        id: "row_vs_ohp",
        label: "Тяга к поясу / Жим стоя",
        shortLabel: "Тяга / Жим стоя",
        num: "row",
        den: "ohp",
        min: 1.2,
        ideal: 1.38,
        max: 1.6,
        lagFix: "Добавь тягу к груди широким хватом и отведения на заднюю дельту.",
        lagIds: ["row-v-grip", "rear-delt-fly", "facepull-er"],
        domFix: "Подтяни армейский жим и махи на среднюю дельту.",
        domIds: ["ohp-bar", "lateral-cable-single"],
      },
    ];

    const axes: BalanceAxis[] = specs.map((spec) => {
      const n = patterns[spec.num].e1rmKg;
      const d = patterns[spec.den].e1rmKg;
      const ratio = n !== null && d !== null && d > 0 ? n / d : null;
      if (ratio === null || !Number.isFinite(ratio) || ratio <= 0) {
        const noSource = [n === null ? PATTERN_LABELS[spec.num] : null, d === null ? PATTERN_LABELS[spec.den] : null].filter(Boolean);
        return {
          id: spec.id,
          label: spec.label,
          shortLabel: spec.shortLabel,
          numeratorKey: spec.num,
          denominatorKey: spec.den,
          numeratorE1rm: n,
          denominatorE1rm: d,
          ratio: null,
          targetMin: spec.min,
          targetIdeal: spec.ideal,
          targetMax: spec.max,
          score: null,
          laggingKey: null,
          status: "missing",
          diagnosis: noSource.length ? `Не хватает данных: ${noSource.join(" и ")}.` : "Не удалось рассчитать соотношение по этим записям.",
          fixHint: "Ось появится, когда в этом окне будут подходящие записи для обоих движений.",
          recommendedExerciseIds: [],
        };
      }

      const { score, status } = WeakLinkAnalyzer.scoreRatio(ratio, spec.min, spec.ideal, spec.max);
      const laggingKey = status === "lagging" ? spec.num : status === "dominant" ? spec.den : null;
      const diagnosis = laggingKey
        ? `Относительно ориентира меньше результат в паттерне «${PATTERN_LABELS[laggingKey]}».`
        : "Расчётное соотношение внутри диапазона приложения.";
      const fixHint =
        status === "balanced"
          ? "Сравнивай похожие варианты и одинаковую амплитуду при следующей проверке."
          : status === "lagging"
            ? spec.lagFix
            : spec.domFix;
      const recommendedExerciseIds = status === "dominant" ? spec.domIds : status === "lagging" ? spec.lagIds : [];

      return {
        id: spec.id,
        label: spec.label,
        shortLabel: spec.shortLabel,
        numeratorKey: spec.num,
        denominatorKey: spec.den,
        numeratorE1rm: n,
        denominatorE1rm: d,
        ratio,
        targetMin: spec.min,
        targetIdeal: spec.ideal,
        targetMax: spec.max,
        score,
        laggingKey,
        status,
        diagnosis,
        fixHint,
        recommendedExerciseIds,
      };
    });

    const measured = axes.filter((a): a is BalanceAxis & { score: number } => a.score !== null);
    const symmetryScore = measured.length
      ? Math.round(measured.reduce((sum, a) => sum + a.score, 0) / measured.length)
      : null;

    const nonBalanced = measured
      .filter((a) => a.status !== "balanced")
      .sort((a, b) => a.score - b.score);
    const primaryWeakLink = nonBalanced[0] ?? null;

    const headline = primaryWeakLink
      ? `Наименьший балл: ${primaryWeakLink.label}`
      : measured.length > 0
        ? "Рассчитанные пары внутри ориентиров приложения"
        : "Нужны рабочие подходы в сопоставляемых движениях";

    return {
      symmetryScore,
      window,
      measuredAxes: measured.length,
      totalAxes: axes.length,
      longLeversAdjusted: this.longLevers,
      patterns,
      axes,
      primaryWeakLink,
      headline,
    };
  }
}
