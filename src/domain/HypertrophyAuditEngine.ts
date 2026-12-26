import { TrainingCalendar } from "./TrainingCalendar";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { LaidV2Log } from "./LaidV2Log";
import type { EnergyStatus } from "./DeloadEngine";
import {
  ALL_BIOMECH_PROFILES_V3,
  AUDITED_REGIONS,
  EXERCISE_PROFILES_V3,
  REGION_META,
  type AnatomicalCluster,
  type AuditedHypertrophyRegion,
  type ExerciseBiomechanicalProfile,
  type HypertrophyRegionId,
} from "./BiomechanicsCatalogV3";
import {
  JointGuardEngine,
  STANDARD_GYM_INVENTORY_ADAPTER,
  type GymInventoryAdapter,
  type JointPainLog,
} from "./JointGuardEngine";
import { addCalendarDays, browserTimeZone, localDate } from "../lib/calendar";
import type { Routine, SetEntry, Workout, WorkoutExercise } from "../lib/types";

import { regionalVolume, volumeEntry, type RegionVolume, type WeeklyExerciseVolume } from "./RegionalVolume";
export type { WeeklyExerciseVolume } from "./RegionalVolume";

export interface RegionBlindSpot {
  readonly region: AuditedHypertrophyRegion;
  readonly volume: number;
  readonly threshold: number;
  readonly deficit: number;
  readonly isWeakLinkPriority: boolean;
}

export interface AuditRecommendation {
  readonly type: "joint_safety" | "fill_blind_spot" | "improve_sfr";
  readonly mode: "swap" | "swap_same_cluster" | "split_sets" | "add_sets";
  readonly targetRegion?: AuditedHypertrophyRegion;
  readonly removeExerciseId: string | null;
  readonly addExerciseId: string;
  readonly reason: string;
}

export interface WeakLinkContext {
  readonly priorityRegions: readonly AuditedHypertrophyRegion[];
}

export interface HypertrophyAuditReport {
  readonly totalScore: number;
  readonly regionalCoverageScore: number;
  readonly stretchStimulusShare: number;
  readonly stretchMetricScore: number;
  readonly averageSfr: number;
  readonly sfrScore: number;
  readonly jointSafetyScore: number;
  readonly blindSpots: readonly RegionBlindSpot[];
  readonly recommendations: readonly AuditRecommendation[];
  /** Взвешенные единицы модели, не число строк в дневнике. */
  readonly totalSets: number;
  readonly workingSets: number;
  readonly unratedStretchSets: number;
  readonly regions: readonly RegionVolume[];
  readonly unmapped: readonly WeeklyExerciseVolume[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Модуль B «Тяга v3» — аудитор региональной гипертрофии, растянутого стимула и SFR.
 * Строго интегрирован с JointGuardEngine (приоритет безопасности) и WeakLinkAnalyzer.
 */
export class HypertrophyAuditEngine {
  private readonly guard: JointGuardEngine;

  constructor(guard: JointGuardEngine = new JointGuardEngine()) {
    this.guard = guard;
  }

  /** Главный детерминированный аудит недельного плана / факта (O(N)). */
  auditWeek(
    weeklySets: readonly WeeklyExerciseVolume[],
    longLevers: boolean,
    painLogs: readonly JointPainLog[],
    nowMs: number,
    inventory: GymInventoryAdapter = STANDARD_GYM_INVENTORY_ADAPTER,
    weakLinks?: WeakLinkContext,
    auditOptions?: { energyStatus?: EnergyStatus; suppressBlindSpots?: boolean },
  ): HypertrophyAuditReport {
    const { volumes, workingSets, setsByExercise, unmapped, variantIds,
      stretchUnits, ratedUnits, unratedStretchSets } = regionalVolume(weeklySets);
    const regionFractionalSets = {} as Record<HypertrophyRegionId, number>;
    for (const { region, modelVolume } of volumes) regionFractionalSets[region] = modelVolume;
    const totalSets = [...setsByExercise.values()].reduce((sum, units) => sum + units, 0);
    let sfrWeightedSum = 0;
    let jointPenalty = 0;

    const unsafeItems: Array<{ exerciseId: string; severityRank: number }> = [];

    for (const [exerciseId, sets] of setsByExercise) {
      const profile = EXERCISE_PROFILES_V3[exerciseId];
      if (!profile) continue;

      const sfr = longLevers ? profile.sfrLongLevers : profile.sfrBase;
      sfrWeightedSum += sets * sfr;

      const safety = this.guard.evaluateExerciseSafety(exerciseId, painLogs, longLevers, nowMs);
      const setShare = totalSets > 0 ? sets / totalSets : 0;
      const shareScale = Math.min(1.5, Math.max(0.4, setShare / 0.1));
      if (safety.action === "block_swap_required") {
        jointPenalty += 35 * shareScale;
        unsafeItems.push({ exerciseId, severityRank: 2 });
      } else if (safety.action === "swap_recommended") {
        jointPenalty += 15 * shareScale;
        unsafeItems.push({ exerciseId, severityRank: 1 });
      } else if (safety.action === "modify_load_tempo") {
        jointPenalty += 5 * shareScale;
      }
    }

    // 1. Региональное покрытие (RCS, 0..100, вес 0.40)
    const prioritySet = new Set(weakLinks?.priorityRegions ?? []);
    let coverageSum = 0;
    const blindSpots: RegionBlindSpot[] = [];

    for (const region of AUDITED_REGIONS) {
      const meta = REGION_META[region];
      const vol = round1(regionFractionalSets[region]);
      coverageSum += Math.min(1.0, vol / meta.minSets);
      if (vol < meta.minSets) {
        blindSpots.push({
          region,
          volume: vol,
          threshold: meta.minSets,
          deficit: round1(meta.minSets - vol),
          isWeakLinkPriority: prioritySet.has(region),
        });
      }
    }

    blindSpots.sort((a, b) => {
      const scoreA = a.deficit / a.threshold + (a.isWeakLinkPriority ? 0.15 : 0);
      const scoreB = b.deficit / b.threshold + (b.isWeakLinkPriority ? 0.15 : 0);
      return scoreB - scoreA || a.region.localeCompare(b.region);
    });

    const regionalCoverageScore = totalSets > 0 ? round1((100 / AUDITED_REGIONS.length) * coverageSum) : 0;

    // 2. Доля стимула в растянутой позиции (>=45% = 100 б., вес 0.20; без штрафа за >70%)
    const stretchStimulusShare = ratedUnits > 0 ? round1((100 * stretchUnits) / ratedUnits) : 0;
    let stretchMetricScore = 0;
    if (ratedUnits > 0) {
      if (stretchStimulusShare >= 45) {
        stretchMetricScore = 100;
      } else {
        stretchMetricScore = round1(Math.max(0, 100 - 2.5 * (45 - stretchStimulusShare)));
      }
    }

    // 3. Средний SFR (вес 0.25)
    const averageSfr = totalSets > 0 ? round2(sfrWeightedSum / totalSets) : 0;
    const sfrScore = totalSets > 0 ? round1(Math.min(100, (averageSfr / 8.5) * 100)) : 0;

    // 4. Индекс суставной безопасности (JSS, вес 0.15)
    const jointSafetyScore = round1(Math.max(0, 100 - jointPenalty));

    const totalScore =
      totalSets > 0
        ? round1(
            (0.4 * regionalCoverageScore + 0.2 * stretchMetricScore + 0.25 * sfrScore + 0.15 * jointSafetyScore) /
              (ratedUnits > 0 ? 1 : 0.8),
          )
        : 0;

    // Генерация Топ-3 рекомендаций в строгой иерархии приоритетов
    const recommendations: AuditRecommendation[] = [];
    const addedSet = new Set<string>();
    // Не предлагаем замену по стандартной карте, когда часть подходов изменила акцент.
    const removedSet = new Set(variantIds);

    // Приоритет 1: joint_safety
    unsafeItems.sort((a, b) => b.severityRank - a.severityRank || a.exerciseId.localeCompare(b.exerciseId));
    for (const item of unsafeItems) {
      if (recommendations.length >= 3) break;
      const swaps = this.guard.recommendSwap(item.exerciseId, 0, painLogs, longLevers, nowMs, inventory, 3);
      const best = swaps.find((s) => !addedSet.has(s.targetExerciseId));
      if (!best) continue; // Нет безопасной замены -> слот удаляется, небезопасный кандидат не предлагается
      addedSet.add(best.targetExerciseId);
      removedSet.add(item.exerciseId);
      recommendations.push({
        type: "joint_safety",
        mode: "swap",
        removeExerciseId: item.exerciseId,
        addExerciseId: best.targetExerciseId,
        reason: `Вариант с учётом отмеченного дискомфорта. Оценка SFR по модели: ${best.sfr.toFixed(1)}.`,
      });
    }

    // Приоритет 2: fill_blind_spot (строго через фильтр JointGuard; не навязывается на разгрузочной/щадящей неделе)
    if (!auditOptions?.suppressBlindSpots) for (const spot of blindSpots) {
      if (recommendations.length >= 3) break;
      const candidate = this.pickBestSafeRegionCandidate(
        spot.region,
        setsByExercise,
        addedSet,
        longLevers,
        painLogs,
        nowMs,
        inventory,
      );
      if (!candidate) continue;

      const cluster = REGION_META[spot.region].cluster;
      const donor = this.findClusterDonor(
        cluster,
        candidate,
        setsByExercise,
        removedSet,
        regionFractionalSets,
      );

      addedSet.add(candidate.id);
      if (donor) {
        removedSet.add(donor.exerciseId);
        recommendations.push({
          type: "fill_blind_spot",
          mode: donor.mode,
          targetRegion: spot.region,
          removeExerciseId: donor.mode === "swap_same_cluster" ? donor.exerciseId : null,
          addExerciseId: candidate.id,
          reason:
            donor.mode === "swap_same_cluster"
              ? `Вместо похожего движения можно добавить упражнение с акцентом на зону «${REGION_META[spot.region].label}».`
              : `Часть подходов можно перенести на «${REGION_META[spot.region].label}».`,
        });
      } else {
        recommendations.push({
          type: "fill_blind_spot",
          mode: "add_sets",
          targetRegion: spot.region,
          removeExerciseId: null,
          addExerciseId: candidate.id,
          reason: `Вариант для зоны «${REGION_META[spot.region].label}» (${spot.volume}/${spot.threshold} усл. ед. по модели).`,
        });
      }
    }

    // Приоритет 3: improve_sfr (для длиннорычажных или в дефиците при среднем SFR < 6.8,
    // либо при высоком объёме >= 6 подходов в движении с низким SFR < 5.0)
    const sfrOptActive = longLevers || auditOptions?.energyStatus === "deficit";
    if (recommendations.length < 3 && sfrOptActive && totalSets > 0) {
      const lowSfrList = [...setsByExercise.entries()]
        .filter(([id]) => !removedSet.has(id))
        .map(([id, sets]) => ({ prof: EXERCISE_PROFILES_V3[id], sets }))
        .filter((x): x is { prof: ExerciseBiomechanicalProfile; sets: number } => {
          if (!x.prof) return false;
          const effSfr = longLevers ? x.prof.sfrLongLevers : x.prof.sfrBase;
          return effSfr < 5.0 && (averageSfr < 6.8 || x.sets >= 6);
        })
        .map((x) => x.prof)
        .sort((a, b) => {
          const sa = longLevers ? a.sfrLongLevers : a.sfrBase;
          const sb = longLevers ? b.sfrLongLevers : b.sfrBase;
          return sa - sb || a.id.localeCompare(b.id);
        });

      for (const low of lowSfrList) {
        if (recommendations.length >= 3) break;
        const lowSfr = longLevers ? low.sfrLongLevers : low.sfrBase;
        const swaps = this.guard.recommendSwap(low.id, 0, painLogs, longLevers, nowMs, inventory, 5);
        const upgrade = swaps.find(
          (s) => s.sfr - lowSfr >= 1.5 && !addedSet.has(s.targetExerciseId),
        );
        if (!upgrade) continue;
        addedSet.add(upgrade.targetExerciseId);
        removedSet.add(low.id);
        recommendations.push({
          type: "improve_sfr",
          mode: "swap",
          removeExerciseId: low.id,
          addExerciseId: upgrade.targetExerciseId,
          reason: `Для твоего профиля модель оценивает SFR замены в ${upgrade.sfr.toFixed(1)} вместо ${lowSfr.toFixed(1)}.`,
        });
      }
    }

    return {
      totalScore,
      regionalCoverageScore,
      stretchStimulusShare,
      stretchMetricScore,
      averageSfr,
      sfrScore,
      jointSafetyScore,
      blindSpots,
      recommendations: totalSets ? recommendations : [],
      regions: volumes,
      unmapped,
      workingSets, unratedStretchSets,
      totalSets: round1(totalSets),
    };
  }

  /** Удобный аудит фактической скользящей 7-дневной истории тренировок пользователя. */
  auditWorkouts(
    workouts: readonly Workout[],
    options: {
      today?: string;
      timeZone?: string;
      longLevers?: boolean;
      painLogs?: readonly JointPainLog[];
      now?: Date;
      inventory?: GymInventoryAdapter;
      weakLinks?: WeakLinkContext;
      energyStatus?: EnergyStatus;
    } = {},
  ): HypertrophyAuditReport {
    const now = options.now ?? new Date();
    const tz = options.timeZone ?? browserTimeZone();
    const today = options.today ?? localDate(now, tz);
    const from = addCalendarDays(today, -6);

    const facts = new AnalyticsFacts([...workouts], {
      from,
      through: today,
      now,
      timeZone: tz,
    }).sets();
    const weeklySets = facts.map(({ entry, set }) => {
      const rir = LaidV2Log.effectiveRir(set);
      const effortWeight =
        rir !== null && Number.isFinite(rir) && rir >= 5
          ? 0.35
          : rir !== null && Number.isFinite(rir) && rir >= 4
            ? 0.65
            : set.reps > 30
              ? 0.65
              : 1;
      const effective = round2(this.setExecutionWeight(entry, set) * effortWeight);
      return volumeEntry(entry, set, effective);
    });
    const suppressedCount = facts.filter((f) => f.set.laidV2?.suppressed).length;
    const suppressBlindSpots =
      facts.length > 0 &&
      (facts.some((f) => f.set.laidV2?.plan?.mode === "readiness" || f.set.laidV2?.plan?.mode === "deload") ||
        suppressedCount >= facts.length * 0.5);
    return this.auditWeek(
      weeklySets,
      options.longLevers === true,
      options.painLogs ?? [],
      now.getTime(),
      options.inventory ?? STANDARD_GYM_INVENTORY_ADAPTER,
      options.weakLinks,
      { energyStatus: options.energyStatus, suppressBlindSpots },
    );
  }

  /** Удобный аудит плановой программы (массива Routine). */
  auditRoutines(
    routines: readonly Routine[],
    options: {
      weekFrom?: string;
      longLevers?: boolean;
      painLogs?: readonly JointPainLog[];
      nowMs?: number;
      inventory?: GymInventoryAdapter;
      weakLinks?: WeakLinkContext;
      energyStatus?: EnergyStatus;
    } = {},
  ): HypertrophyAuditReport {
    const weeklySets: WeeklyExerciseVolume[] = [];
    // A dated plan counts only actual slots, including moves and skips. The undated
    // template audit is still useful to callers comparing a single example week.
    const from = options.weekFrom;
    const slots = from ? Array.from({ length: 7 }, (_, i) => TrainingCalendar.onDate(routines, addCalendarDays(from, i)))
      .flatMap(day => day.map(s => s.routine)) : routines;
    for (const r of slots) {
      const daysPerWeek = from ? 1 : r.eightDayCycle ? 7 / 8 : Math.max(1, r.days.length);
      for (const ex of r.exercises) {
        // Упрощённый шаблон может ссылаться на актуальный id без редакции. Историю так не пересчитываем.
        const planned = ex.catalogRevision == null && !ex.externalDefinition ? { ...ex, catalogRevision: 2 as const } : ex;
        for (const set of ex.sets) {
          if (!set.warmup && !set.droppedBy) {
            const execWeight = this.setExecutionWeight(ex, set);
            const effective = execWeight === 1 ? daysPerWeek : round2(daysPerWeek * execWeight);
            weeklySets.push(volumeEntry(planned, set, effective, daysPerWeek));
          }
        }
      }
    }
    return this.auditWeek(
      weeklySets,
      options.longLevers === true,
      options.painLogs ?? [],
      options.nowMs ?? Date.now(),
      options.inventory ?? STANDARD_GYM_INVENTORY_ADAPTER,
      options.weakLinks,
      { energyStatus: options.energyStatus },
    );
  }

  private setExecutionWeight(entry: WorkoutExercise, set: SetEntry): number {
    const side = set.performedSides ?? entry.performedSides;
    const sideWeight = side === "left" || side === "right" ? 0.5 : 1;
    const rom = ExecutionIdentity.profile(entry, set)?.rom;
    const romWeight = rom === "shortened_partial" ? 0.65 : 1;
    return sideWeight * romWeight;
  }

  private pickBestSafeRegionCandidate(
    region: AuditedHypertrophyRegion,
    existing: ReadonlyMap<string, number>,
    alreadyAdded: ReadonlySet<string>,
    longLevers: boolean,
    painLogs: readonly JointPainLog[],
    nowMs: number,
    inventory: GymInventoryAdapter,
  ): ExerciseBiomechanicalProfile | null {
    const eligible: ExerciseBiomechanicalProfile[] = [];
    for (const prof of ALL_BIOMECH_PROFILES_V3) {
      if (existing.has(prof.id) || alreadyAdded.has(prof.id)) continue;
      if (inventory.hasExerciseEquipment && !inventory.hasExerciseEquipment(prof.id)) continue;
      const isPrimary = prof.regions.some((r) => r.region === region && r.weight === 1.0);
      if (!isPrimary) continue;
      const evalRes = this.guard.evaluateExerciseSafety(prof.id, painLogs, longLevers, nowMs);
      if (evalRes.action !== "allow" && evalRes.action !== "modify_load_tempo") continue;
      eligible.push(prof);
    }
    if (!eligible.length) return null;
    eligible.sort((a, b) => {
      const sfrA = longLevers ? a.sfrLongLevers : a.sfrBase;
      const sfrB = longLevers ? b.sfrLongLevers : b.sfrBase;
      return sfrB - sfrA || b.stretchScore - a.stretchScore || a.id.localeCompare(b.id);
    });
    return eligible[0];
  }

  private findClusterDonor(
    cluster: AnatomicalCluster,
    candidate: ExerciseBiomechanicalProfile,
    setsByExercise: ReadonlyMap<string, number>,
    removedSet: ReadonlySet<string>,
    currentVolumes: Readonly<Record<HypertrophyRegionId, number>>,
  ): { exerciseId: string; mode: "swap_same_cluster" | "split_sets" } | null {
    const candMap = new Map(candidate.regions.map((r) => [r.region, r.weight]));
    const clusterExercises: Array<{ id: string; sets: number; prof: ExerciseBiomechanicalProfile }> = [];

    for (const [id, sets] of setsByExercise) {
      if (removedSet.has(id)) continue;
      const prof = EXERCISE_PROFILES_V3[id];
      if (!prof) continue;
      const primary = prof.regions.find((r) => r.weight === 1.0);
      if (!primary || REGION_META[primary.region].cluster !== cluster) continue;
      clusterExercises.push({ id, sets, prof });
    }

    // 1. Проверяем чистую замену в кластере без создания новых слепых зон (например calf-seated -> calf-legpress)
    for (const ex of clusterExercises) {
      let createsBlindSpot = false;
      for (const rc of ex.prof.regions) {
        const meta = REGION_META[rc.region];
        if (!meta.audited) continue;
        const lost = ex.sets * rc.weight;
        const gained = ex.sets * (candMap.get(rc.region) ?? 0);
        const after = currentVolumes[rc.region] - lost + gained;
        if (currentVolumes[rc.region] >= meta.minSets && after < meta.minSets) {
          createsBlindSpot = true;
          break;
        }
      }
      if (!createsBlindSpot) {
        return { exerciseId: ex.id, mode: "swap_same_cluster" };
      }
    }

    // 2. Расщепление избыточного объёма (>=5 сетов) внутри кластера
    const heavy = clusterExercises
      .filter((e) => e.sets >= 5)
      .sort((a, b) => b.sets - a.sets || a.id.localeCompare(b.id))[0];
    if (heavy) {
      return { exerciseId: heavy.id, mode: "split_sets" };
    }

    return null;
  }
}
