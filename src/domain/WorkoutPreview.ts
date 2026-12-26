import { MUSCLES, type Muscle } from "../data/muscles";
import { localDate } from "../lib/calendar";
import { exerciseForEntry } from "../lib/catalog";
import type { Settings, Workout } from "../lib/types";
import { BiomechanicsProfileStore } from "./BiomechanicsProfile";
import { DeloadEngine } from "./DeloadEngine";
import { MuscleReadiness, type MuscleReadinessGroupV2Id, type MuscleReadinessV2Item } from "./MuscleReadiness";
import { COARSE_TO_READINESS_V2, READINESS_V2_TO_COARSE } from "./MuscleTaxonomy";
import { SessionTelemetry } from "./SessionTelemetry";
import { targetVolumeRoles } from "./TargetVolumeRoles";
import { TrainingVolume } from "./TrainingVolume";
import { VolumeLandmarksCalculator, type VolumePhase } from "./VolumeLandmarks";

export interface PreviewMuscleImpact {
  muscle: Muscle;
  name: string;
  role: "primary" | "secondary";
  directAdded: number;
  indirectAdded: number;
  addedSets: number;
  /** Записанный объём за семь дат без открытой сессии. */
  beforeSets: number;
  /** Прогноз, если выполнить весь показанный план. Не записывается в журнал. */
  afterSets: number;
  mev: number;
  mavLow: number;
  mavHigh: number;
  mrv: number;
  phaseAfter: VolumePhase;
  phaseLabelAfter: string;
  hasReadinessData: boolean;
  readinessPct: number;
}

export interface WorkoutPreviewAnalysis {
  weekWindow: { from: string; through: string };
  workingSets: number;
  exerciseCount: number;
  estMinutes: number;
  estKcal: number;
  compoundSharePct: number;
  estimatedTonnageKg: number;
  tonnageComparison: string | null;
  /** Сглаженная осевая работа; не процент восстановления. Только история → история с планом. */
  axialBefore: number | null;
  axialAfter: number;
  axialBeforePct: number;
  axialAfterPct: number;
  localBeforePct: number;
  localAfterPct: number;
  recordedUnknownRir: number;
  plannedUnknownRir: number;
  axialTier: "low" | "moderate" | "high";
  axialTierLabel: string;
  hasTargetReadinessData: boolean;
  avgTargetReadinessPct: number;
  lowestTargetReadiness: { name: string; pct: number } | null;
  muscles: PreviewMuscleImpact[];
  bodyMap: Partial<Record<Muscle, { level: "primary" | "secondary"; intensity: number }>>;
  /** Отдельная справка по целевым группам из журнала, не содержит плановых подходов. */
  targetHistory: MuscleReadinessV2Item[];
  plannedStabilization: { group: MuscleReadinessGroupV2Id; label: string; sets: number }[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;
function formatTonnageAnalogy(tonnageKg: number): string | null {
  if (tonnageKg < 400) return null;
  if (tonnageKg < 1200) {
    const horses = Math.max(1, Math.round((tonnageKg / 500) * 10) / 10);
    return `как ${String(horses).replace(".", ",")} коня`;
  }
  if (tonnageKg < 3500) {
    const cars = Math.max(1, Math.round((tonnageKg / 1400) * 10) / 10);
    return `как ${String(cars).replace(".", ",")} авто`;
  }
  if (tonnageKg < 10000) {
    const suvs = Math.max(1, Math.round((tonnageKg / 2200) * 10) / 10);
    return `как ${String(suvs).replace(".", ",")} внедорожн.`;
  }
  const elephants = Math.max(1, Math.round((tonnageKg / 5500) * 10) / 10);
  return `как ${String(elephants).replace(".", ",")} слона`;
}

/** Отдельно: фактическая история, план и результат сценария «если выполнить этот план». */
export class WorkoutPreview {
  static analyze(
    planned: Workout,
    history: Workout[],
    today: string,
    timeZone?: string,
    options?: { isLongLimbed?: boolean; bodyMassKg?: number | null; now?: Date; accountId?: string; volumeReferences?: Settings["volumeReferences"] },
  ): WorkoutPreviewAnalysis {
    const isLongLimbed = options?.isLongLimbed ?? BiomechanicsProfileStore.read(undefined, options?.accountId).longLevers;
    const bodyMassKg = options?.bodyMassKg ?? 75;
    // На будущей карточке всё равно показываем последнюю зарегистрированную неделю, а не будущие «факты».
    const observedDay = options?.now ? localDate(options.now, timeZone) : today;
    const factDate = observedDay < today ? observedDay : today;
    const factTime = factDate === observedDay ? options?.now : undefined;
    const refNow = factTime ?? new Date(`${factDate}T12:00:00Z`);
    const pastOnly = MuscleReadiness.journalThrough(history.filter((w) => w.id !== planned.id), factDate, timeZone, factTime);
    const weekReport = VolumeLandmarksCalculator.assessWeek(pastOnly, factDate, { timeZone, now: refNow, volumeReferences: options?.volumeReferences });
    const beforeMap = new Map(weekReport.assessments.map((a) => [a.muscle, a.actualSets]));
    const historyLoad = MuscleReadiness.fromWorkoutsV2(pastOnly, factDate, timeZone, factTime);
    const readinessByV2 = new Map(historyLoad.map((item) => [item.id, item]));
    const targets = new Set<MuscleReadinessGroupV2Id>();
    const stabilization = new Map<MuscleReadinessGroupV2Id, number>();
    const targetedPrimaryV2 = new Map<Muscle, Set<MuscleReadinessGroupV2Id>>();
    const targetedAnyV2 = new Map<Muscle, Set<MuscleReadinessGroupV2Id>>();
    const direct = new Map<Muscle, number>();
    const indirect = new Map<Muscle, number>();
    let workingSets = 0;
    let compoundSets = 0;
    let axialWeightedSum = 0;

    const simulatedExercises = planned.exercises.map((entry) => {
      const def = exerciseForEntry(entry);
      const workSets = entry.sets.filter((s) => !s.warmup);
      const count = workSets.length;
      workingSets += count;
      const axialMult = DeloadEngine.axialLoadMultiplier(def);
      if (axialMult >= 0.5) compoundSets += count;
      axialWeightedSum += count * axialMult * (isLongLimbed && axialMult >= 1.5 ? 1.2 : 1);
      if (def && count) {
        const { primary, secondary } = targetVolumeRoles(def);
        for (const zone of primary) direct.set(zone, (direct.get(zone) ?? 0) + count);
        for (const zone of secondary) indirect.set(zone, (indirect.get(zone) ?? 0) + count);
        for (const [group, role] of MuscleReadiness.muscleRolesV2(def)) {
          targets.add(group);
          if (role.stabilizes) stabilization.set(group, (stabilization.get(group) ?? 0) + count);
          if (role.dynamic) {
            const coarse = READINESS_V2_TO_COARSE[group];
            if (!targetedAnyV2.has(coarse)) targetedAnyV2.set(coarse, new Set());
            targetedAnyV2.get(coarse)!.add(group);
            if (role.dynamic === "primary") {
              if (!targetedPrimaryV2.has(coarse)) targetedPrimaryV2.set(coarse, new Set());
              targetedPrimaryV2.get(coarse)!.add(group);
            }
          }
        }
      }
      return {
        ...entry,
        sets: workSets.map((s) => ({ ...s, done: true, reps: s.reps > 0 ? s.reps : entry.repMax ?? entry.repMin ?? 10 })),
      };
    });
    const simulated: Workout = { ...planned, date: factDate, exercises: simulatedExercises };
    const evalOpts = { now: refNow, today: factDate, timeZone, isLongLimbed, currentBodyweightKg: bodyMassKg };
    const ewmaBefore = DeloadEngine.evaluateV2(pastOnly, evalOpts);
    const ewmaAfter = DeloadEngine.evaluateV2([...pastOnly, simulated], evalOpts);
    const axialTier = axialWeightedSum >= 18 ? "high" : axialWeightedSum >= 10 ? "moderate" : "low";
    const axialTierLabel = axialTier === "high" ? "Высокая осевая нагрузка плана" : axialTier === "moderate" ? "Средняя осевая нагрузка плана" : "Низкая осевая нагрузка плана";

    const bodyMap: WorkoutPreviewAnalysis["bodyMap"] = {};
    const muscles: PreviewMuscleImpact[] = [];
    for (const meta of MUSCLES) {
      const muscle = meta.id;
      const directAdded = direct.get(muscle) ?? 0;
      const indirectAdded = indirect.get(muscle) ?? 0;
      const addedSets = round1(directAdded + indirectAdded * 0.5);
      if (!addedSets) continue;
      const beforeSets = round1(beforeMap.get(muscle) ?? 0);
      const afterSets = round1(beforeSets + addedSets);
      const assessment = VolumeLandmarksCalculator.assessMuscleVolume(muscle, afterSets, options?.volumeReferences);
      const { mev, mavLow, mavHigh, mrv } = assessment.bracket;
      const role: "primary" | "secondary" = directAdded > 0 ? "primary" : "secondary";
      const primarySubgroups = targetedPrimaryV2.get(muscle);
      const anySubgroups = targetedAnyV2.get(muscle);
      const v2Ids =
        role === "primary" && primarySubgroups?.size
          ? [...primarySubgroups]
          : anySubgroups?.size
            ? [...anySubgroups]
            : COARSE_TO_READINESS_V2[muscle];
      const v2Items = v2Ids
        .map((id) => readinessByV2.get(id))
        .filter((item): item is NonNullable<typeof item> => Boolean(item));
      const loadedV2 = v2Items.filter((item) => item.hasRecentLoad);
      const hasReadinessData = loadedV2.length > 0;
      const readinessPct = hasReadinessData
        ? Math.min(...loadedV2.map((item) => item.readinessPct))
        : 100;
      muscles.push({
        muscle, name: meta.short, role, directAdded, indirectAdded, addedSets, beforeSets, afterSets, mev, mavLow, mavHigh, mrv,
        phaseAfter: assessment.phase, phaseLabelAfter: assessment.phaseShort,
        hasReadinessData, readinessPct,
      });
      bodyMap[muscle] = { level: role, intensity: Math.min(1, role === "primary" ? 0.55 + addedSets / 14 : 0.35) };
    }
    muscles.sort((a, b) => a.role === b.role ? b.addedSets - a.addedSets : a.role === "primary" ? -1 : 1);
    const primaryMuscles = muscles.filter((m) => m.role === "primary");
    const targetPool = primaryMuscles.length > 0 ? primaryMuscles : muscles;
    const trackedTargets = targetPool.filter((m) => m.hasReadinessData);
    const hasTargetReadinessData = trackedTargets.length > 0;
    const avgTargetReadinessPct =
      trackedTargets.length > 0
        ? Math.round(trackedTargets.reduce((s, m) => s + m.readinessPct, 0) / trackedTargets.length)
        : 100;
    const worstTarget = trackedTargets
      .filter((m) => m.readinessPct < 75)
      .sort((a, b) => a.readinessPct - b.readinessPct)[0];
    const timingProfile = SessionTelemetry.computeUserTimingProfile(pastOnly);
    const compoundRatio = workingSets > 0 ? compoundSets / workingSets : 0;
    const estMinutes =
      workingSets > 0
        ? SessionTelemetry.estimateWorkoutDuration(simulated.exercises, timingProfile, {
            fallbackRestSec: planned.restSeconds,
          }).expectedMin
        : 0;
    const estKcal =
      workingSets > 0 ? SessionTelemetry.estimateSessionNetEeeKcal(simulated, bodyMassKg) : 0;
    const estimatedTonnageKg = Math.round(
      TrainingVolume.summarize([simulated], "working", { now: refNow, timeZone }).total +
        TrainingVolume.machines([simulated], { now: refNow, timeZone }).reduce((sum, row) => sum + row.volume, 0),
    );
    return {
      weekWindow: { from: weekReport.startDate, through: weekReport.endDate }, workingSets, exerciseCount: planned.exercises.length,
      estMinutes, estKcal, compoundSharePct: Math.round(compoundRatio * 100), estimatedTonnageKg, tonnageComparison: formatTonnageAnalogy(estimatedTonnageKg),
      axialBefore: ewmaBefore.workouts35d ? ewmaBefore.ewmaAxial : null, axialAfter: ewmaAfter.ewmaAxial,
      axialBeforePct: Math.round(ewmaBefore.axialUtilization * 100),
      axialAfterPct: Math.round(ewmaAfter.axialUtilization * 100),
      localBeforePct: Math.round(ewmaBefore.localUtilization * 100),
      localAfterPct: Math.round(ewmaAfter.localUtilization * 100),
      recordedUnknownRir: ewmaBefore.unknownRirSets35d, plannedUnknownRir: ewmaAfter.unknownRirSets35d - ewmaBefore.unknownRirSets35d,
      axialTier, axialTierLabel,
      hasTargetReadinessData,
      avgTargetReadinessPct,
      lowestTargetReadiness: worstTarget ? { name: worstTarget.name, pct: worstTarget.readinessPct } : null,
      muscles, bodyMap, targetHistory: historyLoad.filter((g) => targets.has(g.id)),
      plannedStabilization: historyLoad.filter((g) => stabilization.has(g.id)).map((g) => ({ group: g.id, label: g.label, sets: stabilization.get(g.id)! })),
    };
  }
}
