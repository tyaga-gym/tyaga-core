import { ExecutionIdentity } from "../domain/ExecutionIdentity";
import { normalizeEffortPhase } from "../domain/EffortPhase";
import { CATALOG_V1 } from "../data/catalog-v1";
import { CATALOG_V2 } from "../data/catalog-v2";
import { CATALOG_V3 } from "../data/catalog-v3";
import type { Exercise, WorkoutExercise } from "./types";
import { ExerciseCatalog } from "../domain/ExerciseCatalog";
import { EXERCISE_ALIASES } from "../data/exercise-aliases";
export { ANATOMICAL_MUSCLES, MUSCLES } from "../data/muscles";
export { EVIDENCE, evidenceById } from "../data/evidence";
// Release 3 only adds movements; release 2 stays frozen and is not rewritten.
export const EXERCISES = [...CATALOG_V2, ...CATALOG_V3].map((e) => ({
  ...e,
  aliases: EXERCISE_ALIASES[e.id] ?? [e.nameEn],
}));
const legacy: Exercise[] = CATALOG_V1.map((e) => ({
  ...e,
  catalogRevision: 1,
  familyId: e.id,
  nameEn: "",
  variant: "Вариант и правило веса не были зафиксированы в каталоге 1.",
  jointActions: [],
  recording: {
    loadMode: "legacy_unspecified",
    implementCount: 1,
    laterality: "bilateral",
    repsMode: "total",
    e1rmEligible: false,
  },
  muscles: [],
  evidence: [],
  limitations:
    "Старый каталог сохранён без исправлений. Вес одной гантели или пары, стороны и вариант нельзя восстановить догадкой.",
  provenance: {
    curator: "Tyaga v1",
    reviewedAt: null,
    license: "MITNC-1.0",
    reviewStatus: "legacy-unreviewed",
  },
}));
export const exerciseCatalog = new ExerciseCatalog(EXERCISES, legacy);
export function exerciseById(id: string, revision: 1 | 2 | 3 = 2) {
  return exerciseCatalog.find(id, revision);
}
export const exerciseForEntry = (we: WorkoutExercise) =>
  exerciseCatalog.forEntry(we);
export const entryName = (we: WorkoutExercise) =>
  we.displayNameSnapshot ?? exerciseForEntry(we)?.name ?? we.exerciseId;
export function entrySpec(id: string): Omit<WorkoutExercise, "sets"> {
  const e = exerciseById(id);
  if (!e) throw new Error("Неизвестное упражнение");
  return {
    exerciseId: id,
    catalogRevision: e.catalogRevision,
    recordingSpecRevision: e.catalogRevision,
    muscleMappingRevision: e.catalogRevision,
    muscleModelRevision: 1,
    displayNameSnapshot: e.name,
    ...(e.source || e.custom ? { externalDefinition: e } : {}),
    ...(e.recording.laterality === "unilateral"
      ? { performedSides: "both" as const }
      : {}),
  };
}

const VALID_SIDES = new Set(["both", "left", "right"]);
const BODYWEIGHT_LOAD_MODES = new Set(["bodyweight", "added_bodyweight", "assisted_bodyweight"]);

/**
 * Aligns `WorkoutExercise` metadata (`performedSides`, `bodyMassKg`) and set-level `performedSides` with
 * its recording spec so swaps, legacy drafts, or template changes never fail server validation on
 * missing/stale sides or bodyweight-only metadata. Drops invalid effort observations on draft restore
 * and save. Returns the original reference untouched when clean.
 */
export function normalizeWorkoutEntry(
  entry: WorkoutExercise,
  definition = exerciseForEntry(entry),
): WorkoutExercise {
  if (!definition) return entry;
  const { laterality, loadMode } = definition.recording;
  const isUnilateral = laterality === "unilateral";
  const allowsBodyMass = BODYWEIGHT_LOAD_MODES.has(loadMode);

  const needsSetCleanup = entry.sets.some(s =>
    (!isUnilateral && s.performedSides !== undefined) || ("hardestPhase" in s && normalizeEffortPhase(s) !== s));
  const needsDefaultSides = isUnilateral && !VALID_SIDES.has(String(entry.performedSides));
  const needsStripSides = !isUnilateral && entry.performedSides !== undefined;
  const needsStripMass = !allowsBodyMass && entry.bodyMassKg !== undefined;
  if (!needsSetCleanup && !needsDefaultSides && !needsStripSides && !needsStripMass) {
    return entry;
  }

  const next: WorkoutExercise = {
    ...entry,
    ...(needsSetCleanup
      ? {
          sets: entry.sets.map((set) => {
            const s = normalizeEffortPhase(set);
            if (isUnilateral || s.performedSides === undefined) return s;
            const { performedSides: _p, ...rest } = s;
            return rest;
          }),
        }
      : {}),
  };
  if (needsDefaultSides) {
    next.performedSides = "both";
  } else if (needsStripSides) {
    delete next.performedSides;
  }
  if (needsStripMass) {
    delete next.bodyMassKg;
  }
  return next;
}
const plateLoadedRows = new Set(["t-bar-row", "landmine-row", "meadows-row"]);
export const recordsLoadedPlates = (id: string) => plateLoadedRows.has(id);

export function recordingLabel(we: WorkoutExercise) {
  const spec = exerciseForEntry(we)?.recording;
  if (spec?.type === "duration") return "длительность в секундах";
  if (!spec || spec.loadMode === "legacy_unspecified")
    return "кг · правило веса не указано";
  if (spec.loadMode === "bodyweight") return "без внешнего веса";
  if (spec.loadMode === "assisted_bodyweight") return "кг помощи";
  if (spec.loadMode === "added_bodyweight") return "кг дополнительного веса";
  if (spec.loadMode === "machine_stack") return recordsLoadedPlates(we.exerciseId) ? "кг блинов" : "кг на тренажёре";
  if (spec.loadMode === "per_implement") return "кг одной гантели";
  return "кг";
}
/**
 * Одна законченная фраза о том, что записывается в поле веса. Для штанги вес
 * обычный, подпись нужна только там, где правило отличается от привычного.
 */
export function recordingSentence(we: WorkoutExercise) {
  const spec = exerciseForEntry(we)?.recording;
  if (spec?.type === "duration") return "Записывается длительность в секундах.";
  if (!spec || spec.loadMode === "legacy_unspecified")
    return "Вес записан в килограммах, правило записи для этого упражнения неизвестно.";
  if (spec.loadMode === "bodyweight") return "Внешний вес не записывается.";
  if (spec.loadMode === "assisted_bodyweight") return "Записывается помощь в килограммах.";
  if (spec.loadMode === "added_bodyweight") return "Записывается добавленный груз в килограммах.";
  if (spec.loadMode === "machine_stack") return recordsLoadedPlates(we.exerciseId)
    ? "Записывается только суммарный вес навешенных блинов в килограммах."
    : "Записывается вес на тренажёре в килограммах.";
  if (spec.loadMode === "per_implement") return "Записывается вес одной гантели в килограммах.";
  return "Записывается общий вес на штанге в килограммах: гриф и блины.";
}
/** Пометка к упражнению в истории: пусто там, где вес обычный и подпись ничего не добавляет. */
export function recordingNote(we: WorkoutExercise) {
  return exerciseForEntry(we)?.recording.loadMode === "total_external" ? "" : recordingLabel(we);
}
export const progressKey = (we: WorkoutExercise, set?: WorkoutExercise["sets"][number]) =>
  ExecutionIdentity.key(we, set);
export const recordedLoad = (
  we: WorkoutExercise,
  set: WorkoutExercise["sets"][number],
) =>
  exerciseForEntry(we)?.recording.loadMode === "assisted_bodyweight"
    ? (set.assistanceKg ?? 0)
    : set.weight;
