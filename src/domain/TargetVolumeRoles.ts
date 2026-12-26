import { exerciseById } from "../lib/catalog";
import type { Exercise, Muscle } from "../lib/types";
import type { SetFact } from "./AnalyticsFacts";

/** «Пересчёт по каталогу 2» относится к архивным упражнениям, а не к личным снимкам. */
export function resolveMuscleMapping(
  fact: Pick<SetFact, "entry" | "exercise">,
  mapping: "recorded" | "current" = "recorded",
): Exercise | undefined {
  if (mapping === "current" && (fact.entry.catalogRevision ?? 1) === 1 && !fact.exercise?.source && !fact.exercise?.custom) {
    return exerciseById(fact.entry.exerciseId) ?? fact.exercise;
  }
  return fact.exercise;
}

/** Только редакционный стандартный жим. Своё упражнение «на основе жима» может отличаться техникой. */
export function isStandardBarbellBench(exercise: Exercise | undefined): boolean {
  return exercise?.id === "bench" && exercise.catalogRevision === 2 &&
    exercise.provenance.reviewStatus === "editorial" && !exercise.source && !exercise.custom;
}

/** Зачёт прямых и косвенных подходов для целевого объёма; не роли мышц в движении. */
export function targetVolumeRoles(exercise: Exercise | undefined): { primary: Muscle[]; secondary: Muscle[] } {
  if (!exercise) return { primary: [], secondary: [] };
  const primary = new Set(exercise.primary.length ? exercise.primary : exercise.custom?.declaredZones ?? []);
  const secondary = new Set(exercise.secondary);
  // Трицепс разгибает локоть в обычном жиме, но подход не равен прямой изоляции на трицепс.
  // Перекладываем только уже размеченную группу, не присваивая ручному/пустому снимку новые мышцы.
  if (isStandardBarbellBench(exercise) && primary.delete("triceps")) secondary.add("triceps");
  for (const zone of primary) secondary.delete(zone);
  return { primary: [...primary], secondary: [...secondary] };
}
