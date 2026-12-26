import { ANATOMICAL_MUSCLES, CHEST_HEADS, DELTOID_HEADS, MUSCLES } from "../data/muscles";
import { exerciseById } from "../lib/catalog";
import type { AnatomicalMuscle, Exercise, SetEntry } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { isIsolationFamily } from "./MovementPattern";
import { SetCompleteness } from "./SetCompleteness";

// Роль в программе («основное» или «вспомогательное») не определяет тип движения.
const rules = {
  heavy_axial: { name: "Тяжёлое многосуставное", base: 180, deload: 120 },
  compound: { name: "Многосуставное", base: 120, deload: 90 },
  supported: { name: "Многосуставное с опорой", base: 90, deload: 75 },
  machine_compound: { name: "Многосуставное в тренажёре", base: 90, deload: 75 },
  isolation: { name: "Изолирующее", base: 75, deload: 60 },
  static: { name: "Статическое", base: 60, deload: 60 },
  timed: { name: "На время", base: 60, deload: 60 },
};
export type RestTier = keyof typeof rules | "unknown" | "warmup";

// У этих вспомогательных движений такая же базовая пауза, но не обязательно один сустав.
const shortRestFamilies = new Set(["face-pull", "leg-raise", "rotation", "anti-extension", "spinal-extension"]);
const supported = new Set([
  "db-row", "row-chest-supported", "hammer-row-machine", "legpress", "hack-squat", "pendulum-squat",
  "chest-press-machine", "incline-chest-press-machine", "shoulder-press-machine", "seated-dip-machine",
]);
const heavy = new Set([
  "front-squat", "squat", "deadlift-bar", "trap-bar-deadlift", "rdl", "db-rdl", "deadlift-stiff",
  "good-morning", "row-bent-bar", "row-yates", "t-bar-row",
]);

type RestSet = Pick<SetEntry, "reps" | "warmup"> & Partial<SetEntry>;
export type EffortSignals = {
  load?: "nearMax" | "heavier";
  priorWork?: "movement" | "muscle" | { muscleId: AnatomicalMuscle; assisted: boolean };
};
export interface RestRecommendation {
  seconds: number;
  tier: RestTier;
  label: string;
  reason: string;
}

/** Стартовая пауза и небольшие поправки — ориентир, а не измерение восстановления. */
export class SmartRestPlanner {
  private readonly fallbackSeconds: number;
  private readonly inDeload: boolean;

  constructor(options: { fallbackSeconds?: number; inDeload?: boolean } = {}) {
    const fallback = options.fallbackSeconds ?? 120;
    this.fallbackSeconds = Number.isFinite(fallback) ? Math.max(15, Math.min(600, Math.round(fallback))) : 120;
    this.inDeload = options.inDeload === true;
  }

  classify(exercise: Exercise | undefined, set?: RestSet): RestTier {
    if (set?.warmup && set.kind !== "reactivation") return "warmup";
    if (AnalyticsFacts.isTimed(set ?? {}, exercise)) {
      // На время записывают и планку, и бег. Без признака удержания не называем работу статикой.
      const hold = exercise && /(?:^|\s)(?:планка|удержание|вис|изометрия|plank|hold|dead hang)(?:$|[\s(,])/iu.test(exercise.name);
      return hold && !set?.distanceKm ? "static" : "timed";
    }
    if (!exercise) return "unknown";
    const variant = exercise.custom?.basedOnExerciseId ? exerciseById(exercise.custom.basedOnExerciseId) : exercise;
    if (!variant || variant.recording.loadMode === "legacy_unspecified" || (variant.custom && !variant.jointActions.length)) return "unknown";
    if (isIsolationFamily(variant.familyId) || shortRestFamilies.has(variant.familyId)) return "isolation";
    if (supported.has(variant.id)) return "supported";
    if (heavy.has(variant.id)) return "heavy_axial";
    if (variant.id === "landmine-row" || variant.id === "meadows-row") return "compound";
    if (variant.id === "smith-squat" || variant.recording.loadMode === "machine_stack" ||
        variant.recording.loadMode === "assisted_bodyweight") return "machine_compound";
    return "compound";
  }

  recommend(exercise: Exercise | undefined, set?: RestSet, signals: EffortSignals = {}): RestRecommendation {
    if (set?.kind === "reactivation") {
      return {
        seconds: 105,
        tier: "compound",
        label: "Реактивация · 1:45",
        reason: "Реактивационный подход после длинной паузы перед рабочими подходами.",
      };
    }
    const tier = this.classify(exercise, set);
    const result = (name: string, seconds: number, reason: string) => ({
      seconds, tier, label: `${name} · ${SmartRestPlanner.formatShort(seconds)}`, reason,
    });
    if (tier === "warmup") return result("Разминка", 60, "Для разминки — минута без поправок на вес и повторы.");
    if (tier === "unknown") return result("Отдых", this.fallbackSeconds, "Тип движения не указан. Взяли время из настроек отдыха.");
    const { name, base, deload } = rules[tier];
    if (this.inDeload) return result(name, deload, "Разгрузка: короткая пауза без надбавок за усилие.");
    if (tier === "static" || tier === "timed") {
      const duration = set?.durationSeconds;
      if (!SetCompleteness.validDuration(duration)) return result(name, base, "Для работы на время не учитываем повторы и RIR.");
      return result(name, duration >= 90 ? 90 : duration >= 45 ? 75 : base,
        `Подход длился ${duration} с. Учитываем время, а не повторы и RIR.`);
    }

    const rir = set?.rir != null && set.rir >= 0 && set.rir <= 10 ? set.rir : null;
    const reps = set?.reps ?? 0;
    let seconds = base;
    const reasons: string[] = [];
    const add = (extra: number, why: string) => {
      seconds += extra;
      reasons.push(`+${extra} с — ${why}`);
    };
    // Не выдаём лёгкую тройку с большим запасом за тяжёлый силовой подход.
    if (rir === null || rir < 4) {
      if (Number.isInteger(reps) && reps >= 1 && reps <= 5) add(tier === "isolation" ? 15 : 30, `${reps} повт.`);
      if (signals.load === "nearMax") add(15, "от 85% расчётного 1ПМ");
      if (signals.load === "heavier") add(15, "нагрузка выше прежней при сходных повторах");
    }
    if (rir === 0) add(30, "до отказа (RIR 0)");
    else if (rir !== null && rir <= 1) add(15, `почти до отказа (RIR ${String(rir).replace(".", ",")})`);
    const prior = signals.priorWork;
    if (prior === "movement") add(15, "уже было 2+ тяжёлых подхода этого упражнения");
    else if (prior === "muscle") add(15, "уже было 4+ тяжёлых подхода на те же мышцы");
    else if (prior) {
      const muscle = ANATOMICAL_MUSCLES.find(m => m.id === prior.muscleId)!;
      const group = DELTOID_HEADS.find(m => m.id === muscle.id)?.name ?? CHEST_HEADS.find(m => m.id === muscle.id)?.name
        ?? (muscle.zone === "shoulders" ? muscle.name : MUSCLES.find(m => m.id === muscle.zone)!.short);
      add(15, `${group.toLowerCase()}: уже 4+ тяжёлых подхода${prior.assisted ? " (косвенные — по 0,5)" : ""}`);
    }
    const normal = rir == null
      ? "Обычная пауза для этого движения. Запас повторов не указан, поэтому он не влияет на время."
      : `Обычная пауза для этого движения. При RIR ${String(rir).replace(".", ",")} добавлять время за близость к отказу не нужно.`;
    return result(name, seconds, reasons.length
      ? `Обычно ${SmartRestPlanner.formatShort(base)}. ${reasons.join("; ")}.`
      : normal);
  }

  static formatShort(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }
}
