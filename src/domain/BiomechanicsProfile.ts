import type { Exercise, ExecutionProfile, SetEntry, WorkoutExercise } from "../lib/types";
import { personalArmGuide } from "./ArmGuide";
import { supportsGripWidth, upperKind } from "./UpperBodyTechnique";
import { ExecutionIdentity } from "./ExecutionIdentity";
import { leverGuide, leverMovement } from "./LeverGuide";
import { editorialTechnique } from "./LowerBodyTechnique";
import { normalizeLeverMeasurements, type LeverMeasurements } from "./LeverMeasurements";

export interface BiomechanicsProfile {
  /** Измерения не включают автоматически режим длинных рычагов. */
  measurements?: LeverMeasurements;
  /** Выбранный атлетом режим, а не оценка пропорций по росту. */
  longLevers: boolean;
  /** Биакромиальная ширина плеч в см (опционально, 30–60 см). */
  biacromialCm: number | null;
}

export const DEFAULT_BIOMECHANICS_PROFILE: BiomechanicsProfile = {
  longLevers: false,
  biacromialCm: null,
};

const STORAGE_KEY = "tyaga-biomechanics-profile-v1";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function normalizeBiacromial(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n < 30 || n > 60) return null;
  return Math.round(n * 10) / 10;
}

/** Личный профиль: необязательные замеры, независимый режим длинных рычагов и ориентир хвата в жиме. */
export class BiomechanicsProfileStore {
  static key(accountId?: string): string {
    return accountId ? `${STORAGE_KEY}:${accountId}` : STORAGE_KEY;
  }

  private static stored(storage: StorageLike | null, accountId?: string): Partial<Omit<BiomechanicsProfile, "measurements">> & { measurements?: LeverMeasurements | null } {
    try {
      const raw = storage?.getItem(this.key(accountId));
      return raw ? JSON.parse(raw) ?? {} : {};
    } catch {
      return {};
    }
  }

  static measurementsCleared(storage: StorageLike | null = defaultStorage(), accountId?: string) {
    return this.stored(storage, accountId).measurements === null;
  }

  static read(storage: StorageLike | null = defaultStorage(), accountId?: string): BiomechanicsProfile {
    const parsed = this.stored(storage, accountId);
    const measurements = normalizeLeverMeasurements(parsed.measurements);
    return {
      longLevers: parsed.longLevers === true,
      biacromialCm: normalizeBiacromial(parsed.biacromialCm),
      ...(measurements && { measurements }),
    };
  }

  static save(
    next: BiomechanicsProfile,
    storage: StorageLike | null = defaultStorage(),
    accountId?: string,
  ): BiomechanicsProfile {
    return this.trySave(next, storage, accountId) ?? this.read(storage, accountId);
  }

  /** Только успешная локальная запись запускает синхронизацию настроек. */
  static trySave(
    next: BiomechanicsProfile,
    storage: StorageLike | null = defaultStorage(),
    accountId?: string,
  ): BiomechanicsProfile | null {
    if (!storage) return null;
    const edited = Object.hasOwn(next, "measurements");
    const previous = this.stored(storage, accountId).measurements;
    const measurements = normalizeLeverMeasurements(edited ? next.measurements : previous);
    if (edited && next.measurements !== undefined && (!measurements || Object.keys(next.measurements).length !== Object.keys(measurements).length)) return null;
    const clean = {
      longLevers: next.longLevers === true, biacromialCm: normalizeBiacromial(next.biacromialCm),
      ...(measurements && { measurements }),
    };
    if (next.biacromialCm !== null && clean.biacromialCm === null) return null;
    try {
      // Отсутствие поля у старого клиента и явное удаление на другом устройстве — разные события.
      const cleared = !measurements && (edited || previous === null);
      storage.setItem(this.key(accountId), JSON.stringify(cleared ? { ...clean, measurements: null } : clean));
    } catch {
      return null;
    }
    if (typeof window !== "undefined") window.dispatchEvent(new Event("tyaga:biomechanics-profile-change"));
    return clean;
  }

  /** Один из вариантов для горизонтальной скамьи, не индивидуальный оптимум.
   * Noteboom et al. (2024): https://doi.org/10.3389/fphys.2024.1393235 */
  static flatBenchGripReferenceCm(biacromialCm: number | null): number | null {
    const width = normalizeBiacromial(biacromialCm);
    return width === null ? null : Math.round(width * 1.5);
  }

  /** @deprecated Совместимость с первым клиентом. В подсказках используй flatBenchGripReferenceCm. */
  static optimalBenchGripCm(biacromialCm: number | null): { min: number; max: number } | null {
    const clean = normalizeBiacromial(biacromialCm);
    if (clean === null) return null;
    return {
      min: Math.round(clean * 1.4),
      max: Math.round(clean * 1.5),
    };
  }

  /** В зале подсказка относится к выбранному подходу, в списке — ко всей карточке. */
  static workoutCue(exercise: Exercise | undefined, profile: BiomechanicsProfile, entry: WorkoutExercise, selected?: SetEntry): string | null {
    if (!exercise || exercise.custom || exercise.source || exercise.provenance.reviewStatus !== "editorial") return null;
    const movement = leverMovement(exercise.id);
    const upper = upperKind(exercise.id);
    if ((upper || movement) && editorialTechnique(exercise) && (profile.measurements || profile.biacromialCm != null)) {
      const rows = selected ? [selected] : entry.sets.filter(s => !s.droppedBy && !s.warmup);
      const variants = rows.map(s => ExecutionIdentity.profile(entry, s));
      const base = variants.length ? variants[0] : entry.execution;
      // В списке не выдаём единичный вариант за технику всех подходов.
      const same = (key: keyof ExecutionProfile) => variants.every(p => p?.[key] === base?.[key]);
      const shared = <K extends keyof ExecutionProfile>(key: K) => same(key) ? base?.[key] : undefined;
      if (upper && ((!same("elbowFlexionDeg") && profile.measurements?.upperArmCm && profile.measurements.forearmCm) ||
          (!same("gripWidthCm") && profile.biacromialCm != null && supportsGripWidth(exercise.id)))) {
        return "В подходах разная техника. Сравни их в разделе «Подходы и мышцы» → «Техника по подходам».";
      }
      const tip = upper ? personalArmGuide(exercise.id, {
        elbowFlexionDeg: shared("elbowFlexionDeg"), gripWidthCm: shared("gripWidthCm"),
      }, profile) : leverGuide(movement, profile.measurements, {
        squatDepth: shared("squatDepth"), pressDepth: shared("pressDepth"), footHeight: shared("footHeight"),
        rdlKnee: shared("rdlKnee"), torsoAngle: shared("torsoAngle"),
      });
      if (tip) return tip.cue;
    }
    if (!profile.longLevers) return null;
    if (exercise.id === "db-row" && (selected ? [selected] : entry.sets).some(s => ExecutionIdentity.profile(entry, s)?.elbowPath === "flared")) {
      return "Упрись свободной рукой. Сохраняй выбранную траекторию локтя, не разворачивая корпус.";
    }
    if (exercise.id === "bench" || exercise.id === "incline-db") {
      const rows = selected ? [selected] : entry.sets.filter(s => !s.droppedBy);
      const executions = rows.length ? rows.map(s => ExecutionIdentity.profile(entry, s)) : [entry.execution];
      if (exercise.id === "incline-db") {
        if (executions.some(e => (e?.benchAngle ?? 30) !== 30)) {
          return "Учитывай выбранный наклон скамьи. Опускай гантели до комфортной для плеч глубины.";
        }
      } else if (executions.some(e => (e?.benchAngle ?? 0) !== 0 || e?.grip?.trim() || e?.gripWidthCm != null || e?.pressElbows || e?.elbowFlexionDeg != null)) {
        return "Хват и наклон скамьи выбирай для своего варианта жима. Ориентир для стандартного жима здесь не применяется.";
      }
    }
    return this.techniqueCue(exercise, profile);
  }

  /** Короткая подсказка для варианта из каталога. */
  static techniqueCue(
    exercise: Pick<Exercise, "id" | "familyId" | "equipment"> | undefined,
    profile?: BiomechanicsProfile,
    accountId?: string,
  ): string | null {
    const resolved = profile ?? BiomechanicsProfileStore.read(undefined, accountId);
    if (!resolved.longLevers || !exercise) return null;
    const { id, familyId } = exercise;

    if (id === "bench") {
      const grip = this.flatBenchGripReferenceCm(resolved.biacromialCm);
      return grip === null
        ? "Выбери удобный хват. Опускай гриф подконтрольно, без отбива от груди."
        : `Ориентир хвата на горизонтальной скамье: около ${grip} см между руками (1,5× ширины плеч). Это не персональная норма.`;
    }
    if (id === "incline-bar") {
      return "На наклонной скамье подбери хват отдельно. Не переноси ширину из горизонтального жима автоматически.";
    }

    // A preference is not a measurement of femur length, mobility or shoulder range.
    // Keep the logged variant: changing the support or implement changes the movement.
    switch (id) {
      case "squat":
        return "Подбери стойку, в которой стопы остаются на полу, а колени идут по направлению носков";
      case "deadlift-bar":
        return "Поставь гриф над серединой стопы. Перед отрывом натяни гриф и веди его близко к ногам";
      case "rdl":
      case "db-rdl":
        return `Отводи таз назад, колени слегка согнуты. Держи ${id === "db-rdl" ? "гантели" : "гриф"} близко к ногам, не тянись к полу`;
      case "deadlift-stiff":
        return "Колени почти прямые. Останови наклон, когда дальше опускать гриф получается только за счёт спины";
      case "legpress":
        return "Настрой сиденье так, чтобы в нижней точке таз не отрывался от спинки";
      case "incline-db":
        return "Проверь наклон скамьи (30° для этого варианта). Опускай гантели до комфортной для плеч глубины";
      case "flat-db-press":
        return "Удерживай лопатки на скамье. Не опускай гантели ниже, чем можешь контролировать";
      case "dip-weighted":
        return "Подбери комфортную для плеч глубину. Не провисай внизу и не раскачивай груз";
      case "legcurl-seated":
        return "Настрой сиденье так, чтобы ось тренажёра была на уровне коленного сустава. Зафиксируй бёдра под валиком";
      case "legcurl-prone":
        return "Сгибай колени, удерживая таз на опоре. Не помогай себе прогибом поясницы";
      case "row-chest-supported":
      case "hammer-row-machine":
        return "Настрой тренажёр так, чтобы дотягиваться до рукоятей, не отрывая грудь от опоры";
      case "db-row":
        return "Упрись свободной рукой. Тяни локоть вдоль корпуса, не разворачивая плечи";
      case "row-single-cable":
      case "meadows-row":
        return "Не разворачивай корпус за рабочей рукой. Сохраняй одинаковую амплитуду справа и слева";
      case "row-bent-bar":
      case "row-yates":
      case "t-bar-row":
      case "landmine-row":
        return "Сохраняй наклон корпуса от повтора к повтору. Не выпрямляйся, чтобы дотянуть вес";
    }
    if (familyId === "horizontal-row" || familyId === "horizontal-row-free") {
      return "Тяни без раскачивания корпуса. Выбирай амплитуду, которую можешь повторить без рывка";
    }

    return null;
  }
}
