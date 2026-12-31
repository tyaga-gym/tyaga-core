import { ANATOMICAL_MUSCLES, CHEST_HEADS, DELTOID_HEADS, MUSCLES, type Muscle } from "../data/muscles";
import { trailingWindow } from "../lib/calendar";
import { exerciseById, exerciseForEntry } from "../lib/catalog";
import type { Exercise, Routine, SetEntry, Workout, WorkoutExercise } from "../lib/types";
import { AnalyticsFacts, type FactsOptions } from "./AnalyticsFacts";
import { DeloadEngine } from "./DeloadEngine";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { LaidV2Log } from "./LaidV2Log";
import { LaidV2Progression } from "./LaidV2Progression";
import { resolveMuscleMapping, targetVolumeRoles } from "./TargetVolumeRoles";
import { isAxialExercise } from "./laidDupData";
import { LaidDupPlan, type LaidDay } from "./LaidDupPlan";
import { recordedTechnique } from "./SetTechnique";
import { isMultiJoint } from "./MovementPattern";
import { MuscleParticipation } from "./MuscleParticipation";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";
import { TrainingVolume } from "./TrainingVolume";

export type MovementLoadClass = "axial_compound" | "compound" | "isolation";

export interface SetBiomechanics {
  loadClass: MovementLoadClass;
  stimulus: number | null;
  fatigueCost: number | null;
  sfr: number | null;
  /** В подходе на время технический reps=1 не задаёт диапазон повторений. */
  repZone: "strength" | "hypertrophy" | "endurance" | null;
  isHard: boolean;
  isFailure: boolean;
  isJunk: boolean;
  rirAdjustedE1rm: number | null;
  calibratedLoadKg: number;
}

export interface BiomechanicsSignal {
  id: string;
  severity: "ok" | "info" | "warn";
  title: string;
  detail: string;
}

export interface ZoneBiomechanics {
  muscle: Muscle;
  muscleName: string;
  directSets: number;
  indirectSets: number;
  /** Сумма модели по строкам с RIR (1 × прямые + 0,5 × помощь). Без таких строк — null, не ноль. */
  effectiveSets: number | null;
  /** Количество физических строк, включая помогающие без множителя; сумма равна directSets + indirectSets. */
  knownRirSets: number;
  unknownRirSets: number;
  /** Из них на время: RIR неприменим, а не пропущен пользователем. */
  timedSets: number;
  hardSets: number;
  failureSets: number;
  junkSets: number;
  avgRir: number | null;
}

export interface WeeklyBiomechanicsReport {
  startDate: string;
  endDate: string;
  workingSets: number;
  effectiveSetsTotal: number | null;
  /** Отдельный слой: подходы по честным диапазонам RIR (0–2 / 3–4 / 5+ / без RIR). */
  rirBands: {
    high: number;
    moderate: number;
    light: number;
    unknown: number;
  };
  /** Отдельный слой усталости: подходы со значимой осевой / стабилизирующей нагрузкой на корпус (не смешивается с гипертрофией). */
  structuralLoadSets: number;
  hardSets: number;
  failureSets: number;
  junkSets: number;
  unknownRirSets: number;
  /** Из них на время: RIR неприменим, а не пропущен пользователем. */
  timedSets: number;
  avgRir: number | null;
  axialHardSets: number;
  avgSfr: number | null;
  rirCoverageLow: boolean;
  knownRirSets: number;
  repZones: {
    strength: number;
    hypertrophy: number;
    endurance: number;
  };
  zones: ZoneBiomechanics[];
  chestHeads: Record<"upper" | "mid" | "lower", { direct: number; assisting: number }>;
  deltoidHeads: Record<"anterior" | "middle" | "posterior", { direct: number; assisting: number }>;
  calvesSplit: { gastrocnemius: number; soleus: number };
  signals: BiomechanicsSignal[];
}

export interface LaidCycleAudit {
  weeklyAxialSets: number;
  weeklyHingeAndSquatSets: number;
  pullBeforeLegsPairs: string[];
  topSetFeedback: BiomechanicsSignal[];
  summary: string;
}

const AXIAL_EXERCISE_IDS = new Set([
  "squat",
  "deadlift-bar",
  "rdl",
  "db-rdl",
  "deadlift-stiff",
  "row-bent-bar",
  "row-yates",
  "ohp-bar",
  "push-press",
  "lunge-bar",
  "goblet",
  "bulgarian-split-squat",
]);

const AXIAL_FAMILIES = new Set(["squat", "hip-hinge", "spinal-extension"]);

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;
const effectiveRir = (s: SetEntry): number | null => LaidV2Log.effectiveRir(s);

/**
 * Биомеханический движок анализа нагрузки.
 * Честно оценивает вклад каждого подхода в стимул и системную/осевую усталость
 * на основе анатомической разметки, типа движения, повторений, RIR и калибровки тренажёра.
 */
export class BiomechanicsEngine {
  /** Классификация осевой и системной нагрузки упражнения. */
  static loadClass(exercise: Exercise | undefined): MovementLoadClass {
    if (!exercise) return "compound";
    if (
      DeloadEngine.axialLoadMultiplier(exercise) >= 1.5 ||
      AXIAL_EXERCISE_IDS.has(exercise.id) ||
      (AXIAL_FAMILIES.has(exercise.familyId) && exercise.recording.loadMode === "total_external")
    ) {
      return "axial_compound";
    }
    return isMultiJoint(exercise) ? "compound" : "isolation";
  }

  /** Коэффициент системной усталости по типу упражнения. */
  static systemicFactor(loadClass: MovementLoadClass): number {
    if (loadClass === "axial_compound") return 1.35;
    if (loadClass === "compound") return 1.05;
    return 0.75;
  }

  /** Полный биомеханический профиль одного подхода. */
  static setProfile(entry: WorkoutExercise, set: SetEntry, exercise = exerciseForEntry(entry)): SetBiomechanics {
    const loadClass = this.loadClass(exercise);
    const factor =
      exercise?.recording.loadMode === "machine_stack"
        ? TrainingVolume.machineEffectiveFactor(entry)
        : 1;
    const calibratedLoadKg = round1(set.weight * factor);
    if (AnalyticsFacts.isTimed(set, exercise)) {
      return {
        loadClass, calibratedLoadKg,
        stimulus: null, fatigueCost: null, sfr: null, repZone: null, rirAdjustedE1rm: null,
        isHard: false, isFailure: false, isJunk: false,
      };
    }
    const rir = effectiveRir(set);
    const effort = OneRepMaxFormulas.setEffortProfile(set.reps, rir);
    const stimulus = rir === null ? null : effort.stimulus;
    const fatigue = rir === null ? null : effort.fatigue;
    const fatigueCost = fatigue === null ? null : round2(fatigue * this.systemicFactor(loadClass));
    const sfr = stimulus !== null && fatigueCost !== null && fatigueCost > 0
      ? round2(stimulus / fatigueCost) : null;
    const rirAdjustedE1rm =
      exercise?.recording.e1rmEligible && set.weight > 0 && ExecutionIdentity.supportsMax(entry, set)
        ? OneRepMaxFormulas.rirAdjustedEpley(set.weight, set.reps, rir)
        : null;

    return {
      loadClass,
      stimulus,
      fatigueCost,
      sfr,
      repZone: effort.repZone,
      isHard: rir !== null && rir <= 3,
      isFailure: rir !== null && rir === 0,
      isJunk: rir !== null && rir >= 5,
      rirAdjustedE1rm: rirAdjustedE1rm === null ? null : OneRepMaxFormulas.round(rirAdjustedE1rm),
      calibratedLoadKg,
    };
  }

  /** 7-дневный биомеханический разбор: стимулирующий объём (с учётом RIR и повторов), пучки, осевая нагрузка и сигналы. */
  static analyzeWeek(
    workouts: Workout[],
    endDate: string,
    options: Pick<FactsOptions, "timeZone" | "now"> & { mapping?: "recorded" | "current" } = {},
  ): WeeklyBiomechanicsReport {
    const startDate = trailingWindow(endDate, 7).from;
    const facts = new AnalyticsFacts(workouts, {
      ...options,
      from: startDate,
      through: endDate,
      setKind: "working",
      completedOnly: true,
    }).sets();

    const zoneMap = new Map<
      Muscle,
      {
        directSets: number;
        indirectSets: number;
        timedSets: number;
        effectiveSets: number;
        hardSets: number;
        failureSets: number;
        junkSets: number;
        rirSum: number;
        rirCount: number;
      }
    >();
    for (const m of MUSCLES) {
      zoneMap.set(m.id, {
        directSets: 0,
        indirectSets: 0,
        timedSets: 0,
        effectiveSets: 0,
        hardSets: 0,
        failureSets: 0,
        junkSets: 0,
        rirSum: 0,
        rirCount: 0,
      });
    }

    const chestHeads = {
      upper: { direct: 0, assisting: 0 },
      mid: { direct: 0, assisting: 0 },
      lower: { direct: 0, assisting: 0 },
    };
    const deltoidHeads = {
      anterior: { direct: 0, assisting: 0 },
      middle: { direct: 0, assisting: 0 },
      posterior: { direct: 0, assisting: 0 },
    };
    const calvesSplit = { gastrocnemius: 0, soleus: 0 };
    const repZones = { strength: 0, hypertrophy: 0, endurance: 0 };
    const rirBands = { high: 0, moderate: 0, light: 0, unknown: 0 };

    let chestSetsWithEmphasis = 0;
    let effectiveSetsTotal = 0;
    let hardSets = 0;
    let failureSets = 0;
    let junkSets = 0;
    let timedSets = 0;
    let rirSumAll = 0;
    let rirCountAll = 0;
    let axialHardSets = 0;
    let structuralLoadSets = 0;
    let sfrSum = 0;

    for (const fact of facts) {
      const exercise = resolveMuscleMapping(fact, options.mapping);
      const profile = this.setProfile(fact.entry, fact.set, exercise);
      if (profile.stimulus !== null) effectiveSetsTotal += profile.stimulus;
      if (profile.sfr !== null) sfrSum += profile.sfr;
      if (profile.repZone === null) timedSets++;
      else repZones[profile.repZone] += 1;
      if (profile.isHard) hardSets += 1;
      if (profile.isFailure) failureSets += 1;
      if (profile.isJunk) junkSets += 1;
      const rir = profile.repZone === null ? null : effectiveRir(fact.set);
      if (rir === null) {
        rirBands.unknown += 1;
      } else {
        rirSumAll += rir;
        rirCountAll += 1;
        if (rir <= 2) rirBands.high += 1;
        else if (rir <= 4) rirBands.moderate += 1;
        else rirBands.light += 1;
      }
      if (profile.loadClass === "axial_compound") {
        structuralLoadSets += 1;
        if (profile.isHard) axialHardSets += 1;
      } else if (exercise?.muscles.some((m) => m.muscleId === "erector-spinae" && m.role === "stabilizer")) {
        structuralLoadSets += 0.5;
      }

      if (!exercise) continue;
      const targets = targetVolumeRoles(exercise);
      const credit = (zone: Muscle, weight: 1 | 0.5) => {
        const bucket = zoneMap.get(zone);
        if (!bucket) return;
        if (weight === 1) bucket.directSets++;
        else bucket.indirectSets++;
        if (profile.repZone === null) bucket.timedSets++;
        if (profile.stimulus !== null) bucket.effectiveSets += profile.stimulus * weight;
        if (profile.isHard) bucket.hardSets += weight;
        if (profile.isFailure) bucket.failureSets += weight;
        if (profile.isJunk) bucket.junkSets += weight;
        if (rir !== null) {
          bucket.rirSum += rir;
          bucket.rirCount++;
        }
      }
      for (const z of targets.primary) credit(z, 1);
      for (const z of targets.secondary) credit(z, 0.5);

      const rev = options.mapping === "current" ? 1 : (fact.entry.muscleModelRevision ?? 1);
      const technique = recordedTechnique(fact.exercise, ExecutionIdentity.profile(fact.entry, fact.set));
      const roles = MuscleParticipation.roles(exercise, rev, technique);
      if (roles.some(r => r.role === "primary" && r.muscleId.startsWith("pectoralis-") && r.muscleId !== "pectoralis-major")) {
        chestSetsWithEmphasis++;
      }
      for (const role of roles) {
        if (role.muscleId === "pectoralis-clavicular") {
          if (role.role === "primary") chestHeads.upper.direct += 1;
          else if (role.role === "assistant") chestHeads.upper.assisting += 1;
        } else if (role.muscleId === "pectoralis-sternal") {
          if (role.role === "primary") chestHeads.mid.direct += 1;
          else if (role.role === "assistant") chestHeads.mid.assisting += 1;
        } else if (role.muscleId === "pectoralis-abdominal") {
          if (role.role === "primary") chestHeads.lower.direct += 1;
          else if (role.role === "assistant") chestHeads.lower.assisting += 1;
        } else if (role.muscleId === "deltoid-anterior") {
          if (role.role === "primary") deltoidHeads.anterior.direct += 1;
          else if (role.role === "assistant") deltoidHeads.anterior.assisting += 1;
        } else if (role.muscleId === "deltoid-middle") {
          if (role.role === "primary") deltoidHeads.middle.direct += 1;
          else if (role.role === "assistant") deltoidHeads.middle.assisting += 1;
        } else if (role.muscleId === "deltoid-posterior") {
          if (role.role === "primary") deltoidHeads.posterior.direct += 1;
          else if (role.role === "assistant") deltoidHeads.posterior.assisting += 1;
        } else if (role.muscleId === "gastrocnemius" && role.role === "primary") {
          calvesSplit.gastrocnemius += 1;
        } else if (role.muscleId === "soleus" && role.role === "primary") {
          calvesSplit.soleus += 1;
        }
      }
    }

    const zones: ZoneBiomechanics[] = MUSCLES.map((m) => {
      const b = zoneMap.get(m.id)!;
      return {
        muscle: m.id,
        muscleName: m.name,
        directSets: b.directSets,
        indirectSets: b.indirectSets,
        effectiveSets: b.rirCount ? round1(b.effectiveSets) : null,
        knownRirSets: b.rirCount,
        unknownRirSets: b.directSets + b.indirectSets - b.rirCount,
        timedSets: b.timedSets,
        hardSets: round1(b.hardSets),
        failureSets: b.failureSets,
        junkSets: b.junkSets,
        avgRir: b.rirCount ? round1(b.rirSum / b.rirCount) : null,
      };
    });

    const signals: BiomechanicsSignal[] = [];
    const workingSets = facts.length;
    const repSets = workingSets - timedSets;
    const rirCoverageLow = repSets >= 4 && rirCountAll / repSets < 0.5;
    if (workingSets > 0) {
      // Порог должен выполняться даже с учётом пропущенного RIR. У подходов на время
      // запас повторов неприменим, поэтому они не меняют долю ни в одну сторону.
      const missingRir = rirBands.unknown - timedSets;
      const coverage = missingRir ? ` Без RIR: ${missingRir}.` : "";
      if (rirCountAll >= 4 && failureSets / repSets >= 0.45) {
        signals.push({
          id: "high-failure-ratio",
          severity: "warn",
          title: "Подходы до отказа (RIR 0)",
          detail: `${failureSets} из ${rirCountAll} подходов с указанным RIR выполнены до отказа.${coverage}`,
        });
      }
      if (rirCountAll >= 4 && junkSets / repSets >= 0.25) {
        signals.push({
          id: "junk-volume",
          severity: "info",
          title: "Подходы с большим запасом (RIR 5+)",
          detail: `${junkSets} из ${rirCountAll} подходов с указанным RIR выполнены с запасом не менее 5 повторений.${coverage} Разминочные подходы не включены.`,
        });
      }
      if (axialHardSets >= 18) {
        signals.push({
          id: "axial-load",
          severity: "warn",
          title: "Высокая осевая нагрузка на поясницу",
          detail: `${axialHardSets} тяжёлых подходов с осевой нагрузкой (присед, тяги, жим стоя) за 7 дней. Следи за сном и техникой спины.`,
        });
      }
      const frontDeltWork = deltoidHeads.anterior.direct + deltoidHeads.anterior.assisting * 0.5;
      const rearDeltWork = deltoidHeads.posterior.direct + deltoidHeads.posterior.assisting * 0.5;
      if (frontDeltWork >= 8 && rearDeltWork < frontDeltWork * 0.35) {
        signals.push({
          id: "delt-imbalance",
          severity: "info",
          title: "Больше подходов с участием передней дельты",
          detail: `По модели за неделю: передняя дельта — ${round1(frontDeltWork)} экв. подх., задняя — ${round1(rearDeltWork)}. Если задняя дельта в приоритете, проверь её объём в плане.`,
        });
      }
      if (chestSetsWithEmphasis >= 8 && chestHeads.upper.direct === 0) {
        signals.push({
          id: "chest-upper-gap",
          severity: "info",
          title: "Нет прямого акцента на верх груди",
          detail: `В ${chestSetsWithEmphasis} подходах с разметкой пучков основной акцент — середина или низ груди. Если важен верх груди, можно попробовать умеренный наклон скамьи.`,
        });
      }
      if (calvesSplit.soleus >= 4 && calvesSplit.gastrocnemius === 0) {
        signals.push({
          id: "calves-straight-knee-gap",
          severity: "info",
          title: "Нет прямого акцента на икроножную",
          detail: "Если в приоритете икроножная, можно попробовать часть подъёмов с почти прямыми коленями. Камбаловидная участвует в обоих вариантах.",
        });
      }
      if (rirCoverageLow) {
        signals.push({
          id: "low-rir-coverage",
          severity: "info",
          title: "Мало замеров RIR",
          detail: `RIR указан для ${rirCountAll} из ${repSets} подходов с повторами — оценка отказов и усталости неполная.`,
        });
      } else if (!signals.length && rirCountAll >= 3) {
        signals.push({
          id: "balanced-week",
          severity: "ok",
          title: "За неделю нет предупреждений по записям",
          detail: `RIR указан для ${rirCountAll} из ${repSets} подходов с повторами. Средний RIR по ним — ${round1(rirSumAll / rirCountAll)}.`,
        });
      }
    }

    return {
      startDate,
      endDate,
      workingSets,
      effectiveSetsTotal: rirCountAll ? round1(effectiveSetsTotal) : null,
      rirBands,
      structuralLoadSets: round1(structuralLoadSets),
      hardSets,
      failureSets,
      junkSets,
      unknownRirSets: rirBands.unknown,
      timedSets,
      rirCoverageLow,
      knownRirSets: rirCountAll,
      avgRir: rirCountAll ? round1(rirSumAll / rirCountAll) : null,
      axialHardSets,
      avgSfr: rirCountAll ? round2(sfrSum / rirCountAll) : null,
      repZones,
      zones,
      chestHeads,
      deltoidHeads,
      calvesSplit,
      signals,
    };
  }

  /** Биомеханический аудит цикла Дэвида Лейда (DUP): осевая нагрузка, соседство тяги и ног, обратная связь по топ-сетам. */
  static auditLaidCycle(
    cycle: readonly Routine[],
    workouts: Workout[],
    today: string,
    options?: { timeZone?: string; now?: Date },
  ): LaidCycleAudit {
    const slots = LaidDupPlan.slotsFromCycle(cycle);
    const dayNames = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
    const pullDays = new Set<LaidDay>(["pull1", "pull2"]);
    const legDays = new Set<LaidDay>(["legs1", "legs2"]);

    let weeklyAxialSets = 0;
    let weeklyHingeAndSquatSets = 0;
    for (const r of cycle) {
      for (const e of r.exercises) {
        const def = exerciseForEntry(e) ?? exerciseById(e.exerciseId);
        const setCount = e.sets.filter((s) => !s.warmup).length;
        if (isAxialExercise(e.exerciseId)) weeklyAxialSets += setCount;
        if (def && (def.familyId === "squat" || def.familyId === "hip-hinge")) {
          weeklyHingeAndSquatSets += setCount;
        }
      }
    }

    const pullBeforeLegsPairs: string[] = [];
    for (let i = 0; i < 7; i++) {
      const cur = slots[i];
      const next = slots[(i + 1) % 7];
      if (cur && next && pullDays.has(cur) && legDays.has(next)) {
        pullBeforeLegsPairs.push(
          `${LaidDupPlan.SHORT[cur]} (${dayNames[i]}) → ${LaidDupPlan.SHORT[next]} (${dayNames[(i + 1) % 7]})`,
        );
      }
    }

    const topSetFeedback: BiomechanicsSignal[] = [];
    const first = LaidDupPlan.cyclePeriodization(cycle);
    if (first?.version === "v2") {
      const pos = LaidDupPlan.weekPosition(first, LaidDupPlan.weekOf(first.startMonday, today));
      if (!pos.beforeStart && !pos.finished && !LaidDupPlan.isDeloadWeek(first, pos.raw)) {
        const history = LaidDupPlan.uniqueWorkouts(workouts);
        for (const lift of ["squat", "bench", "deadlift", "ohp"] as const) {
          const pair = LaidV2Progression.confirmed(LaidDupPlan.v2LiftSignals(first, history, today, lift, pos.week));
          if (!pair) continue;
          const easy = pair[1].status === "up";
          topSetFeedback.push({
            id: `laid-${lift}-${pair[1].status}`,
            severity: easy ? "info" : "warn",
            title: LaidDupPlan.liftLabel(lift, first.substitutions, "v2"),
            detail: `Два сопоставимых топ-сета (${pair[0].date} и ${pair[1].date}) ${easy ? "легче" : "тяжелее"} плана. Это наблюдение, а не изменение ТМ.`,
          });
        }
      }
    } else if (first) {
      const since = trailingWindow(today, 14).from;
      const cycleRoutineIds = new Set(cycle.map((r) => r.id));
      const deduped = new AnalyticsFacts(workouts, {
        from: since,
        through: today,
        timeZone: options?.timeZone,
        now: options?.now,
      }).workouts();
      const recent = deduped.filter(
        (w) =>
          !DeloadEngine.isDeloadName(w.name) &&
          w.routineId &&
          cycleRoutineIds.has(w.routineId),
      );
      const byLift = new Map<string, { easy: Set<string>; missed: Set<string> }>();

      for (const w of recent) {
        const routine = cycle.find((r) => r.id === w.routineId);
        if (!routine) continue;
        const plan = LaidDupPlan.planFor(routine, w.programDate ?? w.date, { workouts, cycle });
        if (!plan || plan.isDeload || plan.painFlag || plan.heavy.weightKg <= 0) continue;
        const liftEntry = w.exercises.find((e) => e.exerciseId === plan.liftExerciseId);
        const topSet = liftEntry?.sets.find((s) => s.done && !s.warmup);
        if (!topSet) continue;
        const days = byLift.get(plan.liftExerciseId) ?? { easy: new Set<string>(), missed: new Set<string>() };
        byLift.set(plan.liftExerciseId, days);
        if (topSet.weight < plan.heavy.weightKg) continue;
        const topRir = effectiveRir(topSet);
        if (topSet.reps < plan.heavy.reps) days.missed.add(w.date);
        else if (topRir !== null && topRir >= 3) days.easy.add(w.date);
      }
      for (const [id, days] of byLift) {
        const missed = days.missed.size >= 2;
        if (!missed && days.easy.size < 2) continue;
        topSetFeedback.push({
          id: `${missed ? "laid-missed-reps" : "laid-easy-topsets"}-${id}`,
          severity: missed ? "warn" : "info",
          title: exerciseById(id)?.name ?? "Топ-сеты",
          detail: missed
            ? `За последние две недели в ${days.missed.size} тренировках не хватило повторений до плана. Проверь вес и время отдыха.`
            : `За последние две недели в ${days.easy.size} тренировках план выполнен с запасом от трёх повторений.`,
        });
      }
    }

    const axialHingeDays = new Set(
      cycle
        .filter((r) => {
          const d = LaidDupPlan.periodizationOf(r)?.day;
          return d ? pullDays.has(d) : false;
        })
        .filter((r) =>
          r.exercises.some((e) => {
            const def = exerciseForEntry(e) ?? exerciseById(e.exerciseId);
            return this.loadClass(def) === "axial_compound" && def?.familyId === "hip-hinge";
          }),
        )
        .map((r) => LaidDupPlan.periodizationOf(r)!.day),
    );

    const axialPullBeforeLegsPairs: string[] = [];
    for (let i = 0; i < 7; i++) {
      const cur = slots[i];
      const next = slots[(i + 1) % 7];
      if (cur && next && pullDays.has(cur) && legDays.has(next) && axialHingeDays.has(cur)) {
        axialPullBeforeLegsPairs.push(
          `${LaidDupPlan.SHORT[cur]} (${dayNames[i]}) → ${LaidDupPlan.SHORT[next]} (${dayNames[(i + 1) % 7]})`,
        );
      }
    }

    if (axialPullBeforeLegsPairs.length > 0) {
      topSetFeedback.push({
        id: "laid-pull-before-legs",
        severity: "info",
        title: "Тяга сразу перед ногами",
        detail: `${axialPullBeforeLegsPairs.join(", ")}: тяговые движения с осевой нагрузкой грузят поясницу и бицепс бедра за день до приседа. Если спина не успевает остывать — выбери ритм 3+1+3 или переставь дни.`,
      });
    }

    const summary = `Осевые упражнения: ${weeklyAxialSets} подх./нед. Приседания и тяги: ${weeklyHingeAndSquatSets} подх./нед. Группы могут пересекаться.`;
    return {
      weeklyAxialSets,
      weeklyHingeAndSquatSets,
      pullBeforeLegsPairs,
      topSetFeedback,
      summary,
    };
  }

  /** Справочник анатомических пучков (удобно для проверок и UI). */
  static readonly HEAD_CATALOG = {
    chest: CHEST_HEADS,
    deltoids: DELTOID_HEADS,
    anatomical: ANATOMICAL_MUSCLES,
  };
}
