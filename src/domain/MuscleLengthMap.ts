import { entryName } from "../lib/catalog";
import type { Exercise, SetEntry, Workout, WorkoutExercise } from "../lib/types";
import { AnalyticsFacts, type FactsOptions } from "./AnalyticsFacts";
import type { HypertrophyRegionId } from "./BiomechanicsCatalogV3";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { MuscleReadiness } from "./MuscleReadiness";
import { regionsFor, volumeEntry } from "./RegionalVolume";
import { resistanceNotes } from "./ResistanceCatalog";
import { positionKey, positionLabel, reviewLength } from "./ReviewLength";
import { SetCompleteness } from "./SetCompleteness";

export const lengthPositions = ["long", "neutral", "short", "unknown"] as const;
export type MusclePosition = typeof lengthPositions[number];
export const positionLabels: Record<MusclePosition, string> = {
  long: "Длиннее", neutral: "Без смещения", short: "Короче", unknown: "Неизвестно",
};

// Нельзя использовать имя региона, место пика сопротивления или субъективно трудный участок
// как свидетельство длины. Проекция рассчитана отдельно для каждой прямой цели движения.
export function directPositions(entry: WorkoutExercise, exercise: Exercise | undefined, set?: SetEntry) {
  const resistance = resistanceNotes(exercise);
  if (!resistance || entry.externalDefinition || (entry.catalogRevision !== 2 && entry.catalogRevision !== 3)) return;
  const areas = regionsFor(volumeEntry(entry, set)).filter(r => r.weight === 1).map(({ region }) => ({
    region: positionKey(region), label: positionLabel(region), ...reviewLength(entry, set, region),
  }));
  if (areas.length) return { areas, resistance };
}

/** Справка для обычного исполнения. Это не запись подхода и не часть объёма. */
export function exerciseLength(exercise: Exercise) {
  return directPositions({ exerciseId: exercise.id, catalogRevision: exercise.catalogRevision, sets: [] }, exercise);
}

type Options = Pick<FactsOptions, "now" | "timeZone" | "from" | "through">;

/** Одна строка на выполненный рабочий подход, даже если у него три прямые цели.
 * В ссылке остаётся исходная тренировка, включая разминку и не прошедшие фильтр строки. */
export function lengthEntries(workouts: Workout[], options: Options) {
  const now = options.now ?? new Date();
  const facts = new AnalyticsFacts(workouts, { ...options, now }).sets();
  const times = new Map<Workout, number>();
  const numbers = new Map<WorkoutExercise, Map<string, number>>();
  const rows = [];
  for (const { workout, entry, exercise, set } of facts) {
    if (set.droppedBy || set.kind === "warmup" || set.laidV2?.suppressed || (exercise && SetCompleteness.missing(exercise, set))) continue;
    if (!times.has(workout)) times.set(workout, MuscleReadiness.recordedTime(workout, options.timeZone) ?? 0);
    if (times.get(workout)! > now.getTime()) continue;
    if (!numbers.has(entry)) {
      const indices = new Map<string, number>();
      for (const s of entry.sets) if (!s.warmup && !s.droppedBy && !indices.has(s.id)) indices.set(s.id, indices.size + 1);
      numbers.set(entry, indices);
    }
    const side = set.performedSides ?? entry.performedSides ?? "both";
    const model = directPositions(entry, exercise, set);
    const profile = ExecutionIdentity.profile(entry, set);
    const basis = ExecutionIdentity.isPartialRom(entry, set) ? "Отметка амплитуды"
      : profile?.rom === "custom" ? "Своя амплитуда"
      : profile && Object.keys(profile).some(key => key !== "tempo" && key !== "rom") ? "Вариант и техника" : "Обычный вариант";
    rows.push({ workout, entry, set, setId: set.id, number: numbers.get(entry)!.get(set.id)!, side, model, basis,
      name: entryName(entry), technique: ExecutionIdentity.describe(entry, set), rir: set.rir,
      exerciseKey: JSON.stringify([entry.exerciseId, entry.catalogRevision ?? 1, !!entry.externalDefinition]),
      variant: ExecutionIdentity.key(entry, set) });
  }
  return rows.sort((a, b) => b.workout.date.localeCompare(a.workout.date));
}

export type LengthEntry = ReturnType<typeof lengthEntries>[number];
export type LengthCondition = {
  position: MusclePosition; reason: string; sources: LengthEntry[];
};
export type LengthRow = {
  region: HypertrophyRegionId; label: string; total: number;
  counts: Record<MusclePosition, number>; conditions: LengthCondition[];
  repeated?: "long" | "short";
};

/** Без коэффициентов тоннажа, RIR, стороны и длины: считаем физические строки журнала.
 * Внутри региона встречающееся в разных позах упражнение видно раздельно. */
export function lengthMap(selected: LengthEntry[], hardOnly = false) {
  // Фильтр после выбора упражнения: пустая выборка не должна превращаться во все упражнения.
  const entries = hardOnly ? selected.filter(row => AnalyticsFacts.isHard(row)) : selected;
  const rows = new Map<HypertrophyRegionId, LengthRow>();
  const conditions = new Map<string, LengthCondition>();
  const unmapped = [];
  for (const source of entries) {
    if (!source.model) { unmapped.push(source); continue; }
    const seen = new Set<HypertrophyRegionId>();
    for (const { region, label, position, reason } of source.model.areas) {
      if (seen.has(region)) continue;
      seen.add(region);
      let row = rows.get(region);
      if (!row) {
        row = { region, label, total: 0, counts: { long: 0, neutral: 0, short: 0, unknown: 0 }, conditions: [] };
        rows.set(region, row);
      }
      row.total++;
      row.counts[position]++;
      const key = JSON.stringify([region, source.variant, position, source.name, source.technique]);
      let condition = conditions.get(key);
      if (!condition) {
        condition = { position, reason, sources: [] };
        row.conditions.push(condition);
        conditions.set(key, condition);
      }
      condition.sources.push(source);
    }
  }
  for (const row of rows.values()) {
    // Повторяемость в выбранных записях, не норма и не доказательство отсутствия работы в другой позе.
    if (row.total < 3 || row.counts.long + row.counts.short !== row.total || (row.counts.long && row.counts.short)) continue;
    if (new Set(row.conditions.flatMap(c => c.sources.map(s => s.workout.date))).size > 1) {
      row.repeated = row.counts.long ? "long" : "short";
    }
  }
  return { total: entries.length, unmapped, rows: [...rows.values()].sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, "ru")) };
}
