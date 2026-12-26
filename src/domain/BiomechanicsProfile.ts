import type { Exercise } from "../lib/types";

export interface BiomechanicsProfile {
  /** Длинные костные рычаги (высокий рост / длинные конечности): включает короткие подсказки по технике. */
  longLevers: boolean;
  /** Биакромиальная ширина плеч в см (опционально, 30–60 см) для расчёта оптимального хвата 1,4–1,5×. */
  biacromialCm: number | null;
}

export const DEFAULT_BIOMECHANICS_PROFILE: BiomechanicsProfile = {
  longLevers: false,
  biacromialCm: null,
};

const STORAGE_KEY = "tyaga-biomechanics-profile-v1";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

function normalizeBiacromial(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n < 30 || n > 60) return null;
  return Math.round(n * 10) / 10;
}

/** Локальный антропометрический профиль атлета: режим длинных рычагов и расчёт ширины хвата в жиме. */
export class BiomechanicsProfileStore {
  static key(accountId?: string): string {
    return accountId ? `${STORAGE_KEY}:${accountId}` : STORAGE_KEY;
  }

  static read(storage: StorageLike | null = defaultStorage(), accountId?: string): BiomechanicsProfile {
    if (!storage) return { ...DEFAULT_BIOMECHANICS_PROFILE };
    try {
      const raw = storage.getItem(BiomechanicsProfileStore.key(accountId));
      if (!raw) return { ...DEFAULT_BIOMECHANICS_PROFILE };
      const parsed = JSON.parse(raw) as Partial<BiomechanicsProfile>;
      return {
        longLevers: parsed?.longLevers === true,
        biacromialCm: normalizeBiacromial(parsed?.biacromialCm),
      };
    } catch {
      return { ...DEFAULT_BIOMECHANICS_PROFILE };
    }
  }

  static save(
    next: BiomechanicsProfile,
    storage: StorageLike | null = defaultStorage(),
    accountId?: string,
  ): BiomechanicsProfile {
    const clean: BiomechanicsProfile = {
      longLevers: Boolean(next.longLevers),
      biacromialCm: normalizeBiacromial(next.biacromialCm),
    };
    try {
      storage?.setItem(BiomechanicsProfileStore.key(accountId), JSON.stringify(clean));
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("tyaga:biomechanics-profile-change"));
      }
    } catch {
      // Ignore storage quota / private mode failures
    }
    return clean;
  }

  /** Оптимальная ширина хвата в жиме лёжа по Noteboom et al. (2024): 1,4–1,5× биакромиальной ширины. */
  static optimalBenchGripCm(biacromialCm: number | null): { min: number; max: number } | null {
    const clean = normalizeBiacromial(biacromialCm);
    if (clean === null) return null;
    return {
      min: Math.round(clean * 1.4),
      max: Math.round(clean * 1.5),
    };
  }

  /** Короткая 1-строчная подсказка техники для длиннорычажного атлета (null, если режим выключен). */
  static techniqueCue(
    exercise: Pick<Exercise, "id" | "familyId" | "equipment"> | undefined,
    profile?: BiomechanicsProfile,
    accountId?: string,
  ): string | null {
    const resolved = profile ?? BiomechanicsProfileStore.read(undefined, accountId);
    if (!resolved.longLevers || !exercise) return null;
    const { id, familyId } = exercise;

    if (id === "bench" || id === "incline-bar") {
      const grip = BiomechanicsProfileStore.optimalBenchGripCm(resolved.biacromialCm);
      return grip
        ? `Хват ${grip.min}–${grip.max} см (1,4–1,5× плеч) · лопатки сведены · локти 45–60°`
        : "Хват 1,4–1,5× ширины плеч · лопатки сведены · локти 45–60°, без отбива";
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
