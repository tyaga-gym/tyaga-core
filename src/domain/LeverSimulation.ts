import { exerciseForEntry } from "../lib/catalog";
import type { WorkoutExercise } from "../lib/types";
import { armReach, relativeGrip, type ArmProfile } from "./ArmGuide";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { floorAngle } from "./LeverGuide";
import { formatCm, leverFields, measuredShoulderWidth, normalizeLeverMeasurements } from "./LeverMeasurements";
import { editorialTechnique } from "./LowerBodyTechnique";
import { validFlexion, validGripWidth } from "./UpperBodyTechnique";

// Сантиметры. В вертикальной плоскости x направлен вперёд, y — вверх.
type Point = { x: number; y: number };
export type LeverPose =
  | { kind: "bench"; shoulder: Point; elbow: Point; wrist: Point; span: number; lateral: number; forward: number; shoulders: number; grip: number }
  | { kind: "squat"; ankle: Point; knee: Point; hip: Point; shoulder: Point; bar: Point }
  | { kind: "rdl"; hip: Point; shoulder: Point; bar: Point };
export type LeverKind = LeverPose["kind"];

export const leverMoves = { bench: "Жим лёжа", squat: "Присед", rdl: "Румынская тяга" } as const;
export const leverControls = {
  grip: { label: "Ширина хвата", unit: "см", min: 5, max: 150, step: 0.1, hint: "Между центрами кистей. Хват симметричный, предплечья вертикальны." },
  flexion: { label: "Сгибание локтя", unit: "°", min: 0, max: 150, step: 1, hint: "0° — рука прямая. При том же сгибании хват меняет вынос грифа к ногам, а не полное плечо силы." },
  torso: { label: "Корпус к полу", unit: "°", min: 0, max: 90, step: 1, hint: "Угол линии таз–плечо к полу. При 90° корпус вертикален." },
  thigh: { label: "Бедро к полу", unit: "°", min: -25, max: 85, step: 1, hint: "0° — таз и колено на одной высоте. Плюс — таз выше колена, минус — ниже." },
  shin: { label: "Наклон голени", unit: "°", min: 0, max: 50, step: 1, hint: "От вертикали вперёд. Если остальные углы постоянны, таз и гриф смещаются вместе с коленом." },
  bar: { label: "Гриф от плеча", unit: "см", min: -20, max: 20, step: 1, hint: "Смещение по горизонтали: плюс — вперёд, минус — назад. Ноль ставит гриф над плечом." },
  arm: { label: "Наклон руки", unit: "°", min: -30, max: 30, step: 1, hint: "От вертикали вниз. Плюс — хват впереди плеча, минус — сзади. Рука прямая." },
} as const;
export type LeverControl = keyof typeof leverControls;
export type LeverValues = Record<LeverControl, number>;
const controls: Record<LeverKind, LeverControl[]> = {
  bench: ["grip", "flexion"], squat: ["torso", "thigh", "shin", "bar"], rdl: ["torso", "arm"],
};

/** Не переносим схему свободного веса на направляющие, наклонную скамью или произвольную карточку. */
export function leverKind(entry: WorkoutExercise): LeverKind | undefined {
  const side = entry.sets[0]?.performedSides ?? entry.performedSides;
  if ((side && side !== "both") || entry.machineInstanceId || entry.externalDefinition || !editorialTechnique(exerciseForEntry(entry))) return;
  const p = ExecutionIdentity.profile(entry, entry.sets[0]);
  switch (entry.exerciseId) {
    case "bench": case "close-grip-bench": return p?.benchAngle == null || p.benchAngle === 0 ? "bench" : undefined;
    case "squat": case "front-squat": return "squat";
    case "rdl": case "db-rdl": return "rdl";
  }
}

const sample = { biacromialCm: 40, upperArmCm: 32, forearmCm: 26, torsoCm: 55, femurCm: 45, tibiaCm: 40, armCm: 68 };
const required = {
  bench: ["biacromialCm", "upperArmCm", "forearmCm"],
  squat: ["torsoCm", "femurCm", "tibiaCm"],
  rdl: ["torsoCm", "armCm"],
} as const;

/** При неполных замерах заменяем весь набор, а не достраиваем человека по средним значениям. */
export function leverSetup(kind: LeverKind, profile: ArmProfile, entry?: WorkoutExercise) {
  const measured = { ...normalizeLeverMeasurements(profile.measurements), biacromialCm: measuredShoulderWidth(profile.biacromialCm) };
  const lengths = { ...sample };
  const fields = required[kind];
  const label = (id: keyof typeof sample) => id === "biacromialCm" ? "Ширина плеч" : leverFields[id].label;
  const missing = fields.filter(id => measured[id] == null).map(label);
  if (!missing.length) for (const id of fields) lengths[id] = measured[id]!;
  const dimensions = fields.map(id => ({ label: label(id), cm: lengths[id] }));
  const p = entry && leverKind(entry) === kind ? ExecutionIdentity.profile(entry, entry.sets[0]) : undefined;
  const initial: LeverValues = { grip: 60, flexion: 90, torso: kind === "rdl" ? 30 : 60, thigh: 0, shin: 20, bar: 0, arm: 0 };
  const recorded: LeverControl[] = [];
  if (kind === "bench") {
    if (validFlexion(p?.elbowFlexionDeg)) { initial.flexion = p.elbowFlexionDeg; recorded.push("flexion"); }
    if (validGripWidth(p?.gripWidthCm)) { initial.grip = p.gripWidthCm; recorded.push("grip"); }
    else if (Math.abs(initial.grip - lengths.biacromialCm) / 2 > armReach(lengths, initial.flexion)!.horizontalSpan) initial.grip = lengths.biacromialCm;
  } else {
    const angle = floorAngle(p?.torsoAngle);
    if (angle != null) { initial.torso = angle; recorded.push("torso"); }
  }
  return { kind, lengths, missing, dimensions, controls: controls[kind], initial, recorded };
}
export type LeverSetup = ReturnType<typeof leverSetup>;

type Distance = { label: string; cm: number; side?: string };
export type LeverResult = { error: string } | { pose: LeverPose; arms: Distance[]; geometry: Distance[] };
const radians = (angle: number) => angle * Math.PI / 180;
const zero = (n: number) => Math.abs(n) < 1e-8 ? 0 : n;
function distance(label: string, value: number, positive: string, negative: string): Distance {
  const d = zero(value);
  return { label, cm: Math.abs(d), side: !d ? undefined : d > 0 ? positive : negative };
}
const horizontal = (label: string, dx: number) => distance(label, dx, "впереди", "позади");

/** Статическая вертикальная сила. Считаем только перпендикуляр до линии снаряда,
 * не момент мышц, не реакцию опоры и не пригодность позы. Округление — только для экрана. */
export function simulateLevers(setup: LeverSetup, values: LeverValues): LeverResult {
  const { kind, lengths: m } = setup;
  for (const key of setup.controls) {
    const { min, max, label } = leverControls[key];
    const v = values[key];
    if (!Number.isFinite(v) || v < min || v > max || (key !== "grip" && key !== "torso" && !Number.isInteger(v))) {
      return { error: `${label}: укажи значение от ${min} до ${max}.` };
    }
  }
  if (kind === "bench") {
    const { grip, flexion } = values;
    const arm = armReach(m, flexion);
    const relative = relativeGrip(grip, m.biacromialCm);
    if (!arm || !relative) return { error: "Проверь хват и длины сегментов руки." };
    const lateral = relative.offset;
    const span = zero(arm.horizontalSpan);
    // Горизонтальная проекция плеча — гипотенуза, не половина разницы ширин.
    if (Math.abs(lateral) > span + 1e-8) return { error: `При таком сгибании и вертикальных предплечьях кисть может сместиться от плеча не больше чем на ${formatCm(span)}. Приблизь ширину хвата к ${formatCm(m.biacromialCm)} или измени сгибание.` };
    if (arm.wristHeight < -1e-8) return { error: "Запястье оказалось ниже уровня плеч. Для модели жима над скамьёй уменьши сгибание локтя." };
    const forward = Math.sqrt(Math.max(0, span * span - lateral * lateral));
    const pose: LeverPose = { kind, shoulders: m.biacromialCm, grip, lateral, forward, span,
      shoulder: { x: 0, y: 0 }, elbow: { x: span, y: arm.wristHeight - arm.forearm }, wrist: { x: span, y: arm.wristHeight } };
    return { pose, arms: [{ label: "Плечевой сустав", cm: span }, { label: "Локоть", cm: 0 }],
      geometry: [distance("Кисть от плеча", lateral, "наружу", "внутрь"), { label: "Гриф к ногам", cm: forward },
        distance("Запястье от плеча", pose.wrist.y, "выше", "ниже")] };
  }
  const torso = radians(values.torso);
  const trunk = { x: zero(m.torsoCm * Math.cos(torso)), y: m.torsoCm * Math.sin(torso) };
  if (kind === "rdl") {
    const arm = radians(values.arm);
    const bar = { x: trunk.x + m.armCm * Math.sin(arm), y: trunk.y - m.armCm * Math.cos(arm) };
    if (bar.x < -1e-8) return { error: "Хват оказался позади таза. Уменьши отклонение руки назад или измени наклон корпуса." };
    return { pose: { kind, hip: { x: 0, y: 0 }, shoulder: trunk, bar },
      arms: [horizontal("Таз", bar.x), horizontal("Плечо", bar.x - trunk.x)],
      geometry: [distance("Хват от таза", bar.y, "выше", "ниже")] };
  }
  const thigh = radians(values.thigh), shin = radians(values.shin);
  const knee = { x: m.tibiaCm * Math.sin(shin), y: m.tibiaCm * Math.cos(shin) };
  const hip = { x: knee.x - m.femurCm * Math.cos(thigh), y: knee.y + m.femurCm * Math.sin(thigh) };
  if (hip.y <= 0 || values.thigh + values.torso <= 0) {
    return { error: "Корпус пересекает бедро или таз опустился до уровня лодыжки. Подними таз или увеличь угол корпуса к полу." };
  }
  const shoulder = { x: hip.x + trunk.x, y: hip.y + trunk.y };
  const bar = { x: shoulder.x + values.bar, y: shoulder.y };
  return { pose: { kind, ankle: { x: 0, y: 0 }, knee, hip, shoulder, bar },
    arms: [horizontal("Таз", bar.x - hip.x), horizontal("Колено", bar.x - knee.x)],
    geometry: [horizontal("Гриф от лодыжки", bar.x), distance("Таз от колена", hip.y - knee.y, "выше", "ниже")] };
}
