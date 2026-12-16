import { addCalendarDays } from "../lib/calendar";
import { LaidDupPlan, type LaidDay, type LaidLift, type LaidSubstitutions } from "./LaidDupPlan";
import { V2_LIFT_BY_SLOT } from "./LaidV2Progression";

/** A new cycle only. No pending stages, past visits or hypothetical future adaptations. */
export type StartCalendar = {
  startMonday: string; today: string; weekdays: Record<LaidDay, number>;
  substitutions?: LaidSubstitutions; accountId?: string;
};

export function startPreview(lift: LaidLift, current: number | null, suggested: number | null, calendar: StartCalendar) {
  const { startMonday, today, weekdays, substitutions, accountId } = calendar;
  const first = current ?? suggested;
  if (first === null) return [];
  const rows = [];
  const days = LaidDupPlan.DAYS.filter(day => V2_LIFT_BY_SLOT[day] === lift).sort((a,b) => weekdays[a] - weekdays[b]);
  // The first week may already be partly in the past. A weekly lift then needs weeks 2 and 3.
  for (let raw = 0; raw < 3; raw++) {
    for (const day of days) {
      const date = addCalendarDays(startMonday, raw * 7 + weekdays[day]);
      if (date < today) continue;
      // day() reads only the max for the requested slot. Use the normal inventory rounding path.
      const at = (tm: number) => LaidDupPlan.day(day, raw, { squat: tm, bench: tm, deadlift: tm, ohp: tm },
        { version: "v2", substitutions, accountId });
      const plan = at(first);
      if (plan.prescriptionMode !== "percent_1rm" || plan.lift !== lift) return [];
      const alternative = suggested !== null && suggested !== first ? at(suggested) : null;
      rows.push({ date, plan, alternative });
      if (rows.length === 2) return rows;
    }
  }
  return rows;
}
