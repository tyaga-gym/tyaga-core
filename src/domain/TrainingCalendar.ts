import { addCalendarDays, daysBetween, isCalendarDate } from "../lib/calendar";
import type { Routine, Workout } from "../lib/types";
import { LaidDupPlan } from "./LaidDupPlan";

export type ScheduledTraining = { routine: Routine; date: string; originalDate: string };
export const MAX_OCCURRENCE_OVERRIDES = 128;

export function calendarWeekday(date: string) {
  return (new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7;
}

/** Date-only schedules. Moves always keep the original occurrence key and phase. */
export class TrainingCalendar {
  private static firstDate(routine: Routine): string | undefined {
    const cycle = routine.eightDayCycle;
    return cycle ? addCalendarDays(cycle.start, cycle.day - 1) : LaidDupPlan.periodizationOf(routine)?.startMonday;
  }

  private static scheduledOn(routine: Routine, date: string): boolean {
    if (!this.activeOn(routine, date)) return false;
    const cycle = routine.eightDayCycle;
    return cycle ? daysBetween(cycle.start, date) % 8 === cycle.day - 1 : routine.days.includes(calendarWeekday(date));
  }

  static activeOn(routine: Routine, date: string): boolean {
    const start = this.firstDate(routine);
    return !start || date >= start;
  }

  static onDate(routines: readonly Routine[], date: string): ScheduledTraining[] {
    if (!isCalendarDate(date)) return [];
    return routines.flatMap((routine) => {
      const overrides = routine.occurrenceOverrides ?? [];
      const originals = overrides
        .filter((o) => o.to === date && this.activeOn(routine, o.from))
        .map((o) => o.from);
      if (this.scheduledOn(routine, date) && !overrides.some((o) => o.from === date))
        originals.push(date);
      return originals.sort().map((originalDate) => ({ routine, date, originalDate }));
    });
  }

  static completed(slot: ScheduledTraining, workouts: readonly Workout[]): Workout | undefined {
    return workouts.find((w) => w.routineId === slot.routine.id && w.programDate === slot.originalDate)
      ?? (slot.originalDate === slot.date
        ? workouts.find((w) => w.routineId === slot.routine.id && w.programDate === undefined && w.date === slot.date)
        : undefined);
  }

  /** The next incomplete occurrence strictly after date, in the same tie order as onDate. */
  static next(routines: readonly Routine[], date: string, workouts: readonly Workout[] = []): ScheduledTraining | undefined {
    if (!isCalendarDate(date)) return undefined;
    const after = addCalendarDays(date, 1);
    let next: ScheduledTraining | undefined;
    const consider = (slot: ScheduledTraining) => {
      if (next && (slot.date > next.date || (slot.date === next.date &&
        (slot.routine !== next.routine || slot.originalDate >= next.originalDate)))) return;
      if (!this.completed(slot, workouts)) next = slot;
    };
    for (const routine of routines) {
      const start = this.firstDate(routine);
      const overrides = routine.occurrenceOverrides ?? [];
      const changed = new Set(overrides.map((o) => o.from));
      for (const { from, to } of overrides)
        if (to && to > date && (!start || from >= start)) consider({ routine, date: to, originalDate: from });
      // Jump to the next matching slot, then advance by a whole period, even after a skip.
      const earliest = start && start > after ? start : after;
      const cycle = routine.eightDayCycle;
      const period = cycle ? 8 : 7;
      const phase = cycle ? daysBetween(cycle.start, earliest) % period : calendarWeekday(earliest);
      for (const day of cycle ? [cycle.day - 1] : routine.days) {
        let candidate = addCalendarDays(earliest, (day - phase + period) % period);
        while (isCalendarDate(candidate) && (!next || candidate <= next.date)) {
          if (!changed.has(candidate)) consider({ routine, date: candidate, originalDate: candidate });
          if (next?.date === candidate) break;
          candidate = addCalendarDays(candidate, period);
        }
      }
    }
    return next;
  }

  /** A moved occurrence keeps its phase; don't stack it against another exposure in deload. */
  static v2DeloadCollision(routines: readonly Routine[], routine: Routine, origin: string, destination: string, workouts: readonly Workout[]): boolean {
    const cycle = LaidDupPlan.cycleOf([...routines], routine);
    const p = LaidDupPlan.cyclePeriodization(cycle) ?? LaidDupPlan.periodizationOf(routine);
    const own = LaidDupPlan.periodizationOf(routine);
    if (p?.version !== "v2" || !own) return false;
    const originWeek = LaidDupPlan.weekOf(p.startMonday, origin);
    const destinationWeek = LaidDupPlan.weekOf(p.startMonday, destination);
    if (originWeek === destinationWeek || !LaidDupPlan.isDeloadWeek(p, destinationWeek) || LaidDupPlan.isDeloadWeek(p, originWeek)) return false;
    const movement = LaidDupPlan.dayLiftExerciseId(own.day, p.substitutions, "v2");
    const same = cycle.filter((r) => r.periodization && LaidDupPlan.dayLiftExerciseId(r.periodization.day, p.substitutions, "v2") === movement);
    if (workouts.some((w) => Math.abs(daysBetween(w.date, destination)) < 2 && same.some((r) => r.id === w.routineId) &&
      (w.programDate ?? w.date) !== origin && w.exercises.some((e) => e.exerciseId === movement && e.sets.some((s) => s.done && !s.warmup)))) return true;
    return [-1, 0, 1].some((d) => this.onDate(same, addCalendarDays(destination, d)).some((s) =>
      (s.routine.id !== routine.id || s.originalDate !== origin) && !this.completed(s, workouts)));
  }

  /** Update one occurrence: null skips it, undefined (or its original day) restores it. */
  static withOverride(
    routine: Routine,
    originalDate: string,
    destination: string | null | undefined,
    workouts: readonly Workout[],
  ): Routine {
    if (!isCalendarDate(originalDate) || (typeof destination === "string" && !isCalendarDate(destination)))
      throw new Error("Проверь дату тренировки");
    const overrides = routine.occurrenceOverrides ?? [];
    const current = overrides.find((o) => o.from === originalDate);
    if (!current && !this.scheduledOn(routine, originalDate))
      throw new Error("Этой тренировки больше нет в плане");
    if (this.completed({ routine, originalDate, date: current?.to ?? originalDate }, workouts))
      throw new Error("Выполненную тренировку нельзя перенести или пропустить");
    const rest = overrides.filter((o) => o.from !== originalDate);
    if (destination !== undefined && destination !== originalDate)
      rest.push({ from: originalDate, to: destination });
    if (rest.length > MAX_OCCURRENCE_OVERRIDES)
      throw new Error("Слишком много разовых правок. Сначала верни одну из тренировок в план.");
    rest.sort((a, b) => a.from.localeCompare(b.from));
    return { ...routine, occurrenceOverrides: rest.length ? rest : undefined };
  }
}
