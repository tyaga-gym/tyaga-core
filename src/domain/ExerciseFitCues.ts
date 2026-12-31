import type { Exercise, ExecutionProfile } from "../lib/types";
import { armReach, relativeGrip } from "./ArmGuide";
import type { BiomechanicsProfile } from "./BiomechanicsProfile";
import { leverGuide, leverMovement, sideProjection } from "./LeverGuide";
import { normalizeLeverMeasurements, type LeverMeasurements } from "./LeverMeasurements";
import { editorialTechnique, lowerKind } from "./LowerBodyTechnique";
import { supportsGripWidth, upperKind, upperTechnique } from "./UpperBodyTechnique";

type FitCue = { text: string; basis: "measurements" | "preference"; advantage?: string };

function legCue(id: string, m: LeverMeasurements, execution: ExecutionProfile): FitCue | undefined {
  const kind = lowerKind(id);
  if (kind !== "squat" && kind !== "legPress") return;
  const { femurCm, tibiaCm, ankleLeftCm, ankleRightCm } = m;
  const lengths = femurCm != null && tibiaCm != null;
  const longer = lengths && femurCm > tibiaCm;
  // Даже нулевой результат теста значим, но одну сторону не сравниваем с отсутствующей.
  const heel = ankleLeftCm != null && ankleRightCm != null && ankleLeftCm !== ankleRightCm
    ? ankleLeftCm < ankleRightCm ? "левую пятку" : "правую пятку" : undefined;
  if (!lengths && !heel) return;

  const advantage = !longer ? undefined : id === "legpress"
    ? "Бедро длиннее голени. Опора спины позволяет подобрать постановку стоп, не удерживая равновесие со штангой."
    : id === "hack-squat" ? "Бедро длиннее голени. Направляющие гакка позволяют сравнить стойки, не удерживая равновесие со штангой." : undefined;
  let text: string | undefined;
  if (heel) {
    const where = kind === "legPress" && execution.footHeight === "low" ? "При низкой постановке" : "На разминке";
    text = `${where} проверь ${heel} внизу: с этой стороны результат теста у стены меньше. Сохраняй опору всей стопой.`;
  } else if (id === "hack-squat" || id === "pendulum-squat") {
    text = "Сравни положения стоп на платформе с лёгким весом. Проверь, сохраняется ли контакт таза со спинкой.";
  } else if (id === "smith-squat") {
    text = "Сравни постановку стоп ближе и дальше от линии грифа при той же глубине. Проверь опору всей стопой.";
  } else {
    // В отличие от explanation, cue не содержит замеров. Одиночный тест у стены не задаёт глубину.
    text = leverGuide(leverMovement(id), { femurCm, tibiaCm }, execution)?.cue;
  }
  if (text) return { text, basis: "measurements", ...(advantage && { advantage }) };
}

function armCue(id: string, m: LeverMeasurements, width: number | null | undefined, execution: ExecutionProfile) {
  const kind = upperKind(id);
  if (!kind) return;
  const t = upperTechnique(id, execution);
  const press = kind === "press";
  const shoulders = typeof width === "number" && width >= 30 && width <= 60 && Math.round(width * 10) / 10 === width
    && supportsGripWidth(id) ? width : undefined;
  const grip = relativeGrip(t?.gripWidthCm, shoulders);
  const model = armReach(m, t?.elbowFlexionDeg);
  if (grip) {
    if (press && model && model.angle > 0 && Math.abs(grip.offset) > model.horizontalSpan + 1e-8) {
      return "Вертикальное предплечье не согласуется с указанным хватом и сгибанием. Сверь замеры и положение кисти над локтем внизу жима.";
    }
    const position = grip.offset === 0 ? "на ширине плеч" : grip.offset > 0 ? "шире плеч" : "уже плеч";
    return `Хват ${position}. Проверь симметрию кистей и отдельно проследи за локтями ${press ? "внизу жима" : "в конце тяги"}.`;
  }
  if (model) {
    if (press) return "Сверь положение запястья относительно локтя внизу жима. Расстояние от плеча до запястья не задаёт глубину.";
    return "В конце тяги проверь сгибание локтя сбоку. Не пытайся повторить ход рукояти за счёт отклонения корпуса.";
  }
  if (shoulders != null) return "Сравни расстояние между центрами кистей со своей шириной плеч. Проверь, симметрично ли держишь снаряд.";
  if (m.upperArmCm != null && m.forearmCm != null) {
    return `Сравни расстояние от плеча до запястья на прямой руке и ${press ? "внизу жима" : "в конце тяги"}. Отметь сгибание локтя отдельно.`;
  }
}

function measuredText(id: string, m: LeverMeasurements, width: number | null | undefined, execution: ExecutionProfile) {
  // armCm — до центра хвата на прямой руке. Сумма длин плеча и предплечья даёт расстояние только до запястья.
  if (m.armCm != null) {
    if (leverMovement(id) === "rdl") {
      const drop = sideProjection(m, execution.torsoAngle)?.gripBelowHipCm;
      if (drop == null) return leverGuide("rdl", m, execution)?.cue;
      const level = drop === 0 ? "на уровне таза" : drop > 0 ? "ниже таза" : "выше таза";
      return `При прямой вертикальной руке хват примерно ${level}. Сверь сбоку при записанном наклоне, не подгоняй под это глубину.`;
    }
    if (id === "row-chest-supported" || id === "hammer-row-machine") {
      return "Настрой упор так, чтобы на прямых руках доставать до рукоятей, не отрывая грудь от опоры.";
    }
    if (id === "lateral" || id === "lateral-cable-single" || id === "fly-db-flat") {
      return "При согнутом локте проверь расстояние от плеча до хвата в рабочем положении. Не подставляй длину прямой руки.";
    }
  }
  return armCue(id, m, width, execution);
}

function preferenceCue(id: string): FitCue | undefined {
  const prefer = (text: string, reason: string): FitCue => ({
    text, basis: "preference", advantage: `Режим «Длинные рычаги»: ${reason}.`,
  });
  switch (id) {
    case "row-chest-supported": case "hammer-row-machine":
      return prefer("Настрой упор под грудь и проверь, что можешь начать тягу без отрыва от опоры.",
        "упор грудью помогает удерживать корпус во время тяги");
    case "db-row":
      return prefer("Упрись свободной рукой. Сохраняй выбранную траекторию локтя без поворота корпуса.",
        "опора свободной рукой позволяет отдельно подобрать путь гантели");
    case "row-single-cable":
      return prefer("Подбери расстояние до блока и проверь обе стороны без разворота корпуса.",
        "одиночная рукоять позволяет подбирать траекторию каждой руки отдельно");
    case "flat-db-press": case "incline-db":
      return prefer("На разминке подбери путь каждой гантели. Проверь, что контролируешь обе руки внизу жима.",
        "гантели не связывают кисти общим грифом и позволяют менять расстояние между ними");
  }
}

/** Только техника самого кандидата. basis описывает текст, а причина приоритета от режима всегда подписана отдельно. */
export function fitCue(exercise: Exercise | undefined, profile: Partial<BiomechanicsProfile>, execution: ExecutionProfile = {}): FitCue | undefined {
  if (!editorialTechnique(exercise)) return;
  const { id } = exercise;
  const m = normalizeLeverMeasurements(profile.measurements) ?? {};
  const leg = legCue(id, m, execution);
  if (leg) return leg;
  const preference = profile.longLevers === true ? preferenceCue(id) : undefined;
  const text = measuredText(id, m, profile.biacromialCm, execution);
  if (!text) return preference;
  return { text, basis: "measurements", ...(preference?.advantage && { advantage: preference.advantage }) };
}
