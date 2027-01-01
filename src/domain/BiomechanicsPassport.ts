import { addCalendarDays, localDate } from "../lib/calendar";
import type { Workout, WorkoutExercise } from "../lib/types";
import { adaptationJournal } from "./AdaptationHistory";
import { personalArmGuide, type ArmProfile } from "./ArmGuide";
import { loggedDeload } from "./BlockCalendar";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { exerciseResults } from "./ExerciseResults";
import { floorAngle, leverMovement, sideProjection } from "./LeverGuide";
import { formatCm, leverFields, measuredShoulderWidth, normalizeLeverMeasurements, type LeverMeasurements } from "./LeverMeasurements";
import { lowerKind } from "./LowerBodyTechnique";
import { phaseObservations } from "./PhaseHistory";
import { phaseInput } from "./PhaseMovement";
import { supportsGripWidth, upperKind, upperTechnique } from "./UpperBodyTechnique";

type Field = keyof LeverMeasurements;
const pairs = [
  ["Бедро и голень", "femurCm", "tibiaCm"],
  ["Сегменты руки", "upperArmCm", "forearmCm"],
  ["Корпус и рука", "torsoCm", "armCm"],
  ["Колено к стене", "ankleLeftCm", "ankleRightCm"],
] as const satisfies readonly [string, Field, Field][];

function comparison(key: Field, a: number, b: number) {
  const diff = formatCm(Math.abs(a - b));
  if (key === "ankleLeftCm") return a === b ? "Одинаково с обеих сторон" : `${a < b ? "Слева" : "Справа"} на ${diff} меньше`;
  if (key === "femurCm") return `Бедро / голень · ${(a / b).toFixed(2).replace(".", ",")}`;
  if (key === "upperArmCm") return `До запястья на прямой руке ≈ ${formatCm(a + b)}`;
  return a === b ? "Длины равны" : `Рука на ${diff} ${b > a ? "длиннее" : "короче"} корпуса`;
}

/** Не восстанавливаем пробелы по росту, сумме сегментов или флагу длинных рычагов. */
export function passportMeasures({ measurements, biacromialCm }: ArmProfile) {
  const m = normalizeLeverMeasurements(measurements) ?? {};
  const width = measuredShoulderWidth(biacromialCm);
  const groups = pairs.flatMap(([title, first, second]) => {
    const a = m[first], b = m[second];
    if (a == null && b == null) return [];
    const note = a != null && b != null ? comparison(first, a, b) : `Для сравнения добавь «${leverFields[a == null ? first : second].label}»`;
    const fields = [first, second].map(key => ({ key, label: leverFields[key].label.split(" · ").at(-1)!, cm: m[key] }));
    return [{ title, fields, note }];
  });
  return { measurements: m, biacromialCm: width, groups, count: Object.keys(m).length + Number(width !== null) };
}

type Measures = ReturnType<typeof passportMeasures>;
type Model = {
  text?: string; limit?: string; missing?: string;
  arm?: NonNullable<ReturnType<typeof personalArmGuide>>["model"];
};

// Наклон берём только из конкретного варианта, не из типичной техники каталога.
function projection(entry: WorkoutExercise, profile: Measures): Model | undefined {
  const { exerciseId: id, execution: p = {} } = entry;
  const upper = upperKind(id);
  if (upper) {
    const t = upperTechnique(id, p);
    const grip = supportsGripWidth(id);
    const m = profile.measurements;
    const hasArm = m.upperArmCm != null && m.forearmCm != null;
    const guide = personalArmGuide(id, p, { ...profile, measurements: hasArm && t?.elbowFlexionDeg != null ? m : undefined });
    const missing = grip && t?.gripWidthCm != null && profile.biacromialCm == null ? "Для сравнения с хватом добавь ширину плеч."
      : grip && profile.biacromialCm != null && t?.gripWidthCm == null ? "Для сравнения с плечами запиши ширину хвата в технике подхода."
      : hasArm && t?.elbowFlexionDeg == null ? `Для расчёта расстояния до запястья запиши сгибание локтя ${upper === "press" ? "внизу жима" : "в конце тяги"}.`
      : !hasArm ? "Для расчёта расстояния до запястья нужны длины плеча и предплечья одной руки." : undefined;
    const gripKnown = t?.gripWidthCm != null && profile.biacromialCm != null;
    const limit = guide && (gripKnown ? `Смещение кистей рассчитано для симметричного хвата. ${guide.explanation}` : guide.explanation);
    return { text: guide?.cue, limit, arm: guide?.model, missing };
  }
  const kind = leverMovement(id);
  if (kind !== "squat" && kind !== "rdl") return;
  const { torsoCm, armCm } = profile.measurements;
  if (torsoCm == null) return { missing: "Для вида сбоку добавь длину корпуса." };
  const angle = floorAngle(p.torsoAngle);
  if (angle == null) return { missing: "В технике подхода укажи угол корпуса к полу в нижней точке, от 0 до 90°." };
  const side = sideProjection(profile.measurements, angle)!;
  if (kind === "rdl") {
    if (armCm == null) return { missing: "Для оценки высоты хвата измерь прямую руку до центра хвата, а не до запястья." };
    const drop = side.gripBelowHipCm!;
    const at = drop === 0 ? "на уровне таза" : `на ${formatCm(Math.abs(drop))} ${drop > 0 ? "ниже" : "выше"} таза`;
    return { text: `При ${angle}° к полу хват примерно ${at}.`, limit: "Если рука прямая и вертикальная. Это не цель по глубине наклона." };
  }
  const ahead = side.shoulderAheadCm;
  return { text: `При ${angle}° к полу плечо примерно ${ahead ? `на ${formatCm(ahead)} впереди таза` : "над тазом"}.`,
    limit: "Вид сбоку, от таза до плеча. Это не положение грифа и не нагрузка на спину." };
}

type Options = { today: string; timeZone: string; now: Date };

/** Отчёт не сохраняется в тренировке. Техника — из журнала, проекции — по сегодняшним замерам. */
export function biomechanicsPassport(workouts: Workout[], profile: ArmProfile, { today, timeZone, now }: Options) {
  const local = localDate(now, timeZone);
  const through = today < local ? today : local;
  const from = addCalendarDays(through, -83);
  const body = passportMeasures(profile);
  const journal = adaptationJournal(workouts, through, timeZone, now, from).filter(w => !loggedDeload(w));
  const seriesList = exerciseResults(journal, { now, timeZone, through, includeSet: (entry, set) => !!phaseInput(entry, set) });
  const movements = seriesList.flatMap(series => {
    const { entry, key, name, top } = series;
    const sample = entry.sets[0];
    const observation = phaseObservations(series, through);
    const model = projection(entry, body);
    const technique = [ExecutionIdentity.describe(entry), !entry.machineInstanceId && entry.equipmentNote].filter(Boolean).join(" · ");
    if (!model && !observation && !technique) return [];
    const kind = lowerKind(entry.exerciseId);
    const ankles = (kind === "squat" || kind === "legPress") && body.groups.find(g => g.fields[0].key === "ankleLeftCm");
    const repeat = observation?.repeat;
    return [{ key, name, entry, technique, model, observation,
      recurring: !!repeat && repeat.phase !== "even",
      ankleNote: ankles ? ankles.note : undefined,
      dates: new Set(top.map(v => v.workout.date)).size,
      source: { workout: top.at(-1)!.workout, setId: sample.id },
    }];
  });
  // Внутри группы сохраняем порядок журнала: последние записи первыми.
  const priority = (row: typeof movements[number]) => row.recurring ? 3 : row.observation?.marked ? 2 : row.model?.text ? 1 : 0;
  movements.sort((a, b) => priority(b) - priority(a));
  return { body, movements, from, through, recurring: movements.filter(m => m.recurring).length };
}

export type PassportMovement = ReturnType<typeof biomechanicsPassport>["movements"][number];
