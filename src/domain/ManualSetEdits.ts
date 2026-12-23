import type { SetEntry } from "../lib/types";
import type { WorkoutSetPosition } from "./WorkoutFlow";

const fields = ["weight", "reps", "rir", "assistanceKg", "durationSeconds", "distanceKm", "kind"] as const;
type Field = typeof fields[number];
type Baseline = Partial<Record<Field, number | string | null>>;
export type ManualSetEdit = { exerciseId: string; setId: string; before: Baseline };

const value = (set: SetEntry, field: Field) => field === "kind"
  ? set.kind ?? (set.warmup ? "warmup" : "normal")
  : set[field] ?? null;

/** Draft-only provenance. A plan, an autofilled follower, and a checked/unchecked flag aren't manual result edits. */
export class ManualSetEdits {
  static record(edits: ManualSetEdit[] | undefined, exerciseId: string, set: SetEntry, patch: Partial<SetEntry>) {
    const list = Array.isArray(edits) ? edits : [];
    const next = { ...set, ...patch };
    const changed = fields.filter((field) => field in patch && value(set, field) !== value(next, field));
    if (!changed.length) return edits;
    const previous = list.find((edit) => edit?.setId === set.id && edit.exerciseId === exerciseId);
    const before = { ...previous?.before };
    for (const field of changed) {
      if (!(field in before)) before[field] = value(set, field);
      if (before[field] === value(next, field)) delete before[field];
    }
    const rest = list.filter((edit) => edit !== previous);
    return Object.keys(before).length ? [...rest, { exerciseId, setId: set.id, before }] : rest;
  }

  static unchecked(positions: WorkoutSetPosition[], edits?: ManualSetEdit[]): WorkoutSetPosition[] {
    if (!Array.isArray(edits) || !edits.length) return [];
    const byId = new Map(edits.filter((e) => e?.before && typeof e.before === "object").map((e) => [e.setId, e]));
    return positions.filter(({ set, entry }) => {
      const edit = byId.get(set.id);
      return !set.done && !set.droppedBy && edit?.exerciseId === entry.exerciseId &&
        fields.some((field) => field in edit.before && edit.before[field] !== value(set, field));
    });
  }
}
