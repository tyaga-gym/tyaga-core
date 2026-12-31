import { addCalendarDays } from "../lib/calendar";
import { adaptiveProgression, type AdaptationOptions, type AdaptationReport } from "./AdaptiveProgression";
import { blockCalendar, type BlockCalendar } from "./BlockCalendar";
import type { DeloadEvaluationV2 } from "./DeloadEngine";
import type { ProgramReview, ReviewInput } from "./ProgramReview";
import type { SmartCoachV2Summary } from "./SmartCoach";
import type { VolumeReferenceOverrides } from "./VolumeReferences";
import { weeklyVolume, type WeeklyVolumeAdvice } from "./WeeklyVolume";

export type BlockLength = 3 | 4 | 5;
export type BlockOptions = AdaptationOptions & {
  coach: Pick<SmartCoachV2Summary, "deload" | "detraining">;
  volumeReferences?: VolumeReferenceOverrides;
};
type Mode = "empty" | "pause" | "cycle" | "manual" | "return" | "deload" | "local" | "watch" | "baseline" | "work";
type State = { mode: Mode; reason: string };
type Week = BlockCalendar["schedule"][number];
type Stage = "calendar" | "empty" | "entry" | "work" | "consolidate" | "review" | "lighter" | "restart";

function state(input: ReviewInput, plan: ProgramReview, coach: BlockOptions["coach"], calendar: BlockCalendar,
  rows: AdaptationReport["rows"], weekly: WeeklyVolumeAdvice): State {
  const { deload, detraining } = coach;
  const { past, current, schedule } = calendar;
  if (plan.template || !schedule.some(w => w.sets)) return { mode: "empty", reason: "Для плана блока нужны занятия с датами." };
  if (plan.alert || input.readOnly || input.resting || plan.concerns.length || deload.status === "pain_reported" ||
      plan.lines.some(l => input.excluded?.has(l.id) || coach.painExerciseIds.has(l.id))) {
    return { mode: "pause", reason: plan.alert ?? (input.readOnly ? "Для этого профиля показываем только календарь."
      : input.resting ? "Выбран отдых. Сверь самочувствие перед возвращением." : "Есть ограничения или отметки боли. Подбор нагрузки приостановлен.") };
  }
  if (input.deloadUntil && input.deloadUntil >= plan.from) return { mode: "manual", reason: "Разгрузка уже включена. Второй раз объём не сокращаем. В календаре показан исходный план." };
  if (schedule.some(w => w.sessions.some(s => s.locked)) || coach.state === "DELOAD_ACTIVE") {
    return { mode: "cycle", reason: "В расписании есть собственный цикл. Показываем его недели без второй схемы нагрузки." };
  }
  if (plan.pause || rows.length !== plan.lines.length) return { mode: "pause", reason: plan.pause ?? "Не удалось однозначно определить версию программы." };
  if (input.available !== undefined || input.limits?.length || rows.some(r => r.hasGoal)) {
    return { mode: "pause", reason: "Есть личная цель или фильтры движений. Сверь их с программой до выбора нагрузки на весь блок." };
  }
  if (current.easy || (past.at(-1)?.easy && !current.ordinary)) return { mode: "return", reason: "В журнале есть недавняя разгрузка. Не повторяй снижение и не используй облегчённые веса как рабочие." };
  if (detraining.active) return { mode: "return", reason: `Последняя тренировка в журнале — ${detraining.gapDays} дн. назад. Если это перерыв, сначала пройди плавный возврат.` };
  const last = current.sessions ? current : past.at(-1)!;
  if (!last.ordinary || coach.state === "NO_DATA") return { mode: "baseline", reason: "Нет свежей обычной тренировки из расписания. Сначала запиши фактические подходы, повторы и запас (RIR)." };
  if (deload.status === "deload_recommended") {
    if (deload.recommendedMode === "local_micro_deload") return { mode: "local", reason: "Сигнал относится к одному движению. Проверь технику и отдых, а не снижай весь блок." };
    const eligible = rows.length > 0 && rows.every(r => !r.free && r.advice.kind !== "observe" && r.samples.length === 4 && r.trend !== "insufficient");
    const matching = new Set(rows.filter(r => deload.affectedExerciseIds.includes(r.id) || r.trend === "fewer").map(r => r.id));
    if (eligible && matching.size === 1 && !deload.triggeredSignals.includes("S3_ewma_overload")) {
      return { mode: "local", reason: "Несколько сигналов относятся к одному движению. Сначала проверь его отдельно, не снижай весь блок." };
    }
    if (deload.protocolParams && deload.triggeredSignals.length >= 2 && !last.unknown && eligible && matching.size) {
      return { mode: "deload", reason: deload.summary };
    }
    return { mode: "watch", reason: "Есть сигналы для разгрузки, но мало сопоставимых серий этого плана. Не форсируй нагрузку, проверь записи и самочувствие." };
  }
  if (coach.silenceActive || coach.state === "MANAGE_FATIGUE") return { mode: "watch", reason: `${coach.stateLabel}. Проверь восстановление перед следующей нагрузкой.` };
  if (weekly.items.some(g => g.advice.kind === "reduce" || g.advice.kind === "recover")) {
    return { mode: "local", reason: "В отдельных движениях есть спад или остаточная нагрузка. Это не основание разгружать все мышцы." };
  }
  if (last.unknown || !rows.length || rows.some(r => r.free || r.advice.kind === "observe" || r.trend === "insufficient")) {
    return { mode: "baseline", reason: "Для оценки прогресса нужны четыре сопоставимые тренировки дня программы с известным запасом. Не меняй объём из-за пробела в записях." };
  }
  if (plan.deficit || coach.energyStatus === "deficit") return { mode: "watch", reason: "При дефиците энергии оценивай сохранение результата. Не планируй прибавку заранее." };
  return { mode: "work", reason: rows.some(r => ["load", "moreReps", "moreReserve"].includes(r.trend))
    ? "Есть подтверждённый рост результата. Не наращивай объём только из-за номера недели."
    : "Общих оснований для разгрузки сейчас нет. Решение о следующем шаге зависит от повторов и запаса." };
}

/** Оценка для сравнения, а не команда включить один из ручных пресетов: у них другие параметры.
 * Только оставшиеся занятия в точном интервале (в том числе через границу недели). */
function lighter(schedule: Week[], today: string, protocol: NonNullable<DeloadEvaluationV2["protocolParams"]>) {
  const through = addCalendarDays(today, protocol.durationDays - 1);
  const sessions = schedule.flatMap(w => w.sessions).filter(s => s.pending && !s.locked && s.date <= through);
  const adjusted = new Map(sessions.map(s => [s, s.counts.reduce((n, count) => n + Math.max(1, Math.round(count * protocol.volumeMultiplier)), 0)]));
  const preview = { from: today, through, rir: protocol.targetRIRFloor, before: sessions.reduce((n, s) => n + s.sets, 0),
    after: [...adjusted.values()].reduce((sum, n) => sum + n, 0) };
  return { preview, adjusted };
}

/** Незаполненная неделя не доказывает отдых. Будущая неделя без занятий не продвигает сценарий. */
function timeline(calendar: BlockCalendar, completed: number, length: BlockLength, mode: Mode, through?: string, adjusted?: ReturnType<typeof lighter>["adjusted"]) {
  const { schedule, current } = calendar;
  const early = mode === "local" || mode === "watch";
  let work = completed;
  let reviewed = false;
  let finished = false;
  return schedule.flatMap((week, i) => {
    if (finished) return [];
    let stage: Stage = "calendar";
    let number: number | undefined;
    const pending = week.sessions.filter(s => s.pending);
    if (!week.sets) stage = "empty";
    else if (through) {
      if (pending.some(s => s.date <= through)) stage = "lighter";
      if (pending.some(s => s.date > through)) {
        if (stage !== "lighter") stage = "restart";
        finished = true;
      }
    } else if (mode === "work" || mode === "baseline" || early) {
      if (reviewed && week.pending) { stage = "restart"; finished = true; }
      else if ((early || work >= length) && (week.pending || !i)) { stage = "review"; reviewed = true; }
      else if (week.pending || (!i && current.ordinary)) {
        number = ++work;
        stage = number === 1 ? "entry" : number === length ? "consolidate" : "work";
      }
    }
    const sessions = week.sessions.map(session => {
      const { counts: _counts, ...s } = session;
      return { ...s, adjusted: adjusted?.get(session), lighter: !!through && s.pending && s.date <= through };
    });
    return [{ ...week, sessions, number, stage }];
  });
}

function nextFocus(mode: Mode, rows: AdaptationReport["rows"], weekly: WeeklyVolumeAdvice) {
  if (mode === "baseline") return "Собери обычные серии одного дня программы: та же техника, тренажёр и число подходов. Не считай пропуски восстановлением.";
  if (mode !== "work") return "Только если самочувствие и повторы с запасом вернулись к обычным: начни с последней устойчивой рабочей схемы, не с рекорда и не с разгрузочного веса.";
  if (weekly.items.some(g => g.advice.kind === "add")) return "Оставь пробный подход в следующем блоке только после двух сопоставимых занятий без потери повторов и запаса. Иначе верни прежнее число подходов.";
  if (rows.some(r => ["load", "moreReps", "moreReserve"].includes(r.trend))) return "Сохрани число подходов там, где растут результаты. Сначала подтверди повторы с запасом, затем пересмотри вес по прогрессии.";
  return "Повтори исходную схему. Сравни последние две серии с предыдущими и меняй только один параметр, если техника и запас сохраняются.";
}

/** Меняя длину блока, перестраиваем только календарь. История и ограничения едины для всех вариантов. */
export function mesocyclePlanner(input: ReviewInput, plan: ProgramReview, options: BlockOptions) {
  const calendar = blockCalendar(input, plan.from);
  const progress = adaptiveProgression(input, plan, options);
  const weekly = weeklyVolume(input, plan, options, options.volumeReferences, progress);
  const { coach } = options;
  const { mode, reason } = state(input, plan, coach, calendar, progress.rows, weekly);
  const { past, current, consecutive, schedule, warnings } = calendar;
  const reduction = mode === "deload" && coach.deload.protocolParams ? lighter(schedule, plan.from, coach.deload.protocolParams) : undefined;
  const preview = reduction?.preview;
  const manual = mode === "manual" ? input.deloadUntil : undefined;
  const through = manual ?? preview?.through;
  const canPlan = mode === "work" || mode === "baseline";
  const locked = schedule.some(w => w.sessions.some(s => s.locked));
  const signals = ["deload", "watch", "local"].includes(mode) ? coach.deload.triggeredSignals : [];
  const step = weekly.items.flatMap(g => {
    const a = g.advice;
    if (!((mode === "local" && a.kind === "reduce") || (mode === "work" && a.kind === "add"))) return [];
    const slots = schedule.flatMap(w => w.sessions).filter(s => s.day === a.step.day && s.date === a.step.date);
    if (slots.length !== 1 || !slots[0].pending) return [];
    return [{ ...a.step, muscle: g.name, kind: a.kind }];
  })[0];
  const evidence = ["pause", "cycle", "empty", "manual"].includes(mode) ? [] : progress.rows.flatMap(row => {
    if (row.free || row.trend === "insufficient" || row.advice.kind === "observe" || row.samples.length !== 4) return [];
    return [{ name: row.name, day: row.day, trend: row.trend, dates: row.samples.map(s => s.date),
      reserve: row.samples.map(s => s.rir.some(n => n == null) ? "—" : Math.min(...s.rir.map(n => n!)).toLocaleString("ru-RU")),
      totals: row.samples.map(s => s.reps.reduce((a, n) => a + n, 0)) }];
  });
  const pending = schedule.flatMap(w => w.sessions).filter(s => s.pending);
  const ramp = mode === "return" ? pending.slice(0, Math.max(1, coach.detraining.rampSessions)).map(s => ({ day: s.day, date: s.date })) : [];
  const focus = nextFocus(mode, progress.rows, weekly);
  return (length: BlockLength = 4, freshStart = false) => {
    const reset = canPlan && freshStart && consecutive > 0;
    const weeks = mode === "empty" ? [] : timeline(calendar, reset ? 0 : consecutive, length, mode, through, reduction?.adjusted);
    const review = weeks.find(w => w.stage === "review");
    const after = through ?? review?.through;
    const next = after && !locked ? pending.find(s => s.date > after) : undefined;
    return { mode, reason, length, reset, ramp, weeks, past, current, consecutive, warnings, manual, preview, signals, step, evidence,
      review, canPlan, next: next ? { date: next.date, day: next.day, sets: next.sets, focus } : undefined };
  };
}
export type Mesocycle = ReturnType<ReturnType<typeof mesocyclePlanner>>;
