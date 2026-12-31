import type { ExecutionProfile } from "../lib/types";
import { ankleSummary, formatCm, normalizeLeverMeasurements, type LeverMeasurements } from "./LeverMeasurements";

export type LeverMovement = "squat" | "rdl" | "legPress";

/** Наклон свободного корпуса не описывает направляющие гакка или спинку жима. */
export function leverMovement(id: string): LeverMovement | undefined {
  switch (id) {
    case "squat": case "front-squat": case "body-squat": case "goblet": return "squat";
    case "rdl": case "db-rdl": return "rdl";
    case "legpress": return "legPress";
  }
}

export function floorAngle(angle?: number) {
  return angle != null && Number.isFinite(angle) && angle >= 0 && angle <= 90 ? angle : undefined;
}

export type LeverGuide = { cue: string; explanation: string };

/** Вид сбоку. Угол линии таз–плечо к ПОЛУ: 90° — вертикаль. Измеряем проекции,
 * а не суставные моменты: неизвестны положение снаряда, углы таза и линия усилия.
 * В тяге для оценки высоты хвата дополнительно предполагаем прямую вертикальную руку. */
export function sideProjection(input: LeverMeasurements, torsoAngle?: number) {
  const { torsoCm, armCm } = normalizeLeverMeasurements(input) ?? {};
  const angle = floorAngle(torsoAngle);
  if (torsoCm == null || angle == null) return;
  const radians = angle * Math.PI / 180;
  return {
    shoulderAheadCm: Math.round(torsoCm * Math.cos(radians)),
    gripBelowHipCm: armCm == null ? undefined : Math.round(armCm - torsoCm * Math.sin(radians)),
  };
}

function hingeGuide(m: LeverMeasurements, execution: ExecutionProfile): LeverGuide | undefined {
  if (m.armCm == null && m.torsoCm == null) return;
  const drop = sideProjection(m, execution.torsoAngle)?.gripBelowHipCm;
  const cue = execution.rdlKnee === "bent"
    ? "Сохрани выбранное сгибание коленей. Отводи таз назад, не приседай глубже ради высоты хвата."
    : "Веди вес близко к ногам. Заверши наклон там, где ещё контролируешь движение таза, не тянись к полу.";
  if (drop == null) {
    const needed = m.torsoCm == null ? "длину корпуса" : m.armCm == null ? "длину руки до хвата" : "угол корпуса к полу в нижней точке";
    return { cue, explanation: `Высота хвата зависит и от длины рук, и от наклона. Для оценки укажи ${needed}.` };
  }
  const position = drop === 0 ? "примерно на уровне таза" : `примерно на ${formatCm(Math.abs(drop))} ${drop > 0 ? "ниже" : "выше"} таза`;
  return { cue, explanation: `При ${execution.torsoAngle}° к полу и прямой вертикальной руке хват ${position}. Это оценка по твоим замерам, а не цель по глубине.` };
}

/** Отдельно от объёма, рекордов и коэффициента длинных рычагов. Нет данных — нет новой подсказки. */
export function leverGuide(movement: LeverMovement | undefined, input?: LeverMeasurements, execution: ExecutionProfile = {}): LeverGuide | undefined {
  if (!movement || !input) return;
  const m = normalizeLeverMeasurements(input);
  if (!m) return;
  if (movement === "rdl") return hingeGuide(m, execution);

  const facts: string[] = [];
  const { femurCm, tibiaCm, ankleLeftCm, ankleRightCm } = m;
  const longer = femurCm != null && tibiaCm != null && femurCm > tibiaCm;
  if (femurCm != null && tibiaCm != null) {
    const diff = femurCm - tibiaCm;
    facts.push(diff === 0 ? "Длины бедра и голени по замерам равны."
      : `По замерам бедро на ${formatCm(Math.abs(diff))} ${longer ? "длиннее" : "короче"} голени.`);
  }
  const ankles = ankleSummary(m);
  if (ankles) facts.push(ankles);
  const both = ankleLeftCm != null && ankleRightCm != null;
  const heel = both && ankleLeftCm !== ankleRightCm ? (ankleLeftCm < ankleRightCm ? "левую пятку" : "правую пятку") : "обе пятки";
  let cue: string;
  if (movement === "legPress") {
    if (!facts.length) return;
    if (execution.footHeight === "low" && ankles) {
      cue = `При низкой постановке проверь ${heel} внизу. Если теряешь опору, сравни с постановкой чуть выше на том же тренажёре.`;
    } else if (execution.pressDepth === "deep" || longer) {
      cue = "Сначала подбери расстояние до платформы с лёгким весом. Остановись до того, как таз начнёт отходить от спинки.";
    } else {
      cue = `Настрой сиденье под себя. Проверь ${heel} на платформе и опору таза на спинку по всей амплитуде.`;
    }
  } else {
    if (longer) facts.push("При одинаковой стойке и положении коленей более длинное бедро уводит таз дальше назад на уровне параллели.");
    const projection = sideProjection(m, execution.torsoAngle);
    if (projection) {
      const ahead = projection.shoulderAheadCm;
      facts.push(`При ${execution.torsoAngle}° к полу плечо ${ahead ? `примерно на ${formatCm(ahead)} впереди таза` : "примерно над тазом"}. Это не положение грифа.`);
    }
    if (!facts.length) return;
    if (ankles && (both && ankleLeftCm !== ankleRightCm || execution.squatDepth === "below")) {
      cue = `На разминке проверь ${heel} в нижней точке. Если пятка отрывается, сравни меньшую глубину при той же стойке.`;
    } else if (longer) {
      cue = "Не пытайся любой ценой держать корпус вертикально. Сравни две удобные стойки на одной глубине, сохраняя опору всей стопой.";
    } else {
      cue = "Сравни наклон корпуса на одной глубине сбоку. Сохраняй опору всей стопой и веди колени по направлению носков.";
    }
  }
  if (ankles) facts.push("Тест у стены не задаёт рабочую глубину.");
  return { cue, explanation: facts.join(" ") };
}
