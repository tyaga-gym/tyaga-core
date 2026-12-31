import { daysBetween } from "../lib/calendar";
import { compareBlocks, type PeriodChoice } from "./BlockComparison";
import type { SetVisit } from "./ExerciseResults";
import type { ProgramReview, ReviewInput } from "./ProgramReview";
import { fades, linked, responseHistory, resultChange, type MovementLog, type ResultChange } from "./ResponseHistory";

function sample(v: SetVisit) {
  return { date: v.workout.date, load: v.load, reps: v.sets.map(s => s.reps), reserve: v.sets.map(s => s.rir!), fade: fades(v) };
}
type Pair = { before: ReturnType<typeof sample>; after: ReturnType<typeof sample>; count: number; days: number; outcome: ResultChange };
function pair(a: SetVisit, b: SetVisit, assisted: boolean): Pair {
  return { before: sample(a), after: sample(b), count: a.sets.length,
    days: daysBetween(a.workout.date, b.workout.date), outcome: resultChange(a, b, assisted) };
}

/** От новых дат назад. Каждое занятие даёт максимум один голос, включая границу
 * смены объёма. Разные числа подходов друг с другом не сравниваются. */
function observations({ attempts, assisted }: MovementLog) {
  const pairs: Pair[] = [];
  for (let i = attempts.length - 1; i > 0; i--) {
    const a = attempts[i - 1].visit, b = attempts[i].visit;
    if (!a || !b || !linked(a, b)) continue;
    pairs.push(pair(a, b, assisted));
    i--;
  }
  // Контроль остальных соседних переходов не добавляет голосов. Например, чередование
  // 8→10, 8→10, 8→10 не доказывает устойчивый рост: между парами два спада.
  const between = new Set(pairs.map(p => p.after.date));
  const reversals = attempts.slice(1).flatMap(({ date, visit: b }, i) => {
    const a = attempts[i].visit;
    if (!a || !b || between.has(date) || !linked(a, b)) return [];
    return [{ count: a.sets.length, outcome: resultChange(a, b, assisted) }];
  });
  return { pairs, reversals };
}
function stats(pairs: Pair[]) {
  const visits = pairs.flatMap(p => [p.before, p.after]);
  const reserve = visits.flatMap(v => v.reserve);
  return { pairs: pairs.length, gains: pairs.filter(p => p.outcome === "gain").length,
    losses: pairs.filter(p => p.outcome === "loss").length, strain: pairs.filter(p => p.outcome === "strain").length,
    fades: visits.filter(v => v.fade).length, close: reserve.filter(n => n <= 1).length,
    failures: reserve.filter(n => n === 0).length, sets: reserve.length };
}
function doses(pairs: Pair[]) {
  return [...new Set(pairs.map(p => p.count))].sort((a, b) => a - b).map(count => {
    const batch = pairs.filter(p => p.count === count);
    const days = batch.map(p => p.days);
    const effort = batch.flatMap(p => p.before.reserve);
    return { count, ...stats(batch), shortest: Math.min(...days), longest: Math.max(...days),
      startReserve: effort.reduce((sum, n) => sum + n, 0) / effort.length };
  });
}

type Dose = ReturnType<typeof doses>[number];
function contrast(all: Dose[], pairs: Pair[]): { count?: number; note: string } {
  const eligible = all.filter(d => d.pairs >= 3);
  if (eligible.length < 2) return { note: "Для сравнения нужны хотя бы два варианта объёма и по три пары занятий на каждый." };
  if (Math.max(...eligible.map(d => d.longest)) - Math.min(...eligible.map(d => d.shortest)) > 2 ||
    Math.max(...eligible.map(d => d.startReserve)) - Math.min(...eligible.map(d => d.startReserve)) > 1) {
    return { note: "Различаются интервалы между занятиями или исходный запас. Объёмы не ранжируем." };
  }
  const [a, b, ...rest] = eligible.sort((x, y) => y.gains * x.pairs - x.gains * y.pairs);
  if (a.gains < 2 || a.gains * b.pairs === b.gains * a.pairs) return { note: "Доля улучшений совпала или рост не повторился. Явного различия нет." };
  if ([b, ...rest].some(x => a.losses * x.pairs > x.losses * a.pairs || a.fades * x.pairs > x.fades * a.pairs ||
    a.close * x.sets > x.close * a.sets || a.failures * x.sets > x.failures * a.sets)) {
    return { note: "Там, где рост встречался чаще, выше и доля спадов, потерь повторов или подходов до отказа либо рядом с ним. Однозначного преимущества нет." };
  }
  // Если у одного объёма только тяжёлые пятёрки, а у другого только лёгкие десятки,
  // нельзя отделить число подходов от смены задачи. Нужна общая исходная точка.
  const starts = eligible.map(d => new Set(pairs.filter(p => p.count === d.count)
    .map(({ before }) => `${before.load}:${before.reps[0]}`)));
  if (![...starts[0]].some(key => starts.every(s => s.has(key)))) {
    return { note: "Разные исходные веса или повторы. Нужен хотя бы один одинаковый первый подход в начале пар при каждом объёме." };
  }
  return { count: a.count, note: "Доля спадов, потерь повторов и подходов с малым запасом при этом не выше. Это наблюдение, не назначение." };
}

const order = { gains: 0, losses: 1, same: 2, mixed: 3, few: 4 };
function signal(s: ReturnType<typeof stats>, pairs: Pair[]): keyof typeof order {
  if (s.pairs < 3) return "few";
  if (s.gains >= 2 && s.gains * 2 > s.pairs && !s.losses) return "gains";
  if (s.losses >= 2 && s.losses * 2 > s.pairs && !s.gains) return "losses";
  return pairs.every(p => p.outcome === "same") ? "same" : "mixed";
}
function results(row: MovementLog) {
  const { attempts, ...description } = row;
  const { pairs, reversals } = observations(row);
  const totals = stats(pairs);
  const counts = doses(pairs);
  const issue = row.issue ?? (!pairs.length ? "Нет пары полных занятий с одинаковым числом подходов, условиями и записанным запасом." : undefined);
  const initial = signal(totals, pairs);
  const conflict = (change: Pair["outcome"]) => change === "loss" || change === "strain";
  const unstable = reversals.some(r => initial === "gains" ? conflict(r.outcome) : initial === "losses" ? r.outcome === "gain" :
    initial === "same" && r.outcome !== "same");
  const leader = contrast(counts, pairs);
  const caution = leader.count && (reversals.some(r => r.count === leader.count && conflict(r.outcome)) ||
    counts.some(d => d.count === leader.count && d.strain));
  return { ...description, issue, ...totals, kind: unstable ? "mixed" as const : initial, unstable, counts,
    contrast: caution ? { count: undefined, note: "Рост не закрепился или уменьшился запас. Объём не выделяем." } : leader,
    evidence: pairs, unmatched: attempts.length - pairs.length * 2 };
}

/** Описание прошлых результатов, не источник назначений или изменений шаблона. */
export function trainingEffect(input: ReviewInput, plan: ProgramReview) {
  const history = responseHistory(input, plan);
  const rows = history.movements.map(results).sort((a, b) => order[a.kind] - order[b.kind] || b.pairs - a.pairs);
  const compare = (choice?: PeriodChoice) => compareBlocks(history, input.timeZone, new Date(input.nowMs), choice);
  return { from: history.from, through: history.today, rows, compare };
}
export type TrainingEffect = ReturnType<typeof trainingEffect>;
export type ExerciseEffect = TrainingEffect["rows"][number];
