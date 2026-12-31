import { targetVolumeRoles } from "./TargetVolumeRoles";
import { BiomechanicsProfileStore } from "./BiomechanicsProfile";
import { JointGuardEngine, JointPainStore } from "./JointGuardEngine";
import { LaidV2Log } from "./LaidV2Log";
import { LaidV2Progression } from "./LaidV2Progression";
import { LAID_V2_WAVE_RIR } from "./laidDupData";
import { DeloadEngine } from "./DeloadEngine";
import { GymInventoryStore } from "./GymInventory";
import {
  EquipmentStepPolicy,
  ProgressionEngine,
  toProgressionInventory,
  type DetrainingPlan,
  type ProgressionInventory,
} from "./ProgressionEngine";
import { WorkoutReference } from "./WorkoutReference";
import { LaidDupPlan, type LaidDayPlan } from "./LaidDupPlan";
import {
  makeWorkout,
  makeExerciseEntry,
  makeSets,
  normalizeWorkoutEntry,
  exerciseForEntry,
  localDate,
} from "../lib/model";
import { MUSCLES } from "../data/muscles";
import { addCalendarDays } from "../lib/calendar";
import { calendarWeekday, TrainingCalendar } from "./TrainingCalendar";
import type {
  Muscle,
  Routine,
  RoutineCycle,
  V2SetMode,
  Workout,
  WorkoutExercise,
} from "../lib/types";

export const DAY_NAMES = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
export { calendarWeekday } from "./TrainingCalendar";
/** Monday-based week number of a calendar date, in whole weeks since 1970. */
function calendarWeekNumber(date: string) {
  const d = new Date(date + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return Math.round(d.getTime() / 604800000);
}
/** Four working weeks, then one deload week at half the sets and 70% of the weight. */
export const DELOAD_CYCLE: RoutineCycle = {
  weeks: 5,
  deloadWeek: 4,
  setFactor: 0.5,
  weightFactor: 0.7,
  deloadRir: 4,
};
export class TrainingProgram {
  constructor(public readonly routine: Routine) {}
  /** Edits one bound without changing the opposite value while a number is being typed. */
  static editRange(
    routine: Routine,
    entry: WorkoutExercise,
    side: "min" | "max",
    raw: string,
  ) {
    if (raw === "")
      return side === "min"
        ? { repMin: undefined, repMax: entry.repMax }
        : { repMin: entry.repMin, repMax: undefined };
    const value = Math.max(1, Math.min(200, Math.round(Number(raw))));
    return side === "min"
      ? { repMin: value, repMax: entry.repMax ?? routine.repMax }
      : { repMin: entry.repMin ?? routine.repMin, repMax: value };
  }
  /** The editor may hold an incomplete pair; only complete, ordered ranges can be saved. */
  static validateRanges(routine: Routine) {
    if (
      !Number.isInteger(routine.repMin) ||
      !Number.isInteger(routine.repMax) ||
      routine.repMin < 1 ||
      routine.repMax > 200 ||
      routine.repMax < routine.repMin
    )
      throw new Error(
        "Общий максимум повторений должен быть не меньше минимума",
      );
    for (const e of routine.exercises) {
      if (e.repMin === undefined && e.repMax === undefined) continue;
      if (
        !Number.isInteger(e.repMin) ||
        !Number.isInteger(e.repMax) ||
        e.repMin! < 1 ||
        e.repMax! > 200 ||
        e.repMax! < e.repMin!
      )
        throw new Error(
          `У «${exerciseForEntry(e)?.name ?? e.exerciseId}» укажи обе границы повторений: максимум не меньше минимума`,
        );
    }
  }

  get workingSets() {
    return this.routine.exercises.reduce(
      (n, e) => n + e.sets.filter((s) => !s.warmup).length,
      0,
    );
  }
  scheduled(date: string) {
    return TrainingCalendar.onDate([this.routine], date).length > 0;
  }
  /** Planned rep range of one movement; the routine range fills the gaps. */
  range(plan: WorkoutExercise) {
    const min = plan.repMin ?? this.routine.repMin;
    return { min, max: plan.repMax ?? Math.max(min, this.routine.repMax) };
  }
  /**
   * 0-based index of the calendar week holding `date`, counted from the first
   * saved workout of this routine. A missed week still advances the cycle: the
   * plan says "каждая пятая неделя", not "каждая пятая тренировка".
   */
  weekIndex(history: Workout[], date: string) {
    const first = history
      .filter((w) => w.routineId === this.routine.id)
      .map((w) => w.programDate ?? w.date)
      .filter((day) => day <= date)
      .sort()[0];
    if (!first) return 0;
    return Math.max(0, calendarWeekNumber(date) - calendarWeekNumber(first));
  }
  isDeload(history: Workout[], date: string) {
    const cycle = this.routine.cycle;
    if (!cycle || cycle.weeks < 2) return false;
    return this.weekIndex(history, date) % cycle.weeks === cycle.deloadWeek;
  }
  /**
   * A deload keeps every movement and every warm-up, but takes a share of the
   * working sets away — at least one working set always stays.
   */
  private deloadSets(plan: WorkoutExercise, cycle: RoutineCycle) {
    const working = plan.sets.filter((s) => !s.warmup);
    const keep = Math.max(1, Math.floor(working.length * cycle.setFactor));
    if (keep >= working.length) return plan.sets;
    const kept = new Set(working.slice(0, keep).map((s) => s.id));
    return plan.sets.filter((s) => s.warmup || kept.has(s.id));
  }
  /**
   * The reference for the next weight is the latest workout that was not itself
   * a deload: after a deload the first working week starts from the same weight
   * as before it, instead of inheriting the reduced one.
   */
  private reference(
    history: Workout[],
    plan: WorkoutExercise,
    skipDeload: boolean,
    today: string,
    timeZone: string,
  ) {
    return WorkoutReference.latest(
      // QA-R06-13: разгрузочные тренировки («[Разгрузка]» в названии или разгрузочная неделя) не бывают базой веса.
      history.filter(
        (w) =>
          (this.routine.historyScope !== "routine" || w.routineId === this.routine.id) &&
          !DeloadEngine.isDeloadName(w.name) &&
          !w.notes?.toLowerCase().includes("разгрузочная неделя") &&
          (!skipDeload || !this.isDeload(history, w.programDate ?? w.date)),
      ),
      plan,
      undefined,
      today,
      { timeZone },
    );
  }
  /**
   * Where each planned weight comes from: "history" when a finished working
   * set of the same movement under the same recording rule exists (the same
   * reference `start` uses), "plan" when the number is the program's own.
   */
  weightSources(
    history: Workout[],
    timeZone: string,
    today = localDate(new Date(), timeZone),
  ): Array<"history" | "plan"> {
    const cycle = !!this.routine.cycle;
    return this.routine.exercises.map((plan) => {
      const previous = this.reference(history, plan, cycle, today, timeZone);
      return previous?.sets.some((s) => !s.warmup && s.done)
        ? "history"
        : "plan";
    });
  }
  /**
   * R03-REQ07: что окажется в первом рабочем подходе и откуда это число. История важнее плана
   * (так делает `start`): «из истории» — с весом последней тренировки, «по плану» — с весом,
   * который записан в программе, «не задан» — когда его нет нигде.
   */
  weightHints(
    history: Workout[],
    timeZone: string,
    today = localDate(new Date(), timeZone),
  ): Array<{ source: "history" | "plan" | "none"; weightKg: number | null }> {
    const cycle = !!this.routine.cycle;
    return this.routine.exercises.map((plan) => {
      const work = this.reference(history, plan, cycle, today, timeZone)?.sets.filter((s) => !s.warmup && s.done) ?? [];
      if (work.length) return { source: "history", weightKg: work[0].weight };
      const planned = plan.sets.find((s) => !s.warmup)?.weight ?? 0;
      return planned > 0 ? { source: "plan", weightKg: planned } : { source: "none", weightKg: null };
    });
  }
  start(
    history: Workout[],
    timeZone: string,
    today = localDate(new Date(), timeZone),
    programDate?: string,
    options?: {
      cycle?: readonly Routine[];
      accountId?: string;
      longLevers?: boolean;
      manualDeload?: boolean;
      trial?: { exercise: string; referenceDate: string; allowedIncrease?: number };
      bodyMassKg?: number;
    },
  ): Workout {
    const r = this.routine;
    const workout = makeWorkout([], [], timeZone);
    // A move changes the training day, not the plan phase (including Laid's independent cycle).
    const phaseDate = programDate ?? today;
    const laidCycle = options?.cycle?.length ? options.cycle : [this.routine];
    const laid = LaidDupPlan.planFor(r, phaseDate, {
      workouts: history,
      cycle: options?.cycle,
      accountId: options?.accountId,
      longLevers: options?.longLevers,
      today,
    });
    const returnPlan =
      laid && r.periodization?.version === "v2" && phaseDate <= today
        ? LaidDupPlan.cycleReturnState(laidCycle, history, today, {
            manualDeload: options?.manualDeload,
          }).plan
        : null;
    const cycle = laid ? undefined : r.cycle;
    const v2 = laid?.version === "v2" ? r.periodization : undefined;
    const referenceHistory = v2 ? history.filter((w) => w.routineId === r.id &&
      (w.programDate ?? w.date) < phaseDate && LaidV2Progression.regular(w)) : history;
    const slotHistory = new Map(v2 ? r.exercises.map((e) => [e.exerciseId, LaidV2Progression.lastSlotSets(history, e, v2.cycleId, v2.day, phaseDate, today)]) : []);
    const deload = !laid && this.isDeload(history, phaseDate);
    const built: Workout = {
      ...workout,
      date: today,
      name: r.name,
      notes:
        deload && cycle
          ? [
              r.notes,
              `Разгрузочная неделя ${cycle.deloadWeek + 1} из ${cycle.weeks}: ${Math.round(
                cycle.setFactor * 100,
              )}% подходов, ${Math.round(
                cycle.weightFactor * 100,
              )}% рабочего веса, остановка за ${cycle.deloadRir} повтора до отказа.`,
            ]
              .filter(Boolean)
              .join("\n\n")
          : r.notes,
      routineId: r.id,
      ...(programDate !== undefined ? { programDate } : {}),
      restSeconds: r.restSeconds,
      exercises: r.exercises.flatMap((plan) => {
        const definition = exerciseForEntry(plan);
        if (!definition) return [];
        const range = this.range(plan);
        const trial = !laid && !cycle && !r.eightDayCycle && !r.periodization && !options?.manualDeload &&
          r.progression === "double" && options?.trial?.exercise === plan.exerciseId ? options.trial : undefined;
        const previous = this.reference(
          trial ? referenceHistory.filter(w => w.routineId === r.id && w.date === trial.referenceDate) : referenceHistory,
          plan,
          !!cycle,
          today,
          timeZone,
        );
        const refs = slotHistory.get(plan.exerciseId);
        const work = refs?.length ? refs : previous?.sets.filter((s) => !s.warmup && s.done && (!v2 ||
          LaidV2Log.working(previous, s) && LaidV2Log.context(previous, s) === LaidV2Log.context(plan) &&
          !s.laidV2?.suppressed && (!s.laidV2?.plan || s.laidV2.plan.cycleId === v2.cycleId && s.laidV2.plan.slot === v2.day &&
            ["normal", "calibration"].includes(s.laidV2.plan.mode)))) ?? [];
        const plannedCount = plan.sets.filter((s) => !s.warmup).length;
        const progressive = definition.catalogRevision !== 1;
        // DUP v2 управляет прогрессией полностью в `withLaid` (`adaptV2AuxSets`) — изолируем его от до-`withLaid` DDP-прохода.
        const canIncrease =
          (!trial || (work.length > 0 && trial.allowedIncrease === Math.round((work[0].weight + r.incrementKg) * 100) / 100)) &&
          !deload &&
          !v2 &&
          r.progression === "double" &&
          progressive &&
          definition.recording.e1rmEligible &&
          work.length === plannedCount &&
          work.length > 0 &&
          work.every((s) => s.reps >= range.max && s.weight > 0) &&
          work.every((s) => s.weight === work[0].weight);
        // Единая политика шага инвентаря (`EquipmentStepPolicy`) вместо дублирования порогов в TrainingProgram.
        const stepPolicy = canIncrease
          ? EquipmentStepPolicy.resolve({
              loadMode: definition.recording.loadMode,
              currentLoadKg: work[0].weight,
              bodyMassKg: options?.bodyMassKg,
              baseRepMin: range.min,
              baseRepMax: range.max,
              stepOverrideKg: r.incrementKg,
              repCap: EquipmentStepPolicy.repCapForExercise(definition),
              requireBodyMass: false,
            })
          : null;
        const relativeJump = stepPolicy?.relJump ?? 0;
        const extendedMet =
          canIncrease &&
          stepPolicy !== null &&
          stepPolicy.canStepUp &&
          work.every((s) => s.reps >= stepPolicy.effectiveRepMax);
        const jumpTooLarge = canIncrease && !extendedMet;
        const shouldRaiseWeight = canIncrease && extendedMet;
        let index = 0;
        const sets = deload && cycle ? this.deloadSets(plan, cycle) : plan.sets;
        return [normalizeWorkoutEntry({
          ...structuredClone(plan),
          ...(v2 && options?.bodyMassKg !== undefined && ["bodyweight", "added_bodyweight", "assisted_bodyweight"].includes(definition.recording.loadMode) ? { bodyMassKg: options.bodyMassKg } : {}),
          ...(r.progression === "double" && !v2
            ? {
                repMin: range.min,
                repMax: jumpTooLarge && stepPolicy ? stepPolicy.effectiveRepMax : range.max,
              }
            : !work.length && plan.repMin === undefined && plan.sets.some((s) => !s.warmup && s.reps > 0)
              ? { repMin: plan.sets.find((s) => !s.warmup)!.reps, repMax: plan.sets.find((s) => !s.warmup)!.reps }
              : {}),
          progressionNote: deload || v2
            ? undefined
            : r.progression === "double" && progressive && shouldRaiseWeight
              ? `Все рабочие подходы прошлого раза достигли ${stepPolicy?.effectiveRepMax ?? range.max} повторений. Предложен шаг +${r.incrementKg} кг; диапазон ${range.min}–${range.max}. Измени вес по самочувствию.`
              : r.progression === "double" && progressive && jumpTooLarge
                ? stepPolicy?.strategy === "intensify_or_swap" && work.every((s) => s.reps >= stepPolicy.effectiveRepMax)
                  ? `Потолок ${stepPolicy.effectiveRepMax} повт. достигнут, а шаг +${r.incrementKg} кг (+${Math.round(relativeJump * 100)}%) слишком резкий. Используй микрошаг, замедленную эксцентрику или вариант на блоке.`
                  : `Шаг +${r.incrementKg} кг — это +${Math.round(relativeJump * 100)}% от ${work[0].weight} кг (слишком резкий скачок). Сначала добавь повторения до ${stepPolicy?.effectiveRepMax ?? range.max + 2} с тем же весом или возьми меньший шаг.`
                : undefined,
          sets: sets
            .filter((s) => s.kind !== "reactivation")
            .map(({ laidV2: _laidV2, timing: _timing, droppedBy: _droppedBy, hardestPhase: _hardestPhase, ...s }) => {
            const idx = s.warmup ? -1 : index++;
            const ref = idx < 0 ? undefined : refs?.length
              ? refs.find((candidate) => candidate.laidV2?.plan?.index === idx) : (work[idx] ?? work.at(-1));
            const raised =
              shouldRaiseWeight && !s.warmup
                ? work[0].weight + r.incrementKg
                : undefined;
            const base = raised ?? (ref ? ref.weight : s.weight);
            return {
              ...s,
              id: crypto.randomUUID(),
              done: false,
              weight:
                deload && cycle
                  ? Math.round(base * cycle.weightFactor * 2) / 2
                  : Math.min(1000, Math.round(base * 100) / 100),
              // R03-REQ02: подход N — из «Прошлого» (как «Повторить прошлые»); без истории повторы и RIR не
              // выдумываются — план программы виден серой подсказкой (repMin/repMax), а не записан как введённое.
              reps: raised !== undefined ? range.min : ref ? ref.reps : s.warmup ? s.reps : 0,
              rir: s.warmup ? s.rir : trial ? null : (ref?.rir ?? null),
              ...(deload && cycle ? { rir: cycle.deloadRir } : {}),
              ...(definition.recording.type === "duration"
                ? {
                    durationSeconds: ref
                      ? (ref.durationSeconds ?? s.durationSeconds)
                      : s.durationSeconds,
                  }
                : {}),
              ...(definition.recording.loadMode === "assisted_bodyweight"
                ? {
                    assistanceKg: ref
                      ? (ref.assistanceKg ?? s.assistanceKg)
                      : s.assistanceKg,
                  }
                : {}),
            };
          }),
        }, definition)];
      }),
    };
    return laid ? this.withLaid(built, laid, {
      returnPlan, accountId: options?.accountId, longLevers: options?.longLevers, cycle: options?.cycle, phaseDate,
      slotHistory, manualDeload: options?.manualDeload,
    }) : built;
  }
  private static detrainEntrySets(
    sets: WorkoutExercise["sets"],
    def: ReturnType<typeof exerciseForEntry>,
    detrainPlan: DetrainingPlan,
    inv: ProgressionInventory,
    entry?: WorkoutExercise,
  ): WorkoutExercise["sets"] {
    const loadMode = def?.recording.loadMode ?? "total_external";
    const scalableWeight = loadMode !== "bodyweight" && loadMode !== "assisted_bodyweight" && def?.recording.type !== "duration";
    const working = sets.filter((s) => !s.warmup);
    if (!working.length) return sets;
    const keepCount = ProgressionEngine.applyDetrainingPlanToSet(
      working[0].weight,
      working.length,
      detrainPlan,
      loadMode,
      inv,
    ).setsCount;
    const keptIds = new Set(working.slice(0, keepCount).map((s) => s.id));
    const rirFloor = detrainPlan.rirFloor;
    return sets
      .filter((s) => s.warmup || keptIds.has(s.id))
      .map((s) => {
        if (s.warmup) return s;
        const nextWeight =
          scalableWeight && s.weight > 0
            ? ProgressionEngine.applyDetrainingPlanToSet(s.weight, keepCount, detrainPlan, loadMode, inv).weightKg
            : s.weight;
        const hasHistoryOrPlan = s.weight > 0 || s.reps > 0;
        const nextRir =
          rirFloor != null && hasHistoryOrPlan
            ? s.rir == null
              ? rirFloor
              : Math.max(s.rir, rirFloor)
            : s.rir;
        const suggested = { ...s, weight: nextWeight, rir: nextRir };
        if (entry && loadMode === "assisted_bodyweight") {
          return LaidV2Log.withLoad(entry, suggested, LaidV2Progression.comfortLoad(entry, s, detrainPlan.weightMultiplier, inv));
        }
        return suggested;
      });
  }
  /**
   * Тренировка программы с периодизацией: у базового упражнения дня тяжёлый подход и четыре рабочих с весами плана
   * (вес из «Прошлого» его не подменяет), у вспомогательных — повторения недели и пометка «добавлено»; в заметке — неделя.
   */
  private withLaid(
    workout: Workout,
    plan: LaidDayPlan,
    options: { returnPlan?: DetrainingPlan | null; accountId?: string; longLevers?: boolean; cycle?: readonly Routine[]; phaseDate: string; slotHistory: Map<string, WorkoutExercise["sets"]>; manualDeload?: boolean },
  ): Workout {
    const p = this.routine.periodization!;
    const day = p.day;
    const subs = (options?.cycle?.length ? LaidDupPlan.cyclePeriodization(options.cycle)?.substitutions : undefined) ?? p.substitutions;
    const totalWeeks = LaidDupPlan.totalWeeks(p);
    const isV2 = p.version === "v2";
    const detrainPlan = isV2 && !plan.isDeload && options?.returnPlan?.active ? options.returnPlan : null;
    const inv = toProgressionInventory(GymInventoryStore.read(options?.accountId));
    const painNow = Date.parse(`${workout.date}T12:00:00Z`);
    const painLogs = isV2 ? JointPainStore.read(undefined, painNow, options.accountId) : [];
    const longLevers =
      options.longLevers ?? BiomechanicsProfileStore.read(undefined, options.accountId).longLevers;
    const guard = painLogs.length ? new JointGuardEngine() : null;
    const restrained = (exerciseId: string) => !!guard && guard.evaluateExerciseSafety(exerciseId, painLogs, longLevers, painNow).action !== "allow";
    const detrainPct = detrainPlan?.active ? Math.round((1 - detrainPlan.weightMultiplier) * 100) : 0;
    const week = LaidDupPlan.weekLabel(plan.position, { isDeload: plan.isDeload, totalWeeks, version: p.version });
    const notesParts = [
      workout.notes,
      week,
      ...(detrainPlan?.active
        ? [
            `${detrainPlan.label} (${detrainPlan.gapDays} дн. без тренировок): мягкий возврат в DUP v2 (−${detrainPct}% веса и снижен объём, RIR ≥ ${detrainPlan.rirFloor}).`,
          ]
        : []),
      ...(plan.isDeload
        ? [
            isV2
              ? "Активная разгрузка DUP v2 (75 % ТМ на базе, −15 % веса и −50 % подходов в подсобке, RIR 4–5)."
              : "Разгрузочная неделя (55–65 %, половина подходов, RIR 3–4).",
          ]
        : []),
    ].filter(Boolean);
    const prescribed: Workout = {
      ...workout,
      notes: notesParts.join("\n\n"),
      exercises: workout.exercises.map((entry) => {
        if (entry.exerciseId === plan.liftExerciseId) {
          const adaptedPull2 =
            isV2 && !plan.isDeload && day === "pull2"
              ? LaidDupPlan.adaptV2AuxSets({
                  day,
                  entry,
                  inWave: plan.position.inWave,
                  subs,
                  version: p.version,
                  isPull2Lift: true,
                  pull2Range: { min: plan.heavy.reps, max: plan.work.reps },
                  previousSets: options.slotHistory.get(entry.exerciseId) ?? [],
                  allowProgress: !detrainPlan?.active && !options.manualDeload && !restrained(entry.exerciseId),
                  inv,
                })
              : null;
          const rawSets = adaptedPull2 ? adaptedPull2.sets : LaidDupPlan.liftSets(plan).map((s, i) => {
            if (!isV2 || plan.prescriptionMode === "percent_1rm") return s;
            const old = entry.sets.filter((x) => !x.warmup)[i];
            if (!old) return s;
            const load = LaidV2Log.load(entry, old);
            return LaidV2Log.withLoad(entry, s, plan.isDeload ? LaidV2Progression.comfortLoad(entry, old, 0.85, inv) : load);
          });
          const sets = rawSets;
          const baseNote = [LaidDupPlan.describe(plan), adaptedPull2?.note].filter(Boolean).join(" ");
          const progressionNote = detrainPlan?.active
            ? `${baseNote}\n${detrainPlan.label} (${detrainPlan.gapDays} дн. паузы): −${detrainPct}% веса, ${sets.length} подх., RIR ≥ ${detrainPlan.rirFloor}.`
            : baseNote;
          return {
            ...entry,
            sets,
            repMin: adaptedPull2?.repMin,
            repMax: adaptedPull2?.repMax,
            progressionNote,
          };
        }
        if (plan.isDeload) {
          const def = exerciseForEntry(entry);
          const loadMode = def?.recording.loadMode;
          const scalableWeight = loadMode !== "bodyweight" && loadMode !== "assisted_bodyweight" && def?.recording.type !== "duration";
          const working = entry.sets.filter((s) => !s.warmup);
          const keep = Math.max(1, Math.floor(working.length * 0.5));
          const keptIds = new Set(working.slice(0, keep).map((s) => s.id));
          const factor = isV2 ? 0.85 : 0.65;
          const sets = entry.sets
            .filter((s) => s.warmup || keptIds.has(s.id))
            .map((s) =>
              s.warmup
                ? s
                : {
                    ...s,
                    ...(isV2 ? LaidV2Log.withLoad(entry, s, LaidV2Progression.comfortLoad(entry, s, factor, inv)) : {
                      weight: scalableWeight && s.weight > 0 ? Math.round(s.weight * factor * 2) / 2 : s.weight,
                    }),
                    rir: isV2 ? 5 : 4,
                  },
            );
          return {
            ...entry,
            sets,
            progressionNote: isV2
              ? "Активная разгрузка DUP v2: −15 % веса, половина подходов, RIR 4–5 (без отказа)."
              : "Разгрузочная неделя: 65 % рабочего веса, половина подходов, RIR 3–4 (без отказа).",
          };
        }
        const reps = LaidDupPlan.auxReps(day, entry.exerciseId, plan.position.inWave, subs, p.version);
        const adaptedAux = LaidDupPlan.adaptV2AuxSets({
          day,
          entry,
          inWave: plan.position.inWave,
          subs,
          version: p.version,
          previousSets: options.slotHistory.get(entry.exerciseId) ?? [],
          allowProgress: !detrainPlan?.active && !options.manualDeload && !restrained(entry.exerciseId),
          inv,
        });
        const sets = adaptedAux.sets;
        if (reps !== null) {
          return {
            ...entry,
            sets,
            repMin: reps,
            repMax: reps,
            progressionNote: detrainPlan?.active
              ? `${adaptedAux.note} ${detrainPlan.label}: −${detrainPct}% веса, RIR ≥ ${detrainPlan.rirFloor}.`
              : adaptedAux.note,
          };
        }
        const addedNote = LaidDupPlan.isAdded(day, entry.exerciseId, subs, p.version)
          ? "Добавлено к оригиналу Лейда: в его таблице этого нет."
          : undefined;
        const detrainSuffix = detrainPlan?.active
          ? `${detrainPlan.label}: мягкий возврат (−${detrainPct}% веса, RIR ≥ ${detrainPlan.rirFloor}).`
          : undefined;
        return {
          ...entry,
          sets,
          ...(adaptedAux.repMin !== undefined ? { repMin: adaptedAux.repMin } : {}),
          ...(adaptedAux.repMax !== undefined ? { repMax: adaptedAux.repMax } : {}),
          progressionNote: [addedNote, adaptedAux.note, detrainSuffix].filter(Boolean).join(" ") || undefined,
        };
      }),
    };
    if (!isV2 || !plan.stimulus) return prescribed;
    const stimulus = plan.stimulus;
    const waveRir = LAID_V2_WAVE_RIR[plan.position.wave];
    return {
      ...prescribed,
      exercises: prescribed.exercises.map((entry) => {
        const def = exerciseForEntry(entry);
        const isMain = entry.exerciseId === plan.liftExerciseId;
        const isTimed = def?.recording.type === "duration";
        const percent = isMain && plan.prescriptionMode === "percent_1rm";
        const wave = LaidDupPlan.auxReps(day, entry.exerciseId, plan.position.inWave, subs, p.version) !== null;
        let index = 0;
        let previousWork: WorkoutExercise["sets"][number] | undefined;
        const logged = entry.sets.map((set) => {
          if (isTimed || set.warmup) return set;
          const i = index++;
          const reps = set.reps || entry.repMin || 8;
          const min = percent || wave ? reps : entry.repMin ?? reps;
          const max = percent || wave ? reps : Math.max(entry.repMax ?? reps, reps);
          const targetReps = Math.max(min, Math.min(max, reps));
          const restInput = previousWork ?? set;
          const restSeconds = LaidDupPlan.restSecondsForSet(day, entry.exerciseId, plan, {
            isTopSet: i <= 1,
            reps: restInput.reps || targetReps,
            substitutions: subs,
            deload: plan.isDeload || options.manualDeload,
          });
          previousWork = set;
          const rir = plan.isDeload || options.manualDeload ? (isMain ? 4 : 5)
            : percent ? (i === 0 ? waveRir.heavyTarget : waveRir.workTarget)
            : isMain && plan.prescriptionMode === "calibration" && i === 0 ? 2.5 : 2;
          const prev = options.slotHistory.get(entry.exerciseId)?.find((s) => s.laidV2?.plan?.index === i);
          const lateFatigue = prev && i >= 2 && i === entry.sets.filter((s) => !s.warmup).length - 1 &&
            LaidV2Log.trustedRest(prev) && LaidV2Log.actualRir(prev) === 0;
          const plannedRest = lateFatigue && !plan.isDeload ? Math.min(300, restSeconds + 30) : restSeconds;
          const mode: V2SetMode = plan.isDeload || options.manualDeload ? "deload"
            : plan.position.finished || plan.position.beforeStart || plan.painFlag && isMain || restrained(entry.exerciseId) ? "adjusted"
            : isMain && day !== "pull2" && !percent ? "calibration" : "normal";
          return {
            ...set, reps: targetReps, rir: null,
            laidV2: { plan: {
              cycleId: p.cycleId, slot: day, scheduledDate: options.phaseDate,
              week: plan.position.week, wave: plan.position.wave, stimulus,
              role: isMain && day !== "pull2" ? (i === 0 ? "top" as const : "backoff" as const) : wave ? "wave" as const : "aux" as const,
              context: LaidV2Log.context(entry, set), index: i,
              ...(percent ? { tmKg: plan.maxKg } : {}), mode,
              target: { loadKg: LaidV2Log.load(entry, set), reps: targetReps, min, max, rir, restSeconds: plannedRest },
            } },
          };
        });
        if (!detrainPlan?.active) return { ...entry, sets: logged };
        const light = TrainingProgram.detrainEntrySets(logged, def, detrainPlan, inv, entry);
        return {
          ...entry,
          sets: light.map((s) => {
            const original = logged.find((x) => x.id === s.id) ?? s;
            const t = LaidV2Log.target(original);
            return t ? LaidV2Log.mod(entry, original, { loadKg: LaidV2Log.load(entry, s), rir: Math.max(t.rir, detrainPlan.rirFloor ?? 0) }, "return") : s;
          }),
        };
      }),
    };
  }

  static empty(): Routine {
    return {
      id: crypto.randomUUID(),
      name: "Моя программа",
      notes: "",
      days: [],
      exercises: [],
      restSeconds: 90,
      progression: "repeat",
      repMin: 8,
      repMax: 12,
      incrementKg: 2.5,
      revision: 0,
    };
  }
  static fromWorkout(workout: Workout): Routine {
    return {
      ...TrainingProgram.empty(),
      name: workout.name,
      notes: workout.notes,
      restSeconds: workout.restSeconds ?? 90,
      exercises: workout.exercises.map((e) => ({
        ...structuredClone(e),
        sets: e.sets
          .filter((s) => !s.droppedBy && s.kind !== "reactivation")
          .map(({ laidV2: _laidV2, timing: _timing, droppedBy: _droppedBy, hardestPhase: _hardestPhase, ...s }) => ({
          ...s,
          id: crypto.randomUUID(),
          done: false,
        })),
      })),
    };
  }
  static starter(kind: "full" | "split" | "ppl" | "strength"): Routine[] {
    const specs: {
      name: string;
      days: number[];
      ids: string[];
      reps: number;
      sets?: number;
    }[] =
      kind === "full"
        ? [
            {
              name: "Всё тело",
              days: [0, 2, 4],
              ids: ["goblet", "bench", "row", "db-rdl", "lateral", "crunch"],
              reps: 10,
            },
          ]
        : kind === "split"
          ? [
              {
                name: "Верх тела",
                days: [0, 3],
                ids: [
                  "bench",
                  "lat-pulldown",
                  "ohp",
                  "row",
                  "curl",
                  "triceps-push",
                ],
                reps: 10,
              },
              {
                name: "Низ тела",
                days: [1, 4],
                ids: [
                  "squat",
                  "rdl",
                  "legcurl-seated",
                  "barbell-hip-thrust",
                  "calf-standing",
                ],
                reps: 10,
              },
            ]
          : kind === "ppl"
            ? [
                {
                  name: "Жимы",
                  days: [0],
                  ids: [
                    "bench",
                    "incline-db",
                    "ohp",
                    "lateral",
                    "triceps-push",
                  ],
                  reps: 10,
                },
                {
                  name: "Тяги",
                  days: [2],
                  ids: ["lat-pulldown", "row", "facepull-er", "curl", "hammer"],
                  reps: 10,
                },
                {
                  name: "Ноги",
                  days: [4],
                  ids: [
                    "squat",
                    "rdl",
                    "legpress",
                    "legcurl-seated",
                    "calf-standing",
                  ],
                  reps: 10,
                },
              ]
            : [
                {
                  name: "База 5 × 5",
                  days: [0, 2, 4],
                  ids: ["squat", "bench", "row"],
                  reps: 5,
                  sets: 5,
                },
              ];
    return specs.map((p) => ({
      ...TrainingProgram.empty(),
      name: p.name,
      days: p.days,
      repMin: p.reps,
      repMax: p.reps === 5 ? 5 : 12,
      exercises: p.ids.map((id) => ({
        ...makeExerciseEntry(id),
        sets: makeSets(p.sets ?? 3, 0, p.reps),
      })),
    }));
  }
  /**
   * "Программа: верх тела + ноги, 5 дней. Версия 2" as five routines.
   * Set counts and rep ranges are copied from the plan; rest and RIR are not
   * prescribed there, so the routine rest stays at 90 s and RIR stays unknown.
   */
  static programV2(): Routine[] {
    const specs: {
      name: string;
      days: number[];
      notes: string;
      items: [id: string, sets: number, repMin: number, repMax: number][];
    }[] = [
      {
        name: "Верх: грудь, спина, трапеция",
        days: [0],
        notes:
          "Понедельник программы v2: 22 подхода. Разминка перед тренировкой обычная, на первое упражнение — два подвода и один подход с 70% рабочего веса.",
        items: [
          ["incline-bar", 3, 6, 8],
          ["row", 3, 6, 10],
          ["flat-db-press", 3, 8, 12],
          ["pullup-weighted", 3, 6, 12],
          ["fly", 2, 12, 15],
          ["pullover-cable", 2, 12, 15],
          ["shrug-bar", 3, 8, 12],
          ["hanging-leg-raise", 3, 8, 15],
        ],
      },
      {
        name: "Плечи и руки",
        days: [1],
        notes:
          "Вторник программы v2: 29 подходов. Здесь средняя дельта получает шесть подходов махов, а брахиалис — обратные сгибания.",
        items: [
          ["ohp", 3, 8, 10],
          ["lateral", 6, 12, 20],
          ["rear-delt-fly", 3, 12, 20],
          ["curl-preacher-ez", 3, 8, 12],
          ["skullcrusher-ez", 3, 8, 12],
          ["hammer", 3, 10, 15],
          ["extension-v-pushdown", 2, 10, 15],
          ["curl-reverse-ez", 3, 10, 15],
          ["woodchopper-cable", 3, 10, 12],
        ],
      },
      {
        name: "Верх: спина, грудь, трапеция",
        days: [3],
        notes:
          "Четверг программы v2: 24 подхода. Тяги идут первыми, жимы после них.",
        items: [
          ["pulldown-reverse", 4, 8, 12],
          ["incline-db", 3, 8, 12],
          ["row-v-grip", 3, 10, 12],
          ["bench", 3, 8, 12],
          ["high-cable-fly", 2, 12, 15],
          ["row-single-cable", 3, 10, 15],
          ["shrug-db-incline", 3, 12, 15],
          ["crunch-incline-plate", 3, 10, 15],
        ],
      },
      {
        name: "Руки, плечи, предплечья",
        days: [4],
        notes:
          "Пятница программы v2: 26 из 32 подходов. Два упражнения на запястья (сгибания и разгибания по 3 подхода) сюда не перенесены: в атласе нет отдельных записей для сгибателей и разгибателей запястья, а приписывать их к другой мышце было бы неправдой. Добавьте их личными упражнениями, если нужны.",
        items: [
          ["curl-incline-db", 3, 10, 12],
          ["extension-overhead-cable", 3, 10, 15],
          ["curl-bar", 2, 10, 12],
          ["extension-v-pushdown", 3, 10, 15],
          ["shoulder-press-machine", 3, 8, 12],
          ["lateral-cable-single", 6, 12, 20],
          ["facepull-er", 3, 15, 20],
          ["ab-roller", 3, 6, 12],
        ],
      },
      {
        name: "Ноги и икры",
        days: [5],
        notes:
          "Суббота программы v2: 25 подходов. Квадрицепсы 13, бицепс бедра 6, ягодицы 10, икры 4.",
        items: [
          ["squat", 4, 6, 10],
          ["rdl", 3, 8, 10],
          ["legpress", 3, 10, 15],
          ["bulgarian-split-squat", 3, 10, 12],
          ["leg-extension", 3, 12, 15],
          ["legcurl-prone", 3, 10, 15],
          ["back-extension", 2, 12, 15],
          ["calf-standing-machine", 4, 12, 20],
        ],
      },
    ];
    return specs.map((spec) => ({
      ...TrainingProgram.empty(),
      name: spec.name,
      notes: spec.notes,
      days: spec.days,
      progression: "double",
      repMin: 8,
      repMax: 12,
      incrementKg: 2.5,
      cycle: { ...DELOAD_CYCLE },
      exercises: spec.items.map(([id, count, repMin, repMax]) => ({
        ...makeExerciseEntry(id),
        sets: makeSets(count, 0, repMin).map((s) => ({ ...s, rir: null })),
        repMin,
        repMax,
      })),
    }));
  }
  /**
   * Weekly per-zone targets derived from the programme's own planned working
   * sets, so "покрытие ориентиров" means "выполнено против запланированного".
   */
  static programV2Goals(): Record<Muscle, number> {
    const totals = Object.fromEntries(MUSCLES.map((m) => [m.id, 0])) as Record<
      Muscle,
      number
    >;
    for (const routine of TrainingProgram.programV2())
      for (const entry of routine.exercises) {
        const count = entry.sets.filter((s) => !s.warmup).length;
        for (const zone of targetVolumeRoles(exerciseForEntry(entry)).primary)
          totals[zone] += count;
      }
    return totals;
  }
}

/** Ближайшая запланированная тренировка после `today` (в пределах недели): день и программа. */
export function nextScheduled(
  routines: Routine[],
  today: string,
): { date: string; dayName: string; routine: Routine } | null {
  for (let offset = 1; offset <= 7; offset++) {
    const date = addCalendarDays(today, offset);
    const routine = routines.find((r) =>
      new TrainingProgram(r).scheduled(date),
    );
    if (routine)
      return { date, dayName: DAY_NAMES[calendarWeekday(date)], routine };
  }
  return null;
}

/** "из истории" / "по плану" / a count of each, for a program card. */
export function weightSourceSummary(sources: Array<"history" | "plan">) {
  const fromHistory = sources.filter((s) => s === "history").length;
  if (!sources.length) return "";
  if (fromHistory === sources.length) return "веса из истории";
  if (fromHistory === 0) return "веса по плану";
  return `веса: ${fromHistory} из истории, ${sources.length - fromHistory} по плану`;
}
