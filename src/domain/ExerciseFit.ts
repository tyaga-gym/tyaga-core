import { ANATOMICAL_MUSCLES } from "../data/muscles";
import type { AnatomicalMuscle, Exercise, ExecutionProfile, WorkoutExercise } from "../lib/types";
import { ExecutionIdentity } from "./ExecutionIdentity";
import type { BiomechanicsProfile } from "./BiomechanicsProfile";
import { JointGuardEngine, type JointPainLog } from "./JointGuardEngine";
import { gearFor, gearNames, hasGear, type Gear } from "./ExerciseGear";
import { fitCue } from "./ExerciseFitCues";
import { MuscleParticipation } from "./MuscleParticipation";
import { recordedTechnique } from "./SetTechnique";
import { resistanceNotes } from "./ResistanceCatalog";
import { arcError, arcSpec, readArc, type FitArc, type FitPeak } from "./FitResistance";

export const limitNames = {
  overhead: "Без рук над головой",
  behind: "Без заведения плеча за корпус",
  supported: "Только с опорой спины или груди",
  floor: "Без тяги с пола",
  squat: "Без приседаний, выпадов и жима ногами",
} as const;
export type FitLimit = keyof typeof limitNames;
export type FitOptions = {
  target?: AnatomicalMuscle;
  broaden?: boolean;
  available?: readonly Gear[];
  limits?: readonly FitLimit[];
  priority?: "any" | "length" | FitPeak;
  arc?: FitArc;
};
export type FitContext = {
  source: Exercise;
  pool: readonly Exercise[];
  excluded?: ReadonlySet<string>;
  profile?: Partial<BiomechanicsProfile>;
  execution?: ExecutionProfile;
  pain?: readonly JointPainLog[];
  nowMs: number;
};

/** Одна явно подписанная строка вместо смешивания углов из нескольких подходов. */
export function fitExecution(entry?: WorkoutExercise) {
  if (!entry) return {};
  const work = entry.sets.filter(s => !s.warmup && !s.droppedBy);
  const completed = work.filter(s => s.done).at(-1);
  const row = completed ?? work[0];
  const execution = ExecutionIdentity.profile(entry, row);
  const sourceNote = row?.execution && Object.keys(row.execution).length
    ? `Техника: ${completed ? "последний отмеченный" : "первый плановый"} рабочий подход №${work.indexOf(row) + 1}.` : undefined;
  return { execution, sourceNote };
}

/** Только анатомические движители; общая зона «спина» или «плечи» недостаточна. */
export function fitTargets(exercise: Exercise, execution?: ExecutionProfile) {
  if (!resistanceNotes(exercise) || exercise.recording.loadMode === "legacy_unspecified") return [];
  return MuscleParticipation.roles(exercise, undefined, recordedTechnique(exercise, execution)).filter(role => role.role === "primary")
    .flatMap(role => ANATOMICAL_MUSCLES.filter(m => m.id === role.muscleId));
}
function matchesTarget(candidate: Exercise, target: AnatomicalMuscle) {
  return fitTargets(candidate).some(m => m.id === target || (target === "pectoralis-major" && m.id.startsWith("pectoralis-")));
}

// Конструктивные признаки каталожного исполнения. Не выводим предел подвижности из пропорций тела.
const support = new Set(["bench", "incline-bar", "incline-db", "close-grip-bench", "flat-db-press", "chest-press-machine",
  "incline-chest-press-machine", "fly-db-flat", "pec-deck-fly", "rear-delt-fly", "row-chest-supported", "hammer-row-machine",
  "shrug-db-incline", "curl-incline-db", "hammer-seated", "ohp", "shoulder-press-machine", "legpress", "hack-squat",
  "leg-extension", "legcurl-seated", "legcurl-prone", "skullcrusher-ez", "calf-legpress"]);
const overhead = new Set(["hanging-leg-raise", "triceps-db", "extension-overhead-cable", "french-press-cable",
  "skullcrusher-ez", "ab-roller", "pullover-cable", "woodchopper-cable", "high-cable-fly"]);
export function matchesLimit(id: string, group: string, limit: FitLimit): boolean {
  switch (limit) {
    case "overhead": return group !== "vert_pull" && group !== "vert_press" && !overhead.has(id);
    case "behind": return !["dip_press", "chest_press", "chest_fly", "horiz_pull", "rear_delt"].includes(group) && id !== "curl-incline-db";
    case "supported": return support.has(id);
    case "floor": return group !== "hinge_floor";
    case "squat": return group !== "knee_dom_bilat" && group !== "knee_dom_unilat";
  }
}

/** Длина относится к выбранной мышце, а не к упражнению целиком. Не подкрепляем её пиком сопротивления. */
function lengthReason(target: AnatomicalMuscle, id: string): string | undefined {
  if (target === "biceps-brachii" && id === "curl-incline-db") return "Плечо за корпусом удлиняет бицепс при том же угле локтя.";
  if (target === "triceps-brachii" && ["triceps-db", "extension-overhead-cable", "french-press-cable"].includes(id)) {
    return "Поднятое плечо удлиняет длинную головку трицепса по сравнению с локтем у бока.";
  }
  if (["biceps-femoris-long", "semimembranosus", "semitendinosus"].includes(target)) {
    if (id === "legcurl-seated") return "При том же угле колена сгибание бедра сохраняет двусуставную мышцу длиннее, чем лёжа.";
    if (id === "deadlift-stiff") return "При том же сгибании бедра более прямое колено удлиняет двусуставные мышцы задней поверхности бедра.";
  }
  if (target === "gastrocnemius" && ["calf-standing", "calf-standing-machine", "calf-legpress"].includes(id)) {
    return "При том же угле стопы почти прямое колено сохраняет икроножную длиннее, чем согнутое.";
  }
}

export type FitCandidate = {
  exercise: Exercise; sameMovement: boolean; gear: readonly Gear[]; cue?: ReturnType<typeof fitCue>;
  length: string; force: string; limit: string; reading?: ReturnType<typeof readArc>;
  reason?: string; matchesPriority: boolean;
};
export type FitResult = {
  items: FitCandidate[]; availableGear: Gear[]; possibleLimits: FitLimit[];
  target?: ReturnType<typeof fitTargets>[number]; current?: ReturnType<typeof readArc>;
  notice?: string; alert?: string; error?: string; restricted: boolean;
};

/** Все запреты и предпочтения по оснащению применяются ДО сортировки. Никогда не снимаем фильтр ради выдачи. */
export function findFits(context: FitContext, options: FitOptions = {}): FitResult {
  const { source, profile = {}, execution, nowMs, pain = [], pool, excluded } = context;
  const target = fitTargets(source, execution).find(m => options.target == null || m.id === options.target);
  const notes = resistanceNotes(source);
  const result: FitResult = { items: [], availableGear: [], possibleLimits: [], target, restricted: false };
  if (!notes || !target) return { ...result, error: "Для этой мышцы и варианта нет редакционных данных." };
  const guard = new JointGuardEngine();
  const severity = JointGuardEngine.activeZoneSeverities(pain, nowMs);
  if (Object.values(severity).includes(3)) return { ...result, alert: "При сильной, острой, ночной или отдающей боли останови нагрузку на эту зону и обратись к врачу. Подбор приостановлен." };
  const seen = new Set([source.id]);
  const gearSet = new Set<Gear>();
  const compatible: { exercise: Exercise; notes: typeof notes; gear: readonly Gear[] }[] = [];
  for (const exercise of pool) {
    if (seen.has(exercise.id) || excluded?.has(exercise.id)) continue;
    const info = resistanceNotes(exercise);
    if (!info || (!options.broaden && info.group !== notes.group) || !matchesTarget(exercise, target.id)) continue;
    const gear = gearFor(exercise);
    if (!gear) continue;
    seen.add(exercise.id);
    if (pain.length && guard.evaluateExerciseSafety(exercise.id, pain, profile.longLevers === true, nowMs).action !== "allow") {
      result.restricted = true;
      continue;
    }
    compatible.push({ exercise, notes: info, gear });
    for (const key of gear) gearSet.add(key);
  }
  result.availableGear = (Object.keys(gearNames) as Gear[]).filter(key => gearSet.has(key));
  result.possibleLimits = (Object.keys(limitNames) as FitLimit[]).filter(key => options.limits?.includes(key)
    || (compatible.some(({ exercise, notes }) => !matchesLimit(exercise.id, notes.group, key))
      && (key !== "supported" || compatible.some(({ exercise, notes }) => matchesLimit(exercise.id, notes.group, key)))));
  const spec = arcSpec(source, execution);
  const arc = options.arc ?? spec?.initial;
  const priority = options.priority ?? "any";
  const wantsPeak = priority !== "any" && priority !== "length";
  if (spec && arc) {
    const problem = arcError(spec, arc);
    if (problem) return { ...result, error: problem };
    if (!pain.length || guard.evaluateExerciseSafety(source.id, pain, profile.longLevers === true, nowMs).action === "allow") {
      result.current = readArc(source, spec, arc, profile.measurements);
    }
  } else if (wantsPeak) return { ...result, error: "Нет общей угловой шкалы для сравнения пиков этих движений." };

  const ranked: { item: FitCandidate; overlap: number }[] = [];
  const sourceMuscles = new Set(fitTargets(source, execution).map(m => m.id));
  for (const { exercise, notes: info, gear } of compatible) {
    if (!hasGear(exercise, options.available) || options.limits?.some(key => !matchesLimit(exercise.id, info.group, key))) continue;
    const sameMovement = info.group === notes.group;
    const reading = spec && arc && sameMovement ? readArc(exercise, spec, arc, profile.measurements) : undefined;
    const reason = lengthReason(target.id, exercise.id);
    const matchesPriority = priority === "any" || (priority === "length" ? !!reason : reading?.peak === priority);
    // Техника исходного упражнения никогда не присваивается кандидату.
    const cue = fitCue(exercise, profile);
    const item: FitCandidate = { exercise, sameMovement, gear, reading, cue, matchesPriority,
      length: info.length, force: info.force, limit: info.limit, reason: priority === "length" ? reason : undefined };
    ranked.push({ item, overlap: fitTargets(exercise).filter(m => sourceMuscles.has(m.id)).length });
  }
  // Сначала явный приоритет, затем то же движение, особенность опоры и совпадение остальных движителей.
  // Не используем проценты «пригодности», гипотетический рабочий вес или оценки роста мышц.
  ranked.sort((a, b) => Number(b.item.matchesPriority) - Number(a.item.matchesPriority)
    || Number(b.item.sameMovement) - Number(a.item.sameMovement)
    || Number(!!b.item.cue?.advantage) - Number(!!a.item.cue?.advantage)
    || b.overlap - a.overlap || a.item.exercise.name.localeCompare(b.item.exercise.name, "ru")
    || a.item.exercise.id.localeCompare(b.item.exercise.id, "en"));
  result.items = ranked.map(r => r.item);
  if (!ranked.length) {
    result.notice = !compatible.length ? "Других подходящих вариантов нет. Проверь фильтры или разреши другое движение для той же мышцы."
      : "Нет варианта с выбранным инвентарём и ограничениями движения. Условия не изменены.";
  } else if (!result.items.some(item => item.matchesPriority)) {
    result.notice = priority === "length" ? "Не могу выделить вариант с большей длиной именно этой мышцы. Ниже — другие варианты без такого преимущества."
      : "Нет подтверждённого совпадения по пику. Ниже — другие варианты для выбранной мышцы.";
  }
  return result;
}
