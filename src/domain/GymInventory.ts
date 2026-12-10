import { PlateLoadingCalculator } from "./PlateLoadingCalculator";
import { DecimalInput } from "./DecimalInput";

export type GymBarWeight = 20 | 15 | 10;
export type GymMinPlate = 0.5 | 0.625 | 1.25 | 2.5;

export interface GymInventory {
  barWeightKg: GymBarWeight;
  minPlateKg: GymMinPlate;
  dumbbellStepsKg?: number[];
  stackStepKg?: number;
}

export const GYM_BAR_OPTIONS: readonly { value: GymBarWeight; label: string; short: string }[] = [
  { value: 20, label: "Олимпийский 20 кг", short: "20 кг" },
  { value: 15, label: "Женский 15 кг", short: "15 кг" },
  { value: 10, label: "Тренировочный / EZ 10 кг", short: "10 кг" },
];

export const GYM_MIN_PLATE_OPTIONS: readonly { value: GymMinPlate; label: string }[] = [
  { value: 0.5, label: "0,5 кг (шаг 1 кг)" },
  { value: 0.625, label: "0,625 кг (шаг 1,25 кг)" },
  { value: 1.25, label: "1,25 кг (шаг 2,5 кг)" },
  { value: 2.5, label: "2,5 кг (шаг 5 кг)" },
];

export const DEFAULT_GYM_INVENTORY: GymInventory = {
  barWeightKg: 20,
  minPlateKg: 1.25,
};

const STORAGE_KEY = "tyaga-gym-inventory-v1";
const ALL_PLATES = [25, 20, 15, 10, 5, 2.5, 1.25] as const;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

function normalizeBar(v: unknown): GymBarWeight {
  return v === 15 || v === 10 ? v : 20;
}

function normalizeMinPlate(v: unknown): GymMinPlate {
  return v === 0.5 || v === 0.625 || v === 2.5 ? v : 1.25;
}

/** Локальные настройки инвентаря зала: стандартный вес грифа и минимальный блин. */
export class GymInventoryStore {
  private static activeAccountId: string | null = null;

  static setActiveAccount(accountId: string | null): void {
    this.activeAccountId = accountId?.trim() || null;
  }

  private static storageKey(accountId?: string | null): string {
    const scope = accountId === undefined ? this.activeAccountId : accountId?.trim() || null;
    return scope ? `${STORAGE_KEY}:${scope}` : STORAGE_KEY;
  }

  private static resolveArgs(
    accountOrStorage?: string | StorageLike | null,
    maybeStorage?: StorageLike | null,
  ): { accountId?: string | null; storage: StorageLike | null } {
    if (typeof accountOrStorage === "string") {
      return {
        accountId: accountOrStorage,
        storage: maybeStorage !== undefined ? maybeStorage : defaultStorage(),
      };
    }
    return {
      accountId: undefined,
      storage: accountOrStorage !== undefined ? accountOrStorage : defaultStorage(),
    };
  }

  static normalize(raw: Partial<Record<keyof GymInventory, unknown>> = {}): GymInventory {
    const rack = Array.isArray(raw.dumbbellStepsKg) ? [...new Set(raw.dumbbellStepsKg.slice(0, 60).filter((value): value is number =>
      typeof value === "number" && Number.isFinite(value) && value >= 0.25 && value <= 200))].sort((a, b) => a - b) : [];
    const stack = raw.stackStepKg;
    return {
      barWeightKg: normalizeBar(raw.barWeightKg), minPlateKg: normalizeMinPlate(raw.minPlateKg),
      ...(rack.length ? { dumbbellStepsKg: rack } : {}),
      ...(typeof stack === "number" && Number.isFinite(stack) && stack >= 0.5 && stack <= 50 ? { stackStepKg: stack } : {}),
    };
  }

  static read(
    accountOrStorage?: string | StorageLike | null,
    maybeStorage?: StorageLike | null,
  ): GymInventory {
    const { accountId, storage } = this.resolveArgs(accountOrStorage, maybeStorage);
    if (!storage) return { ...DEFAULT_GYM_INVENTORY };
    try {
      const scopedKey = this.storageKey(accountId);
      const raw =
        storage.getItem(scopedKey) ??
        (scopedKey !== STORAGE_KEY ? storage.getItem(STORAGE_KEY) : null);
      if (!raw) return { ...DEFAULT_GYM_INVENTORY };
      const parsed = JSON.parse(raw) as Partial<GymInventory>;
      return this.normalize(parsed ?? {});
    } catch {
      return { ...DEFAULT_GYM_INVENTORY };
    }
  }

  static save(
    next: GymInventory,
    accountOrStorage?: string | StorageLike | null,
    maybeStorage?: StorageLike | null,
  ): GymInventory {
    const { accountId, storage } = this.resolveArgs(accountOrStorage, maybeStorage);
    const clean = this.normalize(next);
    try {
      storage?.setItem(this.storageKey(accountId), JSON.stringify(clean));
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("tyaga:gym-inventory-change"));
      }
    } catch {
      // Ignore storage quota / private mode failures
    }
    return clean;
  }

  static allowedPlateWeights(inv: GymInventory = GymInventoryStore.read()): number[] {
    return [...new Set([...ALL_PLATES, inv.minPlateKg])].filter((w) => Number.isInteger(w / inv.minPlateKg));
  }

  static formatPlatesForBar(
    totalWeightKg: number,
    inv: GymInventory = GymInventoryStore.read(),
  ): string {
    if (totalWeightKg <= inv.barWeightKg) {
      return `Пустой гриф (${inv.barWeightKg} кг)`;
    }
    const calc = PlateLoadingCalculator.calculate(
      totalWeightKg,
      inv.barWeightKg,
      GymInventoryStore.allowedPlateWeights(inv),
    );
    if (!calc.plates.length) return `Пустой гриф (${inv.barWeightKg} кг)`;
    const counts = new Map<number, number>();
    for (const p of calc.plates) counts.set(p, (counts.get(p) ?? 0) + 1);
    const parts: string[] = [];
    for (const [w, n] of counts) {
      const wStr = String(w).replace(".", ",");
      parts.push(n > 1 ? `${n}×${wStr}` : wStr);
    }
    const remNote = calc.remainder >= 0.5 ? ` (≈${DecimalInput.format(calc.actualLoaded)} кг)` : "";
    return `На сторону: ${parts.join(" + ")} кг${remNote}`;
  }
}
