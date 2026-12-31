import type { CoachTrial, TrialSlot } from "./CoachTrials";
import type { SetVisit } from "./ExerciseResults";
import { MuscleReadiness } from "./MuscleReadiness";
import { fades, resultChange, type Attempt } from "./ResponseHistory";
import { measuredPause } from "./SessionOutcome";

export type TrialStatus = "chosen" | "tried" | "confirmed" | "cost" | "mixed" | "different" | "missing" | "expired";
export const pendingTrial = (s: TrialStatus) => s === "chosen" || s === "tried";

/** Паузы только между рабочими подходами. Таймер, галочка и расчётное время отдыха не замер. */
export function pauses(visit: SetVisit) {
  const seconds = visit.sets.slice(1).map(measuredPause);
  return seconds.length && seconds.every(n => n !== null && n > 0) ? seconds as number[] : [];
}
function proof(v: SetVisit) {
  return { date: v.workout.date, load: v.load, reps: v.sets.map(s => s.reps), reserve: v.sets.map(s => s.rir!), pauses: pauses(v) };
}
function occurred(v: SetVisit, slot: TrialSlot, t: CoachTrial, zone: string) {
  const w = v.workout;
  if ((w.programDate ?? w.date) !== slot.original || w.date !== slot.date || w.id === t.base) return false;
  // В день выбора одной календарной даты недостаточно, чтобы установить порядок.
  if (v.sets.some(s => [s.timing?.startedAtMs, s.timing?.completedAtMs, s.laidV2?.startedAt, s.laidV2?.endedAt]
    .some(ms => ms != null && ms <= t.at))) return false;
  const at = MuscleReadiness.recordedTime(w, zone);
  if (w.wearable) {
    const start = Date.parse(w.wearable.startedAt);
    if (!Number.isFinite(start) || start <= t.at || at === null || start > at) return false;
  }
  return at !== null ? at > t.at : w.date > t.chosen;
}
function comparableChange(t: CoachTrial, base: SetVisit, v: SetVisit, first: boolean) {
  const a = t.change;
  const extra = first ? a.kind === "add" ? 1 : a.kind === "reduce" ? -1 : 0 : 0;
  if (v.sets.length !== t.count + extra || v.load !== (a.kind === "weight" ? a.load : base.load)) return false;
  if (a.kind === "rest") {
    const times = pauses(v);
    return times.length > 0 && times.every(n => n >= a.seconds && n <= a.seconds + 30);
  }
  // Если есть замеры, убедимся, что вместе с весом, повторами или объёмом
  // не изменили и отдых. Отсутствие замера само по себе не доказывает равенство пауз.
  const before = pauses(base), after = pauses(v);
  if (before.some((n, i) => after[i] !== undefined && Math.abs(after[i] - n) > 30)) return false;
  if (!first) return true;
  if (a.kind === "reps") return v.sets[a.set - 1].reps === a.reps &&
    v.sets.every((s, i) => i === a.set - 1 || s.reps === base.sets[i].reps);
  if (a.kind === "weight") return v.sets.every(s => s.reps <= t.max);
  // Прибавка или снятие только последнего подхода. Не смешиваем с прибавкой повторов.
  return v.sets.every((s, i) => i === t.count ? s.reps >= t.min && s.reps <= t.max : s.reps === base.sets[i].reps);
}
function evaluate(t: CoachTrial, base: SetVisit, first: SetVisit, check: SetVisit): "confirmed" | "cost" | "mixed" {
  const a = t.change;
  const times = [first, check];
  if (times.some(v => v.sets.some(s => s.rir! < 1))) return "cost";
  if (a.kind === "weight" || a.kind === "reps") {
    const target = base.sets.map((s, i) => a.kind === "weight" || i === a.set - 1 ? a.reps : s.reps);
    if (times.every(v => v.sets.every((s, i) => s.reps >= target[i] && s.reps <= t.max))) return "confirmed";
    return times.some(v => v.sets.some((s, i) => s.reps < target[i] && s.rir! <= 1)) ? "cost" : "mixed";
  }
  // После разового изменения объёма проверяем исходную серию, а не сумму с новым подходом.
  const changes = (a.kind === "rest" ? times : [check]).map(v => resultChange(base, v, false));
  if (changes.some(c => c === "loss" || c === "strain")) return "cost";
  if (a.kind === "rest" && times.some(fades)) return "mixed";
  if (a.kind === "add" && first.sets.slice(0, -1).some((s, i) => s.rir! < base.sets[i].rir!)) return "mixed";
  return changes.every(c => c === "gain" || c === "reserve") ? "confirmed" : "mixed";
}

/** Считаем заново после правок и удаления. Никогда не ищем первую УДАЧНУЮ запись вместо назначенной даты. */
export function coachOutcome(t: CoachTrial, attempts: Attempt[], today: string, zone: string, assisted: boolean) {
  const slice = attempts.filter(x => x.date >= t.baseDate && x.date <= t.check.date);
  const at = (date: string) => slice.find(s => s.date === date)?.visit;
  const base = at(t.baseDate), first = at(t.first.date), check = at(t.check.date);
  const samples: ReturnType<typeof proof>[] = [];
  const a = t.change;
  const hardFirst = first?.sets.some(s => s.rir! < 1 || (a.kind === "weight" && s.reps < a.reps));
  const finish = (status: TrialStatus, reason: string) => {
    const caution = status === "tried" && !!hardFirst;
    return { status, caution, samples, reason: caution ? "Проба далась тяжело. Не пытайся повторить цель через силу. Одного занятия для вывода недостаточно." : reason,
      step: base && a.kind === "weight" ? Math.round((a.load - base.load) * 1000) / 1000 : 0 };
  };
  if (!base || base.workout.id !== t.base || (base.workout.revision ?? 0) !== t.revision || base.sets.length !== t.count ||
    (MuscleReadiness.recordedTime(base.workout, zone) ?? 0) > t.at ||
    (a.kind === "weight" && ((assisted ? a.load >= base.load : a.load <= base.load) || base.sets.some(s => s.reps < t.max))) ||
    (a.kind === "reps" && base.sets[a.set - 1].reps + 1 !== a.reps) ||
    (a.kind === "rest" && (!fades(base) || !pauses(base).length || Math.max(...pauses(base)) >= a.seconds))) {
    return finish("missing", "Исходная серия изменилась или недоступна. Этот выбор не влияет на тренера.");
  }
  samples.push(proof(base));
  if (slice.some(s => s.date !== t.baseDate && s.date !== t.first.date && s.date !== t.check.date)) {
    return finish("different", "Между датами есть другое занятие этого дня программы. Не приписываем результат совету.");
  }
  for (const [slot, v, initial] of [[t.first, first, true], [t.check, check, false]] as const) {
    if (v === undefined) {
      if (today > slot.date) return finish("expired", "За выбранную дату нет записи. Более поздние занятия её не заменяют.");
      return initial ? finish("chosen", "Ждём первую тренировку. Выбор совета ещё не означает, что он выполнен.")
        : finish("tried", "Проба есть в журнале. Для вывода нужна ещё одна сопоставимая тренировка.");
    }
    if (!v || !occurred(v, slot, t, zone)) return finish("different", "Нет одной полной сопоставимой серии после выбора. Проверь дату, технику, все подходы и запас (RIR).");
    samples.push(proof(v));
    if (!comparableChange(t, base, v, initial)) return finish("different", a.kind === "rest"
      ? "Нет замера каждой паузы в выбранном диапазоне или изменилась нагрузка. Время таймера не считаем замером."
      : "Изменились вес, повторы, число подходов или измеренные паузы. Не считаем это неудачей.");
  }
  const outcome = evaluate(t, base, first!, check!);
  return finish(outcome, outcome === "cost" ? "Был подход без запаса, недобор при малом запасе или ухудшение исходной серии."
    : outcome === "mixed" ? "Совет опробован, но устойчивого улучшения не видно."
      : a.kind === "rest" ? "На двух занятиях с измеренными паузами серия улучшилась без провала в конце."
        : a.kind === "add" || a.kind === "reduce" ? "В исходной схеме стало больше повторов или запаса после разовой смены объёма."
          : "Целевые повторы выполнены с запасом на обеих тренировках.");
}
