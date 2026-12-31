import type { Exercise, ExecutionProfile, SetEntry } from "../lib/types";
import { ExecutionProfile as Profile } from "./ExecutionProfile";
import { floorAngle, leverMovement } from "./LeverGuide";
import { editorialTechnique, lowerKind, lowerNote, lowerTechnique, type LowerTechnique } from "./LowerBodyTechnique";
import { armNote, elbowLabels, upperKind, upperTechnique, type UpperTechnique } from "./UpperBodyTechnique";
export { lowerBodyGuide, lowerLabels } from "./LowerBodyTechnique";
export { ROW_GRIPS, elbowLabels, pressBias, techniqueHint } from "./UpperBodyTechnique";

export type Technique = LowerTechnique & UpperTechnique;

export function techniqueKind(exercise: Exercise | undefined) {
  if (editorialTechnique(exercise)) return upperKind(exercise.id) ?? lowerKind(exercise.id);
}

export function recordedTechnique(exercise: Exercise | undefined, profile?: ExecutionProfile): Technique | undefined {
  if (!profile || !editorialTechnique(exercise)) return;
  const kind = lowerKind(exercise.id);
  if (!kind) return upperTechnique(exercise.id, profile);
  const lower = lowerTechnique(kind, profile);
  const torsoAngle = floorAngle(profile.torsoAngle);
  if (torsoAngle != null && leverMovement(exercise.id) && (kind === "squat" || kind === "rdl")) {
    return { ...lower, torsoAngle };
  }
  return lower;
}

/** Указание штатного угла не делает оценку хуже, чем отсутствие записи. */
export function hasCatalogGeometry(exercise: Exercise | undefined, profile: ExecutionProfile | undefined) {
  if (!profile) return true;
  const t = recordedTechnique(exercise, profile);
  if (profile.startAngle != null || profile.endAngle != null || profile.torsoAngle != null || t?.elbowPath ||
    t?.pressElbows || t?.elbowFlexionDeg != null || t?.gripWidthCm != null) return false;
  if (profile.benchAngle == null) return true;
  if (techniqueKind(exercise) !== "press") return false;
  return profile.benchAngle === (exercise?.id === "incline-db" || exercise?.id === "incline-bar" ? 30 : 0);
}

export function techniqueNote(t: Technique): string {
  const { benchAngle, elbowPath, torsoAngle } = t;
  return [benchAngle != null && `Скамья ${benchAngle}°`, elbowPath && elbowLabels[elbowPath],
    torsoAngle != null && `Корпус ${torsoAngle}°`, armNote(t), lowerNote(t)].filter(Boolean).join(" · ");
}

/** Сброс снимает только переопределение строки. Ноль градусов — явное значение. */
export function withTechniqueProfile(current: ExecutionProfile | undefined, patch: Technique & Pick<ExecutionProfile, "rom">) {
  const execution = { ...current, ...patch };
  for (const key of Object.keys(patch) as (keyof typeof patch)[]) if (patch[key] === undefined) delete execution[key];
  Profile.parse(execution);
  return Object.keys(execution).length ? execution : undefined;
}

export function withSetTechnique(set: SetEntry, patch: Technique & Pick<ExecutionProfile, "rom">): SetEntry {
  const execution = withTechniqueProfile(set.execution, patch);
  const result = { ...set };
  if (execution) result.execution = execution;
  else delete result.execution;
  return result;
}
