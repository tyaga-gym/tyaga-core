import { daysBetween, isCalendarDate } from "../lib/calendar";

export type TrialChange =
  | { kind: "weight"; load: number; reps: number }
  | { kind: "reps"; set: number; reps: number }
  | { kind: "add" | "reduce" }
  | { kind: "rest"; seconds: number };
export type TrialSlot = { date: string; original: string };
// Храним только выбор. Оценки, сведения о самочувствии, профиль, техника, масса и заметки
// сюда не попадают. Смена редакции исходного занятия отменяет сопоставимость.
export type CoachTrial = {
  at: number; chosen: string; routine: string; exercise: string; base: string; baseDate: string; revision: number;
  first: TrialSlot; check: TrialSlot; count: number; min: number; max: number; change: TrialChange;
};
export const memoryDays = 112;
export const trialLimit = 40;
const int = (x: number, min: number, max: number) => Number.isSafeInteger(x) && x >= min && x <= max;
const date = (x: unknown): x is string => typeof x === "string" && isCalendarDate(x);
const gap = (a: string, b: string) => int(daysBetween(a, b), 2, 13);
const slot = (v: TrialSlot) => v && date(v.date) && date(v.original);
function parse(raw: unknown): CoachTrial | null {
  if (!raw || typeof raw !== "object") return null;
  const { at, chosen, routine, exercise, base, baseDate, revision, first, check, count, min, max, change } = raw as CoachTrial;
  if (![routine, exercise, base].every(x => typeof x === "string" && x.trim().length && x.length <= 256) ||
    !date(chosen) || !date(baseDate) || !int(at, 1, 8640000000000000) || !int(revision, 0, Number.MAX_SAFE_INTEGER) ||
    !slot(first) || !slot(check) || first.original === check.original || !gap(baseDate, first.date) || !gap(first.date, check.date) ||
    baseDate > chosen || !int(daysBetween(chosen, first.date), 0, 6) || !int(count, 1, 20) || !int(min, 1, 200) || !int(max, min, 200) || !change) return null;
  const common = { at, chosen, routine, exercise, base, baseDate, revision, count, min, max,
    first: { date: first.date, original: first.original }, check: { date: check.date, original: check.original } };
  const { kind } = change;
  if (kind === "weight" && Number.isFinite(change.load) && change.load >= 0 && change.load <= 1000 && change.reps === min)
    return { ...common, change: { kind, load: change.load, reps: change.reps } };
  if (kind === "reps" && int(change.set, 1, count) && int(change.reps, min, max))
    return { ...common, change: { kind, set: change.set, reps: change.reps } };
  if (kind === "rest" && count > 1 && int(change.seconds, 45, 240) && change.seconds % 15 === 0)
    return { ...common, change: { kind, seconds: change.seconds } };
  if ((kind === "add" && count < 20) || (kind === "reduce" && count > 1)) return { ...common, change: { kind } };
  return null;
}

/** Одна дата проверки не становится двумя наблюдениями, даже при повторном нажатии или импорте. */
export function parseTrials(values: unknown): CoachTrial[] | null {
  if (!Array.isArray(values) || values.length > trialLimit) return null;
  const result: CoachTrial[] = [];
  for (const raw of values) {
    const t = parse(raw);
    if (!t || result.some(p => p.at === t.at || p.routine === t.routine && p.exercise === t.exercise &&
      p.first.date <= t.check.date && t.first.date <= p.check.date)) return null;
    result.push(t);
  }
  return result.sort((a, b) => b.at - a.at);
}
