import { setsWord } from "../lib/quantity";
import {
  exerciseForEntry,
  fmt,
  recordedLoad,
  recordingLabel,
  volumeSummary,
  type WorkoutExercise,
} from "../lib/model";

/**
 * Компактная сводка для свёрнутой карточки упражнения во время тренировки.
 */
export class ExerciseCardSummary {
  static format(entry: WorkoutExercise, timeZone?: string): string {
    const doneSets = entry.sets.filter((s) => s.done);
    const working = doneSets.filter((s) => !s.warmup);
    const base = working.length ? working : doneSets.length ? doneSets : entry.sets;
    const countLabel = `${base.length} ${setsWord(base.length)}`;

    const spec = exerciseForEntry(entry)?.recording;
    if (!base.length) return "Нет подходов";

    if (spec?.type === "duration") {
      const totalSec = base.reduce((sum, s) => sum + (s.durationSeconds ?? 0), 0);
      return totalSec > 0 ? `${countLabel} · всего ${totalSec} с` : countLabel;
    }

    const repsList = base.map((s) => s.reps).filter((r) => r > 0);
    const minReps = repsList.length ? Math.min(...repsList) : 0;
    const maxReps = repsList.length ? Math.max(...repsList) : 0;
    const repsText =
      repsList.length === 0
        ? ""
        : minReps === maxReps
          ? `${minReps} повт.`
          : `${minReps}–${maxReps} повт.`;

    if (spec?.loadMode === "bodyweight") {
      return [countLabel, repsText].filter(Boolean).join(" · ");
    }

    const loads = base.map((s) => recordedLoad(entry, s)).filter((w) => w > 0);
    const minLoad = loads.length ? Math.min(...loads) : 0;
    const maxLoad = loads.length ? Math.max(...loads) : 0;
    const unit = recordingLabel(entry);
    const loadText = !loads.length
      ? ""
      : Math.abs(minLoad - maxLoad) < 0.05
        ? `${fmt(maxLoad)} ${unit}`
        : `до ${fmt(maxLoad)} ${unit}`;

    const tonnage = volumeSummary(
      [
        {
          id: "summary",
          name: "",
          date: "2026-01-01",
          duration: 0,
          notes: "",
          exercises: [entry],
        },
      ],
      "working",
      { timeZone },
    ).total;
    const tonnageText = tonnage > 0 ? `тоннаж ${fmt(Math.round(tonnage))} кг` : "";

    return [countLabel, loadText, repsText, tonnageText].filter(Boolean).join(" · ");
  }
}
