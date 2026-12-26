import type { SetEntry } from "../lib/types";

/**
 * Один источник «прошлых» чисел: предзаполнение нового упражнения, кнопка «Повторить прошлые»
 * и колонка «Прошлый» берут подход N из подходов прошлой тренировки (если их меньше — последний).
 * Так три ✓ подряд записывают ровно то, что показано в «Прошлом» (например, 8, 8, 7).
 */
export class PreviousSets {
  static pick<T>(working: T[], index: number): T | undefined {
    return working[index] ?? working[working.length - 1];
  }

  /** Вес и повторения можно повторить. RIR относится к конкретному подходу и не переносится. */
  static patch(
    previous: SetEntry,
    options: { timed?: boolean; assistance?: boolean } = {},
  ): Partial<SetEntry> {
    return {
      weight: previous.weight,
      reps: previous.reps,
      ...(options.timed && previous.durationSeconds != null ? { durationSeconds: previous.durationSeconds } : {}),
      ...(options.assistance && previous.assistanceKg != null ? { assistanceKg: previous.assistanceKg } : {}),
    };
  }
}
