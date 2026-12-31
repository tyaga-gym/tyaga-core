import type { ExecutionProfile } from "../lib/types";
import type { BiomechanicsProfile } from "./BiomechanicsProfile";
import { formatCm, normalizeLeverMeasurements, type LeverMeasurements } from "./LeverMeasurements";
import { supportsGripWidth, techniqueHint, upperKind, upperTechnique, validFlexion, validGripWidth } from "./UpperBodyTechnique";

/** Величины для личного показа. Их нет в модели подхода, счётчиках или идентификаторе рекорда. */
export type ArmProfile = Pick<BiomechanicsProfile, "measurements" | "biacromialCm">;

// Сгибание отсчитывается от разогнутого локтя, поэтому у косинуса знак плюс.
// Сравниваем два расстояния между ориентирами, не длину траектории грифа и не момент силы.
export function armReach(m: LeverMeasurements | undefined, angle?: number) {
  const { upperArmCm: a, forearmCm: b } = normalizeLeverMeasurements(m) ?? {};
  if (a == null || b == null || !validFlexion(angle)) return;
  const rad = angle * Math.PI / 180;
  const straight = a + b;
  const reach = Math.hypot(a + b * Math.cos(rad), b * Math.sin(rad));
  // Если предплечье вертикально, проекция плеча на вертикаль равна a·cos(сгибание).
  // Его поперечная составляющая не может быть больше a·sin(сгибание).
  return { upperArm: a, forearm: b, angle, straight, reach, difference: Math.max(0, straight - reach),
    wristHeight: b + a * Math.cos(rad), horizontalSpan: a * Math.sin(rad) };
}

/** При симметричном хвате смещение кисти относительно края плеча равно половине разности ширин.
 * Ширина сама по себе не задаёт ни разведение плеча, ни сгибание локтя (Noteboom 2024, doi:10.3389/fphys.2024.1393235). */
export function relativeGrip(grip?: number, shoulders?: number | null) {
  if (!validGripWidth(grip) || typeof shoulders !== "number" || !(shoulders >= 30 && shoulders <= 60)) return;
  return { ratio: grip / shoulders, offset: (grip - shoulders) / 2 };
}

function gripCue({ ratio, offset }: NonNullable<ReturnType<typeof relativeGrip>>) {
  const text = `Хват ≈ ${ratio.toFixed(2).replace(".", ",")}× ширины плеч`;
  const position = offset === 0 ? "Кисти на ширине плеч."
    : `Каждая кисть примерно на ${formatCm(Math.abs(offset))} ${offset > 0 ? "наружу" : "внутрь"} от края плеча.`;
  return `${text}. ${position}`;
}

function armCue(m: LeverMeasurements | undefined, model: ReturnType<typeof armReach>, press: boolean) {
  const { upperArmCm: arm, forearmCm: forearm } = normalizeLeverMeasurements(m) ?? {};
  if (arm == null && forearm == null) return;
  if (arm == null || forearm == null) return `Для расчёта расстояния до запястья добавь ${arm == null ? "длину плеча до локтя" : "длину предплечья"} в «Моих целях».`;
  if (!model) return `На прямой руке от плеча до запястья ≈ ${formatCm(arm + forearm)}. Для сравнения укажи сгибание локтя ${press ? "внизу жима" : "в конце тяги"}.`;
  const diff = model.difference < 0.05 ? "" : ` На ${formatCm(model.difference)} меньше, чем на прямой руке.`;
  return `При сгибании ${model.angle}° от плеча до запястья ≈ ${formatCm(model.reach)}.${diff}`;
}

export function personalArmGuide(id: string, execution: ExecutionProfile, profile?: ArmProfile) {
  const kind = upperKind(id);
  if (!kind || !profile) return;
  const t = upperTechnique(id, execution) ?? {};
  const grip = relativeGrip(t.gripWidthCm, profile.biacromialCm);
  const model = armReach(profile.measurements, t.elbowFlexionDeg);
  const arm = armCue(profile.measurements, model, kind === "press");
  if (!arm && !grip) return;
  const cue = [grip && gripCue(grip), arm].filter(Boolean).join(" ");
  let explanation = "Это сравнение с твоей шириной плеч, а не с нормативом.";
  if (arm && kind !== "press") explanation = "Расстояние по прямой не равно ходу рукояти: двигаются также плечо и лопатка.";
  if (arm && kind === "press") {
    explanation = "Расстояние по прямой — не ход грифа или гантели.";
    if (model && model.angle > 0) {
      if (grip && Math.abs(grip.offset) > model.horizontalSpan + 1e-8) {
        explanation += " При этих значениях модель с вертикальным предплечьем не подходит. Проверь замеры и положение кисти относительно локтя.";
      } else if (model.wristHeight > 0.05) {
        explanation += ` Если предплечье вертикально, запястье примерно на ${formatCm(model.wristHeight)} выше плеча. Это не цель по глубине.`;
      }
    }
  }
  return { cue, explanation, model };
}

/** Техника меняет качественный ориентир. Не пересчитываем историю и доли мышц из сантиметров. */
export function upperBodyGuide(id: string, execution: ExecutionProfile = {}, profile?: ArmProfile) {
  const kind = upperKind(id);
  if (!kind) return;
  const t = upperTechnique(id, execution) ?? {};
  const press = kind === "press";
  const close = id === "close-grip-bench";
  const flat = id === "bench" || close;
  const angle = t.benchAngle ?? (flat || id === "flat-db-press" ? 0 : 30);
  const accent = press ? (close ? "В жиме узким хватом основной акцент на трицепсе. Грудь и передняя дельта помогают."
    : techniqueHint({ benchAngle: angle })!)
    : techniqueHint(t) ?? "Локти к поясу могут сместить акцент на широчайшие, в стороны — на верх спины и заднюю дельту.";
  let path: string;
  if (!press) {
    path = t.elbowPath === "tucked" ? "Плечо движется назад вдоль корпуса. Мышцы между лопатками всё равно участвуют."
      : t.elbowPath === "flared" ? "Плечо отводится назад в стороны. Широчайшие не выключаются."
      : "Положение локтей укажи отдельно от ширины хвата. Сгибатели локтя помогают в обоих вариантах.";
  } else {
    path = t.pressElbows === "tucked" ? "Локти ближе к корпусу: плечо меньше отведено в сторону. При большем сгибании локтя трицепсу предстоит разогнуть его на больший угол."
      : t.pressElbows === "flared" ? "Разведённые локти: при движении плеча поперёк груди работают грудные. Трицепс продолжает разгибать локоть."
      : t.pressElbows === "moderate" ? "При умеренном разведении грудные и передняя дельта двигают плечо, трицепс разгибает локоть."
      : "Грудные и передняя дельта двигают плечо. Трицепс разгибает локоть. Ширина хвата не задаёт положение локтей.";
    // Larsen et al. (2021), doi:10.3389/fspor.2020.637066: ЭМГ при 1ПМ, не доли нагрузки.
    if (angle === 0 && t.gripWidthCm != null && supportsGripWidth(id)) {
      const grip = relativeGrip(t.gripWidthCm, profile?.biacromialCm);
      path += grip && grip.offset <= 0
        ? " При таком хвате трицепс может участвовать заметнее, чем при широком."
        : " В горизонтальном жиме при более узком хвате участие трицепса может быть заметнее, чем при широком.";
    }
  }
  if (t.gripWidthCm != null && !profile?.biacromialCm) path += " Для сравнения с хватом запиши ширину плеч в «Моих целях».";
  const length = execution.rom === "lengthened_partial" ? "Отмечена работа в растянутой части движения."
    : execution.rom === "shortened_partial" ? "Отмечена работа в сокращённой части движения."
    : execution.rom === "custom" ? "Для своей амплитуды длина мышцы не оценивается."
    : press ? "По углу локтя нельзя определить растяжение грудных: важно, как далеко плечо уходит за корпус."
    : "Растяжение широчайшей зависит от положения плеча относительно корпуса, а не только от разгибания локтя.";
  const peak = "Зависит от линии сопротивления и расстояния до сустава. Замеры руки не показывают, где повтор труднее всего.";
  const personal = personalArmGuide(id, execution, profile);
  return { accent, path, length, peak, personal, model: personal?.model };
}
