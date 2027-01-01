import { ALL_HYPERTROPHY_REGIONS, EXERCISE_PROFILES_V3, type HypertrophyRegionId, type RegionContribution } from "./BiomechanicsCatalogV3";
import { limitedDepth, lowerFocus, lowerKind, lowerStretch } from "./LowerBodyTechnique";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { ROW_GRIPS, hasCatalogGeometry, pressBias, recordedTechnique, type Technique } from "./SetTechnique";
import { exerciseById, exerciseForEntry } from "../lib/catalog";
import type { SetEntry, WorkoutExercise } from "../lib/types";
export { ROW_GRIPS } from "./SetTechnique";

export interface WeeklyExerciseVolume {
  readonly exerciseId: string;
  /** Взвешенные единицы для индекса модели. Число физических подходов хранится отдельно. */
  readonly sets: number;
  readonly workingSets?: number;
  readonly grip?: string;
  readonly technique?: Technique;
  readonly stretch?: "lengthened" | "shortened" | "unknown";
  readonly unreviewed?: boolean;
  readonly name?: string;
}

export function volumeEntry(entry: WorkoutExercise, set: SetEntry | undefined, sets = 1, workingSets = 1): WeeklyExerciseVolume {
  const exercise = exerciseForEntry(entry);
  const execution = ExecutionIdentity.profile(entry, set);
  const technique = recordedTechnique(exercise, execution);
  const rom = execution?.rom;
  return {
    exerciseId: entry.exerciseId, sets, workingSets, technique,
    unreviewed: !exercise || !!exercise.source || !!exercise.custom || exercise.catalogRevision === 1 ||
      exercise.provenance.reviewStatus !== "editorial",
    grip: execution?.elbowPath ? undefined : execution?.grip,
    stretch: exercise?.recording.type === "duration" ? "unknown"
      : rom === "lengthened_partial" ? "lengthened" : rom === "shortened_partial" ? "shortened"
      : rom === "custom" || !hasCatalogGeometry(exercise, execution) ? "unknown" : undefined,
    name: entry.displayNameSnapshot ?? entry.externalDefinition?.name,
  };
}

export interface RegionSource extends Pick<WeeklyExerciseVolume, "exerciseId" | "grip" | "technique"> {
  readonly sets: number;
  readonly weight: RegionContribution["weight"];
}

export interface RegionVolume {
  readonly region: HypertrophyRegionId;
  readonly direct: number;
  readonly indirect: number;
  readonly volume: number;
  readonly modelVolume: number;
  readonly sources: readonly RegionSource[];
}

/** Вес в модели аудита, не количество физических подходов. */
export function setExecutionWeight(entry: WorkoutExercise, set: SetEntry): number {
  const side = set.performedSides ?? entry.performedSides;
  const sideWeight = side === "left" || side === "right" ? 0.5 : 1;
  return sideWeight * (ExecutionIdentity.profile(entry, set)?.rom === "shortened_partial" ? 0.65 : 1);
}

// Меняем только положение акцента. Сгибатели локтя и разгибатели спины остаются у своего варианта тяги.
export function regionsFor(item: WeeklyExerciseVolume): readonly RegionContribution[] {
  if (item.unreviewed || !Object.hasOwn(EXERCISE_PROFILES_V3, item.exerciseId)) return [];
  const base = EXERCISE_PROFILES_V3[item.exerciseId].regions;
  const bias = pressBias(item.technique?.benchAngle);
  const path = item.technique?.elbowPath;
  const focus = lowerFocus(item.exerciseId, item.technique);
  if (!bias && !path && !focus) return base;
  const roles = new Map(base.map(r => [r.region, r.weight]));
  if (focus) {
    for (const region of Object.keys(focus) as HypertrophyRegionId[]) {
      const weight = focus[region];
      if (region === "calves_gastroc" && weight === 0.5) roles.delete(region);
      else if (weight) roles.set(region, weight);
    }
  } else if (bias) {
    roles.set("chest_upper", bias === "incline" ? 1 : 0.5);
    if (bias === "steep") roles.delete("chest_mid_lower");
    else roles.set("chest_mid_lower", bias === "flat" ? 1 : 0.5);
    roles.set("delt_front", bias === "steep" ? 1 : 0.5);
  } else if (path) {
    roles.set("lats", path === "tucked" ? 1 : 0.5);
    roles.set("upper_back", path === "flared" ? 1 : 0.5);
  }
  return [...roles].map(([region, weight]) => ({ region, weight }));
}

export function regionalVolume(entries: readonly WeeklyExerciseVolume[]) {
  const setsByExercise = new Map<string, number>();
  const unmapped = new Map<string, WeeklyExerciseVolume>();
  const rows = new Map<string, WeeklyExerciseVolume & { workingSets: number }>();
  const variantIds = new Set<string>();
  let workingSets = 0, stretchUnits = 0, ratedUnits = 0, unratedStretchSets = 0;
  for (const item of entries) {
    const { exerciseId, sets, name, grip, stretch } = item;
    const count = item.workingSets ?? sets;
    if (!Number.isFinite(sets) || sets <= 0 || !Number.isFinite(count) || count <= 0) continue;
    if (item.unreviewed || !Object.hasOwn(EXERCISE_PROFILES_V3, exerciseId)) {
      const prev = unmapped.get(exerciseId);
      unmapped.set(exerciseId, { exerciseId, name: name ?? prev?.name, sets: (prev?.sets ?? 0) + count });
      continue;
    }
    workingSets += count;
    setsByExercise.set(exerciseId, (setsByExercise.get(exerciseId) ?? 0) + sets);
    const technique = (item.technique || grip) ? recordedTechnique(exerciseById(exerciseId), { ...item.technique, grip }) : undefined;
    const profile = EXERCISE_PROFILES_V3[exerciseId];
    if (stretch === "unknown") unratedStretchSets += count;
    else {
      ratedUnits += sets;
      if (stretch === "lengthened" && !limitedDepth(technique)) stretchUnits += sets;
      else if (!stretch) {
        // Для ног балл длины не зависит от того, где у тренажёра максимум сопротивления.
        if (lowerKind(exerciseId)) stretchUnits += sets * lowerStretch(technique, profile.stretchScore);
        else if (profile.stretchScore === 3) stretchUnits += sets;
        else if (profile.stretchScore === 2 && profile.resistanceProfile === "lengthened") stretchUnits += sets * 0.5;
      }
    }
    const legacy = exerciseId === "row-chest-supported" && (grip === ROW_GRIPS.close || grip === ROW_GRIPS.wide) ? grip : undefined;
    if (technique) variantIds.add(exerciseId);
    const key = JSON.stringify([exerciseId, legacy, technique]);
    const previous = rows.get(key);
    rows.set(key, { exerciseId, grip: legacy, technique, sets: (previous?.sets ?? 0) + sets, workingSets: (previous?.workingSets ?? 0) + count });
  }
  const sources = new Map<HypertrophyRegionId, RegionSource[]>();
  const modelVolume = new Map<HypertrophyRegionId, number>();
  for (const item of rows.values()) {
    for (const { region, weight } of regionsFor(item)) {
      const list = sources.get(region) ?? [];
      list.push({ exerciseId: item.exerciseId, grip: item.grip, technique: item.technique, sets: item.workingSets, weight });
      sources.set(region, list);
      modelVolume.set(region, (modelVolume.get(region) ?? 0) + item.sets * weight);
    }
  }
  const volumes: RegionVolume[] = ALL_HYPERTROPHY_REGIONS.map(region => {
    const list = sources.get(region) ?? [];
    let direct = 0, indirect = 0;
    for (const item of list) {
      if (item.weight === 1) direct += item.sets;
      else indirect += item.sets;
    }
    return { region, direct, indirect, volume: direct + indirect / 2, modelVolume: modelVolume.get(region) ?? 0, sources: list };
  });
  return { volumes, workingSets, stretchUnits, ratedUnits, unratedStretchSets, setsByExercise, variantIds, unmapped: [...unmapped.values()] };
}
