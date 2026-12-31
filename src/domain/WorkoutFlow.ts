import type { SetEntry, WorkoutExercise } from "../lib/types";

export type WorkoutSetPosition = {
  entry: WorkoutExercise;
  set: SetEntry;
  exerciseIndex: number;
  setIndex: number;
  number: number;
  count: number;
};

export type WorkoutExerciseGroup = {
  entry: WorkoutExercise;
  positions: WorkoutSetPosition[];
  workingDone: number;
  workingTotal: number;
};

/** Navigation and progress use draft rows in stored order, not analytics. */
export class WorkoutFlow {
  readonly groups: WorkoutExerciseGroup[];
  readonly positions: WorkoutSetPosition[];
  readonly workingDone: number;
  readonly workingTotal: number;

  constructor(exercises: readonly WorkoutExercise[]) {
    this.groups = exercises.map((entry, exerciseIndex) => {
      const warmupTotal = entry.sets.filter((set) => set.warmup).length;
      const workingTotal = entry.sets.filter((set) => !set.warmup && !set.droppedBy).length;
      let warmupNumber = 0;
      let workingNumber = 0;
      let workingDone = 0;
      const positions = entry.sets.map((set, setIndex) => {
        if (!set.warmup && !set.droppedBy && set.done) workingDone++;
        return {
          entry,
          set,
          exerciseIndex,
          setIndex,
          number: set.warmup ? ++warmupNumber : set.droppedBy ? workingNumber : ++workingNumber,
          count: set.warmup ? warmupTotal : workingTotal,
        };
      });
      return { entry, positions, workingDone, workingTotal };
    });
    this.positions = this.groups.flatMap((group) => group.positions);
    this.workingDone = this.groups.reduce((total, group) => total + group.workingDone, 0);
    this.workingTotal = this.groups.reduce((total, group) => total + group.workingTotal, 0);
  }

  current(selected: string | null): WorkoutSetPosition | undefined {
    const explicit = this.positions.find(({ set }) => set.id === selected && !set.droppedBy);
    return explicit ?? this.positions.find(({ set }) => !set.done && !set.droppedBy) ??
      this.positions.filter(({ set }) => !set.droppedBy).at(-1);
  }

  after(setId: string): { position: WorkoutSetPosition; wrapped: boolean; shortTransition?: true } | undefined {
    const start = this.positions.findIndex(({ set }) => set.id === setId);
    if (start < 0) return undefined;
    const current = this.positions[start];
    const superset = current.entry.supersetId;
    if (superset && !current.set.warmup) {
      const members = this.groups.filter(({ entry }) => entry.supersetId === superset);
      const from = members.findIndex(({ entry }) => entry === current.entry);
      for (let offset = 1; offset < members.length; offset++) {
        const to = (from + offset) % members.length;
        const partner = members[to].positions.find(({ set }) => !set.done && !set.warmup && !set.droppedBy);
        if (partner) {
          // Returning to the first available member starts a new round, not a skipped row.
          return to > from ? { position: partner, wrapped: false, shortTransition: true } : { position: partner, wrapped: false };
        }
      }
    }
    for (let offset = 1; offset < this.positions.length; offset++) {
      const index = (start + offset) % this.positions.length;
      const position = this.positions[index];
      if (!position.set.done && !position.set.droppedBy) return { position, wrapped: index < start };
    }
    return undefined;
  }

  forExercise(exerciseIndex: number): WorkoutSetPosition | undefined {
    const group = this.groups[exerciseIndex];
    return group?.positions.find(({ set }) => !set.done && !set.droppedBy) ?? group?.positions.find(({ set }) => !set.droppedBy);
  }
}
