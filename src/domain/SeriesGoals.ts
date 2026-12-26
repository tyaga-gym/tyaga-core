import type { ExerciseResults, SetVisit } from "./ExerciseResults";
import { needsStation } from "./ExerciseProgress";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { SetCompleteness } from "./SetCompleteness";
import { recordingLabel } from "../lib/catalog";

/** Контекст уже содержит упражнение, технику, сторону, версию записи и калибровку станции. */
export type SeriesGoal = { context: string; name: string; unit: string; load: number; count: number; reps: number };
export type GoalInput = { load: string; count: string; reps: string };
const limit = 50;
const integer = (n: unknown, max: number): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= max;

export function buildGoal(series: ExerciseResults, input: GoalInput): SeriesGoal {
  const { entry, spec, context } = series;
  if (needsStation(series)) throw new Error("Укажи тренажёр, чтобы сравнивать одну и ту же станцию.");
  if (spec.type === "duration" || spec.loadMode === "legacy_unspecified") throw new Error("Нужны рабочие подходы с повторами.");
  const own = spec.loadMode === "bodyweight";
  const raw = own ? "0" : input.load.trim().replace(",", ".");
  const load = Number(raw);
  const positive = SetCompleteness.needsExternalWeight({ recording: spec });
  if (!/^\d+(?:\.\d{1,3})?$/.test(raw) || load > 1000 || (positive && !load)) {
    throw new Error(positive ? "Введи вес больше 0 и не больше 1 000 кг." : "Введи нагрузку от 0 до 1 000 кг.");
  }
  const count = Number(input.count), reps = Number(input.reps);
  if (!/^\d+$/.test(input.count.trim()) || !integer(count, 20)) throw new Error("Введи целое число подходов от 1 до 20.");
  if (!/^\d+$/.test(input.reps.trim()) || !integer(reps, 200)) throw new Error("Введи целое число повторов от 1 до 200.");
  const name = [series.name, ExecutionIdentity.describe(entry), !entry.machineInstanceId && entry.equipmentNote,
    spec.repsMode === "per_side" && "на сторону"].filter(Boolean).join(" · ");
  return { context, name: name.slice(0, 360), unit: own ? "" : recordingLabel(entry), load, count, reps };
}

export function goalLabel(goal: SeriesGoal) {
  const mark = goal.unit ? `${goal.load.toLocaleString("ru-RU", { maximumFractionDigits: 3 })} ${goal.unit}` : "Свой вес";
  return `${mark} · ${goal.count} × ${goal.reps}`;
}

/** Проверяем первые N обычных подходов на точной отметке за ОДНУ тренировку.
 * Дополнительный подход и повторы сверх цели не закрывают недобор в другом подходе. */
export function scoreAttempt(goal: SeriesGoal, visit: SetVisit) {
  const missing = Array.from({ length: goal.count }, (_, i) => Math.max(0, goal.reps - (visit.sets[i]?.reps ?? 0)));
  const remaining = missing.reduce((sum, n) => sum + n, 0);
  return { goal, visit, missing, remaining, credit: goal.count * goal.reps - remaining, completeSets: missing.filter(n => n === 0).length };
}
export type GoalAttempt = ReturnType<typeof scoreAttempt>;

export function goalCaption(attempt: GoalAttempt) {
  return attempt.remaining ? `В зачёт: ${attempt.credit} из ${attempt.goal.count * attempt.goal.reps} повт.` : "Цель выполнена";
}

export function goalProgress(series: ExerciseResults, goal: SeriesGoal) {
  const visits = series.context === goal.context ? series.byLoad.get(goal.load) : undefined;
  const attempts = visits?.map(visit => scoreAttempt(goal, visit)) ?? [];
  let best: GoalAttempt | undefined;
  for (const attempt of attempts) if (!best || attempt.credit >= best.credit) best = attempt;
  return { attempts, last: attempts.at(-1), best, firstHit: attempts.find(a => !a.remaining) };
}

type Store = Pick<Storage, "getItem" | "setItem">;

export class SeriesGoals {
  static key(accountId: string) { return `tyaga-series-goals-v1:${accountId}`; }

  static normalize(raw: unknown) {
    const goals = new Map<string, SeriesGoal>();
    if (!Array.isArray(raw)) return [];
    for (const value of raw) {
      if (!value || typeof value !== "object") continue;
      const { context, name, unit, load, count, reps } = value as Partial<SeriesGoal>;
      if (typeof context !== "string" || !context || context.length > 4096 || typeof name !== "string" || !name.trim() ||
          typeof unit !== "string" || unit.length > 60 || typeof load !== "number" || !Number.isFinite(load) || load < 0 || load > 1000 ||
          !integer(count, 20) || !integer(reps, 200)) continue;
      goals.set(context, { context, name: name.slice(0, 360), unit, load, count, reps });
      if (goals.size === limit) break;
    }
    return [...goals.values()];
  }

  // Отсутствие поля в старом клиенте не равнозначно явному удалению последней цели ([]).
  static read(accountId: string, storage?: Pick<Store, "getItem"> | null): SeriesGoal[] | undefined {
    try {
      const raw = (storage === undefined ? localStorage : storage)?.getItem(this.key(accountId));
      return raw ? this.normalize(JSON.parse(raw)) : undefined;
    } catch { return undefined; }
  }

  static update(accountId: string, context: string, goal: SeriesGoal | null, storage: Store = localStorage) {
    const key = this.key(accountId);
    const raw = storage.getItem(key);
    const current = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(current)) throw new Error("Не удалось прочитать цели. Проверь хранилище.");
    const list = this.normalize(current).filter(g => g.context !== context);
    if (goal) {
      if (list.length >= limit) throw new Error(`Можно хранить до ${limit} целей. Удали ненужную цель.`);
      if (goal.context !== context || !this.normalize([goal]).length) throw new Error("Проверь параметры цели.");
      list.push(goal);
    }
    storage.setItem(key, JSON.stringify(list));
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("tyaga:preferences-change"));
  }
}
