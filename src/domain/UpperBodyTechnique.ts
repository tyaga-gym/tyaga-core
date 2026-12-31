import type { ExecutionProfile } from "../lib/types";
import { formatCm } from "./LeverMeasurements";

export type UpperTechnique = Pick<ExecutionProfile,
  "benchAngle" | "torsoAngle" | "elbowPath" | "pressElbows" | "elbowFlexionDeg" | "gripWidthCm">;

// Только две записи Adaptive содержат и хват, и траекторию. Обычный текст хвата локти не задаёт.
export const ROW_GRIPS = {
  close: "Нейтральный хват, локти ближе к корпусу",
  wide: "Широкий хват, локти в стороны",
} as const;
export const elbowLabels = { tucked: "Локти ближе к корпусу", flared: "Локти в стороны" } as const;
export const pressElbowLabels = {
  tucked: "Ближе к корпусу", moderate: "Умеренно разведены", flared: "Широко разведены",
} as const satisfies Record<NonNullable<UpperTechnique["pressElbows"]>, string>;

export function upperKind(id: string) {
  switch (id) {
    case "bench": case "incline-bar": case "incline-db": case "flat-db-press": case "close-grip-bench": return "press";
    case "row-bent-bar": case "row-yates": return "bentRow";
    case "row": case "row-chest-supported": case "db-row": case "row-single-cable": return "row";
  }
}
export type UpperKind = NonNullable<ReturnType<typeof upperKind>>;

// При независимых гантелях расстояние между кистями меняется в ходе повтора.
export function supportsGripWidth(id: string) {
  return ["bench", "incline-bar", "close-grip-bench", "row-bent-bar", "row-yates", "row", "row-chest-supported"].includes(id);
}

export function validGripWidth(value: unknown): value is number {
  return typeof value === "number" && value >= 5 && value <= 150 && Math.round(value * 10) / 10 === value;
}
export function validFlexion(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 150;
}
export function validPressElbows(value: unknown): value is NonNullable<UpperTechnique["pressElbows"]> {
  return typeof value === "string" && Object.hasOwn(pressElbowLabels, value);
}

export function rowPath(id: string, p: ExecutionProfile) {
  if (p.elbowPath === "tucked" || p.elbowPath === "flared") return p.elbowPath;
  if (id !== "row-chest-supported") return;
  if (p.grip === ROW_GRIPS.close) return "tucked";
  if (p.grip === ROW_GRIPS.wide) return "flared";
}

/** Только применимые явно записанные поля. Состав ключей не зависит от порядка ввода или замеров. */
export function upperTechnique(id: string, p: ExecutionProfile): UpperTechnique | undefined {
  const kind = upperKind(id);
  if (!kind) return;
  const t: UpperTechnique = {};
  if (kind === "press") {
    if (id !== "close-grip-bench" && Number.isFinite(p.benchAngle)) t.benchAngle = p.benchAngle;
    if (validPressElbows(p.pressElbows)) t.pressElbows = p.pressElbows;
  } else {
    const path = rowPath(id, p);
    if (path) t.elbowPath = path;
    if (kind === "bentRow" && Number.isFinite(p.torsoAngle)) t.torsoAngle = p.torsoAngle;
  }
  if (supportsGripWidth(id) && validGripWidth(p.gripWidthCm)) t.gripWidthCm = p.gripWidthCm;
  if (validFlexion(p.elbowFlexionDeg)) t.elbowFlexionDeg = p.elbowFlexionDeg;
  if (Object.keys(t).length) return t;
}

export function armNote({ pressElbows, gripWidthCm, elbowFlexionDeg }: UpperTechnique) {
  return [pressElbows && `Локти в жиме: ${pressElbowLabels[pressElbows].toLowerCase()}`,
    gripWidthCm != null && `Хват ${formatCm(gripWidthCm)}`,
    elbowFlexionDeg != null && `Сгибание локтя ${elbowFlexionDeg}°`].filter(Boolean).join(" · ");
}

/** Дискретные варианты модели, не границы включения мышц. Rodríguez-Ridao 2020, Luczak 2013. */
export function pressBias(angle?: number) {
  if (angle == null || !Number.isFinite(angle) || angle < 0 || angle > 60) return;
  return angle < 20 ? "flat" : angle <= 45 ? "incline" : "steep";
}

export function techniqueHint({ benchAngle, elbowPath, torsoAngle }: UpperTechnique) {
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
  if (elbowPath === "flared") return "Возможен больший акцент на верх спины. Задняя дельта помогает отвести плечо назад.";
  if (torsoAngle != null) return "Наклон отличает вариант тяги. По нему одному нельзя определить траекторию локтей.";
}
