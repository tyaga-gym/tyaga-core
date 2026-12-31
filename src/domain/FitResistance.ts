import type { Exercise, ExecutionProfile } from "../lib/types";
import type { LeverMeasurements } from "./LeverMeasurements";
import { parameterValue, resistanceSetup, simulateResistance, type ModelInput } from "./ResistanceModel";
import { resistanceNotes } from "./ResistanceCatalog";

/** Коридор сравнения задаётся в общей системе отсчёта движения, а не в процентах силы. */
export type FitArc = { from: string; to: string; preacher?: string; horizontal?: string; vertical?: string; radius?: string };
export type ArcSpec = {
  group: string; label: string; hint: string; max: number; cable: boolean; initial: FitArc;
};
export type FitPeak = "early" | "middle" | "late";
export const peakNames = { early: "Начало", middle: "Середина", late: "Конец" } as const;

export function arcSpec(source: Exercise, execution?: ExecutionProfile): ArcSpec | undefined {
  const group = resistanceNotes(source)?.group;
  const partial = (execution?.rom != null && execution.rom !== "full") || execution?.startAngle != null || execution?.endAngle != null;
  const range = (start: number, end: number) => ({ from: partial ? "" : String(start), to: partial ? "" : String(end) });
  switch (group) {
    case "elbow_flexion": return { group, label: "Сгибание локтя", max: 150, cable: true,
      hint: "0° — рука прямая. Плечо неподвижно и вертикально, на скамье Скотта — наклонено вперёд на заданный угол.",
      initial: { ...range(0, 130), preacher: "40" } };
    case "elbow_extension": return { group, label: "Разгибание локтя", max: 150, cable: true,
      hint: "От большего сгибания к меньшему, 0° — рука прямая. Плечо фиксировано вертикально вверх для свободного веса, вниз для жима на блоке. Для других наклонов сравнение не подходит.",
      initial: range(110, 10) };
    case "lat_raise": return { group, label: "Подъём руки в сторону", max: 150, cable: true,
      hint: "Угол линии плечо–хват от вертикали вниз. 90° — кисть на уровне плеча. Локоть сохраняет положение.",
      initial: range(0, 90) };
    case "hinge_rdl": {
      const a = execution?.torsoAngle;
      return { group, label: "Угол корпуса к полу", max: 90, cable: false,
        hint: "Подъём из наклона до более вертикального положения. Снаряд под плечами, руки вертикальны. Не учитываем вес тела.",
        initial: range(a != null && Number.isFinite(a) && a >= 0 && a <= 90 ? a : 30, 90) };
    }
  }
}

const fmt = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format;
export type ArcReading = { peak?: FitPeak; text: string; index?: number; assisted?: boolean };

/** Не сравниваем углы из разных плоскостей. Проценты — только положение максимума, не оценка пригодности. */
export function arcError(spec: ArcSpec, arc: FitArc) {
  const parse = (value: string) => parameterValue({ id: "from", min: 0, max: spec.max, label: "Угол" }, { from: value });
  const a = parse(arc.from), b = parse(arc.to);
  const decreasing = spec.group === "elbow_extension";
  if (a == null || b == null || (decreasing ? a <= b : a >= b)) {
    return `Задай два угла от 0 до ${spec.max}°. Конечный угол должен быть ${decreasing ? "меньше" : "больше"} начального.`;
  }
  if (spec.group === "elbow_flexion" && parameterValue({ id: "tilt", min: 0, max: 75, label: "Наклон" }, { tilt: arc.preacher }) == null) {
    return "Укажи наклон плеча на скамье Скотта от 0 до 75°.";
  }
}

/** Считаем положение пика при постоянной положительной силе: её масштаб на положение не влияет.
 * В отличие от свободного веса, у троса без реального радиуса и координат блока форма неизвестна. */
export function readArc(candidate: Exercise, spec: ArcSpec, arc: FitArc, measurements?: LeverMeasurements): ArcReading | undefined {
  if (resistanceNotes(candidate)?.group !== spec.group || arcError(spec, arc)) return;
  const setup = resistanceSetup(candidate, { measurements });
  if (!setup || !setup.angle) return;
  const input: ModelInput = { from: arc.from, to: arc.to };
  if (candidate.id === "curl-preacher-ez") input.tilt = arc.preacher;
  if (setup.cable) {
    const radius = setup.fields.find(f => f.id === "radius");
    if (!arc.horizontal?.trim() || !arc.vertical?.trim()) return { text: `Для пика нужны координаты ${setup.motion === "pushdown" ? "верхнего" : "нижнего"} блока.` };
    if (arc.radius?.trim()) input.radius = arc.radius;
    else if (radius?.source !== "Из профиля") return { text: "Для троса укажи расстояние от сустава до центра хвата." };
    input.horizontal = arc.horizontal;
    input.vertical = arc.vertical;
  }
  const result = simulateResistance(setup, input);
  if ("error" in result) return { text: result.error };
  const { peak, assisted } = result.trace;
  if (!peak) return { assisted, text: "На выбранном участке нет противодействующего момента." };
  if (peak.last - peak.index > 1) return { text: "На этом участке нет однозначного пика." };
  const index = peak.index;
  const part = index < 100 / 3 ? "early" : index > 200 / 3 ? "late" : "middle";
  const angle = result.trace.angles![index];
  return { peak: part, index, assisted,
    text: `${peakNames[part]} · ${index}% участка (${fmt(angle)}°).${assisted ? " На части пути сила помогает движению." : ""}` };
}
