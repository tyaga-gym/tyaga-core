import { addCalendarDays, daysBetween } from "../lib/calendar";

/** Рост за одно посещение, не за неделю. Интервалы между посещениями считаем отдельно. */
function quartiles(values: number[]) {
  const ordered = values.slice().sort((a, b) => a - b);
  function at(part: number) {
    const index = part * (ordered.length - 1);
    const i = Math.floor(index);
    return ordered[i] + (ordered[Math.ceil(index)] - ordered[i]) * (index - i);
  }
  return { low: at(.25), middle: at(.5), high: at(.75) };
}

// Медиана наклонов по всем парам (Theil–Sen). Один рекорд не создаёт тренд.
function fit(values: number[]) {
  if (values.length < 4) return;
  const changes = values.slice(1).map((v, i) => v - values[i]);
  if (changes.filter(d => d > 0).length < 2 || values.at(-1)! <= values[0] || changes.at(-1)! < 0 ||
    changes.slice(-2).every(d => d <= 0)) return;
  const slopes = values.flatMap((v, i) => values.slice(0, i).map((prev, j) => (v - prev) / (i - j)));
  const { low, middle, high } = quartiles(slopes);
  if (middle <= 0 || low < middle / 3 || high > middle * 2 || Math.max(...changes.map(Math.abs)) > middle * 3) return;
  // Устойчивый наклон сам по себе не защищает от разового рекорда в последней точке.
  const intercept = quartiles(values.map((value, i) => value - middle * i)).middle;
  const baseline = intercept + middle * (values.length - 1);
  if (Math.abs(values.at(-1)! - baseline) > middle * .75 + 1e-8) return;
  // Границы — сценарии, не вероятность. Даже идеальный ряд не гарантирует точный темп.
  return { slow: Math.min(low, .8 * middle), fast: Math.max(high, 1.2 * middle), typical: middle, baseline };
}

export type PaceTrack = { values: number[]; target: number; set?: number };
export type PaceCheck = { date: string; expected: number; actual: number };
export type PaceResult =
  | { kind: "stalled" | "unstable" | "irregular" | "distant" | "stale"; set?: number }
  | { kind: "behind"; set?: number; checks: PaceCheck[]; typical: number }
  | { kind: "range"; set?: number; early: string; late: string; few: number; many: number; interval: number; typical: number };

/** На входе 4–10 дат одной схемы с интервалами 2–13 дней. Для помощи ось инвертирована.
 * В серии прогнозируем каждую ещё не закрытую позицию, а не сумму или лучший подход. */
export function goalPace(dates: string[], tracks: PaceTrack[], today: string): PaceResult {
  const intervals = dates.slice(1).map((date, i) => daysBetween(dates[i], date));
  const gaps = quartiles(intervals);
  const last = dates.at(-1)!;
  if (daysBetween(last, today) >= Math.min(14, gaps.middle * 2)) return { kind: "stale" };
  if (gaps.high > gaps.low * 2 || intervals.some(g => g > gaps.middle * 2.5)) return { kind: "irregular" };

  // Последние две даты не участвуют ни в подборе старого темпа, ни в его оценке разброса.
  if (dates.length >= 6 && daysBetween(dates[0], dates.at(-3)!) >= 14) {
    for (const { values, target, set } of tracks) {
      const before = values.slice(0, -2);
      const old = fit(before);
      if (!old || before.at(-1)! >= target) continue;
      const checks = values.slice(-2).map((actual, i) => ({ date: dates[before.length + i], actual,
        expected: Math.min(target, Math.min(old.baseline, before.at(-1)!) + (i + 1) * old.slow) }));
      if (checks.every(p => p.expected - p.actual >= (set ? .5 : old.typical * .5) - 1e-8)) {
        return { kind: "behind", set, checks, typical: old.typical };
      }
    }
  }

  let few = 0, many = 0, typical = 0, set: number | undefined;
  for (const track of tracks) {
    const { values, target } = track;
    const remaining = target - values.at(-1)!;
    if (remaining <= 0) continue;
    const rate = fit(values);
    if (!rate) {
      const stalled = values.slice(-3).every((v, i, a) => i === 0 || v <= a[i - 1]);
      return { kind: stalled ? "stalled" : "unstable", set: track.set };
    }
    const fast = Math.ceil(remaining / rate.fast - 1e-8);
    const slow = Math.ceil(remaining / rate.slow - 1e-8);
    few = Math.max(few, fast);
    if (slow > many) { many = slow; typical = rate.typical; set = track.set; }
  }
  if (!few) return { kind: "unstable" };
  // Не обещаем попадание с первой же попытки, даже если остался один повтор.
  many = Math.max(many, few + 1);
  const days = Math.ceil(many * gaps.high);
  if (many > 8 || days > Math.min(56, 2 * daysBetween(dates[0], last))) return { kind: "distant", set };
  const early = addCalendarDays(last, Math.floor(few * gaps.low));
  const late = addCalendarDays(last, days);
  // Не переносим старый прогноз вперёд при каждом просмотре без новых записей.
  if (early < today) return { kind: "stale" };
  return { kind: "range", early, late, few, many, typical, set, interval: gaps.middle };
}
