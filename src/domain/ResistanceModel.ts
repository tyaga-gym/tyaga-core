import { normalizeLeverMeasurements, type LeverMeasurements } from "./LeverMeasurements";
import { editorialTechnique } from "./LowerBodyTechnique";
import type { Exercise, ExecutionProfile } from "../lib/types";

/** Одна сторона, кроме суммарного момента снаряда относительно таза в тяге.
 * Сценарий живёт только в расчёте. Вес стека никогда не равен автоматически силе на кисти. */
export type ResistanceContext = { measurements?: LeverMeasurements; execution?: ExecutionProfile; weight?: number };
export type MachineMode = "unknown" | "lever" | "measured";
type Joint = "elbow" | "shoulder" | "hip" | "knee";
export const jointNames: Record<Joint, string> = {
  elbow: "Локоть · одна сторона", shoulder: "Плечевой сустав · одна сторона", hip: "Относительно таза · обе стороны", knee: "Колено · одна сторона",
};
type Motion = "curl" | "raise" | "hinge" | "fly" | "extend" | "pushdown" | "offsets" | "lever" | "measured";
type Field = "load" | "radius" | "from" | "to" | "tilt" | "horizontal" | "vertical" | "first" | "middle" | "last";
export type ModelInput = Partial<Record<Field, string | number>>;
export type Parameter = { id: Field; label: string; min: number; max: number; initial?: number; source?: "Пример" | "Из профиля" | "Из записи" };
export type ResistanceSetup = {
  motion: Motion; joint: Joint; fields: Parameter[]; note: string; angle?: string; cable: boolean;
  /** Штанга и одна гантель на две руки: 1/2. Две гантели в румынской тяге: 2. */
  factor: number;
};

/** Общая ось и прямой рычаг допустимы только как явно выбранное условие. */
export function machineJoint(id: string): Joint | undefined {
  switch (id) {
    case "curl-preacher-machine": return "elbow";
    case "lateral-machine": case "pec-deck-fly": case "rear-delt-fly": return "shoulder";
    case "leg-extension": case "legcurl-seated": case "legcurl-prone": return "knee";
  }
}

const sample = (id: Field, label: string, min: number, max: number, initial?: number): Parameter =>
  ({ id, label, min, max, initial, source: initial == null ? undefined : "Пример" });
function prefer(field: Parameter, value: number | undefined, source: Parameter["source"]) {
  if (value != null && Number.isFinite(value) && value >= field.min && value <= field.max) {
    field.initial = Math.round(value * 100) / 100;
    field.source = source;
  }
  return field;
}

function threePoints(unit: "Н·м" | "см"): Parameter[] {
  const max = unit === "Н·м" ? 5000 : 150;
  return [sample("first", `Начало, ${unit}`, 0, max), sample("middle", `Середина, ${unit}`, 0, max), sample("last", `Конец, ${unit}`, 0, max)];
}

function machineSetup(joint: Joint, mode: MachineMode): ResistanceSetup | undefined {
  if (mode === "unknown") return;
  const base = { joint, factor: 1, cable: false };
  if (mode === "measured") return {
    ...base, motion: "measured", fields: threePoints("Н·м"),
    note: "Введи внешний момент для одной стороны из паспорта или замеров при одной нагрузке на общей оси сустава и тренажёра. Между точками — прямые линии. Реальный пик может оказаться между замерами.",
  };
  return {
    ...base, motion: "lever", angle: "Рычаг от вертикали вниз",
    note: "Только для прямого рычага с дисками в вертикальной плоскости: оси совпадают, передача 1:1, без кулачка. Считаем вклад дисков одной стороны без веса рычага. Угол линии от оси к центру дисков — от вертикали вниз, не угол сустава.",
    fields: [sample("load", "Диски с одной стороны, кг", 0.01, 500), sample("radius", "От оси до центра дисков, см", 1, 200),
      sample("from", "Начальный угол рычага, °", 0, 180), sample("to", "Конечный угол рычага, °", 0, 180)],
  };
}

function exerciseMotion(id: string): Motion | undefined {
  switch (id) {
    case "curl": case "curl-bar": case "hammer": case "hammer-seated": case "curl-incline-db":
    case "curl-reverse-ez": case "curl-preacher-ez": case "curl-cable": return "curl";
    case "lateral": case "lateral-cable-single": return "raise";
    case "fly-db-flat": return "fly";
    case "triceps-db": case "skullcrusher-ez": return "extend";
    case "triceps-push": case "extension-v-pushdown": return "pushdown";
    case "rdl": case "db-rdl": case "deadlift-stiff": return "hinge";
    case "bench": case "incline-bar": case "incline-db": case "flat-db-press": case "close-grip-bench":
    case "row-bent-bar": case "row-yates": case "db-row": case "ohp": case "ohp-bar": return "offsets";
  }
}

/** Полная длина до центра хвата отличается от длины до запястья. Не прибавляем выдуманную длину кисти. */
function gripRadius(m: LeverMeasurements) {
  if (m.armCm == null || m.upperArmCm == null) return;
  const radius = Math.round((m.armCm - m.upperArmCm) * 10) / 10;
  if (m.forearmCm != null && radius < m.forearmCm) return;
  return radius;
}

export function resistanceSetup(exercise: Exercise | undefined, context: ResistanceContext = {}, mode: MachineMode = "unknown"): ResistanceSetup | undefined {
  if (!editorialTechnique(exercise)) return;
  const { id } = exercise;
  const joint = machineJoint(id);
  if (joint) {
    // В пек-деке ось близка к вертикали: для прямого рычага сила тяжести не создаёт момента вокруг неё.
    if (mode === "lever" && (id === "pec-deck-fly" || id === "rear-delt-fly")) return;
    return machineSetup(joint, mode);
  }
  const motion = exerciseMotion(id);
  if (!motion) return;
  const { weight, execution } = context;
  const m = normalizeLeverMeasurements(context.measurements) ?? {};
  const cable = id === "curl-cable" || id === "lateral-cable-single" || motion === "pushdown";
  const bar = exercise.recording.loadMode === "total_external";
  const factor = motion === "hinge" ? (bar ? 1 : 2) : bar || id === "triceps-db" ? 0.5 : 1;
  const loadLabel = bar ? "Штанга вместе с грифом, кг" : id === "triceps-db" ? "Одна гантель на две руки, кг" : "Одна гантель, кг";
  const load = cable ? sample("load", "Натяжение на одну руку, Н", 0.01, 5000, 100)
    : prefer(sample("load", loadLabel, 0.01, 1000, factor === 0.5 ? 20 : 10), weight, "Из записи");
  const fields: Parameter[] = [load];
  const base = { fields, motion, cable, factor };
  if (motion === "offsets") return {
    ...base, joint: "shoulder", fields: [load, ...threePoints("см")],
    note: "Введи горизонтальное расстояние от плечевого сустава до вертикали через центр хвата в трёх положениях. Нужна вся дистанция в горизонтальной плоскости, не только ширина хвата. Между точками — линейная оценка. Фактический пик может быть между замерами.",
  };
  // У startAngle/endAngle старых записей не задана ось отсчёта. Не подменяем углы движения углами модели.
  const needsRange = (execution?.rom != null && execution.rom !== "full") || execution?.startAngle != null || execution?.endAngle != null;
  const range = (start: number, end: number, max: number) => {
    fields.push(sample("from", "Угол в начале, °", 0, max, needsRange ? undefined : start), sample("to", "Угол в конце, °", 0, max, needsRange ? undefined : end));
  };
  if (motion === "hinge") {
    fields.push(prefer(sample("radius", "От таза до плеча, см", 15, 100, 55), m.torsoCm, "Из профиля"));
    range(30, 90, 90);
    if (!needsRange) prefer(fields[2], execution?.torsoAngle, "Из записи");
    return { ...base, joint: "hip", angle: "Корпус к полу", note: "Подъём из наклона. Руки строго вертикальны, снаряд под плечами. Отсчёт от пола: 90° — стойка прямо. Учитываем только снаряд, не вес корпуса." };
  }
  const shoulder = motion === "raise" || motion === "fly";
  const radius = shoulder ? prefer(sample("radius", "От плеча до хвата, см", 10, 110, 65), m.armCm, "Из профиля")
    : prefer(sample("radius", "От локтя до хвата, см", 10, 80, 35), gripRadius(m), "Из профиля");
  fields.push(radius);
  let angle = "Сгибание локтя";
  let note: string;
  if (motion === "raise") {
    angle = "Рука от вертикали вниз";
    note = "Подъём в сторону. Считаем угол линии плечо–хват от вертикали вниз. При согнутом локте укажи фактическое расстояние до хвата.";
    range(0, 90, 150);
  } else if (motion === "fly") {
    angle = "Рука от вертикали вверх";
    note = "Сведение лёжа. Угол линии плечо–хват от вертикали вверх уменьшается. При согнутом локте уточни расстояние до хвата.";
    range(85, 5, 120);
  } else if (motion === "extend") {
    angle = "Предплечье от вертикали вверх";
    note = "Разгибание из-за головы. Плечо фиксировано. Укажи наклон линии локоть–хват от вертикали вверх, не угол скамьи.";
    range(120, 10, 160);
  } else if (motion === "pushdown") {
    note = "Разгибание вниз. Плечо вертикально, локоть неподвижен. 0° — предплечье направлено вниз.";
    range(100, 0, 150);
  } else {
    note = "Сгибание при неподвижном плече. 0° — локоть разогнут. Угол плеча отсчитывается вперёд от вертикали вниз, не от корпуса.";
    range(0, 130, 150);
    fields.push(sample("tilt", "Плечо от вертикали вниз, °", 0, 75, id === "curl-preacher-ez" ? 40 : 0));
  }
  if (!shoulder) note += radius.source === "Из профиля" ? " Исходная оценка до хвата: длина прямой руки минус плечо. Её можно заменить прямым замером."
    : " Для расчёта нужен замер до центра хвата, не до запястья. Можно также заполнить «Рука до хвата» и «Плечо до локтя» в «Моих целях».";
  if (cable) {
    const high = motion === "pushdown";
    fields.push(sample("horizontal", "Блок по горизонтали, см", -300, 300, shoulder ? -60 : 30),
      sample("vertical", `Блок ${high ? "выше" : "ниже"} сустава, см`, 1, 400, 100));
    note += " Последний блок в плоскости движения, неподвижен. По горизонтали от сустава: плюс в сторону выноса кисти, минус на другой стороне. Сила постоянна; цифра на стеке не заменяет натяжение.";
  }
  return { ...base, joint: shoulder ? "shoulder" : "elbow", angle, note };
}

export function parameterValue(field: Parameter, input: ModelInput): number | undefined {
  const raw = Object.hasOwn(input, field.id) ? input[field.id] : field.initial;
  const value = typeof raw === "string" && /^-?\d+(?:[.,]\d{1,2})?$/.test(raw.trim()) ? Number(raw.trim().replace(",", ".")) : raw;
  if (typeof value === "number" && Number.isFinite(value) && value >= field.min && value <= field.max) return value;
}

const radians = (degrees: number) => degrees * Math.PI / 180;
const g = 9.80665;
export type ResistanceTrace = {
  values: number[]; angles?: number[]; peak?: { index: number; last: number; value: number };
  assisted: boolean; forceN?: number;
  /** Положительные значения противодействуют движению, отрицательные помогают. */
  signedArmsCm?: number[];
};
export type Simulation = { trace: ResistanceTrace } | { error: string; field: Field };

/** Противодействующий внешний момент = F·d⊥. Никакой связи с % силы мышцы или расчётом 1ПМ.
 * Равномерная сетка по углу (не по времени), пик — среди этих точек, без скрытого сглаживания. */
export function simulateResistance(setup: ResistanceSetup, input: ModelInput = {}): Simulation {
  const p = {} as Record<Field, number>;
  for (const field of setup.fields) {
    const v = parameterValue(field, input);
    if (v == null) return { error: `${field.label}: укажи число от ${field.min} до ${field.max}.`, field: field.id };
    p[field.id] = v;
  }
  const { motion, cable } = setup;
  const sampled = motion === "offsets" || motion === "measured";
  const forceN = motion === "measured" ? undefined : cable ? p.load : p.load * g * setup.factor;
  const decreasing = motion === "extend" || motion === "fly" || motion === "pushdown";
  if (!sampled && (decreasing ? p.from <= p.to : p.from >= p.to)) {
    return { field: "to", error: `Угол в конце должен быть ${decreasing ? "меньше" : "больше"} начального.` };
  }
  const angles = sampled ? undefined : Array.from({ length: 101 }, (_, i) => p.from + (p.to - p.from) * i / 100);
  const values: number[] = [];
  const signedArmsCm: number[] | undefined = forceN == null ? undefined : [];
  let assisted = false;
  const tilt = p.tilt ?? 0;
  const pulleyY = motion === "pushdown" ? p.vertical : -p.vertical;
  if (cable) {
    // Не пропускаем совпадение блока с кистью между отсчётами. На концах проверяем отдельно ниже.
    const direction = Math.atan2(p.horizontal, -pulleyY) * 180 / Math.PI;
    const low = Math.min(p.from, p.to) + tilt, high = Math.max(p.from, p.to) + tilt;
    if ([direction, direction + 360].some(d => d >= low && d <= high) && Math.abs(Math.hypot(p.horizontal, pulleyY) - p.radius) < 1) {
      return { field: "horizontal", error: "Блок попадает на траекторию кисти. Уточни его положение." };
    }
  }
  for (let i = 0; i <= 100; i++) {
    let torque: number;
    if (!angles) {
      const point = i <= 50 ? p.first + (p.middle - p.first) * i / 50 : p.middle + (p.last - p.middle) * (i - 50) / 50;
      torque = motion === "measured" ? point : point * forceN! / 100;
    } else {
      const theta = radians(angles[i] + tilt);
      let distance = p.radius * (motion === "hinge" ? Math.cos(theta) : Math.sin(theta));
      if (cable) {
        // Положение кисти r=(x,y) и блока B в см от сустава. r×(B−r)/|B−r| = r×B/|B−r|.
        const x = p.radius * Math.sin(theta), y = -p.radius * Math.cos(theta);
        const span = Math.hypot(p.horizontal - x, pulleyY - y);
        if (span < 1) return { field: "horizontal", error: "Слишком мало места между блоком и кистью. Проверь расстояния." };
        distance = (x * pulleyY - y * p.horizontal) / span * (decreasing ? 1 : -1);
      }
      torque = forceN! * distance / 100;
    }
    if (torque < -1e-9) assisted = true;
    if (forceN != null) signedArmsCm!.push(Math.abs(torque) > 1e-9 ? torque * 100 / forceN : 0);
    values.push(torque > 1e-9 ? torque : 0);
  }
  const max = Math.max(...values);
  const atMax = (n: number) => max - n < 1e-9;
  const index = values.findIndex(atMax);
  let last = index;
  while (last < 100 && atMax(values[last + 1])) last++;
  return { trace: { values, angles, assisted, forceN, signedArmsCm, peak: max > 0 ? { index, last, value: max } : undefined } };
}
