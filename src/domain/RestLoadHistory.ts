import { addCalendarDays, isCalendarDate } from "../lib/calendar";
import { ANATOMICAL_MUSCLES, exerciseForEntry } from "../lib/catalog";
import type { AnatomicalMuscle, Exercise, SetEntry, Workout, WorkoutExercise } from "../lib/types";
import { AnalyticsFacts } from "./AnalyticsFacts";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { LaidV2Log } from "./LaidV2Log";
import { LaidV2Progression } from "./LaidV2Progression";
import { recordedTechnique } from "./SetTechnique";
import { MuscleParticipation } from "./MuscleParticipation";
import { OneRepMaxFormulas } from "./OneRepMaxFormulas";
import { SetCompleteness } from "./SetCompleteness";
import type { EffortSignals } from "./SmartRestPlanner";
import { targetVolumeRoles } from "./TargetVolumeRoles";

// Сравниваем только один вариант, сторону, амплитуду, способ записи и калибровку станции.
function key(entry: WorkoutExercise, set: SetEntry, exercise: Exercise) {
  return JSON.stringify([LaidV2Log.context(entry, set), entry.recordingSpecRevision ?? entry.catalogRevision,
    exercise.recording.implementCount, exercise.recording.repsMode]);
}

function resistance(entry: WorkoutExercise, set: SetEntry, exercise: Exercise) {
  const spec = exercise.recording;
  if (AnalyticsFacts.isTimed(set, exercise) || SetCompleteness.missing(exercise, set)) return;
  if ((spec.loadMode === "machine_stack" || spec.loadMode === "assisted_bodyweight") &&
      !entry.machineInstanceId && !entry.equipmentNote?.trim()) return;
  switch (spec.loadMode) {
    case "total_external":
    case "machine_stack": return set.weight;
    case "per_implement": return set.weight * spec.implementCount;
    case "legacy_unspecified": return;
    default: {
      const mass = entry.bodyMassKg;
      if (!mass || !Number.isFinite(mass) || mass <= 0) return;
      if (spec.loadMode === "assisted_bodyweight") return mass - set.assistanceKg!;
      return spec.loadMode === "added_bodyweight" ? mass + set.weight : mass;
    }
  }
}

type Reference = { estimatedMax: number; byReps: Map<number, number> };

/** Индекс за шесть недель, общий для всех шагов одной очереди экрана блокировки. */
export class RestLoadHistory {
  private readonly references = new Map<string, Reference>();

  constructor(history: readonly Workout[], current: Pick<Workout, "id" | "date" | "timeZone">) {
    if (!history.length || !isCalendarDate(current.date)) return;
    const facts = new AnalyticsFacts(history.filter(w => w.id !== current.id), {
      from: addCalendarDays(current.date, -42), through: current.date, timeZone: current.timeZone,
    });
    for (const { workout, entry, exercise, set } of facts.sets()) {
      if (!exercise || !LaidV2Progression.regular(workout) || set.laidV2?.suppressed ||
          (set.kind && set.kind !== "normal") || (set.rir != null && set.rir >= 4)) continue;
      const load = resistance(entry, set, exercise);
      if (!load || load <= 0) continue;
      const id = key(entry, set, exercise);
      const ref = this.references.get(id) ?? { estimatedMax: 0, byReps: new Map<number, number>() };
      ref.byReps.set(set.reps, Math.max(load, ref.byReps.get(set.reps) ?? 0));
      // Не выводим 1ПМ из стека, собственной массы, неполной амплитуды или неизвестного запаса.
      if (exercise.recording.e1rmEligible && set.rir != null && set.reps + set.rir <= 10 && LaidV2Log.working(entry, set)) {
        ref.estimatedMax = Math.max(ref.estimatedMax, OneRepMaxFormulas.rirAdjustedEpley(load, set.reps, set.rir) ?? 0);
      }
      this.references.set(id, ref);
    }
  }

  compare(entry: WorkoutExercise, set: SetEntry, exercise: Exercise): EffortSignals["load"] {
    const ref = this.references.get(key(entry, set, exercise));
    if (!ref) return;
    const load = resistance(entry, set, exercise);
    if (!load || load <= 0) return;
    if (ref.estimatedMax > 0 && set.reps <= 6 && load >= 0.85 * ref.estimatedMax) return "nearMax";
    const best = Math.max(...[set.reps - 1, set.reps, set.reps + 1].map(n => ref.byReps.get(n) ?? 0));
    if (best > 0 && load >= best * 1.05) return "heavier";
  }
}

const zones = new Map(ANATOMICAL_MUSCLES.map(m => [m.id, m.zone]));

// Анатомия даёт одну сильнейшую роль на мышцу. Целевой объём может её понизить
// (трицепс в обычном жиме), но не повышает помощника из той же зоны до основной мышцы.
function muscleCredits(exercise: Exercise, entry: WorkoutExercise, set: SetEntry) {
  const { primary, secondary } = targetVolumeRoles(exercise);
  const credits = new Map<AnatomicalMuscle, 1 | 0.5>();
  const technique = recordedTechnique(exercise, ExecutionIdentity.profile(entry, set));
  for (const { muscleId, role } of MuscleParticipation.roles(exercise, entry.muscleModelRevision, technique)) {
    const zone = zones.get(muscleId);
    if (!zone || role === "stabilizer") continue;
    if (primary.includes(zone)) credits.set(muscleId, role === "primary" ? 1 : 0.5);
    else if (secondary.includes(zone)) credits.set(muscleId, 0.5);
  }
  return credits;
}

/** Число уже отмеченных тяжёлых подходов — сигнал, не диагноз усталости. Порядок карточек не важен. */
export function priorHardWork(entries: readonly WorkoutExercise[], current: WorkoutExercise, set: SetEntry,
  exercise: Exercise, v2: boolean): EffortSignals["priorWork"] {
  const side = set.performedSides ?? current.performedSides ?? "both";
  const sides = side === "both" ? ["left", "right"] : [side];
  // Парный подход действует на обе стороны, но порог каждая набирает самостоятельно.
  const targets = [...muscleCredits(exercise, current, set)]
    .filter(([, credit]) => credit === 1)
    .flatMap(([muscleId]) => sides.map(side => ({ muscleId, side, total: 0, assisted: false })));
  const identity = ExecutionIdentity.key(current, set);
  const seen = new Set([set.id]);
  let same = 0;
  for (const entry of entries) {
    const other = exerciseForEntry(entry);
    if (!other) continue;
    for (const prior of entry.sets) {
      if (!prior.done || prior.warmup || prior.droppedBy || (prior.kind && prior.kind !== "normal") || seen.has(prior.id)) continue;
      const rir = v2 || prior.laidV2?.plan ? LaidV2Log.actualRir(prior) : prior.rir;
      const priorSide = prior.performedSides ?? entry.performedSides ?? "both";
      if (rir == null || rir > 2 || (side !== "both" && priorSide !== "both" && priorSide !== side) ||
          AnalyticsFacts.isTimed(prior, other) || !AnalyticsFacts.validSet(prior, entry) || SetCompleteness.missing(other, prior)) continue;
      seen.add(prior.id);
      if (entry.exerciseId === current.exerciseId && identity === ExecutionIdentity.key(entry, prior)) {
        same++;
        if (same >= 2) return "movement";
      }
      const credits = muscleCredits(other, entry, prior);
      for (const target of targets) {
        if (priorSide !== "both" && priorSide !== target.side) continue;
        const credit = credits.get(target.muscleId);
        if (!credit) continue;
        target.total += credit;
        if (credit === 0.5) target.assisted = true;
      }
    }
  }
  const best = targets.sort((a, b) => b.total - a.total)[0];
  if (best && best.total >= 4) return { muscleId: best.muscleId, assisted: best.assisted };
}
