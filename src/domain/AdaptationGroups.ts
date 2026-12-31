import { addCalendarDays } from "../lib/calendar";
import type { Exercise, Workout } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { MuscleReadiness, READINESS_GROUPS_V2, type MuscleReadinessGroupV2Id, type MuscleReadinessV2Item } from "./MuscleReadiness";

type GroupWindow = { direct: number; indirect: number; hard: number; unknownRir: number; days: number };
export type AdaptationGroup = {
  id: MuscleReadinessGroupV2Id;
  label: string;
  current: GroupWindow;
  previous: GroupWindow;
  loaded: boolean;
};

const counter = () => ({ direct: 0, indirect: 0, hard: 0, unknownRir: 0, days: new Set<string>() });
const totals = (counts: ReturnType<typeof counter>): GroupWindow => ({ ...counts, days: counts.days.size });

/** Две семидневки по датам журнала, независимо от программы. Считаем подходы, а не прирост мышц.
 * Тяжёлые и с неизвестным RIR — подмножества прямых и косвенных подходов, не дополнительный объём. */
export function adaptationGroups(
  workouts: Workout[], today: string, timeZone: string, now: Date, readiness: readonly MuscleReadinessV2Item[],
): AdaptationGroup[] {
  const currentFrom = addCalendarDays(today, -6);
  const facts = new AnalyticsFacts(workouts, { from: addCalendarDays(today, -13), through: today, timeZone, now }).sets();
  const groups = new Map(READINESS_GROUPS_V2.map(({ id }) => [id, { current: counter(), previous: counter() }]));
  const loaded = new Set(readiness.filter(item => item.residualLoadIndex !== null && !item.canTrain).map(item => item.id));
  const periods = new Map<Workout, "current" | "previous" | null>();
  const roles = new Map<Exercise, ReturnType<typeof MuscleReadiness.muscleRolesV2>>();
  for (const { workout, exercise, set } of facts) {
    if (!exercise || set.laidV2?.suppressed) continue;
    // Только после выбора последней редакции. Время окончания может перейти через полночь,
    // но границу между периодами по-прежнему определяет дата тренировки.
    let period = periods.get(workout);
    if (period === undefined) {
      const at = MuscleReadiness.recordedTime(workout, timeZone);
      period = at !== null && at > now.getTime() ? null : workout.date >= currentFrom ? "current" : "previous";
      periods.set(workout, period);
    }
    if (!period) continue;
    let targets = roles.get(exercise);
    if (!targets) {
      targets = MuscleReadiness.muscleRolesV2(exercise);
      roles.set(exercise, targets);
    }
    const hard = AnalyticsFacts.isHard(set);
    const unknownRir = set.rir === null && !AnalyticsFacts.isTimed(set, exercise);
    for (const [id, { dynamic }] of targets) {
      if (!dynamic) continue;
      const counts = groups.get(id)![period];
      if (dynamic === "primary") counts.direct++;
      else counts.indirect++;
      if (hard) counts.hard++;
      if (unknownRir) counts.unknownRir++;
      counts.days.add(workout.date);
    }
  }
  return READINESS_GROUPS_V2.flatMap(({ id, label }) => {
    const { current, previous } = groups.get(id)!;
    if (!current.days.size && !previous.days.size) return [];
    return [{ id, label, current: totals(current), previous: totals(previous), loaded: loaded.has(id) }];
  });
}
