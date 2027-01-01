import { exerciseForEntry } from "../lib/catalog";
import type { SetEntry, WorkoutExercise } from "../lib/types";
import { EXERCISE_PROFILES_V3, REGION_META, type HypertrophyRegionId } from "./BiomechanicsCatalogV3";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { ExecutionProfile } from "./ExecutionProfile";
import { editorialTechnique, limitedDepth, lowerKind } from "./LowerBodyTechnique";
import { hasCatalogGeometry, recordedTechnique } from "./SetTechnique";

type Length = { position: "long" | "short" | "neutral" | "unknown"; reason: string };
const unknown = (reason: string): Length => ({ position: "unknown", reason });

// Две метки одной ягодичной мышцы — не две независимые цели. Название области не определяет позу.
export const positionKey = <R extends HypertrophyRegionId>(region: R) =>
  region === "glutes_shortened" ? "glutes_stretched" as const : region;
export const positionLabel = (region: HypertrophyRegionId) => positionKey(region) === "glutes_stretched"
  ? "Ягодицы" : region === "biceps_stretch" ? "Бицепс" : REGION_META[region].label;

/** Для прямого региона из regionalVolume. Сравниваем позы, не усилие, пик момента или эффект подхода.
 * Без отметки амплитуды используем обычное исполнение варианта, а не утверждаем, что оно выполнено. */
export function reviewLength(entry: WorkoutExercise, set: SetEntry | undefined, region: HypertrophyRegionId): Length {
  const id = entry.exerciseId;
  if (entry.externalDefinition || (entry.catalogRevision !== 2 && entry.catalogRevision !== 3) ||
      !Object.hasOwn(EXERCISE_PROFILES_V3, id)) {
    return unknown("Для этого варианта нет проверенного описания движения.");
  }
  const exercise = exerciseForEntry(entry);
  if (!editorialTechnique(exercise) || set?.durationSeconds != null) {
    return unknown("Для этого подхода нет проверенной оценки положения мышцы.");
  }
  const profile = ExecutionIdentity.profile(entry, set);
  try {
    if (profile) ExecutionProfile.parse(profile);
  } catch {
    return unknown("Проверь параметры выполнения подхода.");
  }
  const rom = profile?.rom;
  if (rom === "custom") return unknown("Для своей амплитуды положение мышцы не определено.");

  // Участок движения снаряда не всегда соответствует изменению длины прямой цели.
  if (region === "spinal_erectors") return unknown("По наклону корпуса не видно, двигался ли позвоночник.");
  if (region === "core_abs" && ["ab-roller", "hanging-leg-raise", "woodchopper-cable"].includes(id)) {
    return unknown("По ходу рук или ног не определить положение мышц живота.");
  }
  if (region === "hams_hinge" && id === "deadlift-bar") {
    return unknown("В тяге с пола сгибание бедра и колена меняет длину мышц в разные стороны.");
  }

  const technique = recordedTechnique(exercise, profile);
  // Явная отметка участка важнее типовой позы. Низ неглубокого приседа — особый случай.
  if (rom === "shortened_partial") return { position: "short", reason: "Отмечена частичная амплитуда в сокращённом положении." };
  if (limitedDepth(technique)) return unknown("Глубина ограничена: низ повтора не подтверждает растянутое положение.");
  if (rom === "lengthened_partial") return { position: "long", reason: "Отмечена частичная амплитуда в растянутом положении." };
  if (!hasCatalogGeometry(exercise, profile)) {
    return unknown("Для этих углов или траектории нельзя переносить оценку обычного варианта.");
  }

  if (region === "biceps_stretch") {
    if (id === "curl-incline-db") return { position: "long", reason: "При том же угле локтя плечо за корпусом удлиняет бицепс." };
    if (id === "curl-preacher-ez" || id === "curl-preacher-machine") {
      return { position: "short", reason: "На скамье Скотта плечо впереди: при том же угле локтя бицепс короче, чем с плечом у бока." };
    }
  }
  if (region === "triceps_long_head" && ["triceps-db", "extension-overhead-cable", "french-press-cable"].includes(id)) {
    return { position: "long", reason: "Поднятая над головой рука удлиняет длинную головку трицепса по сравнению с локтем у бока." };
  }

  const kind = lowerKind(id);
  if (region === "hams_knee_flexion") {
    // Короткая головка двуглавой мышцы бедра также участвует, но не пересекает тазобедренный сустав.
    if (id === "legcurl-seated") return { position: "long", reason: "При том же угле колена двусуставные мышцы бедра длиннее сидя, чем лёжа: бедро согнуто." };
    if (id === "legcurl-prone") return { position: "short", reason: "Лёжа бедро меньше согнуто: при том же угле колена двусуставные мышцы бедра короче, чем сидя." };
  }
  if (region === "hams_hinge" && (kind === "rdl" || id === "deadlift-stiff")) {
    if (technique?.rdlKnee === "bent") {
      return { position: "neutral", reason: "Сгибание колена частично компенсирует растяжение задней поверхности бедра при наклоне." };
    }
    return { position: "long", reason: "В наклоне с почти прямыми коленями удлиняются двусуставные мышцы задней поверхности бедра." };
  }
  if (region === "glutes_stretched" && kind === "rdl") {
    return { position: "long", reason: "В наклоне таз уходит назад, сгибание бедра удлиняет большую ягодичную." };
  }
  if (region === "glutes_shortened" && (id === "barbell-hip-thrust" || id === "glute-bridge")) {
    return { position: "short", reason: "Подъём таза завершается разгибанием бедра, когда большая ягодичная укорочена." };
  }
  if (technique?.squatDepth === "below" || technique?.pressDepth === "deep") {
    if (region === "quads_vasti") return { position: "long", reason: "При глубоком движении колено обычно сгибается сильнее, удлиняя широкие мышцы бедра." };
    if (region === "glutes_stretched") return { position: "long", reason: "На большей глубине бедро обычно сильнее согнуто, а большая ягодичная длиннее." };
    if (region === "adductor_magnus") return { position: "long", reason: "Глубокое сгибание бедра удлиняет заднюю часть большой приводящей мышцы." };
  }
  if (kind === "calf") {
    if (region === "calves_soleus") return { position: "neutral", reason: "Камбаловидная не пересекает колено. Её длина зависит от положения стопы." };
    const bent = technique?.calfKnee ? technique.calfKnee === "bent" : id === "calf-seated";
    if (region === "calves_gastroc" && !bent) {
      return { position: "long", reason: "При том же положении стопы икроножная длиннее с почти прямым коленом, чем с согнутым." };
    }
  }
  return { position: "neutral", reason: "В обычной амплитуде нет явного смещения к одному положению мышцы." };
}
