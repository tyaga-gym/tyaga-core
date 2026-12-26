import { ANATOMICAL_MUSCLES, type AnatomicalMuscle, type Muscle } from "../data/muscles";
import type { Exercise, MuscleRole } from "../lib/types";
import type { HypertrophyRegionId } from "./BiomechanicsCatalogV3";

export type ReadinessGroupIdV2 =
  | "erectors"
  | "hamstrings"
  | "quads"
  | "glutes"
  | "chest"
  | "lats_upper_back"
  | "triceps"
  | "biceps"
  | "front_delts"
  | "side_rear_delts"
  | "calves"
  | "abs";

/**
 * Единая каноническая иерархия мышц (tyaga-core v3):
 * Вся аналитика строится от 36 анатомических мышц (`ANATOMICAL_MUSCLES`) через
 * детерминированные roll-up проекции:
 * 36 мышц -> 10 зон (`Muscle`), 12 групп готовности (`ReadinessGroupIdV2`), 19+ регионов гипертрофии.
 */
export const ANATOMICAL_TO_ZONE: Readonly<Record<AnatomicalMuscle, Muscle>> = Object.fromEntries(
  ANATOMICAL_MUSCLES.map((m) => [m.id, m.zone]),
) as Record<AnatomicalMuscle, Muscle>;

export const ANATOMICAL_TO_READINESS_V2: Readonly<Record<AnatomicalMuscle, ReadinessGroupIdV2>> = {
  "pectoralis-major": "chest",
  "pectoralis-clavicular": "chest",
  "pectoralis-sternal": "chest",
  "pectoralis-abdominal": "chest",
  "serratus-anterior": "chest",
  "deltoid-anterior": "front_delts",
  "deltoid-middle": "side_rear_delts",
  "deltoid-posterior": "side_rear_delts",
  infraspinatus: "side_rear_delts",
  "teres-minor": "side_rear_delts",
  supraspinatus: "side_rear_delts",
  "latissimus-dorsi": "lats_upper_back",
  "teres-major": "lats_upper_back",
  "trapezius-upper": "lats_upper_back",
  "trapezius-middle": "lats_upper_back",
  "trapezius-lower": "lats_upper_back",
  rhomboids: "lats_upper_back",
  "neck-muscles": "lats_upper_back",
  "erector-spinae": "erectors",
  "biceps-brachii": "biceps",
  brachialis: "biceps",
  brachioradialis: "biceps",
  "triceps-brachii": "triceps",
  "quadriceps-vasti": "quads",
  "rectus-femoris": "quads",
  "gluteus-maximus": "glutes",
  "gluteus-medius": "glutes",
  "adductor-magnus": "glutes",
  "biceps-femoris-long": "hamstrings",
  "biceps-femoris-short": "hamstrings",
  semitendinosus: "hamstrings",
  semimembranosus: "hamstrings",
  gastrocnemius: "calves",
  soleus: "calves",
  "tibialis-anterior": "calves",
  "rectus-abdominis": "abs",
  obliques: "abs",
};

export const ANATOMICAL_TO_HYPERTROPHY_REGION: Readonly<Record<AnatomicalMuscle, HypertrophyRegionId>> = {
  "pectoralis-major": "chest_mid_lower",
  "pectoralis-clavicular": "chest_upper",
  "pectoralis-sternal": "chest_mid_lower",
  "pectoralis-abdominal": "chest_mid_lower",
  "serratus-anterior": "chest_mid_lower",
  "deltoid-anterior": "delt_front",
  "deltoid-middle": "delt_mid",
  "deltoid-posterior": "delt_rear",
  infraspinatus: "delt_rear",
  "teres-minor": "delt_rear",
  supraspinatus: "delt_mid",
  "latissimus-dorsi": "lats",
  "teres-major": "lats",
  "trapezius-upper": "upper_back",
  "trapezius-middle": "upper_back",
  "trapezius-lower": "upper_back",
  rhomboids: "upper_back",
  "neck-muscles": "upper_back",
  "erector-spinae": "spinal_erectors",
  "biceps-brachii": "biceps_stretch",
  brachialis: "brachialis",
  brachioradialis: "brachialis",
  "triceps-brachii": "triceps_lateral_medial",
  "quadriceps-vasti": "quads_vasti",
  "rectus-femoris": "quads_rectus_femoris",
  "gluteus-maximus": "glutes_stretched",
  "gluteus-medius": "glutes_shortened",
  "adductor-magnus": "glutes_stretched",
  "biceps-femoris-long": "hams_hinge",
  "biceps-femoris-short": "hams_knee_flexion",
  semitendinosus: "hams_hinge",
  semimembranosus: "hams_hinge",
  gastrocnemius: "calves_gastroc",
  soleus: "calves_soleus",
  "tibialis-anterior": "calves_soleus",
  "rectus-abdominis": "core_abs",
  obliques: "core_abs",
};

export const COARSE_TO_READINESS_V2: Readonly<Record<Muscle, readonly ReadinessGroupIdV2[]>> = {
  chest: ["chest"],
  back: ["lats_upper_back"],
  shoulders: ["front_delts", "side_rear_delts"],
  biceps: ["biceps"],
  triceps: ["triceps"],
  quads: ["quads"],
  hamstrings: ["hamstrings"],
  glutes: ["glutes"],
  calves: ["calves"],
  core: ["abs"],
};

export const READINESS_V2_TO_COARSE: Readonly<Record<ReadinessGroupIdV2, Muscle>> = {
  chest: "chest",
  lats_upper_back: "back",
  erectors: "back",
  front_delts: "shoulders",
  side_rear_delts: "shoulders",
  biceps: "biceps",
  triceps: "triceps",
  quads: "quads",
  hamstrings: "hamstrings",
  glutes: "glutes",
  calves: "calves",
  abs: "core",
};

const ROLE_WEIGHT: Readonly<Record<MuscleRole["role"], number>> = {
  primary: 1.0,
  assistant: 0.4,
  stabilizer: 0.15,
};

export class MuscleTaxonomy {
  static zoneOf(muscle: AnatomicalMuscle): Muscle {
    return ANATOMICAL_TO_ZONE[muscle];
  }

  static readinessGroupOf(muscle: AnatomicalMuscle): ReadinessGroupIdV2 {
    return ANATOMICAL_TO_READINESS_V2[muscle];
  }

  static hypertrophyRegionOf(muscle: AnatomicalMuscle): HypertrophyRegionId {
    return ANATOMICAL_TO_HYPERTROPHY_REGION[muscle];
  }

  /** Вектор весов участия 36 мышц для упражнения (`primary=1.0`, `assistant=0.4`, `stabilizer=0.15`). */
  static muscleWeightVector(exercise: Exercise | undefined): Map<string, number> {
    const vec = new Map<string, number>();
    if (!exercise) return vec;
    if (exercise.muscles && exercise.muscles.length > 0) {
      for (const m of exercise.muscles) {
        const w = ROLE_WEIGHT[m.role] ?? 0.4;
        const prev = vec.get(m.muscleId) ?? 0;
        if (w > prev) vec.set(m.muscleId, w);
      }
      return vec;
    }
    const primary =
      !exercise.primary.length && exercise.custom?.declaredZones?.length
        ? exercise.custom.declaredZones
        : exercise.primary;
    for (const z of primary) vec.set(`zone:${z}`, 1.0);
    for (const z of exercise.secondary) {
      if (!vec.has(`zone:${z}`)) vec.set(`zone:${z}`, 0.4);
    }
    return vec;
  }

  /**
   * Направленное перекрытие мышц `overlap(target, intervening) = (w_A · w_B) / ||w_A||^2` в [0..1].
   * Используется для разделения `localRestSec` и `systemicRestSec` в суперсетах и при вклинивании упражнений.
   */
  static directedOverlap(target: Exercise | undefined, intervening: Exercise | undefined): number {
    if (!target || !intervening) return 0;
    if (target.id === intervening.id) return 1;
    const vecA = this.muscleWeightVector(target);
    const vecB = this.muscleWeightVector(intervening);
    if (!vecA.size || !vecB.size) return 0;

    // Если одно из упражнений размечено только по coarse-зонам, проецируем оба в coarse-зоны.
    const aCoarseOnly = [...vecA.keys()].every((k) => k.startsWith("zone:"));
    const bCoarseOnly = [...vecB.keys()].every((k) => k.startsWith("zone:"));
    const toZones = (v: Map<string, number>) => {
      const out = new Map<string, number>();
      for (const [k, w] of v) {
        const zk = k.startsWith("zone:")
          ? k
          : `zone:${ANATOMICAL_TO_ZONE[k as AnatomicalMuscle] ?? k}`;
        out.set(zk, Math.max(out.get(zk) ?? 0, w));
      }
      return out;
    };

    const a = aCoarseOnly || bCoarseOnly ? toZones(vecA) : vecA;
    const b = aCoarseOnly || bCoarseOnly ? toZones(vecB) : vecB;

    let dot = 0;
    let normSq = 0;
    for (const [k, wa] of a) {
      normSq += wa * wa;
      const wb = b.get(k);
      if (wb !== undefined) dot += wa * wb;
    }
    if (normSq <= 0) return 0;
    return Math.max(0, Math.min(1, Math.round((dot / normSq) * 1000) / 1000));
  }
}
