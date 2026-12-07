import { exerciseForEntry, type Workout, type WorkoutExercise } from "../lib/model";

const CSV_HEADER =
  "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,RIR,Warmup,Distance,Seconds,Notes,Workout Notes";

function escapeCsvCell(raw: string | number): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(raw) : "";
  }
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Exports recorded training sessions into UTF-8 BOM RFC-4180 CSV with formula-injection protection.
 * Produces one row per set so spreadsheets and other training apps can ingest weights, reps, RIR, warmup flags and duration cleanly.
 */
export class CsvExport {
  static workoutsToCsv(
    workouts: readonly Workout[],
    nameOf: (entry: WorkoutExercise) => string,
  ): string {
    const ordered = [...workouts].sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        (b.createdAt ?? "").localeCompare(a.createdAt ?? ""),
    );
    const lines: string[] = [CSV_HEADER];

    for (const workout of ordered) {
      const duration = Math.max(0, Math.round(workout.duration || 0));
      const workoutNotes = (workout.notes ?? "").trim();

      for (const entry of workout.exercises) {
        const spec = exerciseForEntry(entry)?.recording;
        const exName = nameOf(entry);
        const exNote = (entry.equipmentNote ?? "").trim();

        entry.sets.forEach((set, idx) => {
          const weightVal =
            spec?.loadMode === "assisted_bodyweight"
              ? -(set.assistanceKg ?? 0)
              : set.weight;
          const row = [
            workout.date,
            workout.name,
            duration,
            exName,
            idx + 1,
            Number.isFinite(weightVal) ? weightVal : 0,
            Number.isFinite(set.reps) ? set.reps : 0,
            set.rir === null || set.rir === undefined ? "" : set.rir,
            set.warmup ? 1 : 0,
            set.distanceKm ?? 0,
            set.durationSeconds ?? 0,
            exNote,
            workoutNotes,
          ]
            .map(escapeCsvCell)
            .join(",");
          lines.push(row);
        });
      }
    }

    return `\uFEFF${lines.join("\n")}\n`;
  }
}
