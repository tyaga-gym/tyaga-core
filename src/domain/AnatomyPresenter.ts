import { TrainingAnalytics, type AnalysisOptions } from "./TrainingAnalytics";
import { MuscleParticipation } from "./MuscleParticipation";
import type {
  AnatomicalMuscle,
  Exercise,
  Muscle,
  MuscleLoad,
  Workout,
} from "../lib/types";
export type AnatomyPart = {
  slug: string;
  name: string;
  zone: Muscle;
  muscles: AnatomicalMuscle[];
  wgerIds: number[];
};
const PARTS: Record<string, Omit<AnatomyPart, "slug">> = {
  chest: {
    name: "Грудные",
    zone: "chest",
    muscles: [
      "pectoralis-major",
      "pectoralis-clavicular",
      "pectoralis-sternal",
      "pectoralis-abdominal",
    ],
    wgerIds: [4],
  },
  "chest-upper": {
    name: "Верх груди",
    zone: "chest",
    muscles: ["pectoralis-clavicular"],
    wgerIds: [4],
  },
  "chest-mid": {
    name: "Середина груди",
    zone: "chest",
    muscles: ["pectoralis-sternal"],
    wgerIds: [4],
  },
  "chest-lower": {
    name: "Низ груди",
    zone: "chest",
    muscles: ["pectoralis-abdominal"],
    wgerIds: [4],
  },
  abs: {
    name: "Прямая мышца живота",
    zone: "core",
    muscles: ["rectus-abdominis"],
    wgerIds: [6],
  },
  obliques: {
    name: "Косые мышцы живота",
    zone: "core",
    muscles: ["obliques"],
    wgerIds: [14],
  },
  biceps: {
    name: "Сгибатели локтя",
    zone: "biceps",
    muscles: ["biceps-brachii", "brachialis"],
    wgerIds: [1, 13],
  },
  triceps: {
    name: "Трицепс",
    zone: "triceps",
    muscles: ["triceps-brachii"],
    wgerIds: [5],
  },
  deltoids: {
    name: "Дельтовидные",
    zone: "shoulders",
    muscles: ["deltoid-anterior", "deltoid-middle", "deltoid-posterior"],
    wgerIds: [2],
  },
  "deltoid-anterior": {
    name: "Передняя дельта",
    zone: "shoulders",
    muscles: ["deltoid-anterior"],
    wgerIds: [2],
  },
  "deltoid-middle": {
    name: "Средняя дельта",
    zone: "shoulders",
    muscles: ["deltoid-middle"],
    wgerIds: [2],
  },
  "deltoid-posterior": {
    name: "Задняя дельта",
    zone: "shoulders",
    muscles: ["deltoid-posterior"],
    wgerIds: [2],
  },
  trapezius: {
    name: "Трапециевидная",
    zone: "back",
    muscles: ["trapezius-upper", "trapezius-middle", "trapezius-lower"],
    wgerIds: [9],
  },
  "upper-back": {
    name: "Широчайшие и верх спины",
    zone: "back",
    muscles: [
      "latissimus-dorsi",
      "teres-major",
      "rhomboids",
      "infraspinatus",
      "teres-minor",
    ],
    wgerIds: [12],
  },
  "lower-back": {
    name: "Разгибатели позвоночника",
    zone: "back",
    muscles: ["erector-spinae"],
    wgerIds: [],
  },
  forearm: {
    name: "Плечелучевая / предплечья",
    zone: "biceps",
    muscles: ["brachioradialis"],
    wgerIds: [],
  },
  gluteal: {
    name: "Ягодичные",
    zone: "glutes",
    muscles: ["gluteus-maximus", "gluteus-medius"],
    wgerIds: [8],
  },
  adductors: {
    name: "Приводящие бедра",
    zone: "glutes",
    muscles: ["adductor-magnus"],
    wgerIds: [],
  },
  quadriceps: {
    name: "Квадрицепс",
    zone: "quads",
    muscles: ["quadriceps-vasti", "rectus-femoris"],
    wgerIds: [10],
  },
  hamstring: {
    name: "Задняя поверхность бедра",
    zone: "hamstrings",
    muscles: [
      "biceps-femoris-long",
      "biceps-femoris-short",
      "semitendinosus",
      "semimembranosus",
    ],
    wgerIds: [11],
  },
  calves: {
    name: "Икроножная и камбаловидная",
    zone: "calves",
    muscles: ["gastrocnemius", "soleus"],
    wgerIds: [7, 15],
  },
  tibialis: {
    name: "Передняя большеберцовая",
    zone: "calves",
    muscles: ["tibialis-anterior"],
    wgerIds: [],
  },
  neck: {
    name: "Мышцы шеи",
    zone: "back",
    muscles: ["neck-muscles", "trapezius-upper"],
    wgerIds: [],
  },
};
export const loadColor = (ratio: number) =>
  ratio === 0
    ? "#363c3d"
    : ratio < 0.5
      ? "#657b51"
      : ratio < 0.8
        ? "#9dbd68"
        : ratio <= 1.25
          ? "#cafa64"
          : "#e3b279";

const DECLARED_ZONE_PARTS: Record<Muscle, readonly string[]> = {
  chest: ["chest"],
  back: ["upper-back", "trapezius", "lower-back"],
  shoulders: ["deltoids"],
  biceps: ["biceps"],
  triceps: ["triceps"],
  quads: ["quadriceps"],
  hamstrings: ["hamstring"],
  glutes: ["gluteal"],
  calves: ["calves"],
  core: ["abs", "obliques"],
};

function matchesDeclaredZone(exercise: Exercise, partSlug: string): boolean {
  if (exercise.primary.length || exercise.muscles.length || !exercise.custom?.declaredZones?.length) {
    return false;
  }
  return exercise.custom.declaredZones.some(
    (zone) => partSlug === `zone-${zone}` || DECLARED_ZONE_PARTS[zone]?.includes(partSlug),
  );
}

export class AnatomyPresenter {
  constructor(
    private loads: MuscleLoad[],
    private workouts: Workout[] = [],
    private options: AnalysisOptions = {},
  ) {}
  part(
    slug: string,
    side: "front" | "back" | "all" = "front",
  ): AnatomyPart | undefined {
    const data = PARTS[slug];
    if (!data) return;
    return {
      slug,
      ...data,
      muscles:
        slug === "deltoids" && side !== "all"
          ? side === "front"
            ? ["deltoid-anterior", "deltoid-middle"]
            : ["deltoid-posterior", "deltoid-middle"]
          : data.muscles,
    };
  }
  activity(part: AnatomyPart) {
    const result = { direct: 0, assisting: 0, stabilizing: 0 };
    for (const { exercise, count, muscleModelRevision, technique } of new TrainingAnalytics(this.workouts, this.options).observations()) {
      const role = MuscleParticipation.role(exercise, part.muscles, muscleModelRevision, technique);
      if (role === "primary") result.direct += count;
      else if (role === "assistant") result.assisting += count;
      else if (role === "stabilizer") result.stabilizing += count;
      else if (matchesDeclaredZone(exercise, part.slug)) result.direct += count;
    }
    const goal = this.loads.find((l) => l.id === part.zone)?.goal ?? 1;
    return { ...result, goal, ratio: goal > 0 ? result.direct / goal : 0 };
  }
  exerciseRole(part: AnatomyPart, exercise: Exercise) {
    const role = MuscleParticipation.role(exercise, part.muscles);
    if (role) return role;
    if (matchesDeclaredZone(exercise, part.slug)) return "primary";
    if (exercise.source && exercise.provenance.reviewStatus === "source-unreviewed") {
      if (
        !part.slug.includes("-") &&
        exercise.source.record.muscles.some((m) => part.wgerIds.includes(m.id))
      )
        return "primary";
      if (
        !part.slug.includes("-") &&
        exercise.source.record.secondaryMuscles.some((m) =>
          part.wgerIds.includes(m.id),
        )
      )
        return "assistant";
    }
    return undefined;
  }
}
