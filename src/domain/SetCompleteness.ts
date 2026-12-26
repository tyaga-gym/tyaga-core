import type { Exercise, SetEntry } from "../lib/types";

/**
 * Что должно быть введено, чтобы отметка ✓ была правдой. Подход без веса там, где вес
 * обязателен, и подход без повторов или длительности не записываются молча.
 * Вес тела, «доп. вес» и помощь допускают 0 — это осмысленное значение.
 */
export type MissingField = "weight" | "reps" | "duration" | "rir" | "distance" | "assistance";
type InputSet = Pick<SetEntry, "weight" | "reps"> & Partial<Pick<SetEntry, "durationSeconds" | "rir" | "distanceKm" | "assistanceKg">>;

export class SetCompleteness {
  // Match the workout API; distance remains optional for timed exercises.
  static readonly MAX_DURATION_SECONDS = 86_400;

  static validDuration(seconds: number | undefined): seconds is number {
    return typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 1 && seconds <= this.MAX_DURATION_SECONDS;
  }

  /** Правила записи, где без внешнего веса подход не имеет смысла. */
  private static readonly needsWeight = new Set(["total_external", "per_implement", "machine_stack"]);

  static needsExternalWeight(exercise: Pick<Exercise, "recording">) {
    return exercise.recording.type !== "duration" && this.needsWeight.has(exercise.recording.loadMode);
  }

  /** Первое недостающее поле или `null`, если подход можно отмечать. Разминка тоже должна иметь вес. */
  static missing(exercise: Pick<Exercise, "recording">, set: InputSet): MissingField | null {
    const valid = (value: number, max: number) => Number.isFinite(value) && value >= 0 && value <= max;
    if (exercise.recording.loadMode === "assisted_bodyweight" &&
        (set.assistanceKg === undefined || !valid(set.assistanceKg, 1000))) return "assistance";
    if (exercise.recording.type === "duration") {
      if (!this.validDuration(set.durationSeconds)) return "duration";
      return set.distanceKm !== undefined && !valid(set.distanceKm, 1000) ? "distance" : null;
    }
    if (!valid(set.weight, 1000) || (this.needsExternalWeight(exercise) && set.weight === 0)) return "weight";
    if (!Number.isInteger(set.reps) || set.reps < 1 || set.reps > 200) return "reps";
    return set.rir != null && !valid(set.rir, 10) ? "rir" : null;
  }

  static message(field: MissingField, set?: InputSet) {
    switch (field) {
      case "assistance": return "Укажи помощь в кг. Без помощи — 0.";
      case "weight": return set && set.weight !== 0
        ? "Проверь вес: от 0 до 1 000 кг."
        : "Вес не введён — подход без веса не считается. Введи вес и отметь ещё раз.";
      case "reps": return set?.reps ? "Введи целое число повторов от 1 до 200." : "Повторы не введены. Введи повторы и отметь ещё раз.";
      case "duration": return "Введи длительность: от 1 до 86 400 целых секунд.";
      case "distance": return "Дистанция — от 0 до 1 000 км. Поле можно оставить пустым.";
      case "rir": return "RIR — от 0 до 10. Если не знаешь запас, оставь поле пустым.";
    }
  }
}
