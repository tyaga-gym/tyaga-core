import { exerciseById } from "../lib/catalog";
import type { Exercise, Workout } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";

type Options = {
  today: string;
  timeZone?: string;
  now?: Date;
  hidden?: ReadonlySet<string>;
};

/** Only completed working sets qualify, but repeating must use the original journal entry. */
export function quickStarts(workouts: Workout[], favorites: readonly string[], { today, timeZone, now, hidden }: Options) {
  const performed = new Map<Workout, Set<string>>();
  for (const { workout, entry } of new AnalyticsFacts(workouts, { through: today, timeZone, now }).sets()) {
    const ids = performed.get(workout) ?? new Set<string>();
    ids.add(entry.exerciseId);
    performed.set(workout, ids);
  }
  const latest = [...performed.keys()].sort((a, b) =>
    b.date.localeCompare(a.date) || (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || b.id.localeCompare(a.id),
  );
  const available = (id: string) => {
    if (hidden?.has(id)) return undefined;
    const exercise = exerciseById(id);
    return exercise?.source?.record?.loggable === false ? undefined : exercise;
  };
  // Don't silently prune a session or offer an older one as the last workout.
  const last = latest.at(0);
  const previous = last?.exercises.every((entry) => available(entry.exerciseId)) ? last : undefined;
  const pinned: Exercise[] = [];
  const recent: Exercise[] = [];
  const seen = new Set<string>();
  const suggest = (id: string, group: Exercise[]) => {
    if (seen.has(id)) return;
    seen.add(id);
    const exercise = available(id);
    if (exercise) group.push(exercise);
  };
  for (const id of favorites) suggest(id, pinned);
  for (const workout of latest) {
    for (const id of performed.get(workout)!) suggest(id, recent);
    if (recent.length >= 4) break;
  }
  // Reserve two places for recent movements, filling gaps from either list.
  const saved = pinned.slice(0, 4 - Math.min(2, recent.length));
  return { previous, saved, recent: recent.slice(0, 4 - saved.length) };
}
