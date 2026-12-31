import type { ExecutionProfile, Exercise } from "../lib/types";
import type { HypertrophyRegionId } from "./BiomechanicsCatalogV3";
import { leverGuide, leverMovement } from "./LeverGuide";
import type { LeverMeasurements } from "./LeverMeasurements";

export type LowerTechnique = Pick<ExecutionProfile, "squatDepth" | "pressDepth" | "footHeight" | "rdlKnee" | "calfKnee">;
export const lowerLabels = {
  squatDepth: { above: "Выше параллели", parallel: "До параллели", below: "Ниже параллели" },
  pressDepth: { shallow: "Неглубоко", moderate: "Средняя глубина", deep: "Глубоко" },
  footHeight: { low: "Низко", mid: "По центру", high: "Высоко" },
  rdlKnee: { slight: "Слегка согнуты", bent: "Заметно согнуты" },
  calfKnee: { straight: "Почти прямые", bent: "Согнуты" },
} as const satisfies { [K in keyof LowerTechnique]-?: Record<NonNullable<LowerTechnique[K]>, string> };

export const lowerFields = {
  squatDepth: "Глубина приседа",
  pressDepth: "Глубина жима ногами",
  footHeight: "Высота стоп на платформе",
  rdlKnee: "Сгибание коленей в тяге",
  calfKnee: "Положение коленей в подъёме на носки",
} satisfies Record<keyof LowerTechnique, string>;

export const fieldsByKind = {
  squat: ["squatDepth"], legPress: ["pressDepth", "footHeight"], rdl: ["rdlKnee"], calf: ["calfKnee"],
} as const;

export function lowerKind(id: string) {
  switch (id) {
    case "smith-squat": case "hack-squat": case "pendulum-squat": return "squat";
    case "calf-standing": case "calf-standing-machine": case "calf-legpress": case "calf-seated": return "calf";
    case "legcurl-seated": case "legcurl-prone": return "legCurl";
    default: return leverMovement(id);
  }
}

export function lowerTechnique(kind: ReturnType<typeof lowerKind>, p: ExecutionProfile): LowerTechnique | undefined {
  if (!kind || kind === "legCurl") return;
  const result: LowerTechnique = {};
  for (const field of fieldsByKind[kind]) {
    const value = p[field];
    if (value && Object.hasOwn(lowerLabels[field], value)) Object.assign(result, { [field]: value });
  }
  return Object.keys(result).length ? result : undefined;
}

export function limitedDepth(technique?: LowerTechnique) {
  return technique?.squatDepth === "above" || technique?.pressDepth === "shallow";
}

export function lowerNote(p: LowerTechnique) {
  return [
    p.squatDepth && lowerLabels.squatDepth[p.squatDepth],
    p.pressDepth && lowerLabels.pressDepth[p.pressDepth],
    p.footHeight && `Стопы: ${lowerLabels.footHeight[p.footHeight].toLowerCase()}`,
    p.rdlKnee && `Колени: ${lowerLabels.rdlKnee[p.rdlKnee].toLowerCase()}`,
    p.calfKnee && `Колени: ${lowerLabels.calfKnee[p.calfKnee].toLowerCase()}`,
  ].filter(Boolean).join(" · ");
}

// Только редакционные упражнения. Прежние записи, внешние карточки и совпадения названий не классифицируем.
export function editorialTechnique(exercise: Exercise | undefined): exercise is Exercise {
  return !!exercise && !exercise.custom && !exercise.source && exercise.catalogRevision !== 1 &&
    exercise.provenance.reviewStatus === "editorial" && exercise.recording.type !== "duration";
}

// Качественные роли, а не проценты активации. Пороги модели не являются нормой глубины для человека.
// Глубина: Kubo et al., 2019, PMID 31230110. На жим ногами переносим лишь направление гипотезы.
// Сгибания: PMC7969179. Икры: PMC10753835. Для РТ — анатомия двусуставных мышц при равном сгибании бедра.
type Focus = Partial<Record<HypertrophyRegionId, 1 | 0.5>>;
export function lowerFocus(id: string, p: LowerTechnique = {}): Focus | undefined {
  switch (lowerKind(id)) {
    case "squat":
      return { quads_vasti: 1, adductor_magnus: p.squatDepth === "below" ? 1 : 0.5,
        ...(p.squatDepth === "above" ? { glutes_stretched: 0.5 } : p.squatDepth === "below" ? { glutes_stretched: 1 } : {}) };
    case "legPress":
      // По одной высоте стоп нельзя восстановить углы колена и бедра.
      return { quads_vasti: 1, adductor_magnus: p.pressDepth === "deep" ? 1 : 0.5,
        ...(p.pressDepth === "shallow" || (p.pressDepth === "moderate" && p.footHeight === "low")
          ? { glutes_stretched: 0.5 } : p.pressDepth ? { glutes_stretched: 1 } : {}) };
    case "rdl":
      return { glutes_stretched: 1, adductor_magnus: 0.5, hams_hinge: 1 };
    case "calf": {
      const bent = p.calfKnee ? p.calfKnee === "bent" : id === "calf-seated";
      // При согнутом колене меньше участия икроножной: в атласе помощь, но без целевого зачёта в аудите (INV-05).
      return { calves_gastroc: bent ? 0.5 : 1, calves_soleus: bent ? 1 : 0.5 };
    }
  }
}

/** Балл длины для уже отфильтрованных вариантов. Без уточнений остаётся балл каталога (1..3). */
export function lowerStretch(p: LowerTechnique | undefined, catalogScore: number) {
  if (limitedDepth(p)) return 0;
  if (p?.squatDepth) return p.squatDepth === "below" ? 1 : 0.5;
  if (p?.pressDepth) return p.pressDepth === "deep" ? 1 : 0.5;
  if (p?.rdlKnee) return p.rdlKnee === "bent" ? 0.5 : 1;
  if (p?.calfKnee) return p.calfKnee === "bent" ? 0 : 1;
  return (catalogScore - 1) / 2;
}

/** Текст разделяет геометрию, участок повтора и кривую сопротивления. */
export function lowerBodyGuide(exercise: Exercise | undefined, profile: ExecutionProfile = {}, measurements?: LeverMeasurements) {
  if (!editorialTechnique(exercise)) return;
  const kind = lowerKind(exercise.id);
  const machine = "Зависит от механизма и настройки тренажёра. По позе его не определить.";
  let peak = machine;
  let accent: string;
  let length: string;
  switch (kind) {
    case "squat": {
      const depth = profile.squatDepth;
      accent = depth === "below" ? "Квадрицепс остаётся основным. Больше работы могут взять большая ягодичная и большая приводящая."
        : depth === "above" ? "Акцент на квадрицепсе. Ягодичные и приводящие помогают. Этот вариант не идёт в расчёт полного 1ПМ."
        : "Квадрицепс разгибает колено, ягодичные и большая приводящая помогают разогнуть бедро.";
      length = "При большем сгибании бедра ягодичная обычно сильнее растянута. Учитывай только контролируемую глубину.";
      if (leverMovement(exercise.id) === "squat") peak = "Зависит от наклона корпуса и плеча силы относительно колена и таза. Самая нижняя точка не обязательно самая трудная.";
      break;
    }
    case "legPress":
      accent = profile.footHeight === "low" ? "Низкая постановка может увеличить сгибание колена и акцент на квадрицепсе. Сохраняй опору всей стопой."
        : profile.footHeight === "high" ? "Высокая постановка может сместить часть работы к тазобедренному суставу. Квадрицепс продолжает работать."
        : "Квадрицепс работает при любой постановке. Сравнивай подходы на одном тренажёре.";
      length = profile.pressDepth === "shallow" ? "Небольшое сгибание бедра ограничивает растяжение ягодичных. Неглубокий жим не идёт в расчёт полного 1ПМ."
        : "При большем сгибании бедра ягодичная обычно сильнее растянута. Не отрывай таз от спинки.";
      break;
    case "rdl":
      accent = profile.rdlKnee === "bent" ? "Ягодичные по-прежнему разгибают бедро. Согнутые колени не исключают работу задней поверхности бедра."
        : "Веди движение тазом. Ягодичные и задняя поверхность бедра разгибают бедро вместе.";
      length = "При том же наклоне таза сгибание колена уменьшает растяжение двусуставных мышц задней поверхности бедра.";
      peak = "Внешний момент в тазобедренном суставе зависит от горизонтального расстояния до линии веса, а не только от угла колена.";
      break;
    case "legCurl":
      accent = "Это сгибание колена, а не тяга. Короткая головка двуглавой мышцы бедра не пересекает тазобедренный сустав.";
      length = exercise.id === "legcurl-seated" ? "Сидя бедро согнуто: при том же угле колена двусуставные мышцы задней поверхности бедра длиннее, чем лёжа."
        : "Лёжа бедро обычно меньше согнуто. Двусуставные мышцы задней поверхности бедра короче, чем сидя при том же угле колена.";
      break;
    case "calf": {
      const bent = profile.calfKnee ? profile.calfKnee === "bent" : exercise.id === "calf-seated";
      accent = bent ? "Согнутое колено укорачивает икроножную. Акцент смещается к камбаловидной, но икроножная не выключается."
        : "При почти прямом колене икроножная работает на большей длине. Камбаловидная участвует в обоих вариантах.";
      length = "Камбаловидная не пересекает колено. Её растяжение зависит от положения голеностопа, а не от сгибания колена.";
      if (exercise.id === "calf-standing") peak = "Зависит от опоры и положения тела относительно стопы, а не от угла колена.";
      break;
    }
    default: return;
  }
  if (profile.rom === "custom" || (profile.rom !== "lengthened_partial" && profile.rom !== "shortened_partial" &&
      (profile.startAngle != null || profile.endAngle != null || profile.torsoAngle != null || profile.benchAngle != null))) {
    length = "Для заданной амплитуды или углов нет надёжной оценки длины мышцы.";
  } else if (profile.rom === "lengthened_partial" && limitedDepth(lowerTechnique(kind, profile))) {
    length = "При ограниченной глубине нижняя часть повтора не равна растянутому положению в полной амплитуде. Отметка сохранена без такого зачёта в отчёте.";
  } else if (profile.rom === "lengthened_partial" || profile.rom === "shortened_partial") {
    length = profile.rom === "lengthened_partial" ? "Отмечена работа в растянутой части движения." : "Отмечена работа в сокращённой части движения.";
  }
  const movement = leverMovement(exercise.id);
  const personal = leverGuide(movement, measurements, profile);
  return { accent, length, peak, ...(personal && { personal }) };
}
