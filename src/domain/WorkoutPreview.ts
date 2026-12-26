import { MUSCLES, type Muscle } from "../data/muscles";
import { localDate } from "../lib/calendar";
import { exerciseForEntry } from "../lib/catalog";
import type { Settings, Workout } from "../lib/types";
import { BiomechanicsProfileStore } from "./BiomechanicsProfile";
import { DeloadEngine } from "./DeloadEngine";
import { MuscleReadiness, type MuscleReadinessGroupV2Id, type MuscleReadinessV2Item } from "./MuscleReadiness";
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
  recordedUnknownRir: number;
  plannedUnknownRir: number;
  axialTier: "low" | "moderate" | "high";
  axialTierLabel: string;
  muscles: PreviewMuscleImpact[];
  bodyMap: Partial<Record<Muscle, { level: "primary" | "secondary"; intensity: number }>>;
  /** Отдельная справка по целевым группам из журнала, не содержит плановых подходов. */
  targetHistory: MuscleReadinessV2Item[];
  plannedStabilization: { group: MuscleReadinessGroupV2Id; label: string; sets: number }[];
}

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
    const targets = new Set<MuscleReadinessGroupV2Id>();
    const stabilization = new Map<MuscleReadinessGroupV2Id, number>();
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
      const addedSets = directAdded + indirectAdded * 0.5;
      if (!addedSets) continue;
      const beforeSets = beforeMap.get(muscle) ?? 0;
      const afterSets = beforeSets + addedSets;
      const assessment = VolumeLandmarksCalculator.assessMuscleVolume(muscle, afterSets, options?.volumeReferences);
      const { mev, mavLow, mavHigh, mrv } = assessment.bracket;
      const role = directAdded > 0 ? "primary" : "secondary";
      muscles.push({
        muscle, name: meta.short, role, directAdded, indirectAdded, addedSets, beforeSets, afterSets, mev, mavLow, mavHigh, mrv,
        phaseAfter: assessment.phase, phaseLabelAfter: assessment.phaseShort,
      });
      bodyMap[muscle] = { level: role, intensity: Math.min(1, role === "primary" ? 0.55 + addedSets / 14 : 0.35) };
    }
    muscles.sort((a, b) => a.role === b.role ? b.addedSets - a.addedSets : a.role === "primary" ? -1 : 1);
    const estMinutes = workingSets > 0 ? Math.max(20, Math.round(workingSets * 2.8)) : 0;
    const compoundRatio = workingSets > 0 ? compoundSets / workingSets : 0;
    const estKcal = Math.round((estMinutes * (4.6 + compoundRatio * 1.9) * (bodyMassKg / 75)) / 10) * 10;
    const estimatedTonnageKg = Math.round(TrainingVolume.summarize([simulated], "working", { now: refNow, timeZone }).total);
    return {
      weekWindow: { from: weekReport.startDate, through: weekReport.endDate }, workingSets, exerciseCount: planned.exercises.length,
      estMinutes, estKcal, compoundSharePct: Math.round(compoundRatio * 100), estimatedTonnageKg, tonnageComparison: formatTonnageAnalogy(estimatedTonnageKg),
      axialBefore: ewmaBefore.workouts35d ? ewmaBefore.ewmaAxial : null, axialAfter: ewmaAfter.ewmaAxial, axialTier, axialTierLabel,
      recordedUnknownRir: ewmaBefore.unknownRirSets35d, plannedUnknownRir: ewmaAfter.unknownRirSets35d - ewmaBefore.unknownRirSets35d,
      muscles, bodyMap, targetHistory: historyLoad.filter((g) => targets.has(g.id)),
      plannedStabilization: historyLoad.filter((g) => stabilization.has(g.id)).map((g) => ({ group: g.id, label: g.label, sets: stabilization.get(g.id)! })),
    };
  }
}
