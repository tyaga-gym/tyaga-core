export type ArbiterPriority = "P0" | "P1" | "P2" | "P3" | "P4";

export type RecommendationDomain =
  | "joint_safety"
  | "energy_safety"
  | "rest_validity"
  | "confounder_mask"
  | "adherence"
  | "fatigue_deload"
  | "energy_coupling"
  | "progression"
  | "hypertrophy";

export interface CandidateRecommendation {
  id: string;
  priority: ArbiterPriority;
  domain: RecommendationDomain;
  /** Общий ключ первопричины: сигналы с одинаковым rootCauseKey схлопываются в одну карточку. */
  rootCauseKey: string;
  /** Расчётная уверенность в [0..1]. >=0.75: прескриптивный совет; 0.45..0.74: мягкая гипотеза; <0.45: подавлен. */
  confidence: number;
  title: string;
  detail: string;
  suggestion: string;
  metric?: string;
  /** Какие домены или конкретные ключи этот кандидат подавляет, если побеждает. */
  suppressesDomains?: RecommendationDomain[];
}

export interface ArbitratedOutput {
  /** Главная причинно-следственная карточка (максимум 1). */
  primary: CandidateRecommendation | null;
  /** Компактное вторичное наблюдение (максимум 1, из неконфликтующего домена). */
  secondary: CandidateRecommendation | null;
  /** Все подавленные/отфильтрованные кандидаты с причиной (для прозрачности и тестов). */
  suppressed: Array<{ id: string; reason: "low_confidence" | "duplicate_root_cause" | "overridden_by_priority" | "attention_budget" }>;
  /** Активные флаги подавления для нижних слоёв (прогрессия, плато, аудит). */
  blocks: {
    blockWeightIncrease: boolean;
    blockVolumeIncrease: boolean;
    blockPlateauAlerts: boolean;
    blockCalorieCut: boolean;
    blockSurplusNudge: boolean;
  };
}

const PRIORITY_RANK: Readonly<Record<ArbiterPriority, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
  P4: 4,
};

export const CONFIDENCE_HIGH = 0.75;
export const CONFIDENCE_MODERATE = 0.45;

/**
 * Единый арбитр конфликтов `ConflictArbiter` (tyaga-core v3, Блок 4.2–4.3):
 * - Иерархия приоритетов: P0 (Безопасность) > P1 (Валидность/маски) > P2 (Восстановление) > P3 (Энергия) > P4 (Оптимизация).
 * - Гейтинг уверенности: < 0.45 подавляется; 0.45..0.74 формулируется как мягкая гипотеза; >= 0.75 — уверенный совет.
 * - Дедупликация по `rootCauseKey` и жёсткий бюджет внимания `1 + 1` на главном экране.
 */
export class ConflictArbiter {
  static arbitrate(candidates: readonly CandidateRecommendation[]): ArbitratedOutput {
    const suppressed: ArbitratedOutput["suppressed"] = [];

    // 1. Confidence gating (< 0.45 подавляется, кроме критической безопасности P0)
    const eligible: CandidateRecommendation[] = [];
    for (const c of candidates) {
      if (c.priority !== "P0" && c.confidence < CONFIDENCE_MODERATE) {
        suppressed.push({ id: c.id, reason: "low_confidence" });
        continue;
      }
      eligible.push(c);
    }

    // 2. Сортировка по приоритету P0..P4, затем по уверенности убыв., затем стабильно по id
    eligible.sort(
      (a, b) =>
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        b.confidence - a.confidence ||
        a.id.localeCompare(b.id),
    );

    const blocks: ArbitratedOutput["blocks"] = {
      blockWeightIncrease: false,
      blockVolumeIncrease: false,
      blockPlateauAlerts: false,
      blockCalorieCut: false,
      blockSurplusNudge: false,
    };

    const suppressedDomains = new Set<RecommendationDomain>();
    const seenRootCauses = new Set<string>();
    const accepted: CandidateRecommendation[] = [];

    for (const c of eligible) {
      if (suppressedDomains.has(c.domain)) {
        suppressed.push({ id: c.id, reason: "overridden_by_priority" });
        continue;
      }
      if (seenRootCauses.has(c.rootCauseKey)) {
        suppressed.push({ id: c.id, reason: "duplicate_root_cause" });
        continue;
      }

      // Применяем системные блокировки от активных верхних уровней
      if (c.domain === "joint_safety") {
        blocks.blockWeightIncrease = true;
        blocks.blockVolumeIncrease = true;
      } else if (c.domain === "energy_safety") {
        blocks.blockCalorieCut = true;
        blocks.blockVolumeIncrease = true;
        blocks.blockPlateauAlerts = true;
      } else if (c.domain === "adherence") {
        blocks.blockPlateauAlerts = true;
        blocks.blockSurplusNudge = true;
      } else if (c.domain === "fatigue_deload") {
        blocks.blockWeightIncrease = true;
        blocks.blockVolumeIncrease = true;
        blocks.blockPlateauAlerts = true;
      } else if (c.domain === "confounder_mask") {
        blocks.blockSurplusNudge = true;
      }

      if (c.suppressesDomains) {
        for (const d of c.suppressesDomains) suppressedDomains.add(d);
      }

      seenRootCauses.add(c.rootCauseKey);
      if (accepted.length < 2) {
        // При средней уверенности (0.45..0.74) смягчаем формулировку, если она ещё не гипотетическая
        const framed =
          c.priority !== "P0" && c.confidence < CONFIDENCE_HIGH && !/вероят|возможно|похоже|паттерн/i.test(c.detail)
            ? { ...c, detail: `Вероятный паттерн: ${c.detail}` }
            : c;
        accepted.push(framed);
      } else {
        suppressed.push({ id: c.id, reason: "attention_budget" });
      }
    }

    return {
      primary: accepted[0] ?? null,
      secondary: accepted[1] ?? null,
      suppressed,
      blocks,
    };
  }
}
