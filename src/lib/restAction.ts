export type RestAction = {
  id: string;
  type: "open" | "extend";
  accountId: string;
  workoutId: string;
  until: number;
  previousUntil?: number;
  startedAt?: number;
  sourceSetId?: string;
  previousDeadlines?: number[];
  exerciseId?: string;
  setId?: string;
};
