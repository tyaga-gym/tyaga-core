import { normalizeWorkoutEntry } from "../lib/catalog";
import type { Exercise, SetEntry, WorkoutExercise } from "../lib/types";
import { PreviousSets } from "./PreviousSets";
import { withoutEffortPhase } from "./EffortPhase";
import { lowerLabels, type LowerTechnique } from "./LowerBodyTechnique";

// Даже если вес и повторы переносятся, глубина приседа не описывает другое упражнение.
function withoutMovementTechnique<T extends Pick<SetEntry, "execution">>(row: T): T {
  if (!row.execution) return row;
  const execution = { ...row.execution };
  delete execution.torsoAngle;
  delete execution.benchAngle;
  delete execution.elbowPath;
  delete execution.pressElbows;
  delete execution.elbowFlexionDeg;
  delete execution.gripWidthCm;
  delete execution.grip;
  for (const field of Object.keys(lowerLabels) as (keyof LowerTechnique)[]) delete execution[field];
  const result = { ...row };
  if (Object.keys(execution).length) result.execution = execution;
  else delete result.execution;
  return result;
}

/**
 * Замена упражнения посреди тренировки (R08-REQ01). Если у нового упражнения то же правило веса и тот же тип записи
 * (штанга → штанга), подходы остаются как есть. Если правило другое (штанга → гантели, жим → отжимания), числа и ✓
 * старого упражнения новому не принадлежат: вместо них берутся значения из «Прошлого» нового упражнения, а без
 * истории поля остаются пустыми. Выполненный подход старого упражнения в новое не переходит.
 */
export class ExerciseSwap {
  /** В отличие от ручной правки упражнения, подсказка при дискомфорте не
   * исправляет историю и не назначает вес. Ноль помощи тоже был бы назначением. */
  static canSwapForDiscomfort(entry: WorkoutExercise): boolean {
    return entry.sets.some(s => !s.warmup) && !entry.sets.some(s => s.done || s.droppedBy || s.laidV2);
  }

  static forDiscomfort(entry: WorkoutExercise, next: Exercise): WorkoutExercise | null {
    if (!this.canSwapForDiscomfort(entry) || next.id === entry.exerciseId) return null;
    const sets = entry.sets.filter(s => !s.warmup).map(({ id }) => ({
      id, weight: 0, reps: next.recording.type === "duration" ? 1 : 0, rir: null, warmup: false, done: false,
    }));
    return this.rename({
      exerciseId: entry.exerciseId, sets,
      ...(entry.supersetId ? { supersetId: entry.supersetId } : {}),
      ...(entry.bodyMassKg !== undefined ? { bodyMassKg: entry.bodyMassKg } : {}),
    }, next);
  }

  /** В программу переносим схему подходов и темп, но не геометрию, сторону, помощь или факты выполнения.
   * В отличие от незаполненной строки живой тренировки, шаблону гравитрона нужно поле помощи, как в makeExerciseEntry. */
  static routineSets(sets: SetEntry[], next: Exercise): SetEntry[] {
    return sets.map(s => ({
      id: crypto.randomUUID(), weight: 0, done: false, warmup: s.warmup, rir: s.rir,
      ...(s.kind ? { kind: s.kind } : {}),
      ...(s.execution?.tempo ? { execution: { tempo: s.execution.tempo } } : {}),
      ...(next.recording.loadMode === "assisted_bodyweight" ? { assistanceKg: 0 } : {}),
      ...(next.recording.type === "duration" ? { reps: 0, durationSeconds: s.durationSeconds ?? 45 } : { reps: s.reps }),
    }));
  }

  /** Правило веса и тип записи (с учётом тренажёра и числа снарядов/латеральности). */
  static sameRule(
    oldLoadMode: string | undefined,
    oldType: string | undefined,
    next: Exercise,
    oldExercise?: Exercise,
  ) {
    if (oldLoadMode !== next.recording.loadMode || oldType !== next.recording.type) return false;
    if (next.recording.loadMode === "machine_stack" && (!oldExercise || oldExercise.id !== next.id)) {
      return false;
    }
    if (oldExercise && next.recording.loadMode === "per_implement") {
      const oldCount = oldExercise.recording.implementCount ?? 2;
      const nextCount = next.recording.implementCount ?? 2;
      const oldLat = oldExercise.recording.laterality ?? "bilateral";
      const nextLat = next.recording.laterality ?? "bilateral";
      if (oldCount !== nextCount || oldLat !== nextLat) return false;
    }
    return true;
  }

  /**
   * Подходы после замены. `previousWorking` — выполненные рабочие подходы нового упражнения из последней тренировки
   * (подход N берёт подход N, если их меньше — последний, как «Повторить прошлые»).
   */
  static sets(
    oldSets: SetEntry[],
    oldLoadMode: string | undefined,
    oldType: string | undefined,
    next: Exercise,
    previousWorking: SetEntry[],
    oldExercise?: Exercise,
  ): { sets: SetEntry[]; carried: boolean } {
    if (ExerciseSwap.sameRule(oldLoadMode, oldType, next, oldExercise)) {
      const cleaned =
        next.recording.laterality === "unilateral" ||
        oldSets.every((s) => s.performedSides === undefined)
          ? oldSets
          : oldSets.map((s) => {
              if (s.performedSides === undefined) return s;
              const { performedSides: _p, ...rest } = s;
              return rest;
            });
      return { sets: cleaned, carried: true };
    }
    const timed = next.recording.type === "duration";
    const assistance = next.recording.loadMode === "assisted_bodyweight";
    // Разминка настроена под вес старого упражнения: в новом её нет, остаются рабочие подходы.
    const working = oldSets.filter((set) => !set.warmup);
    const slots = working.length ? working : [undefined, undefined, undefined];
    const sets = slots.map((slot, index): SetEntry => {
      const base: SetEntry = {
        id: slot?.id ?? crypto.randomUUID(),
        weight: 0,
        reps: timed ? 1 : 0,
        rir: null,
        warmup: false,
        done: false,
        ...(timed ? { durationSeconds: 30 } : {}),
        ...(assistance ? { assistanceKg: 0 } : {}),
      };
      const prior = previousWorking.length ? PreviousSets.pick(previousWorking, index) : undefined;
      return prior ? { ...base, ...PreviousSets.patch(prior, { timed, assistance }) } : base;
    });
    return { sets, carried: false };
  }

  /** Обновляет идентификатор, версию каталога и метаданные записи (`performedSides`, `bodyMassKg`) при замене. */
  static rename(old: WorkoutExercise, next: Exercise): WorkoutExercise {
    const renamed: WorkoutExercise = {
      ...(old.exerciseId === next.id ? old : withoutMovementTechnique(old)),
      sets: old.exerciseId === next.id ? old.sets : old.sets.map(s => withoutMovementTechnique(withoutEffortPhase(s))),
      exerciseId: next.id,
      displayNameSnapshot: next.name,
      catalogRevision: next.catalogRevision,
      recordingSpecRevision: next.catalogRevision,
      muscleMappingRevision: next.catalogRevision,
      ...(next.source || next.custom ? { externalDefinition: next } : {}),
    };
    if (!(next.source || next.custom)) delete renamed.externalDefinition;
    return normalizeWorkoutEntry(renamed, next);
  }

  /** Поля записи, привязанные к старому упражнению (станция, профиль исполнения) при другом правиле веса не переносятся. */
  static entry(old: WorkoutExercise, carried: boolean): WorkoutExercise {
    if (carried) return old;
    const { machineInstanceId: _m, machineSnapshot: _s, execution: _e, progressionNote: _p, equipmentNote: _n, ...rest } = old;
    return rest;
  }
}
