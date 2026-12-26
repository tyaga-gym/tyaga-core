import { addCalendarDays, calendarWeek, daysBetween, isCalendarDate, type DateWindow } from "../lib/calendar";
import type { Workout } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";
import type { WeakLinkSource } from "./WeakLinkAnalyzer";

export type CalendarPeriod = "week" | "month";
export type CalendarDay = {
  date: string;
  sets: number;
  sessions: { source: WeakLinkSource; sets: number }[];
};

// Дата журнала — не момент создания записи. Дни и границы не зависят от пояса браузера и перехода на летнее время.
function periodOf(date: string, period: CalendarPeriod): DateWindow {
  if (period === "week") return calendarWeek(date);
  const from = date.slice(0, 7) + "-01";
  const end = new Date(from + "T12:00:00Z");
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return { from, through: end.toISOString().slice(0, 10) };
}

function totals(days: CalendarDay[]) {
  const active = days.filter(day => day.sets > 0);
  return {
    from: days[0].date, through: days.at(-1)!.date, days: days.length, activeDays: active.length,
    workouts: active.reduce((sum, day) => sum + day.sessions.length, 0),
    sets: active.reduce((sum, day) => sum + day.sets, 0),
  };
}

export function progressCalendar(workouts: Workout[], options: {
  today: string; timeZone: string; period: CalendarPeriod; anchor?: string;
}) {
  const { today, timeZone, period, anchor = today } = options;
  if (!isCalendarDate(today) || !isCalendarDate(anchor)) throw new RangeError("Некорректная дата календаря");
  const window = periodOf(anchor > today ? today : anchor, period);
  const previous = periodOf(addCalendarDays(window.from, -1), period);
  const partial = today < window.through;
  const through = partial ? today : window.through;
  // Граница уже вычислена в поясе журнала вызывающим кодом. Не отсекаем её повторно по системным часам.
  const facts = new AnalyticsFacts(workouts, { from: previous.from, through, timeZone, includeFuture: true });
  const sessions = new Map<string, CalendarDay["sessions"][number]>();
  for (const { workout, set } of facts.sets()) {
    const found = sessions.get(workout.id);
    if (found) found.sets++;
    else sessions.set(workout.id, { source: { workout, setId: set.id }, sets: 1 });
  }
  const days: CalendarDay[] = Array.from({ length: daysBetween(previous.from, window.through) + 1 }, (_, index) => ({
    date: addCalendarDays(previous.from, index), sessions: [], sets: 0,
  }));
  for (const session of sessions.values()) {
    const day = days[daysBetween(previous.from, session.source.workout.date)];
    day.sessions.push(session);
    day.sets += session.sets;
  }
  const split = daysBetween(previous.from, window.from);
  const calendar = days.slice(split);
  const observed = calendar.slice(0, daysBetween(window.from, through) + 1);
  const weeks = new Set<string>();
  let best: CalendarDay | undefined;
  for (const day of observed) {
    if (!day.sets) continue;
    day.sessions.sort(({ source: a }, { source: b }) =>
      (Date.parse(a.workout.createdAt ?? "") || 0) - (Date.parse(b.workout.createdAt ?? "") || 0) || a.workout.id.localeCompare(b.workout.id));
    weeks.add(calendarWeek(day.date).from);
    if (!best || day.sets >= best.sets) best = day;
  }
  // Для незаконченного периода берём одинаковое число дней с начала обоих периодов.
  // Например, 30 марта после февраля сравнимы только 1–28 (или 1–29), но в сводке видны все 30 дней.
  const length = partial ? Math.min(observed.length, split) : undefined;
  const firstWeekday = daysBetween(calendarWeek(window.from).from, window.from);
  return {
    window, partial, calendar, firstWeekday, best, current: totals(observed),
    activeWeeks: weeks.size, elapsedWeeks: Math.ceil((firstWeekday + observed.length) / 7),
    comparison: { before: totals(days.slice(0, length ?? split)), after: totals(observed.slice(0, length)) },
    back: previous.through, next: window.through < today ? addCalendarDays(window.through, 1) : null,
  };
}
