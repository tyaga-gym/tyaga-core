import { exerciseForEntry } from "../lib/catalog";
import type { EffortPhase, SetEntry, WorkoutExercise } from "../lib/types";
import { EXERCISE_PROFILES_V3, type ExerciseFamilyV3 } from "./BiomechanicsCatalogV3";
import { canMarkPhase, isEffortPhase } from "./EffortPhase";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { editorialTechnique } from "./LowerBodyTechnique";
import { SetCompleteness } from "./SetCompleteness";

// Начало — момент смены направления или старта с опоры. «Дальше» — уже после начала движения.
// Для тяги блока это путь вниз, для подтягивания — вверх. Это не координаты длины мышцы.
function motion(start: string, early: string, middle: string, finish: string, control: string) {
  const labels: Record<EffortPhase, string> = { start, early, middle, finish, even: "Равномерно" };
  return { labels, control };
}
const barPress = motion("У груди", "При отрыве от груди", "В середине жима", "На дожиме",
  "Проверь, остаются ли кисти над локтями и одинаково ли проходит гриф в каждом повторе.");
const press = motion("В нижней точке", "Сразу после старта", "В середине жима", "На дожиме",
  "Проверь, не уходит ли одна кисть вперёд относительно другой.");
const pullup = motion("Из виса", "В начале подъёма", "В середине подъёма", "У перекладины",
  "Сравни повторы без раскачки и без попытки дотянуться подбородком за счёт шеи.");
const row = motion("В начале тяги", "В первой трети", "В середине тяги", "У корпуса",
  "Проверь, не добавляется ли движение корпуса вместо движения локтей.");
const extension = motion("Из согнутого положения", "В начале разгибания", "В середине разгибания", "В конце разгибания",
  "Сравни повторы с одинаковым положением плеча, без резкого выпрямления локтей.");
const curl = motion("Из нижней точки", "В начале сгибания", "В середине сгибания", "В конце сгибания",
  "Проверь, не смещается ли локоть вперёд и не появляется ли раскачка корпуса.");
const squat = motion("В нижней точке", "На выходе из низа", "В середине подъёма", "Перед выпрямлением",
  "При той же глубине проверь опору всей стопой и момент, когда начинает подниматься таз относительно плеч.");
const basic = motion("На старте", "В первой трети", "В середине", "В конце", "Сравни повторы при одинаковой амплитуде и без рывка.");
const partial = motion("На старте", "В первой трети", "В середине", "В конце", "Сравнивай только свой отрезок движения.");
const families: Partial<Record<ExerciseFamilyV3, ReturnType<typeof motion>>> = {
  horiz_press: press, incline_press: press, vert_press: press,
  vert_pull: motion("В верхней точке", "В начале тяги вниз", "В середине тяги", "Внизу у корпуса",
    "Проверь, не приходится ли сильнее отклонять корпус к концу тяги."),
  horiz_pull: row, biceps_curl: curl, forearm_curl: curl, triceps_overhead: extension, triceps_pushdown: extension,
  knee_dom_bilat: squat, knee_dom_unilat: squat,
  hinge_floor: motion("При отрыве от пола", "Ниже колен", "У колен", "При выпрямлении",
    "Проверь сбоку, не уходит ли снаряд вперёд относительно стоп и не поднимается ли таз раньше плеч."),
  hinge_rdl: motion("В нижней точке", "В начале подъёма", "В середине подъёма", "При выпрямлении",
    "Сравни расстояние от снаряда до ног. Сохрани привычную глубину и не отклоняйся назад в конце."),
  quad_iso: motion("Из согнутого положения", "В начале разгибания", "В середине разгибания", "У выпрямления ног",
    "Проверь одинаковую настройку валика и опору таза на сиденье."),
  ham_knee_flex: motion("На старте", "В начале сгибания", "В середине сгибания", "В конце сгибания",
    "Проверь одинаковую настройку валика и положение таза на опоре."),
  lat_raise: motion("Внизу", "В начале отведения", "В середине маха", "Наверху",
    "Проверь, не начинаешь ли помогать корпусом и менять сгибание локтя."),
};

export function phaseMovement(entry: WorkoutExercise, set: SetEntry) {
  const exercise = exerciseForEntry(entry);
  if (entry.externalDefinition || !editorialTechnique(exercise) || !Object.hasOwn(EXERCISE_PROFILES_V3, exercise.id)) return;
  if (!ExecutionIdentity.supportsMax(entry, set)) return partial;
  switch (exercise.id) {
    case "bench": case "incline-bar": case "close-grip-bench": return barPress;
    case "legpress": return motion("В нижней точке", "В начале жима", "В середине жима", "В конце жима",
      "Проверь, сохраняют ли таз и спина контакт со спинкой, а стопы — с платформой.");
    case "pullup": case "pullup-weighted": case "pullup-assisted": return pullup;
    case "pushup": case "step-up-db": case "push-press": return basic;
    default: return families[EXERCISE_PROFILES_V3[exercise.id].family] ?? basic;
  }
}

export function phaseInput(entry: WorkoutExercise, set: SetEntry) {
  if (!canMarkPhase(set)) return;
  const movement = phaseMovement(entry, set);
  return movement && !SetCompleteness.missing(exerciseForEntry(entry)!, set) ? movement : undefined;
}

export function phaseNote(entry: WorkoutExercise, set: SetEntry) {
  if (isEffortPhase(set.hardestPhase)) return phaseInput(entry, set)?.labels[set.hardestPhase];
}

export function phaseExperiment(movement: ReturnType<typeof motion>, phase: Exclude<EffortPhase, "even">) {
  if (movement === barPress && (phase === "start" || phase === "early")) {
    return "В одном лёгком разминочном подходе попробуй короткую паузу у груди без отбива. Сохрани привычный хват.";
  }
  if (phase === "start" || phase === "early") return "На разминке попробуй плавный старт из одного и того же положения без рывка.";
  if (phase === "middle") return "На разминке замедли один повтор и проследи за траекторией в середине движения.";
  return "На разминке плавно доведи повтор до привычной конечной точки без дополнительного разгона.";
}
