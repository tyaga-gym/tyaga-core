import { isCalendarDate } from "../lib/calendar";

export type BodyMeasurementField =
  | "waistCm"
  | "chestCm"
  | "armCm"
  | "thighCm"
  | "hipsCm"
  | "neckCm";

export const MEASUREMENT_FIELDS: ReadonlyArray<{
  key: BodyMeasurementField;
  label: string;
}> = [
  { key: "waistCm", label: "Талия" },
  { key: "chestCm", label: "Грудь" },
  { key: "armCm", label: "Рука" },
  { key: "thighCm", label: "Бедро" },
  { key: "hipsCm", label: "Бёдра" },
  { key: "neckCm", label: "Шея" },
];

export interface BodyMeasurementEntry {
  date: string;
  waistCm?: number;
  chestCm?: number;
  armCm?: number;
  thighCm?: number;
  hipsCm?: number;
  neckCm?: number;
  note?: string;
}

export interface BodyMeasurementDelta {
  latest: number;
  previous: number;
  delta: number;
  latestDate: string;
}

const STORAGE_PREFIX = "tyaga-body-measurements-v1";
const MIN_CM = 15;
const MAX_CM = 220;
const MAX_ENTRIES = 365;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function normalizeCm(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  const num = typeof raw === "number" ? raw : Number(String(raw).trim().replace(",", "."));
  if (!Number.isFinite(num) || num < MIN_CM || num > MAX_CM) return undefined;
  return round1(num);
}

/**
 * Account-scoped body circumference measurements (cm): waist, chest, arm, thigh, hips, neck.
 * Stored per account and synchronized through UserPreferences + full JSON backups.
 */
export class BodyMeasurementsStore {
  static key(accountId: string): string {
    return `${STORAGE_PREFIX}:${accountId}`;
  }

  static parseCm(raw: string, label = "Замер"): number | undefined {
    const cleaned = raw.trim().replace(",", ".");
    if (!cleaned) return undefined;
    const num = Number(cleaned);
    if (!Number.isFinite(num) || num < MIN_CM || num > MAX_CM) {
      throw new Error(`${label}: введи число от ${MIN_CM} до ${MAX_CM} см.`);
    }
    return round1(num);
  }

  static normalizeList(raw: unknown): BodyMeasurementEntry[] {
    if (!Array.isArray(raw)) return [];
    const byDate = new Map<string, BodyMeasurementEntry>();
    for (const item of raw) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const v = item as Record<string, unknown>;
      if (typeof v.date !== "string" || !isCalendarDate(v.date)) continue;
      const next: BodyMeasurementEntry = { date: v.date };
      let hasValue = false;
      for (const field of MEASUREMENT_FIELDS) {
        const cm = normalizeCm(v[field.key]);
        if (cm !== undefined) {
          next[field.key] = cm;
          hasValue = true;
        }
      }
      if (!hasValue) continue;
      if (typeof v.note === "string" && v.note.trim()) {
        next.note = v.note.trim().slice(0, 140);
      }
      byDate.set(v.date, next);
    }
    return [...byDate.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-MAX_ENTRIES);
  }

  static read(accountId: string, storage: StorageLike | null = defaultStorage()): BodyMeasurementEntry[] {
    if (!storage) return [];
    try {
      const raw = storage.getItem(this.key(accountId));
      if (!raw) return [];
      return this.normalizeList(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  static save(
    accountId: string,
    entries: BodyMeasurementEntry[],
    storage: StorageLike | null = defaultStorage(),
  ): BodyMeasurementEntry[] {
    const clean = this.normalizeList(entries);
    try {
      storage?.setItem(this.key(accountId), JSON.stringify(clean));
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("tyaga:body-measurements-change"));
      }
    } catch {
      // Ignore storage quota or private mode failures
    }
    return clean;
  }

  static upsert(
    accountId: string,
    entry: BodyMeasurementEntry,
    storage: StorageLike | null = defaultStorage(),
  ): BodyMeasurementEntry[] {
    const normalized = this.normalizeList([entry]);
    if (!normalized.length) {
      throw new Error("Укажи хотя бы один замер тела в сантиметрах.");
    }
    const existing = this.read(accountId, storage).filter((e) => e.date !== normalized[0].date);
    return this.save(accountId, [...existing, normalized[0]], storage);
  }

  static remove(
    accountId: string,
    date: string,
    storage: StorageLike | null = defaultStorage(),
  ): BodyMeasurementEntry[] {
    const next = this.read(accountId, storage).filter((e) => e.date !== date);
    return this.save(accountId, next, storage);
  }

  static delta(
    entries: readonly BodyMeasurementEntry[],
    field: BodyMeasurementField,
  ): BodyMeasurementDelta | null {
    const withField = entries.filter((e) => typeof e[field] === "number");
    if (!withField.length) return null;
    const latest = withField[withField.length - 1];
    const previous = withField.length >= 2 ? withField[withField.length - 2] : latest;
    const latestVal = latest[field]!;
    const prevVal = previous[field]!;
    return {
      latest: latestVal,
      previous: prevVal,
      delta: round1(latestVal - prevVal),
      latestDate: latest.date,
    };
  }
}
