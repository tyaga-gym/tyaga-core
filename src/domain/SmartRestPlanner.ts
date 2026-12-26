import type { Exercise, ExerciseTier, SetEntry } from "../lib/types";
import { SessionTelemetry } from "./SessionTelemetry";

export type RestTier = ExerciseTier;

export interface RestRecommendation {
  seconds: number;
  tier: RestTier;
  label: string;
}

const TIER_LABELS: Readonly<Record<RestTier, string>> = {
  heavy_axial: "База",
  compound: "Многосуставное",
  machine_compound: "Подсобка",
  isolation: "Изоляция",
};

/**
 * Планировщик умного отдыха между подходами (делегирует каноническую классификацию в `SessionTelemetry`).
 */
export class SmartRestPlanner {
  private readonly fallbackSeconds: number;
  private readonly inDeload: boolean;

  constructor(options: { fallbackSeconds?: number; inDeload?: boolean } = {}) {
    this.fallbackSeconds = Math.max(30, Math.min(600, Math.round(options.fallbackSeconds ?? 120)));
    this.inDeload = options.inDeload === true;
  }

  /** Классифицирует упражнение по требуемому времени восстановления ЦНС и АТФ-КФ. */
  classify(exercise: Exercise | undefined): RestTier {
    return SessionTelemetry.classifyTier(exercise);
  }

  /** Вычисляет рекомендуемый отдых в секундах для конкретного подхода. */
  recommend(
    exercise: Exercise | undefined,
    set?: Pick<SetEntry, "reps" | "warmup" | "kind" | "laidV2">,
  ): RestRecommendation {
    if (set?.kind === "reactivation") {
      return { seconds: 105, tier: "compound", label: "Реактивация · 1:45" };
    }
    if (set?.warmup) {
      return { seconds: 60, tier: "isolation", label: "Разминка · 1:00" };
    }
    if (!exercise) {
      return {
        seconds: this.fallbackSeconds,
        tier: "compound",
        label: `Отдых · ${SmartRestPlanner.formatShort(this.fallbackSeconds)}`,
      };
    }

    const tier = this.classify(exercise);
    const seconds = SessionTelemetry.plannedRestSeconds(exercise, set, {
      fallbackSeconds: this.fallbackSeconds,
      inDeload: this.inDeload,
    });

    return {
      seconds,
      tier,
      label: `${TIER_LABELS[tier]} · ${SmartRestPlanner.formatShort(seconds)}`,
    };
  }

  static formatShort(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }
}
