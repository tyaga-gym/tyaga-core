import { addCalendarDays, calendarWeek, daysBetween } from "../lib/calendar";
import { MUSCLES } from "../data/muscles";
import { adaptationJournal } from "./AdaptationHistory";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { regularSession, regularSet } from "./ExerciseResults";
import type { ReviewInput } from "./ProgramReview";
import { SetCompleteness } from "./SetCompleteness";
import { targetVolumeRoles } from "./TargetVolumeRoles";
import { VolumeLandmarksCalculator } from "./VolumeLandmarks";

function block() {
  return { direct: 0, indirect: 0, units: 0, hard: 0, failure: 0, unknown: 0, special: false };
}
export type WeekLoad = ReturnType<typeof block>;

/** Четыре завершённые недели по дате записи. Скользящие 7 дней перекрываются с ними:
 * это только проверка свежей нагрузки перед прибавкой, не пятая неделя. */
export function volumeHistory(input: ReviewInput, today: string) {
  const { timeZone, nowMs } = input;
  const now = new Date(nowMs);
  const monday = calendarWeek(today).from;
  const from = addCalendarDays(monday, -28);
  const recentFrom = addCalendarDays(today, -6);
  const dates = Array.from({ length: 4 }, (_, i) => calendarWeek(addCalendarDays(from, i * 7)));
  const journal = adaptationJournal(input.workouts, today, timeZone, now, from);
  const facts = new AnalyticsFacts(journal, { from, through: today, now, timeZone }).sets();
  const loads = new Map(MUSCLES.map(m => [m.id, { weeks: dates.map(block), recent: block() }]));
  const trainedToday = new Set<string>();
  for (const { workout, entry, exercise, set } of facts) {
    if (!exercise || set.laidV2?.suppressed || SetCompleteness.missing(exercise, set)) continue;
    if (workout.date === today && workout.routineId) trainedToday.add(workout.routineId);
    const week = Math.floor(daysBetween(from, workout.date) / 7);
    const { primary, secondary } = targetVolumeRoles(exercise);
    const hard = AnalyticsFacts.isHard(set);
    const special = !regularSession(workout) || !regularSet(set) || !!set.laidV2?.plan || !!entry.supersetId;
    for (const muscle of [...primary, ...secondary]) {
      const load = loads.get(muscle)!;
      const direct = primary.includes(muscle);
      // Те же единицы, что у недельных ориентиров. RIR — характеристика этих же подходов.
      const add = (value: WeekLoad) => {
        if (direct) value.direct++; else value.indirect++;
        value.units += direct ? 1 : 0.5;
        if (hard) value.hard += direct ? 1 : 0.5;
        if (set.rir === null) value.unknown++;
        if (set.rir === 0) value.failure++;
        value.special ||= special;
      };
      if (week < dates.length) add(load.weeks[week]);
      if (workout.date >= recentFrom) add(load.recent);
    }
  }
  const groups = MUSCLES.map(({ id, name }) => {
    const { weeks, recent } = loads.get(id)!;
    const prior = weeks.slice(0, 3);
    const { weeklyBaseline, baselineWeeks } = VolumeLandmarksCalculator.baseline(prior.map(w => w.units));
    const hardBaseline = weeklyBaseline === null || prior.some(w => w.unknown) ? null : prior.reduce((n, w) => n + w.hard, 0) / 3;
    return { id, name, weeks, recent, weeklyBaseline, baselineWeeks, hardBaseline };
  });
  return { dates, groups, trainedToday };
}
export type VolumeHistoryGroup = ReturnType<typeof volumeHistory>["groups"][number];
