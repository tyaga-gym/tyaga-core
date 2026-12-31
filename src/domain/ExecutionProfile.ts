import type { ExecutionProfile as Profile } from "../lib/types";
import { validFlexion, validGripWidth, validPressElbows } from "./UpperBodyTechnique";
import { lowerLabels, type LowerTechnique } from "./LowerBodyTechnique";

export class ExecutionProfile {
  static parse(value: unknown): Profile {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Проверь параметры выполнения");
    const v = value as Record<string, unknown>;
    const result: Profile = {};
    for (const key of Object.keys(lowerLabels) as (keyof LowerTechnique)[]) {
      const field = v[key];
      if (field === undefined) continue;
      if (typeof field !== "string" || !Object.hasOwn(lowerLabels[key], field)) throw new Error("Проверь технику упражнения для ног");
      Object.assign(result, { [key]: field });
    }
    if (v.pressElbows !== undefined) {
      if (!validPressElbows(v.pressElbows)) throw new Error("Проверь положение локтей в жиме");
      result.pressElbows = v.pressElbows;
    }
    if (v.gripWidthCm !== undefined) {
      if (!validGripWidth(v.gripWidthCm)) throw new Error("Укажи ширину хвата от 5 до 150 см с точностью до 0,1 см");
      result.gripWidthCm = v.gripWidthCm;
    }
    if (v.elbowFlexionDeg !== undefined) {
      if (!validFlexion(v.elbowFlexionDeg)) throw new Error("Укажи сгибание локтя в целых градусах от 0 до 150");
      result.elbowFlexionDeg = v.elbowFlexionDeg;
    }
    if (v.elbowPath !== undefined) {
      if (v.elbowPath !== "tucked" && v.elbowPath !== "flared") throw new Error("Проверь траекторию локтей");
      result.elbowPath = v.elbowPath;
    }
    if (v.rom !== undefined) {
      if (typeof v.rom !== "string" || !["full", "lengthened_partial", "shortened_partial", "custom"].includes(v.rom))
        throw new Error("Неизвестная амплитуда");
      result.rom = v.rom as Profile["rom"];
    }
    for (const key of ["grip", "stance", "attachment", "tempo"] as const) {
      if (v[key] === undefined) continue;
      if (typeof v[key] !== "string" || v[key].length > 80)
        throw new Error("Проверь описание выполнения");
      if (v[key].trim()) result[key] = v[key].trim();
    }
    for (const key of [
      "benchAngle",
      "torsoAngle",
      "startAngle",
      "endAngle",
    ] as const) {
      if (v[key] === undefined) continue;
      const min = key === "benchAngle" ? -90 : key === "torsoAngle" ? -180 : 0;
      const max = key === "benchAngle" ? 90 : 180;
      if (
        typeof v[key] !== "number" ||
        !Number.isFinite(v[key]) ||
        v[key] < min ||
        v[key] > max
      )
        throw new Error("Проверь углы выполнения");
      result[key] = v[key];
    }
    return result;
  }
}
