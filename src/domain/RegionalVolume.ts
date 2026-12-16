import { ALL_HYPERTROPHY_REGIONS, EXERCISE_PROFILES_V3, type HypertrophyRegionId, type RegionContribution } from "./BiomechanicsCatalogV3";
import { ExecutionIdentity } from "./ExecutionIdentity";
import type { SetEntry, WorkoutExercise } from "../lib/types";

// These are stored on Adaptive exercises as execution.grip. Don't infer a path
// from a grip alone, a routine name, or a substring of a user's note.
export const ROW_GRIPS = {
  close: "Нейтральный хват, локти ближе к корпусу",
  wide: "Широкий хват, локти в стороны",
} as const;

export interface WeeklyExerciseVolume {
  readonly exerciseId: string;
  readonly sets: number;
  readonly grip?: string;
  readonly name?: string;
}

export function volumeEntry(entry: WorkoutExercise, set: SetEntry, sets = 1): WeeklyExerciseVolume {
  return {
    exerciseId: entry.exerciseId, sets,
    grip: ExecutionIdentity.profile(entry, set)?.grip,
    name: entry.displayNameSnapshot ?? entry.externalDefinition?.name,
  };
}

export interface RegionSource extends WeeklyExerciseVolume {
  readonly weight: RegionContribution["weight"];
}

export interface RegionVolume {
  readonly region: HypertrophyRegionId;
  readonly direct: number;
  readonly indirect: number;
  readonly volume: number;
  readonly sources: readonly RegionSource[];
}

// Same two accounting weights as the catalog. This is a relative emphasis,
// not a measurement of activation or a percentage of the exercise's load.
const CLOSE_ROW: readonly RegionContribution[] = [
  { region: "lats", weight: 1 }, { region: "upper_back", weight: 0.5 }, { region: "delt_rear", weight: 0.5 },
];

export function regionalVolume(entries: readonly WeeklyExerciseVolume[]) {
  const setsByExercise = new Map<string, number>();
  const unmapped = new Map<string, WeeklyExerciseVolume>();
  const rows = new Map<string, WeeklyExerciseVolume>();
  for (const { exerciseId, sets, name, grip } of entries) {
    if (!Number.isFinite(sets) || sets <= 0) continue;
    if (!Object.hasOwn(EXERCISE_PROFILES_V3, exerciseId)) {
      const prev = unmapped.get(exerciseId);
      unmapped.set(exerciseId, { exerciseId, name: name ?? prev?.name, sets: (prev?.sets ?? 0) + sets });
      continue;
    }
    setsByExercise.set(exerciseId, (setsByExercise.get(exerciseId) ?? 0) + sets);
    const path = exerciseId === "row-chest-supported" && (grip === ROW_GRIPS.close || grip === ROW_GRIPS.wide) ? grip : undefined;
    const key = `${exerciseId}:${path ?? ""}`;
    rows.set(key, { exerciseId, grip: path, sets: (rows.get(key)?.sets ?? 0) + sets });
  }
  const sources = new Map<HypertrophyRegionId, RegionSource[]>();
  const variantIds = new Set<string>();
  for (const item of rows.values()) {
    const close = item.grip === ROW_GRIPS.close;
    if (close) variantIds.add(item.exerciseId);
    const regions = close ? CLOSE_ROW : EXERCISE_PROFILES_V3[item.exerciseId].regions;
    for (const { region, weight } of regions) {
      const list = sources.get(region) ?? [];
      list.push({ ...item, weight });
      sources.set(region, list);
    }
  }
  const volumes: RegionVolume[] = ALL_HYPERTROPHY_REGIONS.map(region => {
    const list = sources.get(region) ?? [];
    let direct = 0, indirect = 0;
    for (const item of list) {
      if (item.weight === 1) direct += item.sets;
      else indirect += item.sets;
    }
    return { region, direct, indirect, volume: direct + indirect / 2, sources: list };
  });
  return { volumes, setsByExercise, variantIds, unmapped: [...unmapped.values()] };
}
