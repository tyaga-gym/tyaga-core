import type { Exercise } from "../lib/types";
import { editorialTechnique } from "./LowerBodyTechnique";

export const gearNames = {
  barbell: "Штанга",
  dumbbell: "Гантели",
  cable: "Блок / кроссовер",
  machine: "Тренажёр",
  bench: "Скамья",
  incline: "Наклонная скамья",
  rack: "Стойки",
  bar: "Турник",
  parallel: "Брусья",
  extra: "Доп. груз",
  plate: "Блин",
  ez: "EZ-гриф",
  trap: "Трэп-гриф",
  preacher: "Скамья Скотта",
  hyper: "Гиперэкстензия",
  landmine: "Шарнир для грифа",
  step: "Тумба",
  roller: "Ролик для пресса",
} as const;
export type Gear = keyof typeof gearNames;

// Конкретные варианты catalog-v2 и catalog-v3, а не семейства или правила записи веса.
// Каждый ключ означает готовый к работе комплект: гриф с дисками, подходящую станцию
// с её опорами и рукоятями (для кроссовера — два блока). «Блин» нужен отдельно в руках.
// Категории независимы: для регулируемой скамьи с горизонтальным положением отмечают обе.
const requirements: Readonly<Record<string, readonly Gear[]>> = {
  pushup: [], // Дополнительная нагрузка допускается, но не обязательна.
  "body-squat": [],
  "glute-bridge": [],
  "calf-standing": [],
  crunch: [],

  // Доп. груз — подходящее для варианта отягощение и способ его закрепить.
  // Не требуем одновременно блин и гантель и не считаем, что любой груз подойдёт.
  pullup: ["bar"],
  "pullup-weighted": ["bar", "extra"],
  "pullup-assisted": ["machine"], // У гравитрона собственные рукояти и опора для коленей.
  "hanging-leg-raise": ["bar"],
  "dip-bodyweight": ["parallel"],
  "dip-weighted": ["parallel", "extra"],
  "ab-roller": ["roller"],
  "back-extension": ["hyper"],
  "back-extension-weighted": ["hyper", "extra"],
  "crunch-incline-plate": ["plate", "incline"], // Для этой карточки — с фиксацией стоп.

  // Для старта со штангой на плечах или над скамьёй рассчитываем на стойки,
  // не предполагаем помощь партнёра или взятие штанги с пола на грудь.
  bench: ["barbell", "bench", "rack"],
  "close-grip-bench": ["barbell", "bench", "rack"],
  "incline-bar": ["barbell", "incline", "rack"],
  squat: ["barbell", "rack"],
  "front-squat": ["barbell", "rack"],
  "lunge-bar": ["barbell", "rack"],
  "ohp-bar": ["barbell", "rack"],
  "push-press": ["barbell", "rack"],
  "barbell-hip-thrust": ["barbell", "bench"],
  rdl: ["barbell"],
  "deadlift-bar": ["barbell"],
  "deadlift-stiff": ["barbell"], // Возвышение в исходной программе, но не обязательное условие варианта.
  "shrug-bar": ["barbell"],
  "row-bent-bar": ["barbell"],
  "row-yates": ["barbell"],
  "curl-bar": ["barbell"],
  "landmine-row": ["barbell", "landmine"],
  "meadows-row": ["barbell", "landmine"],
  "trap-bar-deadlift": ["trap"],
  "curl-reverse-ez": ["ez"],
  "curl-preacher-ez": ["ez", "preacher"],
  "skullcrusher-ez": ["ez", "incline"],

  // Для упора рукой и обычного седа выбираем устойчивую скамью; для опоры
  // спиной — скамью со спинкой, установленной под нужным углом.
  "flat-db-press": ["dumbbell", "bench"],
  "fly-db-flat": ["dumbbell", "bench"],
  "db-row": ["dumbbell", "bench"],
  "triceps-db": ["dumbbell", "bench"],
  "bulgarian-split-squat": ["dumbbell", "bench"],
  "incline-db": ["dumbbell", "incline"],
  "shrug-db-incline": ["dumbbell", "incline"],
  "curl-incline-db": ["dumbbell", "incline"],
  "hammer-seated": ["dumbbell", "incline"],
  ohp: ["dumbbell", "incline"],
  "step-up-db": ["dumbbell", "step"],
  lateral: ["dumbbell"],
  curl: ["dumbbell"],
  hammer: ["dumbbell"],
  goblet: ["dumbbell"],
  "db-rdl": ["dumbbell"],
  "lunge-reverse": ["dumbbell"],

  fly: ["cable"],
  "high-cable-fly": ["cable"],
  "lat-pulldown": ["cable"],
  "pulldown-reverse": ["cable"],
  "pulldown-neutral": ["cable"],
  row: ["cable"],
  "row-v-grip": ["cable"],
  "row-single-cable": ["cable"],
  "pullover-cable": ["cable"],
  "facepull-er": ["cable"],
  "lateral-cable-single": ["cable"],
  "triceps-push": ["cable"],
  "extension-overhead-cable": ["cable"],
  "french-press-cable": ["cable"],
  "extension-v-pushdown": ["cable"],
  "curl-cable": ["cable"],
  "cable-crunch": ["cable"],
  "woodchopper-cable": ["cable"],

  "chest-press-machine": ["machine"],
  "incline-chest-press-machine": ["machine"],
  "pec-deck-fly": ["machine"],
  "rear-delt-fly": ["machine"],
  "shoulder-press-machine": ["machine"],
  "lateral-machine": ["machine"],
  "hammer-row-machine": ["machine"],
  "t-bar-row": ["machine"],
  "row-chest-supported": ["machine"],
  "seated-dip-machine": ["machine"],
  "curl-preacher-machine": ["machine"],
  "leg-extension": ["machine"],
  legpress: ["machine"],
  "legcurl-seated": ["machine"],
  "legcurl-prone": ["machine"],
  "hack-squat": ["machine"],
  "smith-squat": ["machine"],
  "pendulum-squat": ["machine"],
  "calf-legpress": ["machine"],
  "calf-seated": ["machine"],
  "calf-standing-machine": ["machine"],
  "crunch-machine": ["machine"],
};

/** [] — без инвентаря; undefined — вариант не участвует в подборе. */
export function gearFor(exercise: Exercise | undefined): readonly Gear[] | undefined {
  if (!editorialTechnique(exercise) || exercise.recording.loadMode === "legacy_unspecified" || !Object.hasOwn(requirements, exercise.id)) return;
  return requirements[exercise.id].slice();
}

/** Все категории обязательны. Без фильтра допускаются только разобранные варианты. */
export function hasGear(exercise: Exercise | undefined, available?: readonly Gear[]): boolean {
  const required = gearFor(exercise);
  return required !== undefined && (available === undefined || required.every(key => available.includes(key)));
}
