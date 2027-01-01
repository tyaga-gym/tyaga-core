// Линейные расстояния между ориентирами, не обхваты и не длины костей из медицинского обследования.
// Границы — защита от ошибок ввода (например, миллиметров вместо сантиметров), а не нормативы.
const segment = { min: 15, max: 100 };
const armSegment = { min: 10, max: 65 };
const ankle = { min: 0, max: 30 };
export const leverFields = {
  femurCm: { ...segment, label: "Бедро", hint: "От костного выступа сбоку таза у бедра до центра колена сбоку." },
  tibiaCm: { ...segment, label: "Голень", hint: "От того же центра колена до наружной лодыжки. Измеряй ту же ногу." },
  torsoCm: { ...segment, label: "Корпус", hint: "От того же выступа у бедра до костного выступа на краю плеча, по прямой." },
  armCm: { ...segment, label: "Рука до хвата", hint: "От края плеча до центра зажатой в кулаке палки. Рука прямая, плечо расслаблено." },
  upperArmCm: { ...armSegment, label: "Плечо до локтя", hint: "От костной точки на наружном краю плеча до костного выступа снаружи локтя, по прямой." },
  forearmCm: { ...armSegment, label: "Предплечье", hint: "От того же выступа локтя до центра запястья на той же руке, не до хвата." },
  ankleLeftCm: { ...ankle, label: "Колено к стене · слева", hint: "Босиком коснись стены коленом над стопой, не поднимая пятку. Запиши наибольшее комфортное расстояние от большого пальца до стены." },
  ankleRightCm: { ...ankle, label: "Колено к стене · справа", hint: "Повтори тест справа в тех же условиях. Если не получается без боли, оставь поле пустым." },
} as const;
export type LeverMeasurements = Partial<Record<keyof typeof leverFields, number>>;
const keys = Object.keys(leverFields) as (keyof LeverMeasurements)[];

function validValue(key: keyof LeverMeasurements, value: unknown): value is number {
  const { min, max } = leverFields[key];
  return typeof value === "number" && value >= min && value <= max && Math.round(value * 10) / 10 === value;
}

/** Пустое поле снимает замер. Невалидный ввод не должен стирать уже сохранённое значение. */
export function parseLeverInput(key: keyof LeverMeasurements, raw: string): number | undefined | null {
  const text = raw.trim();
  if (!text) return undefined;
  if (!/^\d{1,3}(?:[.,]\d)?$/.test(text)) return null;
  const value = Number(text.replace(",", "."));
  return validValue(key, value) ? value : null;
}

export function normalizeLeverMeasurements(raw: unknown): LeverMeasurements | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const result: LeverMeasurements = {};
  for (const key of keys) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = (raw as Record<string, unknown>)[key];
    if (validValue(key, value)) result[key] = value;
  }
  return Object.keys(result).length ? result : undefined;
}

export function measuredShoulderWidth(value: unknown): number | null {
  return typeof value === "number" && value >= 30 && value <= 60 && Math.round(value * 10) / 10 === value ? value : null;
}

export function formatCm(value: number) {
  return `${String(Math.round(value * 10) / 10).replace(".", ",")} см`;
}

export function ankleSummary({ ankleLeftCm: left, ankleRightCm: right }: LeverMeasurements) {
  if (left == null) return right == null ? undefined : `Колено к стене: справа ${formatCm(right)}.`;
  if (right == null) return `Колено к стене: слева ${formatCm(left)}.`;
  return left === right ? `Колено к стене: по ${formatCm(left)} с обеих сторон.`
    : `Колено к стене: слева ${formatCm(left)}, справа ${formatCm(right)}. Разница — ${formatCm(Math.abs(left - right))}.`;
}

export function measurementSummary(m: LeverMeasurements): string[] {
  const { femurCm, tibiaCm, torsoCm, armCm } = m;
  const text: string[] = [];
  if (femurCm != null && tibiaCm != null) {
    text.push(`Бедро / голень: ${(femurCm / tibiaCm).toFixed(2).replace(".", ",")}. Это отношение длин, а не оценка техники.`);
  } else if (femurCm != null || tibiaCm != null) text.push("Для сравнения в приседе нужны и бедро, и голень.");
  if (armCm != null && torsoCm != null) text.push("Для оценки высоты хвата в румынской тяге укажи угол корпуса в технике упражнения.");
  else if (armCm != null || torsoCm != null) text.push("Для оценки положения хвата в тяге нужны и рука, и корпус.");
  const { upperArmCm, forearmCm } = m;
  if (upperArmCm != null && forearmCm != null) {
    const diff = upperArmCm - forearmCm;
    const comparison = diff === 0 ? "Плечо и предплечье одинаковой длины."
      : `Плечо на ${formatCm(Math.abs(diff))} ${diff > 0 ? "длиннее" : "короче"} предплечья.`;
    text.push(`${comparison} В жиме лёжа при вертикальном предплечье запястье примерно на ${formatCm(forearmCm)} выше локтя.`);
  } else if (upperArmCm != null || forearmCm != null) {
    text.push(`Для сравнения добавь длину ${upperArmCm == null ? "плеча" : "предплечья"} той же руки.`);
  }
  const mobility = ankleSummary(m);
  if (mobility) text.push(`${mobility} Это результат теста, а не предел глубины приседа.`);
  return text;
}
