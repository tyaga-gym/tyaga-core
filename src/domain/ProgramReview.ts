import { addCalendarDays, localDate } from "../lib/calendar";
import type { Routine, Workout } from "../lib/types";
import type { EnergyStatus } from "../lib/energy";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { JointGuardEngine } from "./JointGuardEngine";
import { MuscleReadiness } from "./MuscleReadiness";
import { reviewSchedule } from "./ReviewSchedule";
import { reviewEvidence } from "./ReviewEvidence";
import { reviewChanges, reviewDraft, type ReviewChange, type ReviewOptions } from "./ReviewChanges";

export type ReviewInput = ReviewOptions & {
  routines: readonly Routine[]; workouts: Workout[]; timeZone: string; templateId?: string;
  deloadUntil?: string; energyStatus?: EnergyStatus; resting?: boolean; readOnly?: boolean;
};

/** План на ближайшие семь календарных дат. Журнал влияет на фазу цикла и текущее восстановление,
 * но факты не добавляются к плановому объёму. Отдельный шаблон без дат не считается неделей. */
export function reviewProgram(input: ReviewInput) {
  const { nowMs, timeZone, workouts, templateId, pain = [], profile = {} } = input;
  const now = new Date(nowMs);
  const from = localDate(now, timeZone);
  const through = addCalendarDays(from, 6);
  // У обычной недели от журнала зависит только скользящее окно восстановления.
  // Историю для циклов отбираем после дедупликации, чтобы не воскресить старую редакцию.
  const history = input.routines.some(r => r.cycle || r.periodization)
    ? AnalyticsFacts.latest(workouts).filter(w => w.date <= from && (MuscleReadiness.recordedTime(w, timeZone) ?? nowMs) <= nowMs)
    : [];
  const readiness = MuscleReadiness.fromWorkoutsV2(workouts, from, timeZone, now);
  const calendar = reviewSchedule(input.routines, from, history);
  const template = calendar.unscheduled.find(r => r.id === templateId);
  const slots = templateId === undefined ? calendar.slots : template ? [{ routine: template, date: from, originalDate: from, protected: true }] : [];
  const plan = reviewEvidence(slots, profile);
  const active = Object.values(JointGuardEngine.activeZoneSeverities(pain, nowMs));
  const restricted = new JointGuardEngine();
  const concerns = active.some(Boolean) ? plan.lines.filter(line =>
    restricted.evaluateExerciseSafety(line.id, pain, profile.longLevers === true, nowMs).action !== "allow").map(line => line.name) : [];
  const recent = readiness.filter(r => r.residualLoadIndex !== null);
  const recovery = recent.filter(r => !r.canTrain).map(r => ({ id: r.id, label: r.label, last: r.lastExposure?.date,
    direct: r.directSets10d, indirect: r.synergistSets10d }));
  const alert = active.includes(3) ? "При сильной, острой, ночной или отдающей боли останови нагрузку на эту зону и обратись к врачу. Подбор приостановлен." : undefined;
  const pause = alert ? undefined : input.resting ? "Сейчас важнее восстановление. Оставили разбор без предложений по замене."
    : input.deloadUntil && input.deloadUntil >= from ? "Идёт разгрузка. Показан исходный план без временного снижения нагрузки и без предложений по замене."
    : input.readOnly ? "Для этого профиля доступен разбор без изменения программы."
    : templateId !== undefined ? "Шаблон без дат: считаем одно занятие, без сравнения с недельными ориентирами и без правок."
    : slots.length && slots.every(s => s.protected) ? "Цикл управляет нагрузкой. Доступен разбор без изменения схемы."
    : plan.unknown ? "Не у всех упражнений есть карта мышц. Для неполных данных показываем только разбор."
    : undefined;
  const changes = alert || pause || !plan.total ? [] : reviewChanges(plan, slots.filter(s => !s.protected).map(s => s.routine), readiness, input);
  return { ...plan, from, through, template: templateId !== undefined, templates: calendar.unscheduled.map(r => ({ id: r.id, name: r.name })),
    warnings: templateId === undefined ? calendar.warnings : [], changes, alert, pause, recovery, hasHistory: recent.length > 0,
    concerns: [...new Set(concerns)], deficit: input.energyStatus === "deficit" };
}
export type ProgramReview = ReturnType<typeof reviewProgram>;

/** Снова проверяем расписание, ограничения, актуальность версии и именно показанные последствия.
 * В редактор передаётся только шаблон, без профиля и промежуточного отчёта. */
export function prepareReviewDraft(input: ReviewInput, shown: ReviewChange) {
  const fresh = reviewProgram(input).changes.find(change => JSON.stringify(change) === JSON.stringify(shown));
  if (!fresh) return;
  const originals = input.routines.filter(r => r.id === fresh.line.routineId);
  if (originals.length !== 1) return;
  return reviewDraft(originals[0], fresh);
}
