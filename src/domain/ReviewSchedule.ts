import { addCalendarDays, isCalendarDate } from "../lib/calendar";
import type { Routine, Workout } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { LaidDupPlan } from "./LaidDupPlan";
import { ProgressionEngine } from "./ProgressionEngine";
import { TrainingCalendar, type ScheduledTraining } from "./TrainingCalendar";
import { TrainingProgram } from "./TrainingProgram";

type Projection = { routine: Routine; deload?: true };
type ReviewSlot = ScheduledTraining & Projection & { protected: boolean };

/** Как при запуске: сокращаем рабочие строки каждого движения отдельно, не считая разминку. */
function limitSets(routine: Routine, count: (working: number, exerciseId: string) => number): Routine {
  const exercises = routine.exercises.map(entry => {
    const working = entry.sets.filter(s => !s.warmup && !s.droppedBy).length;
    const keep = count(working, entry.exerciseId);
    let index = 0;
    return { ...entry, sets: entry.sets.filter(s => !s.droppedBy && (s.warmup || index++ < keep)) };
  });
  return { ...routine, exercises };
}

function project(slot: ScheduledTraining, routines: Routine[], history: Workout[], warnings: Set<string>, previewFrom: string): Projection {
  const { routine, originalDate, date } = slot;
  const own = LaidDupPlan.periodizationOf(routine);
  if (!own) {
    if (LaidDupPlan.isBroken(routine)) warnings.add("Периодизация повреждена. Учтён сохранённый план без волн Лейда.");
    const { cycle } = routine;
    if (!cycle || !new TrainingProgram(routine).isDeload(history, originalDate)) return { routine };
    return { routine: limitSets(routine, n => Math.max(1, Math.floor(n * cycle.setFactor))), deload: true };
  }

  const cycle = LaidDupPlan.cycleOf(routines, routine);
  const p = LaidDupPlan.cyclePeriodization(cycle) ?? own;
  const v2 = p.version === "v2";
  // start() и даже planFor() в v2 читают локальный инвентарь. В рабочих волнах v2 меняются
  // повторы и веса, но не число подходов дня. Для аудита нужны лишь исключения ниже.
  const plan = v2 ? null : LaidDupPlan.planFor(routine, originalDate, { cycle, workouts: history, today: date });
  const rawWeek = plan?.position.raw ?? LaidDupPlan.weekOf(p.startMonday, originalDate);
  const deload = LaidDupPlan.isDeloadWeek(p, rawWeek);
  if (LaidDupPlan.usesRollingWeek(p)) warnings.add("Плавающая неделя Лейда зависит от выполненных тренировок. Будущие занятия не считаются выполненными.");
  if (LaidDupPlan.weekPosition(p, rawWeek).finished) warnings.add(date > addCalendarDays(previewFrom, 6)
    ? "После конца цикла Лейда в календаре повторяется последняя рабочая неделя."
    : "Цикл Лейда завершён. Как в календаре, повторяется последняя рабочая неделя.");
  if (deload) {
    const lift = LaidDupPlan.dayLiftExerciseId(own.day, p.substitutions, p.version);
    // В разгрузке DUP v2 у базы один верхний и один откатный подход; в v1 берём схему дня.
    const mainSets = 1 + (plan?.work.sets ?? 1);
    return { routine: limitSets(routine, (n, id) => id === lift ? mainSets : Math.max(1, Math.floor(n / 2))), deload: true };
  }
  // Дальние недели — расписание. Отсутствие ещё не наступивших занятий не является паузой.
  if (v2 && originalDate <= date && date <= addCalendarDays(previewFrom, 6)) {
    const { plan: ramp } = LaidDupPlan.cycleReturnState(cycle, history, date);
    if (ramp.active) {
      warnings.add("Объём DUP v2 после паузы рассчитан по доступной истории. Новые записи могут изменить план возврата.");
      return { routine: limitSets(routine, n => ProgressionEngine.applyDetrainingPlanToSet(0, n, ramp).setsCount) };
    }
  }
  return { routine };
}

/** Одна неделя для разбора либо до семи для сценария блока. Слот — план, не запись журнала и не черновик для сохранения.
 * В том числе для уже выполненного дня считаем план один раз. Факты до начала дня определяют
 * фазу и возврат после паузы; перенос меняет дату, но не исходную фазу. */
export function reviewSchedule(routines: readonly Routine[], from: string, workouts: readonly Workout[] = [], weeks: 1 | 7 = 1): {
  slots: ReviewSlot[]; unscheduled: Routine[]; warnings: string[];
} {
  const slots: ReviewSlot[] = [];
  const warnings = new Set<string>();
  const latest = new Map<string, Routine>();
  for (const routine of routines) {
    const prev = latest.get(routine.id);
    if (!prev || routine.revision > prev.revision ||
      (routine.revision === prev.revision && (routine.updatedAt ?? "") > (prev.updatedAt ?? ""))) latest.set(routine.id, routine);
  }
  const plans = [...latest.values()].filter(r => {
    const c = r.eightDayCycle;
    if (!c || (isCalendarDate(c.start) && Number.isInteger(c.day) && c.day >= 1 && c.day <= 8)) return true;
    warnings.add("Некорректное расписание восьмидневного цикла не учтено.");
    return false;
  });
  const unscheduled = plans.filter(r => !r.days.length && !r.eightDayCycle && !r.occurrenceOverrides?.some(o => o.to));
  const span = weeks === 7 ? 49 : 7;
  if (!isCalendarDate(from) || !isCalendarDate(addCalendarDays(from, span - 1))) {
    return { slots, unscheduled, warnings: ["Проверь дату начала семидневного окна."] };
  }
  // У простых недельных шаблонов и восьмидневки объём не зависит от журнала.
  const facts = plans.some(r => r.cycle || r.periodization) ? new AnalyticsFacts([...workouts], {
    now: new Date(`${addCalendarDays(from, 6)}T12:00:00Z`), timeZone: "UTC",
  }).originals().filter(w => w.programDate === undefined || isCalendarDate(w.programDate)) : [];
  const seen = new Set<string>();
  for (let i = 0; i < span; i++) {
    const date = addCalendarDays(from, i);
    const history = i < 7 ? facts.filter(w => w.date < date) : facts;
    for (const slot of TrainingCalendar.onDate(plans, date)) {
      const { routine, originalDate } = slot;
      const key = `${routine.id}:${originalDate}`;
      if (seen.has(key) || !isCalendarDate(originalDate)) continue;
      seen.add(key);
      slots.push({ ...slot, ...project(slot, plans, history, warnings, from),
        protected: !!(routine.cycle || routine.eightDayCycle || routine.periodization !== undefined) });
    }
  }
  if (slots.length && weeks === 1) warnings.add("Учитываем плановые подходы, а не фактическую нагрузку. Вес, повторы и ручную разгрузку на устройстве не пересчитываем.");
  return { slots, unscheduled, warnings: [...warnings] };
}
