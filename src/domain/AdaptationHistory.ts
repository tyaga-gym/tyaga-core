import { daysBetween, isCalendarDate } from "../lib/calendar";
import { exerciseForEntry, progressKey } from "../lib/catalog";
import type { Routine, Workout, WorkoutExercise } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { exerciseTrend, needsStation, sameMass } from "./ExerciseProgress";
import { exerciseResults, regularSession, regularSet, resultContext, type ExerciseResults, type SetVisit } from "./ExerciseResults";
import { MuscleReadiness } from "./MuscleReadiness";
import { workRows } from "./ReviewEvidence";

export type AdaptationTrend = "load" | "moreReps" | "moreReserve" | "fewer" | "plateau" | "reserve" | "variable" | "insufficient";
export type AdaptationHistory = {
  visits: SetVisit[]; trend: AdaptationTrend; free: boolean; series?: ExerciseResults; issue?: string; established?: boolean;
};

// Последняя редакция выбирается до фильтрации дат: будущая правка не возвращает в расчёт старую запись.
export function adaptationJournal(workouts: Workout[], today: string, timeZone: string, now: Date, from = "") {
  return AnalyticsFacts.latest(workouts).filter(w => w.date >= from && w.date <= today && isCalendarDate(w.date)
    && (MuscleReadiness.recordedTime(w, timeZone) ?? now.getTime()) <= now.getTime());
}

// Две последние тренировки против двух предыдущих. Повышение веса не должно быть оплачено
// уменьшением числа повторов или запаса хотя бы в одной строке. Для гравитрона знак обратный.
function harderMark(series: ExerciseResults, visits: SetVisit[]) {
  const [a, b, c, d] = visits;
  if (a.load !== b.load || c.load !== d.load || a.load === c.load) return false;
  const harder = series.spec.loadMode === "assisted_bodyweight" ? c.load < a.load : c.load > a.load;
  return harder && [a, b].every(old => [c, d].every(next => next.sets.every((s, i) =>
    s.reps >= old.sets[i].reps && s.rir! >= old.sets[i].rir!)));
}

// Для вывода о строке плана нужны все рабочие подходы, а не только лучшая часть занятия.
export function completePlanVisit(v: SetVisit, id: string, count: number) {
  const entries = v.workout.exercises.filter(e => e.exerciseId === id);
  if (entries.length !== 1 || entries[0].supersetId || v.sets.length !== count) return false;
  const work = entries[0].sets.filter(s => !s.warmup);
  return work.length === count && work.every((s, i) => !s.droppedBy && !s.laidV2?.plan && s.id === v.sets[i].id);
}

/** Индекс собирается один раз для всех строк программы. День программы и свободные записи
 * не складываем в одну серию; чужое назначение (например, силовой день вместо объёмного) не используем. */
export function adaptationIndex(journal: Workout[], today: string, timeZone: string, now: Date) {
  const byRoutine = new Map<string | undefined, Workout[]>();
  for (const w of journal) {
    const group = byRoutine.get(w.routineId) ?? [];
    group.push(w);
    byRoutine.set(w.routineId, group);
  }
  const cache = new Map<string | undefined, Map<string, ExerciseResults>>();
  const index = (id?: string) => {
    if (!cache.has(id)) cache.set(id, new Map(exerciseResults(byRoutine.get(id) ?? [], { timeZone, now, through: today }).map(s => [s.key, s])));
    return cache.get(id)!;
  };
  return (day: Routine, entry: WorkoutExercise): AdaptationHistory => {
    const rows = workRows(entry);
    const spec = exerciseForEntry(entry)?.recording;
    const unavailable = (issue: string): AdaptationHistory => ({ visits: [], free: false, issue, trend: "insufficient" });
    if (!spec || spec.type === "duration" || spec.loadMode === "legacy_unspecified" || !rows.length) {
      return unavailable("Для сравнения нужны рабочие подходы с повторами и известным правилом веса.");
    }
    const context = resultContext(entry, rows[0], spec);
    if (entry.supersetId || rows.some(s => !regularSet(s) || s.laidV2?.plan || !ExecutionIdentity.supportsMax(entry, s)
      || resultContext(entry, s, spec) !== context) || day.exercises.some(other => other !== entry && other.exerciseId === entry.exerciseId)) {
      return unavailable("Разные варианты, особые серии и неполную амплитуду не сводим к одной рабочей нагрузке.");
    }
    const key = progressKey(entry, rows[0]);
    const attempted = (w: Workout) => w.exercises.some(e => e.exerciseId === entry.exerciseId &&
      e.sets.some(s => !s.warmup && progressKey(e, s) === key));
    const own = (byRoutine.get(day.id) ?? []).filter(attempted);
    const free = !own.length && day.historyScope !== "routine";
    const pool = free ? (byRoutine.get(undefined) ?? []).filter(attempted) : own;
    const series = index(free ? undefined : day.id).get(key);
    if (!series || series.context !== context) return unavailable("Нет подходящих записей за 8 недель. Должны совпасть техника, сторона, правило веса и тренажёр.");
    const trend = exerciseTrend(series, series.top, today);
    const visits = trend.recent;
    const last = visits.at(-1);
    const blocked = (issue: string): AdaptationHistory => ({ visits, free, issue, trend: "insufficient" });
    if (!last || !visits.length || daysBetween(last.workout.date, today) >= 14) return blocked("Нет свежей серии за последние 14 дней. Сначала запиши новое занятие.");
    if (needsStation(series)) return blocked("Укажи тренажёр, чтобы сравнивать одну и ту же станцию.");
    // Для коротких историй exerciseTrend ещё не проверяет порядок. Проверяем каждую дату,
    // в том числе не попавшие в график незавершённые попытки, смену калибровки и разгрузку.
    const selected = new Set(visits.map(v => v.workout));
    const attempts = pool.filter(w => w.date >= visits[0].workout.date);
    if (trend.kind === "ambiguous" || visits.some(v => !AnalyticsFacts.lastVisit(attempts.filter(w => w.date === v.workout.date), w => w))) {
      return blocked("Нельзя установить порядок записей одного дня. Нужна следующая тренировка.");
    }
    if (attempts.some(w => !selected.has(w))) {
      return blocked("За этот период есть дополнительная или неполная попытка, разгрузка либо смена условий. Ждём новую непрерывную серию.");
    }
    if (visits.length < 2) return blocked("Нужна ещё одна тренировка в другой день с тем же вариантом и числом подходов.");
    if (visits.some((v, i) => i > 0 && daysBetween(visits[i - 1].workout.date, v.workout.date) >= 14)) return blocked("Между занятиями был перерыв от двух недель. Сначала собери новую серию.");
    if (spec.loadMode.includes("bodyweight") && !sameMass(series, visits)) return blocked("Масса тела не указана или менялась. Сравнение по одному внешнему весу ненадёжно.");
    if (spec.loadMode === "assisted_bodyweight" && visits.some(v => v.load >= series.entry.bodyMassKg!)) {
      return blocked("Проверь массу тела и отметку помощи. Нельзя оценить рабочую нагрузку.");
    }
    const complete = (v: SetVisit) => completePlanVisit(v, entry.exerciseId, rows.length);
    if (!visits.every(complete)) return blocked("Не совпали число подходов, условия или рабочий вес внутри серии. Не сравниваем часть занятия с целым.");
    if (visits.some(v => v.sets.some(s => s.rir == null))) return blocked("Укажи запас повторов (RIR) каждого подхода. Неизвестный запас не равен нулю.");
    const result = (kind: AdaptationTrend): AdaptationHistory => ({ series, visits, free, trend: kind });
    if (trend.kind === "mixedLoad") return result(harderMark(series, visits) ? "load" : "variable");
    if (trend.kind === "plateau") {
      // Стаж варианта — не дата первого появления в архиве. Нужна непрерывная цепочка полных занятий.
      let start = last.workout.date;
      const dates = new Set<string>();
      for (const v of [...series.top].reverse()) {
        if (daysBetween(v.workout.date, start) >= 14 || !complete(v) || v.load !== last.load ||
            !regularSession(v.workout) || v.sets.some(s => s.rir == null)) break;
        start = v.workout.date;
        dates.add(start);
      }
      const continuous = pool.filter(w => w.date >= start).length === dates.size;
      const stableMass = !spec.loadMode.includes("bodyweight") || sameMass(series, series.top.filter(v => v.workout.date >= start));
      return { ...result("plateau"), established: continuous && stableMass && dates.size >= 6 && daysBetween(start, last.workout.date) >= 42 };
    }
    if (trend.kind === "insufficient") return result("insufficient");
    if (trend.sustained && (trend.kind === "moreReps" || trend.kind === "moreReserve" || trend.kind === "fewer" || trend.kind === "reserve")) return result(trend.kind);
    return result("variable");
  };
}
