import type { Exercise } from "../lib/types";

// Семейства каталога с одним основным движением. Работа лопатки, несколько
// направлений в плечевом суставе и мышцы-помощники не превращают мах в жим.
const isolationFamilies = new Set([
  "chest-fly", "shoulder-abduction", "reverse-fly", "pullover", "shrug",
  "elbow-flexion", "elbow-extension", "knee-flexion", "knee-extension", "plantarflexion", "trunk-flexion",
]);

export function isIsolationFamily(familyId: string): boolean {
  return isolationFamilies.has(familyId);
}

/** Форма движения для модели нагрузки. Для личных и архивных записей оставляем
 * прежнюю оценку по собственной разметке, не подменяем её названием семейства. */
export function isMultiJoint(exercise: Exercise): boolean {
  if (!exercise.custom && !exercise.source && exercise.provenance.reviewStatus === "editorial" &&
      isIsolationFamily(exercise.familyId)) return false;
  return exercise.jointActions.length >= 2 || new Set(exercise.primary).size >= 2 ||
    (exercise.secondary.length > 0 && exercise.recording.loadMode !== "machine_stack");
}
