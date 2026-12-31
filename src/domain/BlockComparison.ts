import { daysBetween, type DateWindow } from "../lib/calendar";
import type { Workout } from "../lib/types";
import { DeloadEngine } from "./DeloadEngine";
import type { BlockLength } from "./Mesocycle";
import { fades, linked, resultChange, type MovementLog, type ResponseHistory, type ResultChange } from "./ResponseHistory";

type Week = ResponseHistory["weeks"][number];
export type PeriodChoice = "deload" | BlockLength;
function dates(weeks: Week[]): DateWindow {
  return { from: weeks[0].from, through: weeks.at(-1)!.through };
}
function windowPair(weeks: Week[], end: number, length: BlockLength, gap: number) {
  const previous = weeks.slice(end - 2 * length - gap, end - length - gap);
  const recent = weeks.slice(end - length, end);
  return { length, previous: dates(previous), recent: dates(recent),
    complete: [...previous, ...recent].every(w => w.work && !w.easy) };
}

/** Предпросмотр будущего блока не сохраняется. Ориентиры прошлого — только отмеченные
 * разгрузки. В отсутствие отметок честно сравниваем равные отрезки, а не «найденные» циклы. */
function beforeDeloads(weeks: Week[]) {
  const ends = weeks.flatMap((w, i) => w.easy ? [i] : []).slice(-2);
  if (ends.length < 2 || ends.some(i => weeks[i].work)) return;
  const length = ends[1] - ends[0] - 1;
  if ((length !== 3 && length !== 4 && length !== 5) || ends[0] < length) return;
  const pair = windowPair(weeks, ends[1], length, 1);
  return pair.complete ? pair : undefined;
}

function within(row: MovementLog, period: DateWindow, length: number) {
  const attempts = row.attempts.filter(a => a.date >= period.from && a.date <= period.through);
  const visits = attempts.flatMap(a => a.visit ?? []);
  if (visits.length !== attempts.length || visits.length < length ||
    new Set(visits.map(v => Math.floor(daysBetween(period.from, v.workout.date) / 7))).size !== length ||
    visits.some((v, i) => i && !linked(visits[i - 1], v)) ||
    daysBetween(visits[0].workout.date, visits.at(-1)!.workout.date) < 14) return;
  // При трёх датах обе последние должны подтвердить сдвиг к первой. В более длинной
  // серии обе проверяются против обеих начальных, а не против худшей тренировки.
  const start = visits.slice(0, visits.length === 3 ? 1 : 2);
  const changes = start.flatMap(a => visits.slice(-2).map(b => resultChange(a, b, row.assisted)));
  const outcome: ResultChange = changes.every(c => c === changes[0]) ? changes[0] : "mixed";
  return { visits, outcome, count: visits[0].sets.length };
}

type Run = NonNullable<ReturnType<typeof within>>;
function metrics(runs: Run[], period: DateWindow, timeZone: string, now: Date) {
  const visits = runs.flatMap(r => r.visits);
  const sets = visits.flatMap(v => v.sets);
  // Обе кривые начинаются с нулевой базы и относятся только к общим упражнениям.
  // Не переносим в прошлое сегодняшнее питание, самочувствие или профиль.
  const restricted = new Map<Workout, Workout>();
  for (const v of visits) {
    const w = v.workout;
    const entry = w.exercises.find(e => e.sets.some(s => s.id === v.sets[0].id))!;
    if (!restricted.has(w)) restricted.set(w, { ...w, exercises: [] });
    restricted.get(w)!.exercises.push({ ...entry, sets: v.sets });
  }
  const local = runs.length ? DeloadEngine.evaluateV2([...restricted.values()], { today: period.through, timeZone, now }).ewmaLocal : null;
  return { ...period, gains: runs.filter(r => r.outcome === "gain").length, losses: runs.filter(r => r.outcome === "loss").length,
    strain: runs.filter(r => r.outcome === "strain").length,
    sets: sets.length, close: sets.filter(s => s.rir! <= 1).length, failures: sets.filter(s => s.rir === 0).length,
    visits: visits.length, fades: visits.filter(fades).length, local };
}

type Metrics = ReturnType<typeof metrics>;
function verdict(a: Metrics, b: Metrics) {
  if (a.local == null || b.local == null) return "Нет общих серий с достаточными данными для сравнения.";
  const more = b.gains > a.gains && b.losses <= a.losses;
  const cost = [b.local - a.local, b.strain - a.strain, b.close * a.sets - a.close * b.sets,
    b.failures * a.sets - a.failures * b.sets, b.fades - a.fades];
  if (more && cost.every(d => d <= 0)) return "Рост в большем числе движений. Индекс нагрузки и признаки утомления не выросли.";
  if (more) return "Рост в большем числе движений, но вырос и хотя бы один показатель нагрузки. Проверь, что изменилось.";
  if (b.gains === a.gains && b.losses === a.losses && cost.every(d => d <= 0) && cost.some(d => d < 0)) {
    return "Столько же движений с ростом и спадом при более низкой нагрузке по части показателей.";
  }
  if (b.gains <= a.gains && b.losses >= a.losses && cost.some(d => d > 0) && cost.every(d => d >= 0)) {
    return "Нагрузка по части показателей выросла, а движений с прогрессом не стало больше.";
  }
  return "Явного преимущества одного периода нет. Сверь изменения отдельных упражнений.";
}

export function compareBlocks(history: ResponseHistory, timeZone: string, now: Date, selected?: PeriodChoice) {
  const marked = beforeDeloads(history.weeks);
  const choice = selected === undefined || selected === "deload" ? (marked ? "deload" : 4) : selected;
  const pair = choice === "deload" ? marked! : windowPair(history.weeks, history.weeks.length, choice, 0);
  const common = !pair.complete ? [] : history.movements.flatMap(row => {
    const a = within(row, pair.previous, pair.length), b = within(row, pair.recent, pair.length);
    if (!a || !b || a.visits.length !== b.visits.length) return [];
    if (a.visits.some((v, i) => Math.abs(daysBetween(pair.previous.from, v.workout.date) -
      daysBetween(pair.recent.from, b.visits[i].workout.date)) > 2)) return [];
    return [{ name: row.name, day: row.day, a, b }];
  });
  const previous = metrics(common.map(m => m.a), pair.previous, timeZone, now);
  const recent = metrics(common.map(m => m.b), pair.recent, timeZone, now);
  const summary = pair.complete ? verdict(previous, recent) : "Есть неделя без записей или с разгрузкой. Не считаем её обычной неделей и не заполняем пропуск нулями.";
  return { choice, marked: !!marked, length: pair.length, previous, recent, summary,
    common: common.map(({ day, name, a, b }) => ({ day, name, previous: a.outcome, recent: b.outcome,
      before: a.count, after: b.count, visits: b.visits.length })) };
}
export type BlockComparison = ReturnType<typeof compareBlocks>;
