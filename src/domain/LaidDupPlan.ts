import { LaidV2Log } from "./LaidV2Log";
import { LaidV2Progression, V2_LIFT_BY_SLOT, type V2TmEvidence } from "./LaidV2Progression";
import { addCalendarDays } from "../lib/calendar";
import { MUSCLES } from "../data/muscles";
import { PeriodizationRules } from "./PeriodizationRules";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";
import { DeloadEngine } from "./DeloadEngine";
import { BodyweightTracker } from "./BodyweightTracker";
import { GymInventoryStore } from "./GymInventory";
import { JointGuardEngine, JointPainStore } from "./JointGuardEngine";
import { ProgressionEngine, roundToEquipment, toProgressionInventory, type DetrainingPlan, type ProgressionInventory } from "./ProgressionEngine";
import { SubstitutionPolicy, type PrescriptionMode, type SubstitutionClass } from "./SubstitutionPolicy";
import { entryName, estimatedOneRepMax, exerciseById, exerciseForEntry, makeExerciseEntry, makeSets } from "../lib/model";
import { quantity } from "../lib/quantity";
import type {
  LaidDay,
  LaidMaxes,
  Muscle,
  Routine,
  RoutinePeriodization,
  SetEntry,
  V2TmStage,
  V2TmAnchor,
  Workout,
  WorkoutExercise,
} from "../lib/types";
import type { EnergyStatus } from "./DeloadEngine";
import { BiomechanicsProfileStore } from "./BiomechanicsProfile";
import {
  LAID_AUTO_NOTICE,
  LAID_DELOAD_NOTICE,
  LAID_HEAVY_PCT,
  LAID_LIFT_EXERCISE,
  LAID_LIFT_LABEL,
  LAID_LIFT_OF,
  LAID_LOAD_NOTICE,
  LAID_NAMES,
  LAID_NOTICE,
  LAID_ORIGINAL,
  LAID_PLAN_MARK,
  LAID_REST_SUMMARY,
  LAID_RHYTHM_WEEKDAYS,
  LAID_SCHEME,
  LAID_SHORT,
  LAID_LONG_LEVERS_SUBS,
  LAID_SPINE_FRIENDLY_SUBS,
  LAID_TRAINING_MAX_FACTOR,
  LAID_V2_DELOAD_WEEK,
  LAID_V2_MAIN_MATRIX,
  LAID_V2_PULL2_ROW,
  LAID_V2_STIMULUS,
  LAID_V2_SUMMARY_BULLETS,
  LAID_V2_TM_FACTOR,
  LAID_V2_TRAP_MATRIX,
  LAID_V2_WAVE_RIR,
  LAID_WAVE_META,
  LAID_WEEKDAY,
  LAID_WEEKS,
  LAID_WORK_PCT,
  MAX_KG,
  WAVE_WEEKS,
  isAxialExercise,
  laidAuxReps,
  laidOriginalIds,
  layoutForVersion,
  liftExerciseForDay,
  resolveLaidExerciseId,
  type HeavyScheme,
  type LaidAutoUpdate,
  type LaidAuxProgressionHint,
  type LaidCalibrationGraduation,
  type LaidCycleState,
  type LaidCycleSummary,
  type LaidDayExercisePreview,
  type LaidDayPlan,
  type LaidExerciseGuidance,
  type LaidExerciseSpec,
  type LaidLastSetSummary,
  type LaidLift,
  type LaidPlanSet,
  type LaidPosition,
  type LaidRhythm,
  type LaidSlotInfo,
  type LaidStimulus,
  type LaidSubstitutions,
  type LaidVersion,
  type LaidVolumeSummary,
  type LaidWaveLiftProgress,
  type LaidWaveWeekPoint,
  type LaidWeekGuide,
  type LaidWeekSlot,
  type WorkReps,
} from "./laidDupData";
import {
  buildAuxProgressionHint,
  buildExerciseGuidance,
  buildExerciseSpec,
  buildWeekGuide,
  buildWeekLabel,
  calcRestSecondsForSet,
  formatCompactDayLine,
  formatDayDescription,
  formatDayLine,
  formatKg,
  formatPct,
  repsWord,
} from "./laidDupGuidance";

export { LAID_WEEKS };
export type {
  LaidAutoUpdate,
  LaidAuxProgressionHint,
  LaidCalibrationGraduation,
  LaidCycleState,
  LaidCycleSummary,
  LaidDay,
  LaidDayExercisePreview,
  LaidDayPlan,
  LaidExerciseGuidance,
  LaidExerciseSpec,
  LaidLastSetSummary,
  LaidLift,
  LaidPlanSet,
  LaidPosition,
  LaidRhythm,
  LaidSlotInfo,
  LaidStimulus,
  LaidSubstitutions,
  LaidVersion,
  LaidVolumeSummary,
  LaidWaveLiftProgress,
  LaidWaveWeekPoint,
  LaidWeekGuide,
  LaidWeekSlot,
};

export type LaidTmSuggestion = {
  lift: LaidLift; fromMax: number; toMax: number; changePct: number;
  status: "increased" | "decreased"; triggerDeloadFlag?: boolean; needsConfirmation?: boolean;
};

export type V2TmReview = LaidTmSuggestion & { evidence: V2TmEvidence };

/**
 * Программа Дэвида Лейда (DUP, 9 недель, 6 дней) по распространяемой таблице `David Laid DUP Program.xlsx`.
 * Схема недель и волн — по таблице; данные и таблицы лежат в `laidDupData.ts`, гайды/RIR/отдых/прогрессия — в `laidDupGuidance.ts`.
 */
export class LaidDupPlan {
  static readonly DAYS: LaidDay[] = PeriodizationRules.DAYS;
  static readonly REST_SECONDS = 180;
  static readonly NAMES = LAID_NAMES;
  static readonly SHORT = LAID_SHORT;
  static readonly ORIGINAL = LAID_ORIGINAL;
  static readonly WEEKDAY = LAID_WEEKDAY;
  static readonly RHYTHM_WEEKDAYS = LAID_RHYTHM_WEEKDAYS;
  static readonly WAVE_META = LAID_WAVE_META;
  static readonly LIFT_OF = LAID_LIFT_OF;
  static readonly LIFT_EXERCISE = LAID_LIFT_EXERCISE;
  static readonly LIFT_LABEL = LAID_LIFT_LABEL;
  static readonly ESTIMATE_DAYS = 182;
  static readonly SUGGEST_DAYS = 28;
  static readonly NOTICE = LAID_NOTICE;
  static readonly AUTO_NOTICE = LAID_AUTO_NOTICE;
  static readonly LOAD_NOTICE = LAID_LOAD_NOTICE;
  static readonly DELOAD_NOTICE = LAID_DELOAD_NOTICE;
  static readonly REST_SUMMARY = LAID_REST_SUMMARY;
  static readonly TRAINING_MAX_FACTOR = LAID_TRAINING_MAX_FACTOR;
  static readonly SPINE_FRIENDLY_SUBS = LAID_SPINE_FRIENDLY_SUBS;
  static readonly LONG_LEVERS_SUBS = LAID_LONG_LEVERS_SUBS;
  static readonly V2_SUMMARY_BULLETS = LAID_V2_SUMMARY_BULLETS;
  static readonly V2_TM_FACTOR = LAID_V2_TM_FACTOR;
  static readonly V2_DELOAD_WEEK = LAID_V2_DELOAD_WEEK;

  static dayShort(day: LaidDay): string {
    return LAID_SHORT[day];
  }

  static dayName(day: LaidDay): string {
    return LAID_NAMES[day];
  }
  static readonly PLAN_MARK = LAID_PLAN_MARK;
  static readonly MAX_KG = MAX_KG;

  static windowText(days: number): string {
    return days % 7 === 0 && days > 28
      ? `за ${quantity(days / 7, "неделю", "недели", "недель")}`
      : `за ${quantity(days, "день", "дня", "дней")}`;
  }

  static slotsForRhythm(rhythm: LaidRhythm): LaidWeekSlot[] {
    const slots: LaidWeekSlot[] = Array.from({ length: 7 }, () => null);
    const map = LAID_RHYTHM_WEEKDAYS[rhythm];
    for (const day of LaidDupPlan.DAYS) slots[map[day]] = day;
    return slots;
  }

  static weekdaysFromSlots(slots: readonly LaidWeekSlot[]): Record<LaidDay, number> {
    const out: Partial<Record<LaidDay, number>> = {};
    slots.forEach((slot, weekday) => {
      if (slot && weekday >= 0 && weekday <= 6 && out[slot] === undefined) out[slot] = weekday;
    });
    for (const day of LaidDupPlan.DAYS) {
      if (out[day] === undefined) out[day] = LAID_WEEKDAY[day];
    }
    return out as Record<LaidDay, number>;
  }

  static slotsFromCycle(cycle: readonly Routine[]): LaidWeekSlot[] {
    const slots: LaidWeekSlot[] = Array.from({ length: 7 }, () => null);
    const unplaced: LaidDay[] = [];
    const byDay = new Map<LaidDay, Routine>();
    for (const r of cycle) {
      const p = LaidDupPlan.periodizationOf(r);
      if (p && !byDay.has(p.day)) byDay.set(p.day, r);
    }
    for (const day of LaidDupPlan.DAYS) {
      const r = byDay.get(day);
      const preferred = r?.days.length ? r.days[0] : LAID_WEEKDAY[day];
      if (preferred >= 0 && preferred <= 6 && slots[preferred] === null) slots[preferred] = day;
      else unplaced.push(day);
    }
    for (const day of unplaced) {
      const free = slots.indexOf(null);
      if (free !== -1) slots[free] = day;
    }
    return slots;
  }

  static moveSlot(slots: readonly LaidWeekSlot[], fromIndex: number, toIndex: number): LaidWeekSlot[] {
    const from = Math.max(0, Math.min(slots.length - 1, Math.trunc(fromIndex)));
    const to = Math.max(0, Math.min(slots.length - 1, Math.trunc(toIndex)));
    if (from === to) return [...slots];
    const next = [...slots];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    return next;
  }

  static swapSlots(slots: readonly LaidWeekSlot[], a: number, b: number): LaidWeekSlot[] {
    if (a === b || a < 0 || b < 0 || a >= slots.length || b >= slots.length) return [...slots];
    const next = [...slots];
    [next[a], next[b]] = [next[b], next[a]];
    return next;
  }

  static assignDay(slots: readonly LaidWeekSlot[], day: LaidDay, targetWeekday: number): LaidWeekSlot[] {
    const from = slots.indexOf(day);
    if (from === -1 || targetWeekday < 0 || targetWeekday >= slots.length) return [...slots];
    return LaidDupPlan.swapSlots(slots, from, targetWeekday);
  }

  static matchingRhythm(slots: readonly LaidWeekSlot[]): LaidRhythm | "custom" {
    for (const rhythm of ["6x1", "3x1x3"] as const) {
      const preset = LaidDupPlan.slotsForRhythm(rhythm);
      if (preset.length === slots.length && preset.every((slot, idx) => slot === slots[idx])) return rhythm;
    }
    return "custom";
  }

  static restWeekday(slots: readonly LaidWeekSlot[]): number | null {
    const idx = slots.indexOf(null);
    return idx === -1 ? null : idx;
  }

  static backToBackNotice(slots: readonly LaidWeekSlot[], dayNames: readonly string[]): string[] {
    const pairs: [LaidDay, LaidDay, string][] = [
      ["legs1", "legs2", "присед два дня подряд"],
      ["push1", "push2", "жимы два дня подряд"],
      ["pull1", "pull2", "становая два дня подряд"],
    ];
    const notes: string[] = [];
    for (const [a, b, reason] of pairs) {
      const ia = slots.indexOf(a);
      const ib = slots.indexOf(b);
      if (ia === -1 || ib === -1) continue;
      const adjacent = Math.abs(ia - ib) === 1 || (ia === 0 && ib === 6) || (ia === 6 && ib === 0);
      if (!adjacent) continue;
      const first = (ia === 6 && ib === 0) ? ia : (ib === 6 && ia === 0) ? ib : Math.min(ia, ib);
      const second = first === ia ? ib : ia;
      notes.push(
        `${LAID_SHORT[slots[first]!]} и ${LAID_SHORT[slots[second]!]} стоят подряд (${dayNames[first]}–${dayNames[second]}) — ${reason}, следи за восстановлением.`,
      );
    }
    return notes;
  }

  static weekdayOf(routine: Routine): number {
    return routine.days.length ? Math.min(...routine.days) : 7;
  }

  private static compareCycleRoutines(x: Routine, y: Routine): number {
    const dx = LaidDupPlan.weekdayOf(x) - LaidDupPlan.weekdayOf(y);
    if (dx !== 0) return dx;
    return (
      LaidDupPlan.DAYS.indexOf(LaidDupPlan.periodizationOf(x)!.day) -
      LaidDupPlan.DAYS.indexOf(LaidDupPlan.periodizationOf(y)!.day)
    );
  }

  static withWeekdays(
    cycle: readonly Routine[],
    weekdays: Record<LaidDay, number>,
    workouts: readonly Workout[],
    today: string,
  ): Routine[] {
    const changed: Routine[] = [];
    for (const r of cycle) {
      const p = LaidDupPlan.periodizationOf(r);
      if (!p) continue;
      const targetDay = weekdays[p.day];
      if (!Number.isInteger(targetDay) || targetDay < 0 || targetDay > 6) continue;
      const overrides = r.occurrenceOverrides ?? [];
      const kept = overrides.filter((o) => {
        if (workouts.some((w) => w.routineId === r.id && w.programDate === o.from)) return true;
        if (o.from < today && (o.to === null || o.to < today)) return true;
        const fromWeekday = (new Date(o.from + "T12:00:00Z").getUTCDay() + 6) % 7;
        return fromWeekday === targetDay;
      });
      const sameDays = r.days.length === 1 && r.days[0] === targetDay;
      const sameOverrides = kept.length === overrides.length;
      if (!sameDays || !sameOverrides) {
        changed.push({
          ...r,
          days: [targetDay],
          occurrenceOverrides: kept.length ? kept : undefined,
        });
      }
    }
    return changed.sort(LaidDupPlan.compareCycleRoutines);
  }

  static trainingMaxFrom1Rm(
    oneRepMaxKg: number,
    factor = LAID_TRAINING_MAX_FACTOR,
    step = factor === LAID_V2_TM_FACTOR ? 0.5 : 2.5,
  ): number {
    if (!Number.isFinite(oneRepMaxKg) || oneRepMaxKg <= 0) return 0;
    return Math.max(2.5, LaidDupPlan.roundKg(oneRepMaxKg * factor, step));
  }

  static isSpineFriendly(subs?: LaidSubstitutions): boolean {
    if (!subs) return false;
    return Object.entries(LAID_SPINE_FRIENDLY_SUBS).every(([from, to]) => subs[from] === to);
  }

  static toggleSpineFriendly(subs: LaidSubstitutions | undefined, enable: boolean): LaidSubstitutions {
    const next: LaidSubstitutions = { ...(subs ?? {}) };
    for (const [from, to] of Object.entries(LAID_SPINE_FRIENDLY_SUBS)) {
      if (enable) next[from] = to;
      else if (next[from] === to) delete next[from];
    }
    return next;
  }

  static isLongLevers(subs?: LaidSubstitutions): boolean {
    if (!subs) return false;
    return Object.entries(LAID_LONG_LEVERS_SUBS).every(([from, to]) => subs[from] === to);
  }

  static toggleLongLevers(subs: LaidSubstitutions | undefined, enable: boolean): LaidSubstitutions {
    const next: LaidSubstitutions = { ...(subs ?? {}) };
    for (const [from, to] of Object.entries(LAID_LONG_LEVERS_SUBS)) {
      if (enable) next[from] = to;
      else if (next[from] === to) delete next[from];
    }
    return next;
  }

  private static uniqueDeloadWeeks(deloadWeeks?: readonly number[]): number[] {
    if (!deloadWeeks?.length) return [];
    return [...new Set(deloadWeeks.map((w) => Math.trunc(w)).filter((w) => w >= 0))].sort((a, b) => a - b);
  }

  static totalWeeks(p?: Pick<RoutinePeriodization, "deloadWeeks" | "version">): number {
    const deloads = LaidDupPlan.uniqueDeloadWeeks(p?.deloadWeeks);
    if (!deloads.length) return LAID_WEEKS;
    if (p?.version === "v2") {
      // A late deload can fall in a week created by a previous one. Preserve all nine training weeks.
      let length = LAID_WEEKS;
      for (const week of deloads) length = Math.max(length + 1, week + 1);
      return length;
    }
    const midDeloads = deloads.filter((w) => w < LAID_WEEKS).length;
    const maxDeload = Math.max(...deloads);
    return Math.max(LAID_WEEKS + midDeloads, maxDeload + 1);
  }

  static isDeloadWeek(p: Pick<RoutinePeriodization, "deloadWeeks" | "version"> | undefined, raw: number): boolean {
    const idx = Math.trunc(raw);
    return !!p?.deloadWeeks?.includes(idx);
  }

  /** Плавающий режим недель (только по явному выбору в v1; в v2 всегда календарный прогресс, чтобы пропуски не «замораживали» волну 1). */
  static usesRollingWeek(p?: Pick<RoutinePeriodization, "weekMode" | "version">): boolean {
    if (!p || p.version === "v2") return false;
    return p.weekMode === "rolling";
  }

  /** Календарный индекс недели (0-based), с которой начинается `trainingWeek` (учитывая встроенные разгрузки, включая разгрузку на 0-й неделе). */
  static rawWeekStart(p: Pick<RoutinePeriodization, "deloadWeeks" | "version">, trainingWeek: number): number {
    const target = Math.max(0, Math.trunc(trainingWeek));
    const deloads = LaidDupPlan.uniqueDeloadWeeks(p.deloadWeeks);
    if (!deloads.length) return target;
    let passed = 0;
    const limit = LaidDupPlan.totalWeeks(p) + target + deloads.length + 2;
    for (let raw = 0; raw <= limit; raw++) {
      if (deloads.includes(raw)) continue;
      if (passed === target) return raw;
      passed++;
    }
    return target;
  }

  /** Сколько календарных дней прошло с последней выполненной силовой тренировки цикла до `today` (0, если записей нет). */
  static cycleGapDays(cycle: readonly Routine[], workouts: readonly Workout[], today: string): number {
    const ids = new Set(cycle.map((r) => r.id));
    const names = new Set(cycle.map((r) => r.name));
    let latest: string | null = null;
    for (const w of workouts) {
      if (w.date >= today) continue;
      const belongs = w.routineId ? ids.has(w.routineId) : names.has(w.name);
      if (!belongs) continue;
      if (!w.exercises.some((e) => e.sets.some((s) => s.done && !s.warmup))) continue;
      if (!latest || w.date > latest) latest = w.date;
    }
    if (!latest) return 0;
    const ms = new Date(`${today}T12:00:00Z`).getTime() - new Date(`${latest}T12:00:00Z`).getTime();
    return Math.max(0, Math.round(ms / 86_400_000));
  }

  /**
   * Полное состояние возврата после перерыва для DUP v2:
   * - учитывает многосессионный плавный вход (`rampSessions` 1..4 из `DetrainingPlan`), чтобы возврат не обнулялся сразу после 1 тренировки;
   * - отключает снижение веса, если уже активна ручная разгрузка или встроенная разгрузка недели;
   * - при долгой паузе (>= 14 дней) вычисляет безопасный откат календарного старта цикла (`rewindStartMonday`), чтобы не прыгать с Волны 1 сразу на пик.
   */
  static cycleReturnState(
    cycle: readonly Routine[],
    workouts: readonly Workout[],
    today: string,
    options: { manualDeload?: boolean } = {},
  ): {
    plan: ReturnType<typeof ProgressionEngine.evaluateDetraining>;
    sessionIndex: number;
    rewind: {
      fromRawWeek: number;
      toRawWeek: number;
      newStartMonday: string;
    } | null;
  } {
    const emptyPlan = ProgressionEngine.evaluateDetraining(0);
    const ids = new Set(cycle.map((r) => r.id));
    const names = new Set(cycle.map((r) => r.name));
    const dates = [
      ...new Set(
        LaidDupPlan.uniqueWorkouts(workouts)
          .filter((w) => {
            if (w.date >= today) return false;
            const belongs = w.routineId ? ids.has(w.routineId) : names.has(w.name);
            return belongs && w.exercises.some((e) => e.sets.some((s) => s.done && !s.warmup));
          })
          .map((w) => w.date),
      ),
    ].sort();
    if (!dates.length) return { plan: emptyPlan, sessionIndex: 0, rewind: null };

    const daysBetween = (fromIso: string, toIso: string) =>
      Math.max(
        0,
        Math.round(
          (new Date(`${toIso}T12:00:00Z`).getTime() - new Date(`${fromIso}T12:00:00Z`).getTime()) /
            86_400_000,
        ),
      );

    const lastDate = dates[dates.length - 1];
    const gapSinceLast = daysBetween(lastDate, today);

    // Предложение отката календарного старта при длинной паузе >= 14 дней (минимум 2 пропущенные недели)
    let rewind: { fromRawWeek: number; toRawWeek: number; newStartMonday: string } | null = null;
    const first = cycle[0]?.periodization;
    if (first && first.version === "v2" && gapSinceLast >= 14) {
      const calRaw = LaidDupPlan.weekOf(first.startMonday, today);
      const lastRaw = LaidDupPlan.weekOf(first.startMonday, lastDate);
      if (calRaw >= lastRaw + 2 && lastRaw >= 0) {
        const total = LaidDupPlan.totalWeeks(first);
        const targetRaw = Math.min(total - 1, Math.max(0, lastRaw + 1));
        const shiftWeeks = calRaw - targetRaw;
        if (shiftWeeks >= 1) {
          rewind = {
            fromRawWeek: Math.min(total - 1, Math.max(0, calRaw)),
            toRawWeek: targetRaw,
            newStartMonday: addCalendarDays(first.startMonday, shiftWeeks * 7),
          };
        }
      }
    }

    if (options.manualDeload) {
      return { plan: emptyPlan, sessionIndex: 0, rewind };
    }

    if (gapSinceLast >= 7) {
      return {
        plan: ProgressionEngine.evaluateDetraining(gapSinceLast),
        sessionIndex: 1,
        rewind,
      };
    }

    // Ищем недавний перерыв >= 7 дней перед последними возвратными тренировками (< 4 сессий назад)
    for (let idx = dates.length - 1; idx >= 1 && dates.length - idx <= 4; idx--) {
      const gap = daysBetween(dates[idx - 1], dates[idx]);
      if (gap < 7) continue;
      const base = ProgressionEngine.evaluateDetraining(gap);
      const completedAfterBreak = dates.length - idx;
      if (base.active && completedAfterBreak < base.rampSessions) {
        const progress = completedAfterBreak / base.rampSessions;
        const weightMultiplier =
          Math.round((base.weightMultiplier + (1 - base.weightMultiplier) * progress) * 1000) / 1000;
        const volumeMultiplier =
          Math.round((base.volumeMultiplier + (1 - base.volumeMultiplier) * progress) * 1000) / 1000;
        const stepFloor =
          base.rirFloor != null ? Math.max(2, base.rirFloor - Math.floor(completedAfterBreak / 2)) : null;
        return {
          plan: {
            ...base,
            weightMultiplier,
            volumeMultiplier,
            rirFloor: stepFloor,
            label: `${base.label} (шаг ${completedAfterBreak + 1}/${base.rampSessions})`,
          },
          sessionIndex: completedAfterBreak + 1,
          rewind,
        };
      }
      break;
    }

    return { plan: emptyPlan, sessionIndex: 0, rewind };
  }

  /** Сдвигает календарный старт цикла `startMonday` без потери уже записанной истории. */
  static rewindCycleStart(cycle: readonly Routine[], newStartMonday: string): Routine[] {
    return cycle.map((r) => {
      if (!r.periodization) return r;
      const nextP: RoutinePeriodization = {
        ...r.periodization,
        startMonday: newStartMonday,
      };
      if (nextP.version === "v2") delete nextP.weekMode;
      return {
        ...r,
        periodization: nextP,
      };
    });
  }

  static effectiveRawWeek(
    cycle: readonly Routine[],
    workouts: readonly Workout[],
    today: string,
  ): number {
    const first = cycle[0]?.periodization;
    if (!first) return 0;
    const calRaw = LaidDupPlan.weekOf(first.startMonday, today);
    if (!LaidDupPlan.usesRollingWeek(first)) return calRaw;
    if (calRaw < 0) return calRaw;
    const ids = new Set(cycle.map((r) => r.id));
    let completed = 0;
    for (const w of workouts) {
      if (!w.routineId || !ids.has(w.routineId)) continue;
      const eff = w.programDate ?? w.date;
      if (eff < first.startMonday) continue;
      if (w.exercises.some((e) => e.sets.some((s) => s.done && !s.warmup))) completed++;
    }
    return Math.floor(completed / Math.max(1, cycle.length));
  }

  static weekPosition(
    p: Pick<RoutinePeriodization, "deloadWeeks" | "version">,
    rawWeek: number,
  ): LaidPosition {
    const raw = Math.trunc(rawWeek);
    const deloads = LaidDupPlan.uniqueDeloadWeeks(p.deloadWeeks);
    const isDeload = deloads.includes(raw);
    const deloadsBefore = deloads.filter((w) => w < raw).length;
    const effectiveIdx = isDeload ? Math.max(0, raw - deloadsBefore - 1) : raw - deloadsBefore;
    return { ...LaidDupPlan.position(effectiveIdx), raw };
  }

  static uniqueWorkouts(workouts: readonly Workout[]): Workout[] {
    const unique = new Map<string, Workout>();
    for (const w of workouts) {
      const prev = unique.get(w.id);
      if (
        !prev ||
        (w.revision ?? 0) > (prev.revision ?? 0) ||
        ((w.revision ?? 0) === (prev.revision ?? 0) && (w.updatedAt ?? "") > (prev.updatedAt ?? ""))
      ) {
        unique.set(w.id, w);
      }
    }
    return [...unique.values()];
  }

  private static mergePeriodizationForRoutine(
    own: RoutinePeriodization,
    canonical: RoutinePeriodization,
  ): RoutinePeriodization {
    const mergedSubs = canonical.substitutions ?? own.substitutions;
    const next: RoutinePeriodization = {
      ...canonical,
      day: own.day,
      ...(mergedSubs ? { substitutions: mergedSubs } : {}),
    };
    if (!mergedSubs) delete next.substitutions;
    if (next.version === "v2") delete next.weekMode;
    return next;
  }

  /**
   * Каноническая периодизация цикла: объединяет `substitutions` со всех дней (лечит рассинхрон
   * при правке одного дня или частичном сохранении) и выбирает самую свежую стадию максимумов.
   */
  static cyclePeriodization(cycle: readonly Routine[]): RoutinePeriodization | undefined {
    const ordered = [...cycle]
      .filter((r) => LaidDupPlan.periodizationOf(r))
      .sort(LaidDupPlan.compareCycleRoutines);
    if (!ordered.length) return undefined;
    let chosen = LaidDupPlan.periodizationOf(ordered[0])!;
    let chosenRoutine = ordered[0];
    for (const r of ordered) {
      const p = LaidDupPlan.periodizationOf(r)!;
      const chosenEarlier = chosen.earlier?.length ?? 0;
      const pEarlier = p.earlier?.length ?? 0;
      if (
        p.maxesFromWeek > chosen.maxesFromWeek ||
        (p.maxesFromWeek === chosen.maxesFromWeek && (pEarlier > chosenEarlier ||
          (p.version === "v2" && pEarlier === chosenEarlier && (r.updatedAt ?? "") > (chosenRoutine.updatedAt ?? ""))))
      ) {
        chosen = p;
        chosenRoutine = r;
      }
    }
    const mergedSubs: LaidSubstitutions = {};
    for (const r of ordered) {
      const p = LaidDupPlan.periodizationOf(r)!;
      if (!p.substitutions) continue;
      for (const [orig, repl] of Object.entries(p.substitutions)) {
        const ownLiftOrig = liftExerciseForDay(p.day, p.version);
        if (mergedSubs[orig] === undefined || orig === ownLiftOrig) {
          mergedSubs[orig] = repl;
        }
      }
    }
    const normalizedSubs = LaidDupPlan.normalizeSubstitutions(mergedSubs);
    const out: RoutinePeriodization = {
      ...chosen,
      ...(normalizedSubs ? { substitutions: normalizedSubs } : {}),
    };
    if (!normalizedSubs) delete out.substitutions;
    if (out.version === "v2") delete out.weekMode;
    return out;
  }

  static cycleState(
    cycle: readonly Routine[],
    workouts: readonly Workout[],
    today: string,
  ): LaidCycleState {
    const first = LaidDupPlan.cyclePeriodization(cycle) ?? cycle[0].periodization!;
    const totalWeeks = LaidDupPlan.totalWeeks(first);
    const rawWeek = LaidDupPlan.effectiveRawWeek(cycle, workouts, today);
    const isCurrentDeload = LaidDupPlan.isDeloadWeek(first, rawWeek);
    const deloadsBefore = (first.deloadWeeks ?? []).filter((w) => w < rawWeek).length;
    const position = LaidDupPlan.weekPosition(first, rawWeek);
    const activeMaxes = LaidDupPlan.maxesFor(first, position.week);
    const statusWeek = position.beforeStart ? 0 : Math.min(totalWeeks - 1, Math.max(0, rawWeek));
    const weekGuide = buildWeekGuide(position, {
      light: first.light,
      deload: isCurrentDeload,
      totalWeeks,
      version: first.version,
    });
    return {
      first,
      rawWeek,
      totalWeeks,
      isCurrentDeload,
      deloadsBefore,
      position,
      activeMaxes,
      statusWeek,
      weekGuide,
    };
  }

  static cycleSummary(
    cycle: readonly Routine[],
    workouts: Workout[],
    today: string,
  ): LaidCycleSummary {
    const first = LaidDupPlan.cyclePeriodization(cycle) ?? cycle[0].periodization!;
    const ids = new Set(cycle.map((r) => r.id));
    const plannedSessions = LaidDupPlan.totalWeeks(first) * Math.max(1, cycle.length);
    let completedSessions = 0;
    let totalTonnageKg = 0;
    for (const w of LaidDupPlan.uniqueWorkouts(workouts)) {
      if (!w.routineId || !ids.has(w.routineId)) continue;
      const eff = w.programDate ?? w.date;
      if (eff < first.startMonday || eff > today) continue;
      let hasWork = false;
      for (const e of w.exercises) {
        const def = exerciseForEntry(e);
        const mult = def?.recording.loadMode === "per_implement" ? (def.recording.implementCount ?? 1) : 1;
        for (const s of e.sets) {
          if (!s.done || s.warmup) continue;
          hasWork = true;
          if (s.weight > 0 && s.reps > 0) {
            const sides =
              def?.recording.repsMode === "per_side" && (s.performedSides ?? e.performedSides ?? "both") === "both"
                ? 2
                : 1;
            totalTonnageKg += s.weight * s.reps * mult * sides;
          }
        }
      }
      if (hasWork) completedSessions++;
    }
    const tmFactor = first.version === "v2" ? LaidDupPlan.V2_TM_FACTOR : LaidDupPlan.TRAINING_MAX_FACTOR;
    const startMaxes = LaidDupPlan.maxesFor(first, 0);
    const lifts = (["squat", "bench", "deadlift", "ohp"] as const).map((lift) => {
      const startMax = startMaxes[lift];
      const id = LaidDupPlan.liftExerciseId(lift, first.substitutions, first.version);
      const v2 = first.version === "v2";
      const evidence = v2 ? LaidDupPlan.uniqueWorkouts(workouts).filter((w) => ids.has(w.routineId ?? "")) : workouts;
      const bestE1rm = v2 ? LaidDupPlan.v2AnchorEstimate(evidence, id, today) : LaidDupPlan.estimate(workouts, lift, first.startMonday, today, id, 10);
      const active = LaidDupPlan.maxesFor(first, LAID_WEEKS - 1)[lift];
      const isCalOrPain = first.calibrationLifts?.includes(lift) || first.painFlags?.includes(lift);
      const failedPeak = v2 && evidence.some((w) => w.exercises.some((e) => e.exerciseId === id && e.sets.some((s) => s.laidV2?.plan?.cycleId === first.cycleId && s.laidV2.plan.wave === 3 && s.laidV2.plan.role === "top" && s.done && LaidV2Log.actualRir(s) === 0)));
      const estimateTm = bestE1rm === null ? null : LaidDupPlan.trainingMaxFrom1Rm(bestE1rm, tmFactor);
      const suggestedNextTm = v2 ? isCalOrPain || estimateTm === null ? null : Math.min(estimateTm, failedPeak ? active : Math.floor(active * 1.025 * 2) / 2) : estimateTm;
      const deltaKg = v2 ? (isCalOrPain ? null : Math.round((active - startMax) * 10) / 10)
        : bestE1rm !== null && !isCalOrPain ? Math.round((bestE1rm - startMax) * 10) / 10 : null;
      return {
        lift,
        name: LaidDupPlan.liftLabel(lift, first.substitutions, first.version),
        startMax,
        bestE1rm,
        suggestedNextTm,
        deltaKg,
      };
    });
    return {
      completedSessions,
      plannedSessions,
      adherencePct: Math.min(100, Math.round((completedSessions / plannedSessions) * 100)),
      totalTonnageKg: Math.round(totalTonnageKg),
      lifts,
    };
  }

  /**
   * Оценка RIR-нормализованного 1ПМ (Anchored Exponential) по последним тренировкам для подсказок калибровки.
   */
  static calibrationEstimateForLift(
    workouts: readonly Workout[],
    exerciseId: string,
    since: string,
    until: string,
  ): number | null {
    let best1Rm: number | null = null;
    for (const w of LaidDupPlan.uniqueWorkouts(workouts)) {
      if (DeloadEngine.isDeloadName(w.name)) continue;
      const eff = w.programDate ?? w.date;
      if (eff < since || w.date > until) continue;
      for (const entry of w.exercises) {
        if (entry.exerciseId !== exerciseId) continue;
        for (const set of entry.sets) {
          if (!set.done || set.warmup || set.weight <= 0 || set.reps < 1 || set.reps > 12) continue;
          const rom = set.execution?.rom ?? entry.execution?.rom;
          if (rom === "shortened_partial" || rom === "lengthened_partial") continue;
          const est = OneRepMaxFormulas.rirAdjustedAnchored(set.weight, set.reps, set.rir, 12);
          if (est !== null && (best1Rm === null || est > best1Rm)) best1Rm = est;
        }
      }
    }
    return best1Rm !== null && best1Rm >= 5 ? Math.round(best1Rm * 10) / 10 : null;
  }

  /** The same six most recent distinct dates power both the estimate and its explanation. */
  static v2StartHistory(workouts: readonly Workout[], exerciseId: string, today: string) {
    const points = exerciseById(exerciseId) ? LaidV2Progression.anchors(
      LaidDupPlan.uniqueWorkouts(workouts), makeExerciseEntry(exerciseId),
      addCalendarDays(today, -LaidDupPlan.ESTIMATE_DAYS), today,
    ).slice(0, 6) : [];
    const stale = points.length > 0 && points[0].date < addCalendarDays(today, -90);
    const estimate = points.length >= 2 && !stale ? LaidV2Progression.aggregate(points, today) : null;
    return { points, stale, estimate };
  }

  static v2AnchorEstimate(workouts: readonly Workout[], exerciseId: string, today: string): number | null {
    return LaidDupPlan.v2StartHistory(workouts, exerciseId, today).estimate;
  }

  static calibrationReady(
    p: RoutinePeriodization,
    workouts: Workout[],
    today: string,
  ): LaidCalibrationGraduation[] {
    if (!p.calibrationLifts?.length) return [];
    if (p.version === "v2") {
      const history = LaidDupPlan.uniqueWorkouts(workouts);
      return p.calibrationLifts.flatMap((lift) => {
        if (p.painFlags?.includes(lift)) return [];
        const exerciseId = LaidDupPlan.liftExerciseId(lift, p.substitutions, "v2");
        const original = exerciseById(LaidDupPlan.baseLiftExerciseId(lift, "v2"));
        if (SubstitutionPolicy.classify(original, exerciseById(exerciseId), { hasOwnHistory: true }).prescriptionMode !== "percent_1rm") return [];
        const points = LaidV2Progression.anchors(history, makeExerciseEntry(exerciseId), addCalendarDays(today, -90), today);
        const inCycle = points.filter((s) => s.date >= p.startMonday);
        if (!inCycle.length || points.length < 2 && (lift === "squat" || inCycle[0].comparableCount < 2)) return [];
        const estimated1Rm = LaidV2Progression.aggregate(inCycle.length >= 2 ? inCycle : points, today);
        return estimated1Rm === null ? [] : [{ lift, exerciseId, exerciseName: LaidDupPlan.liftLabel(lift, p.substitutions, "v2"), sessions: points.length, estimated1Rm, suggestedTm: LaidDupPlan.v2TmFromAnchor({ mode: "estimated", kg: estimated1Rm }) }];
      });
    }
    const tmFactor = LaidDupPlan.TRAINING_MAX_FACTOR;
    const unique = LaidDupPlan.uniqueWorkouts(workouts);
    const windowSince = addCalendarDays(today, -LaidDupPlan.ESTIMATE_DAYS);
    const recentSince = windowSince < p.startMonday ? windowSince : p.startMonday;
    const out: LaidCalibrationGraduation[] = [];
    for (const lift of p.calibrationLifts) {
      if (p.painFlags?.includes(lift)) continue;
      const exerciseId = LaidDupPlan.liftExerciseId(lift, p.substitutions, p.version);
      const inCycleSessions = new Set<string>();
      const recentSessions = new Set<string>();
      let best1RmInCycle: number | null = null;
      let best1RmRecent: number | null = null;
      for (const w of unique) {
        if (DeloadEngine.isDeloadName(w.name) || w.date > today) continue;
        const eff = w.programDate ?? w.date;
        if (eff < recentSince) continue;
        const inCycle = eff >= p.startMonday;
        let sessionHasQualifying = false;
        for (const entry of w.exercises) {
          if (entry.exerciseId !== exerciseId) continue;
          for (const set of entry.sets) {
            if (!set.done || set.warmup || set.weight <= 0 || set.reps < 1 || set.reps > 12) continue;
            const rom = set.execution?.rom ?? entry.execution?.rom;
            if (rom === "shortened_partial" || rom === "lengthened_partial") continue;
            const est = OneRepMaxFormulas.rirAdjustedEpley(set.weight, set.reps, set.rir);
            if (est === null) continue;
            sessionHasQualifying = true;
            if (best1RmRecent === null || est > best1RmRecent) best1RmRecent = est;
            if (inCycle) {
              if (best1RmInCycle === null || est > best1RmInCycle) best1RmInCycle = est;
            }
          }
        }
        if (sessionHasQualifying) {
          const key = `${w.id}:${w.date}`;
          recentSessions.add(key);
          if (inCycle) inCycleSessions.add(key);
        }
      }
      // В DUP v2 жим, тяга и жим стоя идут 1 раз в неделю: полной тренировки (>=2 сетов с RIR) достаточно для старта % DUP;
      // в остальных случаях (или для приседа 2x/нед) ждём >=2 сессий (включая недавнюю историю при наличии >=1 в цикле).
      const enoughInCycle = inCycleSessions.size >= 2;
      const enoughWithRecent = inCycleSessions.size >= 1 && recentSessions.size >= 2;
      if (!enoughInCycle && !enoughWithRecent) continue;
      const best1Rm = best1RmInCycle ?? best1RmRecent;
      if (best1Rm === null || best1Rm < 5) continue;
      const estimated1Rm = Math.round(best1Rm * 10) / 10;
      const suggestedTm = Math.min(MAX_KG, LaidDupPlan.trainingMaxFrom1Rm(estimated1Rm, tmFactor));
      const sessions = Math.max(inCycleSessions.size, enoughWithRecent ? recentSessions.size : inCycleSessions.size);
      out.push({
        lift,
        exerciseId,
        exerciseName: LaidDupPlan.liftLabel(lift, p.substitutions, p.version),
        sessions,
        estimated1Rm,
        suggestedTm,
      });
    }
    return out;
  }

  static auxProgressionHint(
    entry: Parameters<typeof buildAuxProgressionHint>[0],
    previousWorkingSets: readonly SetEntry[],
    inv?: ProgressionInventory,
  ): LaidAuxProgressionHint | null {
    return buildAuxProgressionHint(entry, previousWorkingSets, inv);
  }

  static liftModeOf(
    p: Pick<RoutinePeriodization, "calibrationLifts" | "painFlags" | "substitutions" | "version">,
    lift: LaidLift,
  ): "percent_1rm" | "calibration" | "pain" | "rir_range" {
    if (p.painFlags?.includes(lift)) return "pain";
    if (p.calibrationLifts?.includes(lift)) return "calibration";
    const origId = LaidDupPlan.baseLiftExerciseId(lift, p.version);
    const resolvedId = LaidDupPlan.liftExerciseId(lift, p.substitutions, p.version);
    if (resolvedId !== origId) {
      const compat = SubstitutionPolicy.classify(exerciseById(origId), exerciseById(resolvedId), {
        hasOwnHistory: true,
        painFlag: false,
      });
      if (compat.prescriptionMode === "rir_range") return "rir_range";
    }
    return "percent_1rm";
  }

  static weekGuide(
    position: LaidPosition,
    options: { light?: boolean; deload?: boolean; totalWeeks?: number; version?: LaidVersion } = {},
  ): LaidWeekGuide {
    return buildWeekGuide(position, options);
  }

  static exerciseGuidance(
    day: LaidDay,
    exerciseId: string,
    plan: LaidDayPlan,
    substitutions?: LaidSubstitutions,
    options: { deload?: boolean } = {},
  ): LaidExerciseGuidance {
    return buildExerciseGuidance(day, exerciseId, plan, substitutions, options);
  }

  static restSecondsForSet(
    day: LaidDay,
    exerciseId: string,
    plan: LaidDayPlan,
    options: { isTopSet?: boolean; reps?: number; substitutions?: LaidSubstitutions; deload?: boolean } = {},
  ): number {
    return calcRestSecondsForSet(day, exerciseId, plan, options);
  }

  static roundKg(kg: number, step = 2.5): number {
    if (!Number.isFinite(kg) || kg <= 0) return 0;
    const cleanStep = Number.isFinite(step) && step > 0 ? step : 2.5;
    return Math.round(Math.floor(kg / cleanStep + 0.5 + 1e-9) * cleanStep * 100) / 100;
  }

  static weight(maxKg: number, percent: number, step = 2.5): number {
    return LaidDupPlan.roundKg((maxKg * percent) / 100, step);
  }

  /**
   * Round to available load. Equal weights across waves are allowed: never manufacture
   * additional reps or a full plate jump to make a nominal percentage increase visible.
   */
  static roundV2Load(raw: number, round: (raw: number, direction: "nearest" | "floor") => number): number {
    const nearest = round(raw, "nearest");
    if (nearest <= raw * 1.035) return nearest;
    const floor = round(raw, "floor");
    return floor <= raw * 1.035 ? floor : 0;
  }

  static weekOf(startMonday: string, date: string): number {
    const day = (iso: string) => Math.round(new Date(iso + "T12:00:00Z").getTime() / 86_400_000);
    const monday = addCalendarDays(date, -((new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7));
    return Math.round((day(monday) - day(startMonday)) / 7);
  }

  static position(raw: number): LaidPosition {
    const n = Number.isFinite(raw) ? Math.trunc(raw) : 0;
    const week = Math.max(0, Math.min(LAID_WEEKS - 1, n));
    return {
      raw: n,
      week,
      wave: (Math.floor(week / WAVE_WEEKS) + 1) as 1 | 2 | 3,
      inWave: (week % WAVE_WEEKS) as 0 | 1 | 2,
      finished: n >= LAID_WEEKS,
      beforeStart: n < 0,
    };
  }

  static startMonday(today: string, which: "this" | "next"): string {
    const monday = addCalendarDays(today, -((new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7));
    return which === "this" ? monday : addCalendarDays(monday, 7);
  }

  static defaultStart(today: string): "this" | "next" {
    return (new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7 <= 2 ? "this" : "next";
  }

  static maxesFor(p: Pick<RoutinePeriodization, "maxes" | "maxesFromWeek" | "earlier" | "v2TmStages" | "v2TmResetWeeks">, week: number): LaidMaxes {
    const stages = [...(p.earlier ?? []), { fromWeek: p.maxesFromWeek, maxes: p.maxes }].sort((x, y) => x.fromWeek - y.fromWeek);
    let chosen = stages[0].maxes;
    for (const stage of stages) if (stage.fromWeek <= week) chosen = stage.maxes;
    if (!p.v2TmStages?.length) return chosen;
    const next = { ...chosen };
    for (const lift of ["squat", "bench", "deadlift", "ohp"] as const) {
      const reset = p.v2TmResetWeeks?.[lift];
      const stage = p.v2TmStages.filter((s) => s.lift === lift && s.fromWeek <= week &&
        (reset === undefined || reset > week || s.fromWeek > reset)).sort((a, b) => b.fromWeek - a.fromWeek)[0];
      if (stage) next[lift] = stage.kg;
    }
    return next;
  }

  static v2TmFromAnchor(anchor: V2TmAnchor): number {
    return anchor.mode === "manual" ? Math.max(1, LaidDupPlan.roundKg(anchor.kg, 0.5))
      : LaidDupPlan.trainingMaxFrom1Rm(anchor.kg, LAID_V2_TM_FACTOR);
  }

  static v2ManualMaxes(p: RoutinePeriodization, values: LaidMaxes, fromWeek: number, changed: readonly LaidLift[], anchors?: RoutinePeriodization["v2TmAnchors"]): RoutinePeriodization {
    if (!changed.length) return p;
    const maxes = { ...p.maxes };
    const resets = { ...p.v2TmResetWeeks };
    const nextAnchors = { ...p.v2TmAnchors };
    for (const lift of changed) {
      maxes[lift] = values[lift];
      resets[lift] = fromWeek;
      if (anchors?.[lift]) nextAnchors[lift] = anchors[lift];
      else delete nextAnchors[lift];
    }
    return {
      ...LaidDupPlan.withMaxes(p, maxes, fromWeek, changed),
      v2TmResetWeeks: resets,
      v2TmAnchors: nextAnchors,
      v2TmStages: p.v2TmStages?.filter((s) => !changed.includes(s.lift) || s.fromWeek < fromWeek),
    };
  }

  static normalizeSubstitutions(substitutions?: LaidSubstitutions): LaidSubstitutions | undefined {
    if (!substitutions) return undefined;
    const cleaned: LaidSubstitutions = {};
    for (const [orig, repl] of Object.entries(substitutions)) {
      const from = orig.trim();
      const to = typeof repl === "string" ? repl.trim() : "";
      if (from && to && from !== to) cleaned[from] = to;
    }
    return Object.keys(cleaned).length ? cleaned : undefined;
  }

  static resolveExerciseId(originalId: string, substitutions?: LaidSubstitutions): string {
    return resolveLaidExerciseId(originalId, substitutions);
  }

  static liftForDay(day: LaidDay): LaidLift {
    return LAID_LIFT_OF[day];
  }

  static baseLiftExerciseId(lift: LaidLift, version?: LaidVersion): string {
    if (version === "v2" && lift === "deadlift") {
      return "trap-bar-deadlift";
    }
    return LAID_LIFT_EXERCISE[lift];
  }

  static liftExerciseId(lift: LaidLift, substitutions?: LaidSubstitutions, version?: LaidVersion): string {
    return resolveLaidExerciseId(LaidDupPlan.baseLiftExerciseId(lift, version), substitutions);
  }

  /** Основное упражнение конкретного дня (учитывает Pull 2 `row-chest-supported` в v2). */
  static dayLiftExerciseId(day: LaidDay, substitutions?: LaidSubstitutions, version?: LaidVersion): string {
    return resolveLaidExerciseId(liftExerciseForDay(day, version), substitutions);
  }

  static isLiftSubstituted(lift: LaidLift, substitutions?: LaidSubstitutions, version?: LaidVersion): boolean {
    const orig = LaidDupPlan.baseLiftExerciseId(lift, version);
    return !!substitutions?.[orig] && substitutions[orig] !== orig;
  }

  static liftLabel(lift: LaidLift, substitutions?: LaidSubstitutions, version?: LaidVersion): string {
    if (LaidDupPlan.isLiftSubstituted(lift, substitutions, version)) {
      const id = LaidDupPlan.liftExerciseId(lift, substitutions, version);
      return exerciseById(id)?.name ?? LAID_LIFT_LABEL[lift];
    }
    return LAID_LIFT_LABEL[lift];
  }

  static day(
    day: LaidDay,
    raw: number,
    maxes: LaidMaxes,
    options: {
      version?: LaidVersion;
      light?: boolean;
      substitutions?: LaidSubstitutions;
      calibrationLifts?: readonly LaidLift[];
      painFlags?: readonly LaidLift[];
      deloadWeeks?: readonly number[];
      longLevers?: boolean;
      accountId?: string;
    } = {},
  ): LaidDayPlan {
    const n = Number.isFinite(raw) ? Math.trunc(raw) : 0;
    const isV2 = options.version === "v2";
    const deloads = options.deloadWeeks ?? [];
    const isDeload = deloads.includes(n);
    const uniqueDeloads = LaidDupPlan.uniqueDeloadWeeks(deloads);
    const deloadsBefore = uniqueDeloads.filter((w) => w < n).length;
    const effectiveIndex = isDeload ? Math.max(0, n - deloadsBefore - 1) : n - deloadsBefore;
    const basePos = LaidDupPlan.position(effectiveIndex);
    const position: LaidPosition = deloads.length
      ? { ...basePos, raw: n }
      : basePos;
    const lift: LaidLift = LaidDupPlan.liftForDay(day);
    const maxKg = maxes[lift];
    const originalLiftExerciseId = liftExerciseForDay(day, options.version);
    const liftExerciseId = resolveLaidExerciseId(originalLiftExerciseId, options.substitutions);
    const isReplaced = liftExerciseId !== originalLiftExerciseId;
    const isCalibration = !!options.calibrationLifts?.includes(lift);
    const painFlag = !!options.painFlags?.includes(lift);

    // DUP v2: полностью детерминированная матрица (TM = 90 %, без синглов 1ПМ, Pull 1 — трэп-гриф, Pull 2 — тяга с упором грудью по RIR)
    if (isV2) {
      const stimulus = LAID_V2_STIMULUS[day][position.inWave];
      const isPull2Row = day === "pull2";
      const compat = isPull2Row
        ? {
            subClass: "C" as SubstitutionClass,
            prescriptionMode: "rir_range" as PrescriptionMode,
            badge: "",
            summary: "",
            allowHeavySingles: false,
          }
        : isReplaced
          ? SubstitutionPolicy.classify(exerciseById(originalLiftExerciseId), exerciseById(liftExerciseId), {
              hasOwnHistory: !isCalibration,
              painFlag,
            })
          : {
              subClass: "A" as SubstitutionClass,
              prescriptionMode: (painFlag ? "rir_range" : isCalibration ? "calibration" : "percent_1rm") as PrescriptionMode,
              badge: "",
              summary: "",
              allowHeavySingles: false,
            };
      const prescriptionMode: PrescriptionMode = isPull2Row
        ? "rir_range"
        : painFlag
          ? "rir_range"
          : isCalibration
            ? "calibration"
            : compat.prescriptionMode;
      const noPercent = prescriptionMode !== "percent_1rm";

      const inv = toProgressionInventory(GymInventoryStore.read(options.accountId));
      const loadMode = exerciseById(liftExerciseId)?.recording.loadMode ?? "total_external";
      const round = (raw: number, direction: "nearest" | "floor") => roundToEquipment(raw, loadMode, inv, direction);

      if (isDeload) {
        const deloadReps = isPull2Row ? 8 : day === "pull1" ? 3 : 5;
        const deloadWorkReps = isPull2Row ? 8 : day === "pull1" ? 3 : 5;
        return {
          version: "v2",
          stimulus,
          day,
          position,
          lift,
          liftExerciseId,
          originalLiftExerciseId,
          prescriptionMode,
          subClass: compat.subClass,
          painFlag,
          isDeload: true,
          maxKg,
          heavy: {
            reps: deloadReps,
            percent: noPercent ? 0 : 75,
            weightKg: noPercent ? 0 : LaidDupPlan.roundV2Load(maxKg * 75 / 100, round),
            light: false,
          },
          work: {
            sets: 1,
            reps: deloadWorkReps,
            percent: noPercent ? 0 : 75,
            weightKg: noPercent ? 0 : LaidDupPlan.roundV2Load(maxKg * 75 / 100, round),
          },
        };
      }

      if (isPull2Row) {
        const rowScheme = LAID_V2_PULL2_ROW[stimulus];
        return {
          version: "v2",
          stimulus,
          day,
          position,
          lift,
          liftExerciseId,
          originalLiftExerciseId,
          prescriptionMode: "rir_range",
          subClass: "C",
          painFlag,
          maxKg,
          heavy: { reps: rowScheme.heavyReps, percent: 0, weightKg: 0, light: false },
          work: { sets: rowScheme.workSets, reps: rowScheme.workReps, percent: 0, weightKg: 0 },
        };
      }

      const waveIdx = position.wave - 1;
      const matrix = day === "pull1" ? LAID_V2_TRAP_MATRIX[stimulus] : LAID_V2_MAIN_MATRIX[stimulus];
      const recipe = matrix[waveIdx];
      const workSets = day === "legs2" ? 2 : recipe.workSets;
      const load = (pct: number) => noPercent ? 0 : LaidDupPlan.roundV2Load(maxKg * pct / 100, round);
      return {
        version: "v2",
        stimulus,
        day,
        position,
        lift,
        liftExerciseId,
        originalLiftExerciseId,
        prescriptionMode,
        subClass: compat.subClass,
        painFlag,
        maxKg,
        heavy: {
          reps: recipe.heavyReps,
          percent: noPercent ? 0 : recipe.heavyPct,
          weightKg: load(recipe.heavyPct),
          light: false,
        },
        work: {
          sets: workSets,
          reps: recipe.workReps,
          percent: noPercent ? 0 : recipe.workPct,
          weightKg: load(recipe.workPct),
        },
      };
    }

    const scheme = LAID_SCHEME[day];
    const compat = isReplaced
      ? SubstitutionPolicy.classify(exerciseById(originalLiftExerciseId), exerciseById(liftExerciseId), {
          hasOwnHistory: !isCalibration,
          painFlag,
        })
      : {
          subClass: "A" as SubstitutionClass,
          prescriptionMode: (painFlag ? "rir_range" : isCalibration ? "calibration" : "percent_1rm") as PrescriptionMode,
          badge: "",
          summary: "",
          allowHeavySingles: !painFlag && !isCalibration,
        };

    const prescriptionMode: PrescriptionMode = painFlag
      ? "rir_range"
      : isCalibration
        ? "calibration"
        : compat.prescriptionMode;
    const noPercent = prescriptionMode !== "percent_1rm";

    if (isDeload) {
      const deloadHeavyReps: HeavyScheme = 5;
      const deloadWorkReps: WorkReps = Math.max(6, scheme.work[position.inWave]) as WorkReps;
      return {
        day,
        position,
        lift,
        liftExerciseId,
        originalLiftExerciseId,
        prescriptionMode,
        subClass: compat.subClass,
        painFlag,
        isDeload: true,
        maxKg,
        heavy: {
          reps: deloadHeavyReps,
          percent: noPercent ? 0 : 60,
          weightKg: noPercent ? 0 : LaidDupPlan.weight(maxKg, 60),
          light: false,
        },
        work: {
          sets: 2,
          reps: deloadWorkReps,
          percent: noPercent ? 0 : 55,
          weightKg: noPercent ? 0 : LaidDupPlan.weight(maxKg, 55),
        },
      };
    }

    const blockSingles = !!options.light || !compat.allowHeavySingles || noPercent;
    const light = blockSingles && scheme.heavy[position.inWave] === 1;
    const heavyScheme: HeavyScheme =
      prescriptionMode === "rir_range"
        ? 5
        : light
          ? 3
          : scheme.heavy[position.inWave];
    const wave = position.wave - 1;
    const heavyPercent = LAID_HEAVY_PCT[heavyScheme][wave];
    const rawWorkReps = scheme.work[position.inWave];
    const workLight = (light && rawWorkReps === 2) || (prescriptionMode === "rir_range" && rawWorkReps < 6);
    const workReps: WorkReps =
      prescriptionMode === "rir_range" && rawWorkReps < 6
        ? 8
        : light && rawWorkReps === 2
          ? 4
          : rawWorkReps;
    const workPercent = LAID_WORK_PCT[workReps][wave];
    return {
      day,
      position,
      lift,
      liftExerciseId,
      originalLiftExerciseId,
      prescriptionMode,
      subClass: compat.subClass,
      painFlag,
      maxKg,
      heavy: {
        reps: heavyScheme,
        percent: noPercent ? 0 : heavyPercent,
        weightKg: noPercent ? 0 : LaidDupPlan.weight(maxKg, heavyPercent),
        light: !!options.light && scheme.heavy[position.inWave] === 1,
      },
      work: {
        sets: 4,
        reps: workReps,
        percent: noPercent ? 0 : workPercent,
        weightKg: noPercent ? 0 : LaidDupPlan.weight(maxKg, workPercent),
        ...(workLight && !!options.light ? { light: true } : {}),
      },
    };
  }

  static auxReps(
    day: LaidDay,
    exerciseId: string,
    inWave: 0 | 1 | 2,
    substitutions?: LaidSubstitutions,
    version?: LaidVersion,
  ): number | null {
    return laidAuxReps(day, exerciseId, inWave, substitutions, version);
  }

  static waveAuxSummary(
    day: LaidDay,
    inWave: 0 | 1 | 2,
    substitutions?: LaidSubstitutions,
    version?: LaidVersion,
  ): string | null {
    const found = layoutForVersion(version)[day].aux.find((x) => x.byWave);
    if (!found?.byWave) return null;
    const resolvedId = resolveLaidExerciseId(found.exerciseId, substitutions);
    const label =
      resolvedId !== found.exerciseId
        ? (exerciseById(resolvedId)?.name ?? resolvedId)
        : found.exerciseId === "push-press"
          ? "Push press"
          : found.exerciseId === "incline-db"
            ? "Наклон гантели 30°"
            : "Наклонный жим";
    return `${label} ${found.sets} × ${found.byWave[inWave]}`;
  }

  static exerciseSpec(
    day: LaidDay,
    exerciseId: string,
    substitutions?: LaidSubstitutions,
    version?: LaidVersion,
  ): LaidExerciseSpec {
    return buildExerciseSpec(day, exerciseId, substitutions, version);
  }

  static originalIds(day: LaidDay, substitutions?: LaidSubstitutions, version?: LaidVersion): string[] {
    return laidOriginalIds(day, substitutions, version);
  }

  static isAdded(day: LaidDay, exerciseId: string, substitutions?: LaidSubstitutions, version?: LaidVersion): boolean {
    return !laidOriginalIds(day, substitutions, version).includes(exerciseId);
  }

  static line(plan: LaidDayPlan): string {
    return formatDayLine(plan);
  }

  /** Preview only: never replace the original lift prescription or its TM. */
  static returnDay(plan: LaidDayPlan, ramp: DetrainingPlan | null | undefined, accountId?: string): LaidDayPlan {
    if (!ramp?.active || plan.version !== "v2" || plan.isDeload) return plan;
    const inv = toProgressionInventory(GymInventoryStore.read(accountId));
    const mode = exerciseById(plan.liftExerciseId)?.recording.loadMode ?? "total_external";
    const scale = (kg: number) => ProgressionEngine.applyDetrainingPlanToSet(kg, 1 + plan.work.sets, ramp, mode, inv);
    const heavy = scale(plan.heavy.weightKg);
    return {
      ...plan,
      heavy: { ...plan.heavy, weightKg: heavy.weightKg },
      work: { ...plan.work, sets: heavy.setsCount - 1, weightKg: scale(plan.work.weightKg).weightKg },
    };
  }

  static compactLine(plan: LaidDayPlan): string {
    return formatCompactDayLine(plan);
  }

  static kg(value: number): string {
    return formatKg(value);
  }

  static pct(value: number): string {
    return formatPct(value);
  }

  static repsWord(n: number): string {
    return repsWord(n);
  }

  static weekLabel(
    position: LaidPosition,
    options: { isDeload?: boolean; totalWeeks?: number; version?: LaidVersion } = {},
  ): string {
    return buildWeekLabel(position, options);
  }

  static hasPlanWeight(entry: { progressionNote?: string }): boolean {
    return typeof entry.progressionNote === "string" && entry.progressionNote.includes(LAID_PLAN_MARK);
  }

  static describe(plan: LaidDayPlan): string {
    return formatDayDescription(plan);
  }

  static liftSets(plan: LaidDayPlan): SetEntry[] {
    const rir = plan.isDeload ? 4 : plan.prescriptionMode === "percent_1rm" ? null : 2;
    const set = (weight: number, reps: number): SetEntry => ({
      id: crypto.randomUUID(),
      weight,
      reps,
      rir,
      warmup: false,
      done: false,
    });
    return [
      set(plan.heavy.weightKg, plan.heavy.reps),
      ...Array.from({ length: plan.work.sets }, () => set(plan.work.weightKg, plan.work.reps)),
    ];
  }

  static entries(
    day: LaidDay,
    maxes: LaidMaxes,
    options: {
      version?: LaidVersion;
      extras: boolean;
      light: boolean;
      substitutions?: LaidSubstitutions;
      calibrationLifts?: readonly LaidLift[];
      painFlags?: readonly LaidLift[];
    },
  ): WorkoutExercise[] {
    const plan = LaidDupPlan.day(day, 0, maxes, options);
    const layout = layoutForVersion(options.version)[day];
    const lift = { ...makeExerciseEntry(plan.liftExerciseId), sets: LaidDupPlan.liftSets(plan) };
    const seen = new Set<string>([plan.liftExerciseId]);
    const rows: WorkoutExercise[] = [];
    for (const x of [...layout.aux, ...(options.extras ? layout.extras : [])]) {
      const resolvedId = resolveLaidExerciseId(x.exerciseId, options.substitutions);
      if (seen.has(resolvedId)) continue;
      seen.add(resolvedId);
      const reps = x.byWave ? x.byWave[0] : x.repMin;
      const def = exerciseById(resolvedId);
      const isDuration = def?.recording.type === "duration";
      const isAssisted = def?.recording.loadMode === "assisted_bodyweight";
      rows.push({
        ...makeExerciseEntry(resolvedId),
        sets: makeSets(x.sets, 0, isDuration ? 0 : reps).map((s) => ({
          ...s,
          rir: null,
          ...(isDuration ? { durationSeconds: 45 } : {}),
          ...(isAssisted ? { assistanceKg: 0 } : {}),
        })),
        ...(isDuration
          ? {}
          : {
              repMin: x.byWave ? reps : x.repMin,
              repMax: x.byWave ? reps : x.repMax,
            }),
      });
    }
    return [lift, ...rows];
  }

  private static v2RoutineNotes(day: LaidDay, deloadWeeks?: number[]) {
    const weeks = LaidDupPlan.totalWeeks({ version: "v2", deloadWeeks });
    return `${LAID_ORIGINAL[day]} · Умный DUP v2 (${weeks} нед., ТМ = 90 % 1ПМ, без синглов 1ПМ). Отдых: база 3–4 мин, подсобка 2–3 мин, изоляция 75–90 с.`;
  }

  static routines(input: {
    version?: LaidVersion;
    maxes: LaidMaxes;
    extras: boolean;
    light: boolean;
    startMonday: string;
    cycleId?: string;
    rhythm?: LaidRhythm;
    weekdays?: Partial<Record<LaidDay, number>>;
    substitutions?: LaidSubstitutions;
    calibrationLifts?: readonly LaidLift[];
    painFlags?: readonly LaidLift[];
    autoEscalate?: boolean;
    weekMode?: "calendar" | "rolling";
    v2TmAnchors?: RoutinePeriodization["v2TmAnchors"];
    deloadWeeks?: readonly number[];
  }): Routine[] {
    const isV2 = input.version === "v2";
    const cycleId = input.cycleId ?? crypto.randomUUID();
    const baseWeekdays = LAID_RHYTHM_WEEKDAYS[input.rhythm ?? (isV2 ? "3x1x3" : "6x1")];
    const weekdays: Record<LaidDay, number> = { ...baseWeekdays, ...(input.weekdays ?? {}) };
    const substitutions = LaidDupPlan.normalizeSubstitutions(input.substitutions);
    const calibrationLifts = input.calibrationLifts?.length ? [...new Set(input.calibrationLifts)] : undefined;
    const painFlags = input.painFlags?.length ? [...new Set(input.painFlags)] : undefined;
    const rawDeloads = input.deloadWeeks ?? (isV2 ? [LAID_V2_DELOAD_WEEK] : undefined);
    const deloadWeeks = rawDeloads?.length
      ? [...new Set(rawDeloads.map((w) => Math.trunc(w)).filter((w) => w >= 0 && w <= 12))].sort((a, b) => a - b).slice(0, 3)
      : undefined;
    const effectiveExtras = input.extras;
    const effectiveLight = isV2 ? true : input.light;
    const effectiveWeekMode = isV2 ? "calendar" : (input.weekMode ?? "calendar");
    const effectiveAutoEscalate = input.autoEscalate ?? false;
    return LaidDupPlan.DAYS.map((day) => ({
      id: crypto.randomUUID(),
      name: LAID_NAMES[day],
      notes: isV2
        ? LaidDupPlan.v2RoutineNotes(day, deloadWeeks)
        : `${LAID_ORIGINAL[day]} программы Дэвида Лейда (DUP, ${LaidDupPlan.totalWeeks({ deloadWeeks })} нед.). Отдых: база 3–5 мин, тяжёлая подсобка 2–3 мин, тренажёры/изоляция 1–1,5 мин. Подсобка — RIR 1–2 (RPE 8–9).`,
      days: [weekdays[day]],
      exercises: LaidDupPlan.entries(day, input.maxes, {
        version: input.version,
        extras: effectiveExtras,
        light: effectiveLight,
        substitutions,
        calibrationLifts,
        painFlags,
      }),
      restSeconds: LaidDupPlan.REST_SECONDS,
      progression: "repeat" as const,
      repMin: 8,
      repMax: 12,
      incrementKg: 2.5,
      revision: 0,
      periodization: {
        kind: "laid-dup" as const,
        ...(isV2 ? { version: "v2" as const } : {}),
        cycleId,
        day,
        startMonday: input.startMonday,
        maxes: { ...input.maxes },
        maxesFromWeek: 0,
        extras: effectiveExtras,
        light: effectiveLight,
        ...(substitutions ? { substitutions } : {}),
        ...(calibrationLifts ? { calibrationLifts } : {}),
        ...(painFlags ? { painFlags } : {}),
        ...(isV2 || effectiveAutoEscalate ? { autoEscalate: effectiveAutoEscalate } : {}),
        ...(isV2 && input.v2TmAnchors ? { v2TmAnchors: input.v2TmAnchors } : {}),
        ...(effectiveWeekMode === "rolling" ? { weekMode: "rolling" as const } : {}),
        ...(deloadWeeks?.length ? { deloadWeeks } : {}),
      },
    }));
  }

  /** В один клик обновляет существующий цикл Лейда (v1) до «Умного DUP v2», сохраняя даты старта, максимумы, замены и историю. */
  static upgradeCycleToV2(cycle: readonly Routine[], options?: { minorMode?: boolean }): Routine[] {
    if (!cycle.length) return [];
    const canonical = LaidDupPlan.cyclePeriodization(cycle);
    if (!canonical || canonical.version === "v2") return [...cycle];
    const weekdays = LAID_RHYTHM_WEEKDAYS["3x1x3"];
    const baseSubs: LaidSubstitutions = { ...(canonical.substitutions ?? {}) };
    if (baseSubs["deadlift-bar"] && !baseSubs["trap-bar-deadlift"]) {
      baseSubs["trap-bar-deadlift"] = baseSubs["deadlift-bar"];
    }
    delete baseSubs["deadlift-bar"];
    const keptSubs = LaidDupPlan.normalizeSubstitutions(
      Object.fromEntries(
        Object.entries(baseSubs).filter(([orig, repl]) => {
          if (orig === "trap-bar-deadlift" && repl === "trap-bar-deadlift") return false;
          return repl !== orig;
        }),
      ),
    );
    return cycle.map((routine) => {
      const prev = LaidDupPlan.periodizationOf(routine);
      if (!prev) return routine;
      const mergedPrev = LaidDupPlan.mergePeriodizationForRoutine(prev, {
        ...canonical,
        substitutions: keptSubs,
      });
      const nextPeriodization: RoutinePeriodization = {
        ...mergedPrev,
        version: "v2",
        extras: true,
        light: true,
        autoEscalate: !options?.minorMode && canonical.autoEscalate === true,
        deloadWeeks: prev.deloadWeeks?.length ? prev.deloadWeeks : [LAID_V2_DELOAD_WEEK],
      };
      delete nextPeriodization.weekMode;
      if (!keptSubs) delete nextPeriodization.substitutions;
      if (prev.version !== "v2") {
        const changed = (["squat", "bench", "deadlift", "ohp"] as const).filter((lift) =>
          LaidDupPlan.liftExerciseId(lift, canonical.substitutions, prev.version) !== LaidDupPlan.liftExerciseId(lift, keptSubs, "v2"));
        if (changed.length) nextPeriodization.calibrationLifts = [...new Set([...(nextPeriodization.calibrationLifts ?? []), ...changed])];
      }
      return {
        ...routine,
        days: [weekdays[prev.day]],
        notes: LaidDupPlan.v2RoutineNotes(prev.day, nextPeriodization.deloadWeeks),
        exercises: LaidDupPlan.entries(prev.day, nextPeriodization.maxes, {
          version: "v2",
          extras: true,
          light: true,
          substitutions: keptSubs,
          calibrationLifts: nextPeriodization.calibrationLifts,
          painFlags: nextPeriodization.painFlags,
        }),
        periodization: nextPeriodization,
      };
    });
  }

  static checkMax(raw: string): { value: number | null; error: string | null } {
    const text = raw.trim().replace(",", ".");
    if (!text) return { value: null, error: "Введи максимум в килограммах." };
    if (!/^\d+(\.\d+)?$/.test(text)) return { value: null, error: "Максимум — число в килограммах." };
    const value = Number(text);
    if (!(value > 0)) return { value: null, error: "Максимум должен быть больше нуля." };
    if (value < 1) return { value: null, error: "Введи максимум не меньше 1 кг." };
    if (value > MAX_KG) return { value: null, error: `Максимум не больше ${MAX_KG} кг: проверь число.` };
    return { value, error: null };
  }

  static periodizationOf(routine: Routine | null | undefined): RoutinePeriodization | undefined {
    const p = routine?.periodization as unknown;
    return p === undefined || p === null ? undefined : PeriodizationRules.check(p).ok ? (p as RoutinePeriodization) : undefined;
  }

  static isBroken(routine: Routine | null | undefined): boolean {
    const p = routine?.periodization as unknown;
    return p !== undefined && !PeriodizationRules.check(p).ok;
  }

  static cycleOf(routines: Routine[], routine: Routine): Routine[] {
    const id = LaidDupPlan.periodizationOf(routine)?.cycleId;
    return id ? routines.filter((r) => LaidDupPlan.periodizationOf(r)?.cycleId === id) : [];
  }

  static cycles(routines: Routine[]): Routine[][] {
    const valid = routines.filter((r) => LaidDupPlan.periodizationOf(r));
    const ids = [...new Set(valid.map((r) => LaidDupPlan.periodizationOf(r)!.cycleId))];
    return ids.map((id) =>
      valid
        .filter((r) => LaidDupPlan.periodizationOf(r)!.cycleId === id)
        .sort(LaidDupPlan.compareCycleRoutines),
    );
  }

  static ordered(routines: Routine[]): Routine[] {
    const out = [...routines];
    const slots = new Map<string, number[]>();
    routines.forEach((r, i) => {
      const id = LaidDupPlan.periodizationOf(r)?.cycleId;
      if (id) slots.set(id, [...(slots.get(id) ?? []), i]);
    });
    for (const at of slots.values()) {
      const sorted = at.map((i) => routines[i]).sort(LaidDupPlan.compareCycleRoutines);
      at.forEach((index, k) => (out[index] = sorted[k]));
    }
    return out;
  }

  static planFor(
    routine: Routine,
    date: string,
    options?: {
      workouts?: readonly Workout[];
      cycle?: readonly Routine[];
      today?: string;
      accountId?: string;
      longLevers?: boolean;
    },
  ): LaidDayPlan | null {
    const rawP = LaidDupPlan.periodizationOf(routine);
    if (!rawP) return null;
    const canonical = options?.cycle?.length ? LaidDupPlan.cyclePeriodization(options.cycle) : undefined;
    const p = canonical ? LaidDupPlan.mergePeriodizationForRoutine(rawP, canonical) : rawP;
    let raw: number;
    if (LaidDupPlan.usesRollingWeek(p) && options?.workouts) {
      const cycle = options.cycle?.length ? options.cycle : [routine];
      if (options.today && date > options.today) {
        const baseRaw = LaidDupPlan.effectiveRawWeek(cycle, options.workouts, options.today);
        const calToday = LaidDupPlan.weekOf(p.startMonday, options.today);
        const calTarget = LaidDupPlan.weekOf(p.startMonday, date);
        raw = calToday < 0 ? calTarget : baseRaw + Math.max(0, calTarget - calToday);
      } else {
        raw = LaidDupPlan.effectiveRawWeek(cycle, options.workouts, date);
      }
    } else {
      raw = LaidDupPlan.weekOf(p.startMonday, date);
    }
    const effWeek = LaidDupPlan.weekPosition(p, raw).week;
    return LaidDupPlan.day(p.day, raw, LaidDupPlan.maxesFor(p, effWeek), {
      version: p.version,
      light: p.light,
      substitutions: p.substitutions,
      calibrationLifts: p.calibrationLifts,
      painFlags: p.painFlags,
      deloadWeeks: p.deloadWeeks,
      accountId: options?.accountId,
      longLevers: options?.longLevers,
    });
  }

  static status(
    routine: Routine,
    workouts: Workout[],
    week: number,
    today: string,
  ): { state: "done" | "missed" | "ahead"; date?: string } {
    const p = LaidDupPlan.periodizationOf(routine);
    if (!p) return { state: "ahead" };
    if (LaidDupPlan.usesRollingWeek(p)) {
      const doneDates = workouts
        .filter((w) => {
          if (w.routineId !== routine.id) return false;
          const eff = w.programDate ?? w.date;
          if (eff < p.startMonday) return false;
          return w.exercises.some((e) => e.sets.some((s) => s.done && !s.warmup));
        })
        .map((w) => w.date)
        .sort();
      const matched = doneDates[week];
      return matched ? { state: "done", date: matched } : { state: "ahead" };
    }
    const monday = addCalendarDays(p.startMonday, week * 7);
    const sunday = addCalendarDays(monday, 6);
    const done = workouts
      .filter((w) => {
        if (w.routineId !== routine.id) return false;
        const effective = w.programDate ?? w.date;
        return effective >= monday && effective <= sunday;
      })
      .map((w) => w.date)
      .sort()[0];
    if (done) return { state: "done", date: done };
    const planned = routine.days.length ? Math.max(...routine.days) : 6;
    const plannedDate = addCalendarDays(monday, planned);
    const override = routine.occurrenceOverrides?.find((o) => o.from === plannedDate);
    if (override) {
      if (override.to === null) return { state: today < monday ? "ahead" : "missed" };
      return { state: override.to < today ? "missed" : "ahead" };
    }
    if (today > sunday) return { state: "missed" };
    if (today < monday) return { state: "ahead" };
    return { state: plannedDate < today ? "missed" : "ahead" };
  }

  static dayStatus(
    routine: Routine,
    workouts: Workout[],
    week: number,
    today: string,
  ): { state: "done" | "missed" | "ahead" | "ended"; date?: string } {
    const result = LaidDupPlan.status(routine, workouts, week, today);
    const p = LaidDupPlan.periodizationOf(routine);
    const total = LaidDupPlan.totalWeeks(p);
    if (result.state === "missed" && p && week === total - 1 && LaidDupPlan.weekOf(p.startMonday, today) >= total)
      return { state: "ended" };
    return result;
  }

  static weeklySets(): { base: number; added: number } {
    const maxes: LaidMaxes = { squat: 100, bench: 100, deadlift: 100, ohp: 100 };
    const total = (extras: boolean) =>
      LaidDupPlan.DAYS.reduce(
        (sum, day) => sum + LaidDupPlan.entries(day, maxes, { extras, light: false }).reduce((n, e) => n + e.sets.length, 0),
        0,
      );
    const base = total(false);
    return { base, added: total(true) - base };
  }

  static sessionsForExercise(workouts: Workout[], exerciseId: string, since = "0000-01-01", until = "9999-12-31"): number {
    const dates = new Set<string>();
    for (const w of workouts) {
      if (w.date < since || w.date > until) continue;
      if (w.exercises.some((e) => e.exerciseId === exerciseId && e.sets.some((s) => s.done && !s.warmup && s.reps > 0))) {
        dates.add(`${w.id}:${w.date}`);
      }
    }
    return dates.size;
  }

  static estimate(
    workouts: Workout[],
    lift: LaidLift,
    since = "0000-01-01",
    until = "9999-12-31",
    exerciseIdOverride?: string,
    maxReps = 12,
  ): number | null {
    const id = exerciseIdOverride || LAID_LIFT_EXERCISE[lift];
    let best: number | null = null;
    for (const w of LaidDupPlan.uniqueWorkouts(workouts)) {
      if (w.date < since || w.date > until) continue;
      for (const entry of w.exercises) {
        if (entry.exerciseId !== id) continue;
        for (const set of entry.sets) {
          if (set.reps > maxReps) continue;
          const rom = set.execution?.rom ?? entry.execution?.rom;
          if (rom === "shortened_partial" || rom === "lengthened_partial") continue;
          const value = estimatedOneRepMax(set, entry);
          if (value !== null && (best === null || value > best)) best = value;
        }
      }
    }
    return best === null ? null : Math.round(best * 10) / 10;
  }

  static estimates(
    workouts: Workout[],
    today: string,
    substitutions?: LaidSubstitutions,
    version?: LaidVersion,
  ): Record<LaidLift, number | null> {
    const since = addCalendarDays(today, -LaidDupPlan.ESTIMATE_DAYS);
    if (version === "v2") return Object.fromEntries((["squat", "bench", "deadlift", "ohp"] as const).map((lift) => {
      const exerciseId = LaidDupPlan.liftExerciseId(lift, substitutions, version);
      return [lift, LaidDupPlan.v2AnchorEstimate(workouts, exerciseId, today)];
    })) as Record<LaidLift, number | null>;
    return {
      squat: LaidDupPlan.estimate(workouts, "squat", since, today, LaidDupPlan.liftExerciseId("squat", substitutions, version)),
      bench: LaidDupPlan.estimate(workouts, "bench", since, today, LaidDupPlan.liftExerciseId("bench", substitutions, version)),
      deadlift: LaidDupPlan.estimate(workouts, "deadlift", since, today, LaidDupPlan.liftExerciseId("deadlift", substitutions, version)),
      ohp: LaidDupPlan.estimate(workouts, "ohp", since, today, LaidDupPlan.liftExerciseId("ohp", substitutions, version)),
    };
  }

  static suggestion(
    p: RoutinePeriodization,
    workouts: Workout[],
    today: string,
    options: { maxJumpFactor?: number } = {},
  ): { lift: LaidLift; from: number; estimate: number; to: number }[] {
    if (p.version === "v2") return [];
    const settingStart = addCalendarDays(p.startMonday, LaidDupPlan.rawWeekStart(p, p.maxesFromWeek) * 7);
    const window = addCalendarDays(today, -LaidDupPlan.SUGGEST_DAYS);
    const since = settingStart > window ? settingStart : window;
    const found: { lift: LaidLift; from: number; estimate: number; to: number }[] = [];
    for (const lift of ["squat", "bench", "deadlift", "ohp"] as const) {
      if (p.painFlags?.includes(lift) || p.calibrationLifts?.includes(lift)) continue;
      const estimate = LaidDupPlan.estimate(
        workouts,
        lift,
        since,
        today,
        LaidDupPlan.liftExerciseId(lift, p.substitutions, p.version),
        10,
      );
      const current = p.maxes[lift];
      const comparable = estimate;
      if (estimate !== null && comparable !== null && comparable >= current * 1.05) {
        const capped =
          options.maxJumpFactor && options.maxJumpFactor > 1
            ? Math.min(comparable, current * options.maxJumpFactor)
            : comparable;
        const to = Math.min(MAX_KG, Math.floor(capped / 2.5) * 2.5);
        if (to > current) found.push({ lift, from: current, estimate, to });
      }
    }
    return found;
  }

  /** TM auto-regulation suggestions using persisted role, target and rest data (v2 only). */
  static tmAutoregSuggestions(
    p: RoutinePeriodization,
    workouts: Workout[],
    today: string,
    options?: { energyStatus?: EnergyStatus; longLevers?: boolean; accountId?: string },
  ): LaidTmSuggestion[] {
    if (p.version === "v2") return LaidDupPlan.v2TmChanges(p, workouts, today, options).updates;
    return [];
  }

  /** Shared with the read-only schedule audit. Never pool sets from different lifts,
   * previous prescriptions or before a manual reset. */
  static v2LiftSignals(p: RoutinePeriodization, workouts: readonly Workout[], today: string, lift: LaidLift, week: number) {
    if (p.version !== "v2" || p.painFlags?.includes(lift) || p.calibrationLifts?.includes(lift)) return [];
    const used = (p.v2TmStages ?? []).filter((s) => s.lift === lift && s.fromWeek <= week);
    const minWeek = Math.max((p.v2TmResetWeeks?.[lift] ?? -1) + 1, ...used.map((s) => s.fromWeek));
    const id = LaidDupPlan.liftExerciseId(lift, p.substitutions, "v2");
    return LaidV2Progression.signals(p, workouts, today, lift, id, LaidDupPlan.maxesFor(p, week)[lift], minWeek,
      new Set(used.flatMap((s) => s.evidence)));
  }

  /** Compare both possible prescriptions for the SAME future week, not against
   * this week's different stimulus. Includes both squat days and the gym's load step. */
  static v2TmPreview(p: RoutinePeriodization, rawWeek: number,
    { lift, fromMax, toMax }: Pick<LaidTmSuggestion, "lift" | "fromMax" | "toMax">, accountId?: string) {
    if (p.version !== "v2" || p.calibrationLifts?.includes(lift) || p.painFlags?.includes(lift)) return [];
    return (Object.keys(V2_LIFT_BY_SLOT) as LaidDay[]).flatMap(slot => {
      if (V2_LIFT_BY_SLOT[slot] !== lift) return [];
      const at = (kg: number) => LaidDupPlan.day(slot, rawWeek, { ...p.maxes, [lift]: kg }, {
        version: "v2", substitutions: p.substitutions, deloadWeeks: p.deloadWeeks, accountId,
      });
      const before = at(fromMax), after = at(toMax);
      if (after.isDeload || after.position.finished || after.prescriptionMode !== "percent_1rm") return [];
      return [{ slot, before, after }];
    });
  }

  /**
   * Чистый целочисленный автомат решения по ТМ одного лифта в `v2TmChanges` (в единицах 0,5 кг и базисных пунктах `bp = 1/10000`).
   * Побитово совпадает с `v2TmLiftDecisionSpec` в `PeriodizationSpec.lean`.
   */
  static v2TmLiftDecision(input: {
    fromWeek: number;
    inDeload: boolean;
    hasOldStage: boolean;
    oldStageHalfKg: number;
    hasPreviousPair: boolean;
    resetWeek: number; // -1 if none
    jointGuardBlocked: boolean;
    fatigueBlocked: boolean;
    confirmedDir: "none" | "up" | "down";
    needsConfirmation: boolean;
    automatic: boolean;
    deficit: boolean;
    minGainBp: number;
    minDelta100: number;
    currentTmHalfKg: number;
    maxJumpBp: number; // 0 if uncapped
    peakJumpBlocked: boolean;
  }): { status: "unchanged" | "increased" | "decreased"; nextTmHalfKg: number } {
    const cur = Math.max(2, Math.trunc(input.currentTmHalfKg));
    if (input.jointGuardBlocked) return { status: "unchanged", nextTmHalfKg: cur };
    if (input.inDeload && !input.hasOldStage) return { status: "unchanged", nextTmHalfKg: cur };
    if (input.resetWeek >= input.fromWeek) return { status: "unchanged", nextTmHalfKg: cur };
    if (input.confirmedDir === "none") return { status: "unchanged", nextTmHalfKg: cur };

    const up = input.confirmedDir === "up";
    if (
      up &&
      input.automatic &&
      input.needsConfirmation &&
      !(input.hasPreviousPair && input.hasOldStage && input.oldStageHalfKg > cur)
    ) {
      return { status: "unchanged", nextTmHalfKg: cur };
    }
    const insufficient = input.deficit && input.minGainBp < 300;
    if (up && !input.hasPreviousPair && (input.fatigueBlocked || insufficient)) {
      return { status: "unchanged", nextTmHalfKg: cur };
    }

    const large = !input.deficit && input.fromWeek !== 6 && input.minDelta100 >= 300;
    const baseBp = up ? (large ? 250 : 125) : 250;
    const cappedBp = up && input.maxJumpBp > 0 ? Math.min(baseBp, input.maxJumpBp) : baseBp;
    const strictCap = up && (input.deficit || input.fromWeek === 6 || input.maxJumpBp > 0);

    const numer = up ? cur * (10_000 + cappedBp) : cur * (10_000 - cappedBp);
    const roundedHalf = strictCap
      ? Math.floor(numer / 10_000)
      : Math.floor((numer + 5_000) / 10_000);
    const ceilingHalf =
      up && input.hasPreviousPair && input.hasOldStage && input.oldStageHalfKg > cur
        ? Math.min(MAX_KG * 2, input.oldStageHalfKg)
        : MAX_KG * 2;
    const nextHalf = Math.max(2, Math.min(ceilingHalf, roundedHalf));
    if (nextHalf === cur) return { status: "unchanged", nextTmHalfKg: cur };
    if (up && input.fromWeek === 6 && input.peakJumpBlocked) {
      return { status: "unchanged", nextTmHalfKg: cur };
    }
    return {
      status: up ? "increased" : "decreased",
      nextTmHalfKg: nextHalf,
    };
  }

  /** A future-only per-lift ledger; corrections replace pending evidence rather than incrementing again. */
  static v2TmChanges(p: RoutinePeriodization, workouts: Workout[], today: string, options: {
    energyStatus?: EnergyStatus; longLevers?: boolean; accountId?: string; maxJumpFactor?: number; freeze?: boolean; automatic?: boolean;
    /** Resolve the peak jump guard against the same rounded schedule during offline replay. */
    resolveDay?: (day: LaidDay, raw: number, maxes: LaidMaxes) => LaidDayPlan;
  } = {}): {
    changed: boolean; stages: V2TmStage[]; fromWeek: number;
    updates: V2TmReview[]; scheduled: V2TmReview[];
  } {
    const stages = p.v2TmStages ?? [];
    const raw = LaidDupPlan.weekOf(p.startMonday, today);
    const position = LaidDupPlan.weekPosition(p, raw);
    const fromWeek = position.week + 1;
    const updates: V2TmReview[] = [], scheduled: V2TmReview[] = [];
    if (p.version !== "v2" || position.beforeStart || position.finished || fromWeek >= LAID_WEEKS || options.freeze) return { changed: false, stages, fromWeek, updates, scheduled };
    const inDeload = LaidDupPlan.isDeloadWeek(p, raw);
    const normalizedWorkouts = LaidDupPlan.uniqueWorkouts(workouts);
    const kg = LaidDupPlan.maxesFor(p, position.week);
    const longLevers = options.longLevers ?? BiomechanicsProfileStore.read(undefined, options.accountId).longLevers;
    const energyStatus = options.energyStatus ?? "unknown";
    // Lever length alone should not veto an otherwise confirmed increase via the fatigue multiplier.
    const fatigue = DeloadEngine.evaluateV2(normalizedWorkouts, { today, now: new Date(`${today}T23:59:59Z`), energyStatus });
    const cannotIncrease = fatigue.workouts35d >= 4 &&
      (fatigue.recommendedMode === "volume_deload" || fatigue.recommendedMode === "intensity_taper" || fatigue.recommendedMode === "pivot_recovery");
    const painNow = new Date(`${today}T12:00:00Z`).getTime();
    const painLogs = JointPainStore.read(undefined, painNow, options.accountId);
    const guard = painLogs.length ? new JointGuardEngine() : null;
    const next = stages.filter((s) => s.fromWeek !== fromWeek);
    for (const lift of ["squat", "bench", "deadlift", "ohp"] as const) {
      if (p.painFlags?.includes(lift) || p.calibrationLifts?.includes(lift)) continue;
      const exerciseId = LaidDupPlan.liftExerciseId(lift, p.substitutions, "v2");
      const jointGuardBlocked = !!guard && guard.evaluateExerciseSafety(exerciseId, painLogs, longLevers, painNow).action !== "allow";
      const old = stages.find((s) => s.lift === lift && s.fromWeek === fromWeek);
      const resetWeek = p.v2TmResetWeeks?.[lift] ?? -1;
      const signals = LaidDupPlan.v2LiftSignals(p, normalizedWorkouts, today, lift, position.week);
      const previousPair = old ? LaidV2Progression.confirmed(signals.filter((s) => old.evidence.includes(s.id))) : null;
      const confirmed = previousPair ?? (inDeload ? null : LaidV2Progression.confirmed(signals));
      const confirmedDir: "none" | "up" | "down" = !confirmed ? "none" : confirmed[1].status === "up" ? "up" : "down";
      const up = confirmedDir === "up";
      const needsConfirmation = !!confirmed && up && confirmed[0].stimulus !== "S" && confirmed[1].stimulus !== "S";
      const deficit = energyStatus === "deficit";
      const minGainBp = confirmed ? Math.round(Math.min(confirmed[0].estimatedGain, confirmed[1].estimatedGain) * 10_000) : 0;
      const minDelta100 = confirmed ? Math.round(Math.min(confirmed[0].delta, confirmed[1].delta) * 100) : 0;
      const maxJumpBp = options.maxJumpFactor && options.maxJumpFactor > 1 ? Math.round((options.maxJumpFactor - 1) * 10_000) : 0;
      const baseInput = {
        fromWeek,
        inDeload,
        hasOldStage: !!old,
        oldStageHalfKg: old ? Math.round(old.kg * 2) : 0,
        hasPreviousPair: !!previousPair,
        resetWeek,
        jointGuardBlocked,
        fatigueBlocked: cannotIncrease,
        confirmedDir,
        needsConfirmation,
        automatic: !!options.automatic,
        deficit,
        minGainBp,
        minDelta100,
        currentTmHalfKg: Math.round(kg[lift] * 2),
        maxJumpBp,
      };
      const candidateDecision = LaidDupPlan.v2TmLiftDecision({ ...baseInput, peakJumpBlocked: false });
      if (candidateDecision.status === "unchanged" || !confirmed) continue;
      const candidateKg = candidateDecision.nextTmHalfKg / 2;
      let peakJumpBlocked = false;
      if (up && fromWeek === 6) {
        const weeks = [0, 1, 2].map((offset) => LaidDupPlan.rawWeekStart(p, fromWeek + offset));
        peakJumpBlocked = Object.entries(V2_LIFT_BY_SLOT).some(([day, targetLift]) => targetLift === lift && weeks.some((week) => {
          const settings = { version: "v2" as const, deloadWeeks: p.deloadWeeks, substitutions: p.substitutions, accountId: options.accountId };
          const resolve = options.resolveDay ?? ((slot, raw, maxes) => LaidDupPlan.day(slot, raw, maxes, settings));
          const oldPlan = resolve(day as LaidDay, week, kg);
          const newPlan = resolve(day as LaidDay, week, { ...kg, [lift]: candidateKg });
          return (["heavy", "work"] as const).some((role) => oldPlan[role].weightKg > 0 && newPlan[role].weightKg > oldPlan[role].weightKg * 1.035);
        }));
      }
      const decision = LaidDupPlan.v2TmLiftDecision({ ...baseInput, peakJumpBlocked });
      if (decision.status === "unchanged") continue;
      const [a, b] = confirmed;
      const nextKg = decision.nextTmHalfKg / 2;
      next.push({ lift, fromWeek, kg: nextKg, evidence: [a.id, b.id] });
      const review: V2TmReview = {
        lift, fromMax: kg[lift], toMax: nextKg, changePct: (nextKg - kg[lift]) / kg[lift],
        evidence: LaidV2Progression.evidence(signals, confirmed),
        status: up ? "increased" : "decreased", ...(needsConfirmation ? { needsConfirmation: true } : {}),
      };
      if (old?.kg !== nextKg) updates.push(review);
      // Do not attribute a saved stage to a different pair after a log edit.
      else if (previousPair && old.evidence.length === 2) scheduled.push(review);
    }
    next.sort((a, b) => a.fromWeek - b.fromWeek || a.lift.localeCompare(b.lift));
    return { changed: JSON.stringify(next) !== JSON.stringify(stages), stages: next, fromWeek, updates, scheduled };
  }

  static autoMaxes(
    p: RoutinePeriodization,
    workouts: Workout[],
    today: string,
    options: {
      maxJumpFactor?: number;
      minorMode?: boolean;
      /** Only the opt-in background job sets this. The card previews changes for explicit acceptance. */
      automatic?: boolean;
      energyStatus?: EnergyStatus;
      accountId?: string;
      longLevers?: boolean;
    } = {},
  ): LaidAutoUpdate | null {
    if (options.minorMode) return null;
    const position = LaidDupPlan.weekPosition(p, LaidDupPlan.weekOf(p.startMonday, today));
    if (position.finished || position.beforeStart) return null;
    if (p.version === "v2") {
      const change = LaidDupPlan.v2TmChanges(p, workouts, today, options);
      if (!change.changed) return null;
      const maxes = LaidDupPlan.maxesFor({ ...p, v2TmStages: change.stages }, change.fromWeek);
      return { maxes, applied: change.updates.map((u) => ({ lift: u.lift, from: u.fromMax, to: u.toMax, estimate: Math.round(u.toMax / LAID_V2_TM_FACTOR * 10) / 10 })),
        fromWeek: change.fromWeek, calendarWeek: LaidDupPlan.rawWeekStart(p, change.fromWeek) + 1, v2TmStages: change.stages };
    }
    const applied = LaidDupPlan.suggestion(p, workouts, today, { maxJumpFactor: options.maxJumpFactor });
    if (!applied.length) return null;
    const maxes = { ...p.maxes };
    for (const item of applied) maxes[item.lift] = item.to;
    return { maxes, applied, fromWeek: position.week };
  }

  static applyAutoMaxes(p: RoutinePeriodization, update: LaidAutoUpdate): RoutinePeriodization {
    return update.v2TmStages ? { ...p, v2TmStages: update.v2TmStages }
      : LaidDupPlan.withMaxes(p, update.maxes, update.fromWeek);
  }

  static autoNotice(update: LaidAutoUpdate, substitutions?: LaidSubstitutions, version?: LaidVersion): string {
    const list = update.applied
      .map((item) => `${LaidDupPlan.liftLabel(item.lift, substitutions, version)} ${formatKg(item.from)} → ${formatKg(item.to)} кг`)
      .join("; ");
    return version === "v2"
      ? (list ? `ТМ адаптирован: ${list}. Новые веса действуют с недели ${update.calendarWeek ?? update.fromWeek + 1}.`
        : "Будущая стадия ТМ пересчитана после изменения тренировок.")
      : `Максимумы обновлены автоматически: ${list}. Оценка — по подходам ${LaidDupPlan.windowText(LaidDupPlan.SUGGEST_DAYS)}, новые веса — с недели ${update.fromWeek + 1}.`;
  }

  static withMaxes(p: RoutinePeriodization, maxes: LaidMaxes, fromWeek: number, manualLiftChanges?: readonly LaidLift[]): RoutinePeriodization {
    const week = Math.max(0, Math.min(LAID_WEEKS, Math.trunc(fromWeek)));
    if (week < p.maxesFromWeek) {
      // Сохраняем будущую уже запланированную стадию (например, авторегуляцию другого лифта с week + 1)
      const changed = manualLiftChanges ?? (["squat", "bench", "deadlift", "ohp"] as const).filter((l) => maxes[l] !== p.maxes[l]);
      const baseAtWeek = LaidDupPlan.maxesFor(p, week);
      const patchedMid: LaidMaxes = { ...baseAtWeek };
      for (const l of changed) patchedMid[l] = maxes[l];
      const keptEarlier = (p.earlier ?? [])
        .filter((stage) => stage.fromWeek !== week && stage.fromWeek < p.maxesFromWeek)
        .map((stage) => {
          if (stage.fromWeek < week) return stage;
          const nextStage = { ...stage.maxes };
          for (const l of changed) nextStage[l] = maxes[l];
          return { fromWeek: stage.fromWeek, maxes: nextStage };
        });
      const earlier = [...keptEarlier, { fromWeek: week, maxes: patchedMid }]
        .sort((a, b) => a.fromWeek - b.fromWeek)
        .slice(-7);
      const futureMaxes: LaidMaxes = { ...p.maxes };
      for (const l of changed) futureMaxes[l] = maxes[l];
      const out: RoutinePeriodization = {
        ...p,
        maxes: futureMaxes,
        maxesFromWeek: p.maxesFromWeek,
        earlier: earlier.length ? earlier : undefined,
      };
      if (out.version === "v2") delete out.weekMode;
      return out;
    }
    const earlier = [...(p.earlier ?? []), { fromWeek: p.maxesFromWeek, maxes: p.maxes }]
      .filter((stage) => stage.fromWeek < week)
      .slice(-7);
    const out: RoutinePeriodization = {
      ...p,
      maxes: { ...maxes },
      maxesFromWeek: week,
      earlier: earlier.length ? earlier : undefined,
    };
    if (out.version === "v2") delete out.weekMode;
    return out;
  }

  static catalogSlots(extras: boolean, substitutions?: LaidSubstitutions, version?: LaidVersion): LaidSlotInfo[] {
    const map = new Map<string, LaidSlotInfo>();
    const addSlot = (originalId: string, role: LaidSlotInfo["role"], day: LaidDay, sets: number, lift?: LaidLift) => {
      const resolvedId = resolveLaidExerciseId(originalId, substitutions);
      const prev = map.get(originalId);
      if (prev) {
        if (!prev.days.includes(day)) prev.days.push(day);
        prev.weeklySets += sets;
        if (role === "lift" || role === "wave-aux") prev.role = role;
        if (lift) prev.lift = lift;
      } else {
        map.set(originalId, {
          originalId,
          resolvedId,
          role,
          ...(lift ? { lift } : {}),
          days: [day],
          weeklySets: sets,
          replaced: resolvedId !== originalId,
        });
      }
    };
    const targetDays = LaidDupPlan.DAYS;
    for (const day of targetDays) {
      const lift = LaidDupPlan.liftForDay(day);
      const originalId = liftExerciseForDay(day, version);
      const liftSetsCount = version === "v2" ? (day === "pull1" || day === "legs2" ? 3 : 4) : 5;
      addSlot(originalId, "lift", day, liftSetsCount, version === "v2" && day === "pull2" ? undefined : lift);
    }
    const allLayouts = layoutForVersion(version);
    for (const day of targetDays) {
      const layout = allLayouts[day];
      for (const x of layout.aux) addSlot(x.exerciseId, x.byWave ? "wave-aux" : "aux", day, x.sets);
      if (extras) for (const x of layout.extras) addSlot(x.exerciseId, "added", day, x.sets);
    }
    return [...map.values()];
  }

  static conflictingIdsForSubstitution(
    originalId: string,
    extras: boolean,
    substitutions?: LaidSubstitutions,
    version?: LaidVersion,
  ): string[] {
    const conflicts = new Set<string>();
    const allLayouts = layoutForVersion(version);
    for (const day of LaidDupPlan.DAYS) {
      const layout = allLayouts[day];
      const dayOriginals = [
        liftExerciseForDay(day, version),
        ...layout.aux.map((x) => x.exerciseId),
        ...(extras ? layout.extras.map((x) => x.exerciseId) : []),
      ];
      if (!dayOriginals.includes(originalId)) continue;
      for (const other of dayOriginals) {
        if (other !== originalId) conflicts.add(resolveLaidExerciseId(other, substitutions));
      }
    }
    return [...conflicts];
  }

  private static summarizeExercisesVolume(items: { exerciseId: string; sets: number; entry?: WorkoutExercise }[]): LaidVolumeSummary {
    const direct = Object.fromEntries(MUSCLES.map((m) => [m.id, 0])) as Record<Muscle, number>;
    const indirect = { ...direct };
    let totalSets = 0;
    let axialSets = 0;
    for (const item of items) {
      totalSets += item.sets;
      if (isAxialExercise(item.exerciseId)) axialSets += item.sets;
      const def = (item.entry ? exerciseForEntry(item.entry) : undefined) ?? exerciseById(item.exerciseId);
      if (!def) continue;
      const primary = new Set(def.primary);
      for (const p of primary) direct[p] += item.sets;
      for (const s of new Set(def.secondary)) if (!primary.has(s)) indirect[s] += item.sets;
    }
    const muscles = MUSCLES.map((m) => ({
      id: m.id,
      name: m.short,
      direct: direct[m.id],
      indirect: indirect[m.id],
      sets: direct[m.id] + indirect[m.id] * 0.5,
    })).filter((m) => m.sets > 0);
    return { totalSets, axialSets, muscles };
  }

  static weeklyMuscleVolume(options: {
    version?: LaidVersion;
    extras: boolean;
    substitutions?: LaidSubstitutions;
  }): LaidVolumeSummary {
    const maxes: LaidMaxes = { squat: 100, bench: 100, deadlift: 100, ohp: 100 };
    const items: { exerciseId: string; sets: number; entry: WorkoutExercise }[] = [];
    for (const day of LaidDupPlan.DAYS) {
      for (const entry of LaidDupPlan.entries(day, maxes, {
        version: options.version,
        extras: options.extras,
        light: false,
        substitutions: options.substitutions,
      })) {
        items.push({ exerciseId: entry.exerciseId, sets: entry.sets.filter((s) => !s.warmup).length, entry });
      }
    }
    return LaidDupPlan.summarizeExercisesVolume(items);
  }

  static cycleMuscleVolume(cycle: readonly Routine[]): LaidVolumeSummary {
    const items: { exerciseId: string; sets: number; entry: WorkoutExercise }[] = [];
    for (const r of cycle) {
      for (const entry of r.exercises) {
        items.push({ exerciseId: entry.exerciseId, sets: entry.sets.filter((s) => !s.warmup).length, entry });
      }
    }
    return LaidDupPlan.summarizeExercisesVolume(items);
  }

  static withSubstitutions(
    cycle: readonly Routine[],
    nextSubstitutions?: LaidSubstitutions,
    options?: {
      maxes?: LaidMaxes;
      fromWeek?: number;
      calibrationLifts?: readonly LaidLift[];
      painFlags?: readonly LaidLift[];
    },
  ): Routine[] {
    const normalized = LaidDupPlan.normalizeSubstitutions(nextSubstitutions);
    const out: Routine[] = [];
    for (const routine of cycle) {
      const prev = LaidDupPlan.periodizationOf(routine);
      if (!prev) continue;
      const oldSubs = prev.substitutions;
      const lifts = ["squat", "bench", "deadlift", "ohp"] as const;
      const changed = lifts.filter((lift) => (options?.maxes !== undefined && options.maxes[lift] !== prev.maxes[lift]) ||
        LaidDupPlan.liftExerciseId(lift, oldSubs, prev.version) !== LaidDupPlan.liftExerciseId(lift, normalized, prev.version));
      const nextPeriodizationBase = prev.version === "v2" && changed.length
        ? LaidDupPlan.v2ManualMaxes(prev, options?.maxes ?? prev.maxes, options?.fromWeek ?? 0, changed)
        : options?.maxes && changed.length
          ? LaidDupPlan.withMaxes(prev, options.maxes, options?.fromWeek ?? 0)
          : { ...prev };
      let calLifts =
        options?.calibrationLifts !== undefined
          ? options.calibrationLifts.length
            ? [...new Set(options.calibrationLifts)]
            : undefined
          : prev.calibrationLifts;
      if (prev.version === "v2" && options?.maxes === undefined) {
        const swapped = lifts.filter((lift) => LaidDupPlan.liftExerciseId(lift, oldSubs, "v2") !== LaidDupPlan.liftExerciseId(lift, normalized, "v2"));
        if (swapped.length) calLifts = [...new Set([...(calLifts ?? []), ...swapped])];
      }
      const pFlags =
        options?.painFlags !== undefined
          ? options.painFlags.length
            ? [...new Set(options.painFlags)]
            : undefined
          : prev.painFlags;
      const nextPeriodization: RoutinePeriodization = {
        ...nextPeriodizationBase,
        ...(normalized ? { substitutions: normalized } : {}),
        ...(calLifts ? { calibrationLifts: calLifts } : {}),
        ...(pFlags ? { painFlags: pFlags } : {}),
      };
      if (!normalized) delete nextPeriodization.substitutions;
      if (!calLifts) delete nextPeriodization.calibrationLifts;
      if (!pFlags) delete nextPeriodization.painFlags;
      if (nextPeriodization.version === "v2") delete nextPeriodization.weekMode;

      const day = prev.day;
      const layout = layoutForVersion(prev.version)[day];
      const origLiftId = liftExerciseForDay(day, prev.version);
      const slotOriginals = [
        origLiftId,
        ...layout.aux.map((x) => x.exerciseId),
        ...(prev.extras ? layout.extras.map((x) => x.exerciseId) : []),
      ];
      const remap = new Map<string, string>();
      for (const origId of slotOriginals) {
        const oldId = resolveLaidExerciseId(origId, oldSubs);
        const newId = resolveLaidExerciseId(origId, normalized);
        if (oldId !== newId) remap.set(oldId, newId);
      }

      const activeWeek = options?.fromWeek ?? 0;
      const newPlan = LaidDupPlan.day(day, LaidDupPlan.rawWeekStart(nextPeriodization, activeWeek), LaidDupPlan.maxesFor(nextPeriodization, activeWeek), {
        version: nextPeriodization.version,
        light: nextPeriodization.light,
        substitutions: normalized,
        calibrationLifts: calLifts,
        painFlags: pFlags,
        deloadWeeks: nextPeriodization.deloadWeeks,
      });

      const seen = new Set<string>();
      const nextExercises: WorkoutExercise[] = [];
      for (const entry of routine.exercises) {
        const mappedId = remap.get(entry.exerciseId);
        const targetId = mappedId ?? entry.exerciseId;
        if (seen.has(targetId)) continue;
        seen.add(targetId);

        if (!mappedId) {
          if (entry.exerciseId === newPlan.liftExerciseId && options?.maxes) {
            nextExercises.push({ ...entry, sets: LaidDupPlan.liftSets(newPlan) });
          } else {
            nextExercises.push(entry);
          }
          continue;
        }

        const fresh = makeExerciseEntry(mappedId);
        if (mappedId === newPlan.liftExerciseId) {
          nextExercises.push({
            ...fresh,
            ...(entry.supersetId ? { supersetId: entry.supersetId } : {}),
            sets: LaidDupPlan.liftSets(newPlan),
          });
        } else {
          const def = exerciseById(mappedId);
          const isDuration = def?.recording.type === "duration";
          const isAssisted = def?.recording.loadMode === "assisted_bodyweight";
          const workingCount = Math.max(1, entry.sets.filter((s) => !s.warmup).length || entry.sets.length);
          const fallbackReps = entry.repMin ?? (entry.sets.find((s) => !s.warmup)?.reps || 10);
          nextExercises.push({
            ...fresh,
            ...(entry.supersetId ? { supersetId: entry.supersetId } : {}),
            sets: makeSets(workingCount, 0, isDuration ? 0 : fallbackReps).map((s) => ({
              ...s,
              rir: null,
              ...(isDuration ? { durationSeconds: 45 } : {}),
              ...(isAssisted ? { assistanceKg: 0 } : {}),
            })),
            ...(isDuration
              ? {}
              : {
                  ...(entry.repMin !== undefined ? { repMin: entry.repMin } : {}),
                  ...(entry.repMax !== undefined ? { repMax: entry.repMax } : {}),
                }),
          });
        }
      }

      out.push({
        ...routine,
        exercises: nextExercises,
        periodization: nextPeriodization,
      });
    }
    return out;
  }

  static withDeloadWeek(cycle: readonly Routine[], rawWeek: number, enable: boolean): Routine[] {
    const target = Math.max(0, Math.min(12, Math.trunc(rawWeek)));
    const out: Routine[] = [];
    for (const routine of cycle) {
      const prev = LaidDupPlan.periodizationOf(routine);
      if (!prev) continue;
      const base = prev.deloadWeeks !== undefined ? prev.deloadWeeks : [];
      const set = new Set(base);
      if (enable && set.size >= 3 && !set.has(target)) return [];
      if (enable) set.add(target);
      else set.delete(target);
      const nextDeloads = [...set].sort((a, b) => a - b).slice(0, 3);
      const nextP: RoutinePeriodization = { ...prev };
      if (nextDeloads.length) nextP.deloadWeeks = nextDeloads;
      else delete nextP.deloadWeeks;
      let notes = routine.notes;
      if (nextP.version === "v2") {
        delete nextP.weekMode;
        if (notes === LaidDupPlan.v2RoutineNotes(prev.day, prev.deloadWeeks)) {
          notes = LaidDupPlan.v2RoutineNotes(prev.day, nextP.deloadWeeks);
        }
      }
      out.push({ ...routine, notes, periodization: nextP });
    }
    return out;
  }

  static graduateCalibration(
    cycle: readonly Routine[],
    graduations: readonly LaidCalibrationGraduation[],
    fromWeek: number,
  ): Routine[] {
    if (!graduations.length || !cycle.length) return [];
    const first = LaidDupPlan.cyclePeriodization(cycle);
    if (!first) return [];
    const nextMaxes: LaidMaxes = { ...first.maxes };
    const graduatedSet = new Set<LaidLift>();
    for (const item of graduations) {
      nextMaxes[item.lift] = item.suggestedTm;
      graduatedSet.add(item.lift);
    }
    const remainingCal = (first.calibrationLifts ?? []).filter((l) => !graduatedSet.has(l));
    return LaidDupPlan.withSubstitutions(cycle, first.substitutions, {
      maxes: nextMaxes,
      fromWeek,
      calibrationLifts: remainingCal,
      painFlags: first.painFlags,
    });
  }

  /** Все выполненные рабочие подходы последней не-разгрузочной сессии по упражнению (для e1RM и DDP). */
  static lastWorkingSetsForExercise(
    workouts: readonly Workout[],
    exerciseId: string,
    today?: string,
  ): SetEntry[] {
    const def = exerciseById(exerciseId);
    const isDuration = def?.recording.type === "duration";
    let best: { date: string; updatedAt: string; sets: SetEntry[] } | null = null;
    for (const w of workouts) {
      if (today && w.date > today) continue;
      if (!LaidV2Progression.regular(w)) continue;
      const entry = w.exercises.find((e) => e.exerciseId === exerciseId);
      if (!entry) continue;
      const doneWork = entry.sets.filter((s) => s.done && !s.warmup && (isDuration ? (s.durationSeconds ?? 0) > 0 : s.reps > 0));
      if (!doneWork.length) continue;
      const updated = w.updatedAt ?? "";
      if (!best || w.date > best.date || (w.date === best.date && updated > best.updatedAt)) {
        best = { date: w.date, updatedAt: updated, sets: doneWork };
      }
    }
    return best?.sets ?? [];
  }

  /** Единый адаптер подсобки и Pull 2 для DUP v2 (пересчёт волновых повторов через e1RM + Dynamic Double Progression). */
  static adaptV2AuxSets(params: {
    day: LaidDay;
    entry: WorkoutExercise;
    inWave: 0 | 1 | 2;
    subs?: LaidSubstitutions;
    version?: LaidVersion;
    isPull2Lift?: boolean;
    pull2Range?: { min: number; max: number };
    previousSets: readonly SetEntry[];
    allowProgress?: boolean;
    inv: ReturnType<typeof toProgressionInventory>;
  }): {
    sets: SetEntry[];
    repMin?: number;
    repMax?: number;
    recommendedWeightKg: number | null;
    note?: string;
    ddpApplied: boolean;
  } {
    const { day, entry, inWave, subs, version, isPull2Lift, pull2Range, previousSets, inv, allowProgress = true } = params;
    const def = exerciseForEntry(entry);
    const waveReps = laidAuxReps(day, entry.exerciseId, inWave, subs, version);
    if (version !== "v2" || def?.recording.type === "duration" || !def) {
      const sets = waveReps === null ? entry.sets : entry.sets.map((s) => s.warmup ? s : { ...s, reps: waveReps });
      return { sets, repMin: waveReps ?? entry.repMin, repMax: waveReps ?? entry.repMax, recommendedWeightKg: null, ddpApplied: false,
        ...(waveReps !== null ? { note: `Волна недели: ${sets.filter((s) => !s.warmup).length} × ${waveReps} ${repsWord(waveReps)} (RPE 8–9) — подбери вес под это число повторений.` } : {}),
      };
    }
    const repMin = waveReps ?? (isPull2Lift && pull2Range ? pull2Range.min : entry.repMin);
    const baseRepMax = waveReps ?? (isPull2Lift && pull2Range ? pull2Range.max : entry.repMax);
    const usable = previousSets.filter((s) => s.laidV2?.plan?.context === LaidV2Log.context(entry, s) && LaidV2Log.working(entry, s));
    const byIndex = new Map(usable.map((s) => [s.laidV2!.plan!.index, s]));
    const assisted = def.recording.loadMode === "assisted_bodyweight";
    const resolveBaselineLoad = (ref: SetEntry | undefined, fallbackSet: SetEntry) => {
      if (!ref) return LaidV2Log.load(entry, fallbackSet);
      const oldTarget = LaidV2Log.target(ref);
      const observed = LaidV2Log.load(entry, ref);
      if (!oldTarget || (oldTarget.loadKg === 0 && !assisted)) return observed;
      if (observed === oldTarget.loadKg) return observed;
      const rir = LaidV2Log.actualRir(ref);
      const cleanHeavier =
        (assisted ? observed < oldTarget.loadKg : observed > oldTarget.loadKg) &&
        rir !== null &&
        rir >= 1 &&
        ref.reps >= (repMin ?? 1) &&
        !ref.laidV2?.suppressed &&
        LaidV2Log.restClass(ref) !== "short";
      return cleanHeavier ? observed : oldTarget.loadKg;
    };
    const firstWorking = entry.sets.find((s) => !s.warmup) ?? entry.sets[0];
    const workingCount = entry.sets.filter((s) => !s.warmup).length;

    // Классификация структуры прошлых рабочих подходов вместо наивного сравнения только 0-го и 1-го сета:
    // - straight_sets: все выполненные рабочие подходы на одном весе;
    // - ladder: запланированная лестница (первые подходы уже на повышенном шаге, остальные на базовом);
    // - fatigue_dropoff: рабочие подходы планировались прямыми, но к концу пользователь сбросил вес от усталости;
    // - ramp_up: поздние подходы тяжелее ранних (берём максимальный чистый вес как базу, не откатываем к 1-му сету).
    const isHarderLoad = (a: number, b: number) => (assisted ? a < b : a > b);
    const loggedOrdered: Array<{ idx: number; set: SetEntry; load: number; plannedLoad: number }> = [];
    for (let k = 0; k < workingCount; k++) {
      const s = byIndex.get(k);
      if (!s) continue;
      loggedOrdered.push({
        idx: k,
        set: s,
        load: resolveBaselineLoad(s, firstWorking ?? s),
        plannedLoad: LaidV2Log.target(s)?.loadKg ?? LaidV2Log.load(entry, s),
      });
    }
    let groupStructure: "straight_sets" | "ladder" | "fatigue_dropoff" | "ramp_up" = "straight_sets";
    let ladderTopLoad = loggedOrdered[0]?.load ?? (firstWorking ? LaidV2Log.load(entry, firstWorking) : 0);
    let ladderAdvanceIndex = -1;
    let baselineLoad = ladderTopLoad;
    if (loggedOrdered.length >= 2) {
      const firstL = loggedOrdered[0].load;
      const allSame = loggedOrdered.every((x) => x.load === firstL);
      if (!allSame) {
        const hasLaterHeavier = loggedOrdered.some((x, idx) => idx > 0 && isHarderLoad(x.load, firstL));
        if (hasLaterHeavier) {
          groupStructure = "ramp_up";
          baselineLoad = loggedOrdered.reduce(
            (best, x) => (isHarderLoad(x.load, best) ? x.load : best),
            firstL,
          );
        } else {
          // Снижение нагрузки к концу: различаем плановую лестницу (план тоже был ступенькой) от усталостного сброса
          const distinctLoads = [...new Set(loggedOrdered.map((x) => x.load))];
          const splitIdx = loggedOrdered.findIndex((x) => x.load !== firstL);
          const monotonicStep =
            distinctLoads.length === 2 &&
            splitIdx > 0 &&
            loggedOrdered.slice(0, splitIdx).every((x) => x.load === firstL) &&
            loggedOrdered.slice(splitIdx).every((x) => x.load === loggedOrdered[splitIdx].load);
          const wasPlannedLadder =
            monotonicStep &&
            loggedOrdered[0].plannedLoad !== loggedOrdered[splitIdx].plannedLoad &&
            isHarderLoad(loggedOrdered[0].plannedLoad, loggedOrdered[splitIdx].plannedLoad);
          if (wasPlannedLadder) {
            groupStructure = "ladder";
            ladderTopLoad = firstL;
            baselineLoad = loggedOrdered[splitIdx].load;
            ladderAdvanceIndex = loggedOrdered[splitIdx].idx;
          } else {
            groupStructure = "fatigue_dropoff";
            baselineLoad = firstL;
          }
        }
      }
    }

    const stepInfo =
      waveReps === null && !isPull2Lift && baseRepMax !== undefined && baselineLoad > 0
        ? LaidV2Progression.stepExtension(entry, baselineLoad, inv, { baseRepMin: repMin, baseRepMax })
        : {
            candidate: baselineLoad,
            relJump: 0,
            relJumpPm: 0,
            repBonus: 0,
            effectiveRepMax: baseRepMax ?? 12,
            repCap: Math.max(baseRepMax ?? 12, 30),
            maxJumpRatio: 0.1,
            strategy: "direct" as const,
            canStepUp: false,
          };
    const repCap = Math.max(baseRepMax ?? 12, stepInfo.repCap);
    const repMax = baseRepMax !== undefined ? Math.min(repCap, baseRepMax + stepInfo.repBonus) : undefined;
    const comparableTop = (s: SetEntry | undefined) =>
      allowProgress && s && repMax !== undefined && s.reps >= repMax && LaidV2Progression.upgradeAllowed(entry, s);
    const last = byIndex.get(workingCount - 1);
    const groupReady =
      groupStructure === "straight_sets" &&
      !!comparableTop(byIndex.get(0)) &&
      (workingCount === 1 ||
        (!!comparableTop(byIndex.get(1)) &&
          !!last &&
          last.reps >= (repMin ?? 1) &&
          LaidV2Progression.upgradeAllowed(entry, last)));
    const ladderReady =
      groupStructure === "ladder" &&
      ladderAdvanceIndex > 0 &&
      allowProgress &&
      loggedOrdered
        .filter((x) => x.idx < ladderAdvanceIndex)
        .every((x) => x.set.reps >= (repMin ?? 1) && LaidV2Progression.upgradeAllowed(entry, x.set)) &&
      !!comparableTop(byIndex.get(ladderAdvanceIndex));

    let index = 0;
    let note: string | undefined;
    let anyWeightRaised = false;
    let maxAssignedReps = repMax ?? 0;
    const sets = entry.sets.map((set) => {
      if (set.warmup) return set;
      const i = index++;
      const ref = byIndex.get(i);
      if (repMin === undefined || repMax === undefined || baseRepMax === undefined) return set;
      let reps = Math.max(repMin, Math.min(repMax, (ref && ref.reps > 0 ? ref.reps : set.reps) || repMin));
      let load = LaidV2Log.load(entry, set);
      if (ref) {
        const oldTarget = LaidV2Log.target(ref);
        load = resolveBaselineLoad(ref, set);
        const newStimulus = oldTarget && (waveReps !== null ? oldTarget.reps !== waveReps : oldTarget.min !== repMin || oldTarget.max !== baseRepMax);
        if (newStimulus && (waveReps !== null || isPull2Lift)) {
          const targetWaveReps = waveReps ?? (i === 0 ? repMin : baseRepMax);
          const newLoad = allowProgress
            ? LaidV2Progression.waveLoad(entry, ref, targetWaveReps, inv, oldTarget?.rir ?? 2)
            : undefined;
          if (newLoad !== undefined && newLoad !== load) note ??= "Вес предварительно пересчитан под новый диапазон и RIR 2.";
          load = newLoad !== undefined && LaidV2Log.actualRir(ref) === 0 ? Math.min(load, newLoad) : newLoad ?? load;
          reps = targetWaveReps;
        } else if (ladderReady && i === ladderAdvanceIndex) {
          load = ladderTopLoad;
          reps = repMin;
          anyWeightRaised = true;
          note ??= "Лестница подходов: переводим ещё один рабочий подход на новый вес с нижней границы повторов.";
        } else if (groupReady && comparableTop(ref)) {
          if (stepInfo.strategy === "ladder_first_set" && workingCount > 1) {
            if (i === 0 && stepInfo.canStepUp && stepInfo.candidate !== load) {
              load = stepInfo.candidate;
              reps = repMin;
              anyWeightRaised = true;
              note ??= "Шаг веса крупный (35–50 %): переводим на новый вес сначала 1-й свежий подход (лестница подходов), остальные закрепляем на прежнем.";
            } else {
              reps = Math.min(repCap, Math.max(repMin, ref.reps));
            }
          } else {
            const next = stepInfo.canStepUp
              ? LaidV2Progression.nextLoad(entry, load, inv, true, stepInfo.maxJumpRatio)
              : load;
            if (next !== load) {
              load = next;
              reps = repMin;
              anyWeightRaised = true;
              note ??= "Верх диапазона подтверждён: предложен следующий доступный вес, повторы — с нижней границы.";
            } else {
              // Физический шаг слишком резкий (>50% или триггер > repCap) — держим физиологический потолок repCap вместо раздувания повторов до 200
              reps = Math.max(repMin, Math.min(repCap, Math.max(repMax, ref.reps)));
              note ??= `Потолок ${repCap} повт. достигнут, а шаг следующего веса слишком резкий (+${Math.round(stepInfo.relJumpPm / 10)} %). Используй микрошаг, замедленную эксцентрику 3 с или вариант на блоке.`;
            }
          }
        } else if (i < 2 && ref.reps < repMin && LaidV2Log.actualRir(ref) === 0 && LaidV2Log.trustedRest(ref) && LaidV2Progression.loadComparable(entry, ref)) {
          load = LaidV2Progression.nextLoad(entry, load, inv, false);
          reps = repMin;
          note ??= "Прошлый ранний подход не дотянул до диапазона при обычной паузе: предложен более лёгкий вес.";
        } else if (allowProgress && waveReps === null && !isPull2Lift) {
          const refRir = LaidV2Log.actualRir(ref);
          const restKind = LaidV2Log.restClass(ref);
          if (ref.reps < repMax && LaidV2Progression.upgradeAllowed(entry, ref)) {
            reps = Math.min(repMax, Math.max(repMin, ref.reps + 1));
            if (stepInfo.repBonus > 0 && ref.reps >= baseRepMax) {
              note ??= `Шаг следующего веса великоват — добери повторения до ${repMax} повт.`;
            }
          } else if (ref.reps >= repMin && refRir !== null && refRir >= 1 && !ref.laidV2?.suppressed && restKind !== "short") {
            // Never clamp already-achieved clean performance back down within the physiological cap while keeping the same weight.
            reps = Math.min(repCap, Math.max(repMin, ref.reps));
            if (restKind === "unknown" && ref.reps >= repMax && refRir >= 2) {
              note ??= "Отметь паузу («Начать подход»), чтобы автопрогрессия подтвердила шаг веса.";
            }
          }
        }
      } else if (isPull2Lift) {
        reps = i === 0 ? repMin : baseRepMax;
      }
      if (reps > maxAssignedReps) maxAssignedReps = reps;
      return LaidV2Log.withLoad(entry, { ...set, reps }, load);
    });
    const outRepMax =
      waveReps !== null || isPull2Lift || baseRepMax === undefined
        ? baseRepMax
        : anyWeightRaised && stepInfo.strategy !== "ladder_first_set" && groupStructure !== "ladder"
          ? baseRepMax
          : Math.max(repMax ?? baseRepMax, maxAssignedReps);
    const display = sets.find((s) => !s.warmup);
    if (waveReps !== null) note = [`Волна недели: ${workingCount} × ${waveReps} ${repsWord(waveReps)}.`, note].filter(Boolean).join(" ");
    return {
      sets, repMin, repMax: outRepMax,
      recommendedWeightKg: display && LaidV2Log.load(entry, display) > 0 ? LaidV2Log.load(entry, display) : null,
      ...(note ? { note } : {}),
      ddpApplied: usable.length > 0,
    };
  }

  /** Последний выполненный рабочий подход по упражнению (без разгрузочных тренировок) для показа рабочего веса в плане и заменах. */
  static lastWorkingSetSummary(
    workouts: readonly Workout[],
    exerciseId: string,
    today?: string,
  ): LaidLastSetSummary | null {
    const def = exerciseById(exerciseId);
    const loadMode = def?.recording.loadMode;
    const isDuration = def?.recording.type === "duration";
    let best: { date: string; updatedAt: string; set: SetEntry } | null = null;
    for (const w of workouts) {
      if (today && w.date > today) continue;
      if (!LaidV2Progression.regular(w)) continue;
      const entry = w.exercises.find((e) => e.exerciseId === exerciseId);
      if (!entry) continue;
      const workSet = entry.sets.find((s) => s.done && !s.warmup && (isDuration ? (s.durationSeconds ?? 0) > 0 : s.reps > 0));
      if (!workSet) continue;
      const updated = w.updatedAt ?? "";
      if (!best || w.date > best.date || (w.date === best.date && updated > best.updatedAt)) {
        best = { date: w.date, updatedAt: updated, set: workSet };
      }
    }
    if (!best) return null;
    const s = best.set;
    let label: string;
    if (isDuration) {
      label = `${s.durationSeconds ?? 30} с`;
    } else if (loadMode === "bodyweight") {
      label = `свой вес × ${s.reps}`;
    } else if (loadMode === "assisted_bodyweight") {
      label = `помощь ${formatKg(s.assistanceKg ?? 0)} кг × ${s.reps}`;
    } else if (loadMode === "per_implement") {
      label = s.weight > 0 ? `${formatKg(s.weight)} кг/гант. × ${s.reps}` : `× ${s.reps}`;
    } else {
      label = s.weight > 0 ? `${formatKg(s.weight)} кг × ${s.reps}` : `× ${s.reps}`;
    }
    return {
      weightKg: s.weight,
      reps: s.reps,
      rir: s.rir,
      ...(isDuration ? { durationSeconds: s.durationSeconds } : {}),
      ...(loadMode === "assisted_bodyweight" ? { assistanceKg: s.assistanceKg } : {}),
      date: best.date,
      label,
    };
  }

  /** Полный состав дня для конкретной недели цикла: вес (DUP или из истории), подходы × повторы, целевой RIR и отдых. */
  static dayExercisesPreview(
    routine: Routine,
    week: number,
    workouts: readonly Workout[],
    today?: string,
    options?: {
      accountId?: string;
      longLevers?: boolean;
      cycle?: readonly Routine[];
      manualDeload?: boolean;
      bodyMassKg?: number;
    },
  ): LaidDayExercisePreview[] {
    const rawP = LaidDupPlan.periodizationOf(routine);
    if (!rawP) return [];
    const canonical = options?.cycle?.length ? LaidDupPlan.cyclePeriodization(options.cycle) : undefined;
    const p = canonical ? LaidDupPlan.mergePeriodizationForRoutine(rawP, canonical) : rawP;
    const isWeekDeload = LaidDupPlan.isDeloadWeek(p, week);
    const effPos = LaidDupPlan.weekPosition(p, week);
    const maxes = LaidDupPlan.maxesFor(p, effPos.week);
    const plan = LaidDupPlan.day(p.day, week, maxes, {
      version: p.version,
      light: p.light,
      substitutions: p.substitutions,
      calibrationLifts: p.calibrationLifts,
      painFlags: p.painFlags,
      deloadWeeks: p.deloadWeeks,
      accountId: options?.accountId,
      longLevers: options?.longLevers,
    });
    const inv = toProgressionInventory(GymInventoryStore.read(options?.accountId));
    const returnPlan: DetrainingPlan | null =
      p.version === "v2" && !isWeekDeload && today && LaidDupPlan.weekOf(p.startMonday, today) === week
        ? (() => {
            const ret = LaidDupPlan.cycleReturnState(
              options?.cycle?.length ? options.cycle : [routine],
              workouts,
              today,
              { manualDeload: options?.manualDeload },
            );
            return ret.plan.active ? ret.plan : null;
          })()
        : null;
    const defaultPhaseDate = addCalendarDays(p.startMonday, week * 7 + Math.min(6, LaidDupPlan.weekdayOf(routine)));
    const historyDate = today ?? defaultPhaseDate;
    const painNow = Date.parse(`${historyDate}T12:00:00Z`);
    const painLogs = p.version === "v2" ? JointPainStore.read(undefined, painNow, options?.accountId) : [];
    const longLevers =
      options?.longLevers ?? BiomechanicsProfileStore.read(undefined, options?.accountId).longLevers;
    const painGuard = painLogs.length ? new JointGuardEngine() : null;
    const restrained = (exerciseId: string) =>
      !!painGuard && painGuard.evaluateExerciseSafety(exerciseId, painLogs, longLevers, painNow).action !== "allow";
    const fallbackBw =
      options?.bodyMassKg ??
      (options?.accountId ? BodyweightTracker.fromSyncedCache(options.accountId).getStats()?.currentKg : undefined);
    const subs = p.substitutions;
    const reverseSub = new Map<string, string>();
    if (subs) {
      for (const [orig, repl] of Object.entries(subs)) reverseSub.set(repl, orig);
    }

    return routine.exercises.map((entry) => {
      const def = exerciseForEntry(entry) ?? exerciseById(entry.exerciseId);
      const loadMode = def?.recording.loadMode ?? "total_external";
      const isDuration = def?.recording.type === "duration";
      const isAssisted = loadMode === "assisted_bodyweight";
      const spec = buildExerciseSpec(p.day, entry.exerciseId, subs, p.version);
      const guidance = buildExerciseGuidance(p.day, entry.exerciseId, plan, subs, { deload: isWeekDeload });
      const originalId = spec.replacedFrom ?? reverseSub.get(entry.exerciseId) ?? entry.exerciseId;
      const replacedFromName = spec.replacedFrom ? (exerciseById(spec.replacedFrom)?.name ?? spec.replacedFrom) : null;
      const isLift = entry.exerciseId === plan.liftExerciseId;
      const phaseDate = defaultPhaseDate;
      const slotHistory = p.version === "v2" ? LaidV2Progression.lastSlotSets(workouts, entry, p.cycleId, p.day, phaseDate, historyDate) : [];
      const compatible = p.version === "v2" ? workouts.filter((w) => w.routineId === routine.id && (w.programDate ?? w.date) < phaseDate &&
        w.date <= historyDate && LaidV2Progression.regular(w)).map((w) => ({ ...w,
          exercises: w.exercises.filter((e) => LaidV2Log.context(e) === LaidV2Log.context(entry)).map((e) => ({ ...e, sets: e.sets.filter((s) =>
            LaidV2Log.working(e, s) && LaidV2Log.context(e, s) === LaidV2Log.context(entry) && (!s.laidV2?.plan || ["normal", "calibration"].includes(s.laidV2.plan.mode)) && !s.laidV2?.suppressed) })),
        })) : workouts;
      const last = LaidDupPlan.lastWorkingSetSummary(compatible, entry.exerciseId, p.version === "v2" ? historyDate : today);
      const lastLoadKg = isAssisted ? (last?.assistanceKg ?? 0) : (last?.weightKg ?? 0);
      const historyBw = [...compatible]
        .reverse()
        .map((w) => w.exercises.find((ex) => ex.exerciseId === entry.exerciseId)?.bodyMassKg)
        .find((kg) => kg !== undefined);
      const entryBw = entry.bodyMassKg ?? historyBw ?? fallbackBw;
      const previewEntry = entryBw !== undefined && isAssisted ? { ...entry, bodyMassKg: entryBw } : entry;
      const historyForPreview = p.version === "v2" ? {
        ...previewEntry, sets: previewEntry.sets.map((s, i) => {
          const ref = slotHistory.find((x) => x.laidV2?.plan?.index === i);
          const load = ref ? LaidV2Log.load(previewEntry, ref) : lastLoadKg;
          return !s.warmup && load > 0 ? LaidV2Log.withLoad(previewEntry, s, load) : s;
        }),
      } : previewEntry;
      const lastSets = p.version === "v2" ? slotHistory : !isLift
        ? LaidDupPlan.lastWorkingSetsForExercise(workouts, entry.exerciseId, today)
        : [];

      const workingSets = entry.sets.filter((s) => !s.warmup);
      const baseSetCount = Math.max(1, workingSets.length || entry.sets.length);
      const effectiveSetCount = isWeekDeload ? Math.max(1, Math.floor(baseSetCount * 0.5)) : baseSetCount;
      const allowAuxProgress = !returnPlan?.active && !options?.manualDeload && !restrained(entry.exerciseId);
      const templateSet: SetEntry = workingSets[0] ?? entry.sets[0] ?? {
        id: "preview", weight: 0, reps: 0, rir: null, warmup: false, done: false,
      };
      const scalePreviewLoad = (baseLoadKg: number, setCount: number): number => {
        if (baseLoadKg <= 0) return baseLoadKg;
        const canScale = DeloadEngine.isScalable(loadMode) || (p.version === "v2" && isAssisted);
        if (!canScale) return baseLoadKg;
        if (isWeekDeload) {
          return p.version === "v2"
            ? LaidV2Progression.comfortLoad(previewEntry, LaidV2Log.withLoad(previewEntry, templateSet, baseLoadKg), 0.85, inv)
            : Math.round(baseLoadKg * 0.65 * 2) / 2;
        }
        if (returnPlan?.active) {
          return isAssisted && p.version === "v2"
            ? LaidV2Progression.comfortLoad(previewEntry, LaidV2Log.withLoad(previewEntry, templateSet, baseLoadKg), returnPlan.weightMultiplier, inv)
            : ProgressionEngine.applyDetrainingPlanToSet(baseLoadKg, setCount, returnPlan, loadMode, inv).weightKg;
        }
        return baseLoadKg;
      };
      const unit = loadMode === "per_implement" ? " кг/гант." : " кг";
      const formatPreviewLoad = (kg: number, suffix = "") =>
        isAssisted ? `помощь ${formatKg(kg)} кг${suffix}` : `${formatKg(kg)}${unit}${suffix}`;

      let setsRepsLabel: string;
      let weightLabel: string;
      let weightSource: LaidDayExercisePreview["weightSource"];

      if (isLift) {
        const adjusted = LaidDupPlan.returnDay(plan, returnPlan, options?.accountId);
        const liftScaled = adjusted !== plan;
        setsRepsLabel = `1×${adjusted.heavy.reps} + ${adjusted.work.sets}×${adjusted.work.reps}`;
        if (plan.prescriptionMode === "percent_1rm") {
          const shownHeavy = adjusted.heavy.weightKg;
          const shownWork = adjusted.work.weightKg;
          weightLabel = liftScaled
            ? `${formatKg(shownHeavy)} / ${formatKg(shownWork)} кг (возврат)`
            : `${formatKg(shownHeavy)} / ${formatKg(shownWork)} кг`;
          weightSource = isWeekDeload || liftScaled ? "deload" : "plan";
        } else {
          const adaptedPull2 =
            p.version === "v2" && p.day === "pull2" && !isWeekDeload && lastSets.length > 0
              ? LaidDupPlan.adaptV2AuxSets({
                  day: p.day,
                  entry: historyForPreview,
                  inWave: plan.position.inWave,
                  subs,
                  version: p.version,
                  isPull2Lift: true,
                  pull2Range: { min: plan.heavy.reps, max: plan.work.reps },
                  previousSets: lastSets,
                  allowProgress: allowAuxProgress,
                  inv,
                })
              : null;
          const baseWeight = adaptedPull2?.recommendedWeightKg ?? lastLoadKg;
          if (baseWeight > 0) {
            const factor = p.version === "v2" ? 0.85 : 0.65;
            const shownKg = scalePreviewLoad(baseWeight, effectiveSetCount);
            const suffix = isWeekDeload
              ? ` (${Math.round(factor * 100)} %)`
              : returnPlan?.active
                ? " (возврат)"
                : "";
            weightLabel = formatPreviewLoad(shownKg, suffix);
            weightSource = isWeekDeload || returnPlan?.active ? "deload" : "history";
          } else {
            weightLabel = plan.prescriptionMode === "calibration" ? "калибровка" : "по RIR";
            weightSource = "none";
          }
        }
      } else {
        const waveReps = laidAuxReps(p.day, entry.exerciseId, plan.position.inWave, subs, p.version);
        const adaptedAux =
          p.version === "v2" && !isWeekDeload && !isDuration && lastSets.length > 0
            ? LaidDupPlan.adaptV2AuxSets({
                day: p.day,
                entry: historyForPreview,
                inWave: plan.position.inWave,
                subs,
                version: p.version,
                previousSets: lastSets,
                allowProgress: allowAuxProgress,
                inv,
              })
            : null;
        const effectiveHistoryKg = adaptedAux?.recommendedWeightKg ?? lastLoadKg;
        const shownSetCount =
          returnPlan?.active && !isWeekDeload
            ? ProgressionEngine.applyDetrainingPlanToSet(effectiveHistoryKg, effectiveSetCount, returnPlan, loadMode, inv).setsCount
            : effectiveSetCount;
        if (isDuration) {
          const sec = workingSets[0]?.durationSeconds ?? 45;
          setsRepsLabel = `${shownSetCount} × ${sec} с`;
        } else if (waveReps !== null) {
          setsRepsLabel = `${shownSetCount} × ${waveReps}`;
        } else if (entry.repMin !== undefined && entry.repMax !== undefined) {
          const maxShow = adaptedAux?.repMax ?? entry.repMax;
          setsRepsLabel =
            entry.repMin === maxShow
              ? `${shownSetCount} × ${entry.repMin}`
              : `${shownSetCount} × ${entry.repMin}–${maxShow}`;
        } else {
          const r = workingSets[0]?.reps || 10;
          setsRepsLabel = `${shownSetCount} × ${r}`;
        }

        const plannedKg = isAssisted ? (workingSets[0]?.assistanceKg ?? 0) : (workingSets[0]?.weight ?? 0);
        if (loadMode === "bodyweight") {
          weightLabel = "свой вес";
          weightSource = "bodyweight";
        } else if (isDuration) {
          weightLabel = last ? last.label : "по таймеру";
          weightSource = last ? "history" : "none";
        } else if (effectiveHistoryKg > 0) {
          const canScale = DeloadEngine.isScalable(loadMode) || (p.version === "v2" && isAssisted);
          if (isWeekDeload && canScale) {
            const auxFactor = p.version === "v2" ? 0.85 : 0.65;
            const deloadKg = scalePreviewLoad(effectiveHistoryKg, shownSetCount);
            weightLabel = formatPreviewLoad(deloadKg, ` (${Math.round(auxFactor * 100)} %)`);
            weightSource = "deload";
          } else if (returnPlan?.active && canScale) {
            const retKg = scalePreviewLoad(effectiveHistoryKg, shownSetCount);
            weightLabel = formatPreviewLoad(retKg, " (возврат)");
            weightSource = "deload";
          } else {
            weightLabel = formatPreviewLoad(effectiveHistoryKg);
            weightSource = "history";
          }
        } else if (plannedKg > 0) {
          weightLabel = formatPreviewLoad(plannedKg);
          weightSource = "plan";
        } else {
          weightLabel = "подбери вес";
          weightSource = "none";
        }
      }

      const compactRir = isWeekDeload
        ? p.version === "v2"
          ? "RIR 4–5"
          : "RIR 3–4"
        : p.version === "v2" && isLift && plan.prescriptionMode === "percent_1rm"
            ? `Топ ${LAID_V2_WAVE_RIR[plan.position.wave].heavyLabel} · раб. ${LAID_V2_WAVE_RIR[plan.position.wave].workLabel}`
            : isLift && plan.prescriptionMode === "percent_1rm"
              ? plan.position.wave === 3
                ? "Топ 0,5–1 · раб. 2"
                : plan.position.wave === 2
                  ? "Топ 1 · раб. 2–3"
                  : "Топ 1–2 · раб. 2–3"
              : guidance.rirPlaceholder
                ? `RIR ${guidance.rirPlaceholder}`
                : "RIR 1–2";

      return {
        originalId,
        exerciseId: entry.exerciseId,
        name: entryName(entry),
        replacedFromName,
        role: spec.role,
        setsRepsLabel,
        weightLabel,
        weightSource,
        rirLabel: compactRir,
        restLabel: guidance.restLabel,
        isAdded: spec.added,
        isReplaced: !!spec.replacedFrom,
        ...(guidance.supersetTag ? { supersetTag: guidance.supersetTag } : {}),
        ...(guidance.lengthenedPartials ? { lengthenedPartials: true } : {}),
      };
    });
  }

  /** Прогресс по волнам (1 → 2 → 3) для графика внутри цикла Лейда: плановый пик тяжёлых подходов и фактический лучший e1RM по неделям. */
  static waveProgress(
    cycle: readonly Routine[],
    workouts: readonly Workout[],
    today: string,
  ): LaidWaveLiftProgress[] {
    const first = LaidDupPlan.cyclePeriodization(cycle);
    if (!cycle.length || !first) return [];
    const totalWeeks = LaidDupPlan.totalWeeks(first);
    const startMaxes = LaidDupPlan.maxesFor(first, 0);
    const state = LaidDupPlan.cycleState(cycle, workouts as Workout[], today);
    const currentMaxes = state.activeMaxes;
    const lifts: LaidLift[] = ["squat", "bench", "deadlift", "ohp"];

    return lifts.map((lift) => {
      const exerciseId = LaidDupPlan.liftExerciseId(lift, first.substitutions, first.version);
      const liftDays = cycle.filter((r) => {
        if (!r.periodization) return false;
        if (first.version === "v2" && r.periodization.day === "pull2") return false;
        return LaidDupPlan.liftForDay(r.periodization.day) === lift;
      });
      const weeks: LaidWaveWeekPoint[] = [];
      const waveStats = new Map<1 | 2 | 3, { plannedPeak: number | null; bestE1rm: number | null; sessions: Set<string> }>([
        [1, { plannedPeak: null, bestE1rm: null, sessions: new Set() }],
        [2, { plannedPeak: null, bestE1rm: null, sessions: new Set() }],
        [3, { plannedPeak: null, bestE1rm: null, sessions: new Set() }],
      ]);

      let overallPlannedPeak: number | null = null;
      let overallBestE1rm: number | null = null;

      for (let week = 0; week < totalWeeks; week++) {
        const isDeload = LaidDupPlan.isDeloadWeek(first, week);
        const pos = LaidDupPlan.weekPosition(first, week);
        const maxes = LaidDupPlan.maxesFor(first, pos.week);

        let plannedTopKg: number | null = null;
        for (const r of liftDays) {
          const p = r.periodization!;
          const dayPlan = LaidDupPlan.day(p.day, week, maxes, {
            version: first.version,
            light: first.light,
            substitutions: first.substitutions,
            calibrationLifts: first.calibrationLifts,
            painFlags: first.painFlags,
            deloadWeeks: first.deloadWeeks,
          });
          if (dayPlan.prescriptionMode === "percent_1rm" && dayPlan.heavy.weightKg > 0) {
            if (plannedTopKg === null || dayPlan.heavy.weightKg > plannedTopKg) {
              plannedTopKg = dayPlan.heavy.weightKg;
            }
          }
        }

        const weekStartDate = addCalendarDays(first.startMonday, week * 7);
        const weekEndDate = addCalendarDays(weekStartDate, 6);
        let actualE1rm: number | null = null;
        let actualTopKg: number | null = null;

        for (const w of workouts) {
          const effDate = w.programDate ?? w.date;
          if (effDate < weekStartDate || effDate > weekEndDate || effDate > today) continue;
          let matchedSession = false;
          for (const entry of w.exercises) {
            if (entry.exerciseId !== exerciseId) continue;
            for (const set of entry.sets) {
              if (!set.done || set.warmup || set.weight <= 0 || set.reps < 1) continue;
              const rom = set.execution?.rom ?? entry.execution?.rom;
              if (rom === "shortened_partial" || rom === "lengthened_partial") continue;
              matchedSession = true;
              if (actualTopKg === null || set.weight > actualTopKg) actualTopKg = set.weight;
              if (set.reps <= 12) {
                const est = OneRepMaxFormulas.anchoredE1rm(set.weight, set.reps);
                if (est > 0 && (actualE1rm === null || est > actualE1rm)) {
                  actualE1rm = Math.round(est * 10) / 10;
                }
              }
            }
          }
          if (matchedSession && !isDeload) {
            waveStats.get(pos.wave)!.sessions.add(w.id);
          }
        }

        if (!isDeload) {
          const ws = waveStats.get(pos.wave)!;
          if (plannedTopKg !== null && (ws.plannedPeak === null || plannedTopKg > ws.plannedPeak)) {
            ws.plannedPeak = plannedTopKg;
          }
          if (actualE1rm !== null && (ws.bestE1rm === null || actualE1rm > ws.bestE1rm)) {
            ws.bestE1rm = actualE1rm;
          }
        }
        if (plannedTopKg !== null && (overallPlannedPeak === null || plannedTopKg > overallPlannedPeak)) {
          overallPlannedPeak = plannedTopKg;
        }
        if (actualE1rm !== null && (overallBestE1rm === null || actualE1rm > overallBestE1rm)) {
          overallBestE1rm = actualE1rm;
        }

        weeks.push({
          week,
          weekNumber: week + 1,
          wave: pos.wave,
          isDeload,
          plannedTopKg,
          actualE1rm,
          actualTopKg,
        });
      }

      const deltaKg = first.version === "v2"
        ? Math.round((currentMaxes[lift] - startMaxes[lift]) * 10) / 10
        : overallBestE1rm !== null ? Math.round((overallBestE1rm - startMaxes[lift]) * 10) / 10 : null;

      return {
        lift,
        name: LaidDupPlan.liftLabel(lift, first.substitutions, first.version),
        exerciseId,
        startMaxKg: startMaxes[lift],
        currentMaxKg: currentMaxes[lift],
        plannedPeakKg: overallPlannedPeak,
        bestE1rm: overallBestE1rm,
        deltaKg,
        weeks,
        waves: ([1, 2, 3] as const).map((wave) => {
          const ws = waveStats.get(wave)!;
          return {
            wave,
            title: LAID_WAVE_META[wave].title,
            plannedPeakKg: ws.plannedPeak,
            bestE1rm: ws.bestE1rm,
            sessionsDone: ws.sessions.size,
          };
        }),
      };
    });
  }
}
