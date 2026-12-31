import { EXERCISE_PROFILES_V3, type HypertrophyRegionId } from "./BiomechanicsCatalogV3";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { lowerKind } from "./LowerBodyTechnique";
import { hasCatalogGeometry, recordedTechnique } from "./SetTechnique";
import { ExecutionIdentity } from "./ExecutionIdentity";
import type { MuscleReadinessGroupV2Id } from "./MuscleReadiness";
import { targetVolumeRoles } from "./TargetVolumeRoles";
import type { Exercise, Muscle, SetEntry, WorkoutExercise } from "../lib/types";

// Акцент упражнения относится к его цели, а не ко всем участникам движения.
const regionGroup: Record<HypertrophyRegionId, MuscleReadinessGroupV2Id> = {
  chest_upper: "chest", chest_mid_lower: "chest", lats: "lats_upper_back", upper_back: "lats_upper_back",
  delt_front: "front_delts", delt_mid: "side_rear_delts", delt_rear: "side_rear_delts",
  biceps_stretch: "biceps", brachialis: "biceps", triceps_long_head: "triceps", triceps_lateral_medial: "triceps",
  quads_vasti: "quads", quads_rectus_femoris: "quads", hams_hinge: "hamstrings", hams_knee_flexion: "hamstrings",
  glutes_stretched: "glutes", glutes_shortened: "glutes", calves_gastroc: "calves", calves_soleus: "calves",
  core_abs: "abs", spinal_erectors: "erectors", adductor_magnus: "glutes",
};

export const groupZone: Record<MuscleReadinessGroupV2Id, Muscle> = {
  chest: "chest", lats_upper_back: "back", erectors: "back", front_delts: "shoulders", side_rear_delts: "shoulders",
  biceps: "biceps", triceps: "triceps", quads: "quads", hamstrings: "hamstrings", glutes: "glutes", calves: "calves", abs: "core",
};

export type SetEmphasis = {
  position: "lengthened" | "shortened" | "mid" | "flat";
  source: "recorded" | "catalog";
  targets: MuscleReadinessGroupV2Id[];
};

/** Амплитуда подхода важнее настройки упражнения. Полная амплитуда сама по себе не задаёт пик сопротивления. */
export function setEmphasis(entry: WorkoutExercise, set: SetEntry, exercise: Exercise): SetEmphasis | undefined {
  if (AnalyticsFacts.isTimed(set, exercise)) return;
  const execution = ExecutionIdentity.profile(entry, set);
  const rom = execution?.rom;
  if (rom === "custom") return;
  const partial = rom === "lengthened_partial" || rom === "shortened_partial";
  const standard = !exercise.custom && !exercise.source && exercise.catalogRevision !== 1 &&
    exercise.provenance.reviewStatus === "editorial";
  const profile = standard ? EXERCISE_PROFILES_V3[exercise.id] : undefined;
  const { primary } = targetVolumeRoles(exercise);
  const targets = new Set<MuscleReadinessGroupV2Id>();
  for (const { region, weight } of profile?.regions ?? []) {
    const group = regionGroup[region];
    if (weight === 1 && primary.includes(groupZone[group])) targets.add(group);
  }
  if (partial) {
    // Без профиля можно однозначно отнести запись только к одной явно указанной цели.
    if (!profile && primary.length === 1) {
      const groups = (Object.keys(groupZone) as MuscleReadinessGroupV2Id[]).filter(g => groupZone[g] === primary[0]);
      if (groups.length === 1) targets.add(groups[0]);
    }
    if (targets.size) return { position: rom === "lengthened_partial" ? "lengthened" : "shortened", source: "recorded", targets: [...targets] };
    return;
  }
  // Не переносим стандартный профиль на неизвестный диапазон углов или изменённый наклон.
  if (!profile || !targets.size || !hasCatalogGeometry(exercise, execution)) return;
  // Без кривой конкретного тренажёра поза не сообщает положение пика нагрузки.
  // Даже для свободного веса не переносим стандартный пик на изменённую технику.
  if (lowerKind(exercise.id) && (recordedTechnique(exercise, execution) ||
      !["squat", "front-squat", "body-squat", "goblet", "rdl", "db-rdl"].includes(exercise.id))) return;
  return { position: profile.resistanceProfile, source: "catalog", targets: [...targets] };
}
