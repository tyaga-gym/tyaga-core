import type { Exercise, ExecutionProfile, SetEntry } from "../lib/types";
import { ExecutionProfile as Profile } from "./ExecutionProfile";

// Записи прежних программ Adaptive содержат обе характеристики одной строкой.
// Остальной свободный текст хвата не задаёт положение локтя.
export const ROW_GRIPS = {
  close: "Нейтральный хват, локти ближе к корпусу",
  wide: "Широкий хват, локти в стороны",
} as const;
export const elbowLabels = { tucked: "Локти ближе к корпусу", flared: "Локти в стороны" } as const;
export type Technique = Pick<ExecutionProfile, "benchAngle" | "torsoAngle" | "elbowPath">;

export function techniqueKind(exercise: Exercise | undefined) {
  if (!exercise || exercise.custom || exercise.source || exercise.catalogRevision === 1 ||
      exercise.provenance.reviewStatus !== "editorial" || exercise.recording.type === "duration") return;
  switch (exercise.id) {
    case "bench": case "incline-bar": case "incline-db": case "flat-db-press": return "press";
    case "row-bent-bar": case "row-yates": return "bentRow";
    case "row": case "row-chest-supported": case "db-row": case "row-single-cable": return "row";
  }
}

/** Пороги — дискретные варианты модели, а не физические границы включения мышц.
 * Rodríguez-Ridao 2020 (PMC7579505), Luczak 2013 (PMC4590897): ЭМГ, не прогноз роста. */
export function pressBias(angle?: number) {
  if (angle == null || !Number.isFinite(angle) || angle < 0 || angle > 60) return;
  return angle < 20 ? "flat" : angle <= 45 ? "incline" : "steep";
}

export function recordedTechnique(exercise: Exercise | undefined, profile?: ExecutionProfile): Technique | undefined {
  if (!profile) return;
  const kind = techniqueKind(exercise);
  if (!kind) return;
  if (kind === "press") return profile.benchAngle == null ? undefined : { benchAngle: profile.benchAngle };
  const legacy = exercise?.id === "row-chest-supported" && !profile.elbowPath;
  const elbowPath = profile.elbowPath ?? (legacy && profile.grip === ROW_GRIPS.close ? "tucked"
    : legacy && profile.grip === ROW_GRIPS.wide ? "flared" : undefined);
  const torsoAngle = kind === "bentRow" ? profile.torsoAngle : undefined;
  if (elbowPath || torsoAngle != null) return { elbowPath, torsoAngle };
}

/** Указание штатного угла не делает оценку хуже, чем отсутствие записи. */
export function hasCatalogGeometry(exercise: Exercise | undefined, profile: ExecutionProfile | undefined) {
  if (!profile) return true;
  if (profile.startAngle != null || profile.endAngle != null || profile.torsoAngle != null || recordedTechnique(exercise, profile)?.elbowPath) return false;
  if (profile.benchAngle == null) return true;
  if (techniqueKind(exercise) !== "press") return false;
  return profile.benchAngle === (exercise?.id === "incline-db" || exercise?.id === "incline-bar" ? 30 : 0);
}

export function techniqueNote({ benchAngle, elbowPath, torsoAngle }: Technique): string {
  return [benchAngle != null && `Скамья ${benchAngle}°`, elbowPath && elbowLabels[elbowPath],
    torsoAngle != null && `Корпус ${torsoAngle}°`].filter(Boolean).join(" · ");
}

export function techniqueHint({ benchAngle, elbowPath, torsoAngle }: Technique) {
  if (benchAngle != null) {
    if (benchAngle === 15) return "Небольшой наклон. Верх груди участвует, но в отчёте сохраняется акцент горизонтального жима.";
    if (benchAngle === 45) return "Верх груди продолжает работать, передняя дельта заметно участвует в жиме.";
    switch (pressBias(benchAngle)) {
      case "flat": return "Работает вся грудь. В модели основной акцент — середина груди.";
      case "incline": return "Возможен акцент на верх груди. С наклоном заметнее участие передней дельты.";
      case "steep": return "Акцент смещается к передней дельте. Верх груди продолжает участвовать.";
      default: return "Для этого наклона нет оценки. Показана исходная разметка упражнения.";
    }
  }
  if (elbowPath === "tucked") return "Возможен больший акцент на широчайшие. Хват остаётся прежним.";
  if (elbowPath === "flared") return "Возможен больший акцент на верх спины. Хват остаётся прежним.";
  if (torsoAngle != null) return "Наклон отличает вариант тяги. По нему одному нельзя определить траекторию локтей.";
}

/** Сброс снимает только переопределение строки. Ноль градусов — явное значение. */
export function withSetTechnique(set: SetEntry, patch: Technique & Pick<ExecutionProfile, "rom">): SetEntry {
  const execution = { ...set.execution, ...patch };
  for (const key of Object.keys(patch) as (keyof typeof patch)[]) if (patch[key] === undefined) delete execution[key];
  Profile.parse(execution);
  const result = { ...set };
  if (Object.keys(execution).length) result.execution = execution;
  else delete result.execution;
  return result;
}
