import { addCalendarDays, calendarWeek, daysBetween } from "../lib/calendar";
import type { Workout } from "../lib/types";
import { adaptationJournal } from "./AdaptationHistory";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { DeloadEngine } from "./DeloadEngine";
import { regularSession, regularSet } from "./ExerciseResults";
import type { ReviewInput } from "./ProgramReview";
import { workRows } from "./ReviewEvidence";
import { reviewSchedule } from "./ReviewSchedule";
import { SetCompleteness } from "./SetCompleteness";
import { TrainingCalendar } from "./TrainingCalendar";

export function loggedDeload(workout: Workout) {
  return DeloadEngine.isDeloadName(workout.name) || /\(разгрузка\)/i.test(workout.name) ||
    /разгрузочная неделя|активная разгрузка DUP v2/i.test(workout.notes);
}

function record(from: string) {
  return { ...calendarWeek(from), sessions: 0, sets: 0, ordinary: 0, unknown: 0, easy: false, last: "" };
}
export type BlockRecord = ReturnType<typeof record>;

/** Недели блока — пн–вс в поясе профиля. Возраст оцениваем по фактам дней
 * этого расписания, не по всем упражнениям с тем же названием и не по числу слотов. */
export function blockCalendar(input: ReviewInput, today: string) {
  const { timeZone, nowMs } = input;
  const now = new Date(nowMs);
  const monday = calendarWeek(today).from;
  const from = addCalendarDays(monday, -35);
  const fullHistory = input.routines.some(r => r.cycle || r.periodization);
  const journal = adaptationJournal(input.workouts, today, timeZone, now, fullHistory ? "" : from);
  const facts = new AnalyticsFacts(journal, { through: today, now, timeZone }).sets().filter(({ exercise, set }) =>
    exercise && !set.laidV2?.suppressed && !SetCompleteness.missing(exercise, set));
  const completed = [...new Set(facts.map(f => f.workout))];
  // В дальних неделях нет вымышленных результатов. Цикл может зависеть от самой первой записи.
  const { slots, warnings } = reviewSchedule(input.routines, monday, completed, 7);
  const ids = new Set(slots.map(s => s.routine.id));
  const records = Array.from({ length: 6 }, (_, i) => record(addCalendarDays(from, i * 7)));
  const counted = new Set<Workout>();
  for (const { workout, set, exercise } of facts) {
    if (!workout.routineId || !ids.has(workout.routineId) || workout.date < from) continue;
    const w = records[Math.floor(daysBetween(from, workout.date) / 7)];
    if (!counted.has(workout)) {
      counted.add(workout);
      w.sessions++;
      if (loggedDeload(workout)) w.easy = true;
    }
    w.sets++;
    if (w.last < workout.date) w.last = workout.date;
    if (set.rir === null && !AnalyticsFacts.isTimed(set, exercise)) w.unknown++;
    if (regularSession(workout) && regularSet(set) && !set.laidV2?.plan) w.ordinary++;
    if (set.laidV2?.plan?.mode === "deload") w.easy = true;
  }
  const past = records.slice(0, -1);
  const current = records[5];
  let consecutive = 0;
  for (const w of [...past].reverse()) {
    if (!w.ordinary || w.easy) break;
    consecutive++;
  }
  const schedule = Array.from({ length: 7 }, (_, i) => {
    const window = calendarWeek(addCalendarDays(monday, i * 7));
    const sessions = slots.filter(s => s.date >= window.from && s.date <= window.through).flatMap(s => {
      const counts = s.routine.exercises.map(e => workRows(e).length).filter(Boolean);
      if (!counts.length) return [];
      const logged = !!TrainingCalendar.completed(s, completed);
      return [{ day: s.routine.name, date: s.date, originalDate: s.originalDate, locked: s.protected,
        deload: !!s.deload, logged, pending: !logged && s.date >= today, counts,
        sets: counts.reduce((sum, n) => sum + n, 0) }];
    });
    return { ...window, sessions, sets: sessions.reduce((n, s) => n + s.sets, 0),
      pending: sessions.reduce((n, s) => n + (s.pending ? s.sets : 0), 0) };
  });
  return { past, current, consecutive, schedule, warnings };
}
export type BlockCalendar = ReturnType<typeof blockCalendar>;
