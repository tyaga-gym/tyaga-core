import { daysBetween } from "../lib/calendar";
import { exerciseForEntry } from "../lib/catalog";
import type { Muscle } from "../lib/types";
import { adaptiveProgression, type AdaptationOptions, type AdaptationReport } from "./AdaptiveProgression";
import { LaidDupPlan } from "./LaidDupPlan";
import { MuscleReadiness } from "./MuscleReadiness";
import { READINESS_V2_TO_COARSE } from "./MuscleTaxonomy";
import type { ProgramReview, ReviewInput } from "./ProgramReview";
import { workRows } from "./ReviewEvidence";
import { targetVolumeRoles } from "./TargetVolumeRoles";
import { volumeHistory, type VolumeHistoryGroup } from "./VolumeHistory";
import { VolumeLandmarksCalculator } from "./VolumeLandmarks";
import type { VolumeReferenceOverrides } from "./VolumeReferences";

type Row = AdaptationReport["rows"][number];
function seriesEvidence(row: Row) {
  const { name, day, trend, range, samples } = row;
  const last = samples.slice(-2);
  let total = 0, onTarget = 0, strained = 0;
  for (const sample of last) sample.reps.forEach((reps, i) => {
    total++;
    const rir = sample.rir[i];
    if (rir == null) return;
    if (reps >= range.min && reps <= range.max && rir >= 1) onTarget++;
    if (rir <= 1) strained++;
  });
  // Если оба раза в конце серии потеряно хотя бы два повтора при том же или меньшем
  // запасе, сначала проверяем паузы. Не объявляем это утомлением без замера отдыха.
  const fades = last.length === 2 && last.every(({ reps, rir }) => {
    const end = reps.length - 1;
    return end > 0 && reps[0] - reps[end] >= 2 && rir[end] != null && rir[0] != null && rir[end] <= rir[0];
  });
  return { name, day, trend, range, total, onTarget, strained, fades, dates: last.map(s => s.date) };
}

function movements(input: ReviewInput, plan: ProgramReview, rows: Row[], done: Set<string>) {
  return rows.flatMap(row => {
    const routine = input.routines.find(r => r.id === row.routineId);
    const entry = routine?.exercises[row.index];
    const line = plan.lines.find(l => l.routineId === row.routineId && l.index === row.index);
    const exercise = entry && exerciseForEntry(entry);
    if (!routine || !entry || !line || !exercise) return [];
    const roles = targetVolumeRoles(exercise);
    const dynamic = [...MuscleReadiness.muscleRolesV2(exercise)].filter(([, r]) => r.dynamic).map(([id]) => id);
    const locked = !!(routine.cycle || routine.eightDayCycle || routine.periodization || LaidDupPlan.hasPlanWeight(entry) ||
      routine.progression !== "double" || row.hasGoal || entry.supersetId || row.side === "left" || row.side === "right");
    const date = line.dates.find(d => d !== plan.from || !done.has(routine.id));
    // В line.count уже входят все даты, в том числе переносы и защищённые волны.
    return [{ ...roles, dynamic, row, locked, date, dates: line.dates, weekly: line.count, count: workRows(entry).length, evidence: seriesEvidence(row) }];
  });
}
type Movement = ReturnType<typeof movements>[number];
type Step = { name: string; day: string; date: string; before: number; after: number };
type Decision = { kind: "hold" | "observe" | "recover"; reason: string } | { kind: "add" | "reduce"; reason: string; step: Step };
const observe = (reason: string): Decision => ({ kind: "observe", reason });
const hold = (reason: string): Decision => ({ kind: "hold", reason });
const recover = (reason: string): Decision => ({ kind: "recover", reason });

function planned(m: Muscle, moves: Movement[]) {
  const relevant = moves.filter(x => x.primary.includes(m) || x.secondary.includes(m));
  const direct = relevant.filter(x => x.primary.includes(m));
  const total = (list: Movement[]) => list.reduce((sum, x) => sum + x.weekly, 0);
  const count = total(direct);
  const indirect = total(relevant) - count;
  return { relevant, direct, plan: { direct: count, indirect, units: count + indirect / 2 } };
}

/** Не усредняем готовность разных частей спины и плеч: оставляем наиболее нагруженную.
 * Отсутствие остаточного индекса — не нулевая усталость. */
function recovery(m: Muscle, { readiness }: AdaptationOptions["coach"]) {
  const items = readiness.filter(r => READINESS_V2_TO_COARSE[r.id] === m && r.residualLoadIndex !== null);
  const worst = items.sort((a, b) => a.readinessPct - b.readinessPct)[0];
  return worst ? { label: worst.label, status: worst.status, last: worst.lastExposure?.date, canTrain: worst.canTrain } : null;
}

type Group = VolumeHistoryGroup & ReturnType<typeof planned> & {
  recovery: ReturnType<typeof recovery>; min: number; max: number;
};
function canAdd(m: Movement, groups: Group[], coach: AdaptationOptions["coach"]) {
  if (!m.date || m.count >= 20 || m.primary.length !== 1 || !m.dynamic.length) return false;
  if (!m.dynamic.every(id => coach.readiness.some(r => r.id === id && r.lastExposure && r.residualLoadIndex !== null && r.canTrain))) return false;
  return m.secondary.every(id => {
    const helper = groups.find(g => g.id === id)!;
    return helper.recovery?.canTrain && helper.max >= Math.max(helper.plan.units, helper.recent.units, helper.weeks[3].units) + 0.5 &&
      !helper.recent.failure && !helper.recent.unknown && helper.relevant.every(x => !x.locked && x.row.advice.kind === "hold");
  });
}

function decide(group: Group, all: Group[], coach: AdaptationOptions["coach"], deficit: boolean, lesson: AdaptationOptions["lesson"]): Decision {
  const { direct, relevant, plan, weeks, recent, weeklyBaseline, hardBaseline, recovery: rest } = group;
  const last = weeks[3];
  if (!direct.length) return observe(plan.indirect ? "В плане только косвенная работа. По ней не назначаем прямые подходы." : "В ближайшие семь дней нет работы на эту группу.");
  if (relevant.some(m => m.locked)) return observe("Есть заданная схема, личная цель или особая серия. Не меняем число подходов.");
  const blocked = relevant.find(m => m.row.advice.kind === "observe");
  if (blocked) return observe(`${blocked.row.name}: ${blocked.row.advice.reason}`);
  if (weeklyBaseline === null || weeks.some(w => !w.direct)) return observe("Нужны четыре полные недели с прямой работой. Пробел в журнале не считаем отдыхом.");
  if ([...weeks, recent].some(w => w.unknown)) return observe("Не везде указан запас повторов (RIR). Без него не сравниваем усилие.");
  if (direct.some(m => m.row.free || m.row.trend === "insufficient" || m.row.samples.length !== 4)) return observe("Нужны четыре сопоставимые тренировки каждого основного упражнения именно из этого дня программы.");
  if (!rest || !rest.last) return observe("Нет недавних данных о восстановлении этой группы.");
  const falling = direct.filter(m => m.row.trend === "fewer");
  const rising = hardBaseline !== null && last.hard > hardBaseline && last.units > weeklyBaseline;
  const growth = direct.some(m => ["load", "moreReps", "moreReserve"].includes(m.row.trend));
  const next = (kind: "add" | "reduce", m: Movement, reason: string): Decision => {
    const personal = lesson?.(m.row.routineId, m.row.id, kind);
    if (personal?.level === "wait" || personal?.level === "pending") return recover(personal.reason);
    return { kind, reason: personal?.level === "prefer" ? `${reason} ${personal.reason}` : reason,
      step: { name: m.row.name, day: m.row.day, date: m.date!, before: m.count, after: m.count + (kind === "add" ? 1 : -1) } };
  };
  // Спад подтверждён дважды; дополнительно нужны локальная нагрузка или рост тяжёлой работы.
  // Если прогрессия уже предложила убрать строку, это тот же шаг, а не ещё один минус.
  if (falling.length) {
    if (growth || direct.some(m => ["weight", "reps", "rotate"].includes(m.row.advice.kind))) return recover("В разных движениях результаты расходятся. Сначала проверь отдых и технику.");
    const candidate = falling.find(m => m.date && m.count > 1 && m.primary.length === 1 &&
      (m.row.advice.kind === "reduce" || ((rising || !rest.canTrain) && m.evidence.strained === m.evidence.total)));
    if (candidate && plan.units >= last.units && plan.direct >= last.direct) {
      return next("reduce", candidate, candidate.row.advice.kind === "reduce"
        ? "Повторы снизились дважды на фоне нагрузки. Это тот же шаг, что в прогрессии, не убирай второй подход."
        : "Дважды стало меньше повторов при малом запасе. Нагрузка выросла или ещё заметна по журналу.");
    }
    return recover("Повторы снизились дважды. Проверь восстановление, не компенсируй спад дополнительными подходами.");
  }
  if (!rest.canTrain || relevant.some(m => ["reduce", "recover"].includes(m.row.advice.kind))) return recover("Есть остаточная нагрузка или спад в связанном движении. Сначала оцени самочувствие.");
  if (deficit || coach.state !== "PEAK_PROGRESSIVE") return hold("Сейчас важнее удержать результат. Не наращивай объём ради ориентира.");
  if (growth) return hold("Растёт вес, число повторов или запас. Текущий объём уже даёт результат.");
  if (rising || recent.units > last.units || plan.units > last.units || plan.direct > last.direct) return hold("В журнале или плане уже есть прибавка. Сначала оцени её эффект.");
  if (weeks.some(w => w.units >= group.min) || plan.units + 1 > group.max) return hold("Низкий объём не подтверждён на всех четырёх неделях или прибавка выйдет за ориентир.");
  if (new Set(direct.map(m => m.row.id)).size < 2 || !direct.every(m => m.row.trend === "plateau")) return hold("Для прибавки нужны два разных основных упражнения без прогресса при сопоставимом усилии.");
  const days = direct.flatMap(m => m.dates).sort();
  if (days.some((d, i) => i && daysBetween(days[i - 1], d) === 1)) return hold("Сначала разведи прямую работу в соседние дни.");
  if (direct.some(m => m.evidence.fades)) return hold("К концу серии повторов заметно меньше. Сначала проверь длительность отдыха между подходами.");
  if (rest.status !== "fresh" || [...weeks, recent].some(w => w.special || w.failure) || !recent.direct ||
      weeks.some(w => w.units !== last.units || w.direct !== last.direct) || plan.units !== last.units || plan.direct !== last.direct ||
      direct.some(m => m.evidence.onTarget !== m.evidence.total) || relevant.some(m => m.row.advice.kind !== "hold")) {
    return hold("Сначала закрепи объём и повторы в диапазоне без отказа. Не совмещай прибавку с другим изменением.");
  }
  const candidate = direct.filter(m => canAdd(m, all, coach))
    .sort((a, b) => a.count - b.count || a.secondary.length - b.secondary.length)[0];
  return candidate ? next("add", candidate, "Четыре недели ниже ориентира. В двух движениях нет прогресса, хотя повторы в диапазоне и есть запас.")
    : hold("Нет подходящего занятия без дополнительного риска для связанных мышц.");
}

/** Только локальный разбор. Выдаём один пробный шаг на группу за семь дней, а не правку шаблона. */
export function weeklyVolume(input: ReviewInput, plan: ProgramReview, options: AdaptationOptions, references?: VolumeReferenceOverrides,
  progression: AdaptationReport = adaptiveProgression(input, plan, options)) {
  const { coach } = options;
  const { dates, groups, trainedToday } = volumeHistory(input, plan.from);
  const { rows } = progression;
  const moves = movements(input, plan, rows, trainedToday);
  const pause = plan.alert || plan.pause || (plan.template || input.readOnly || input.resting || plan.lines.length !== moves.length
    ? "Доступны только данные журнала." : coach.silenceActive || ["DELOAD_ACTIVE", "OVERLOAD_WARNING", "NO_DATA"].includes(coach.state)
      ? coach.stateLabel : undefined);
  const all = groups.map(g => {
    const bracket = VolumeLandmarksCalculator.getBracket(g.id, references);
    return { ...g, ...planned(g.id, moves), recovery: recovery(g.id, coach), min: bracket.referenceMin, max: bracket.referenceMax };
  });
  const rank = { reduce: 0, recover: 1, add: 2, hold: 3, observe: 4 };
  const items = all.map(g => {
    const { direct, relevant, ...data } = g;
    const advice = pause ? observe("Подсказки на паузе.") : decide(g, all, coach, plan.deficit || coach.energyStatus === "deficit", options.lesson);
    return { ...data, advice, sources: direct.map(m => m.evidence) };
  }).sort((a, b) => rank[a.advice.kind] - rank[b.advice.kind] || b.plan.direct - a.plan.direct);
  return { dates, pause, items };
}
export type WeeklyVolumeAdvice = ReturnType<typeof weeklyVolume>;
