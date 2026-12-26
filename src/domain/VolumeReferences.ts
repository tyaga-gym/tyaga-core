import { MUSCLES, type Muscle } from "../data/muscles";

export const VOLUME_REFERENCE_KEYS = ["mv", "mev", "mavLow", "mavHigh", "mrv"] as const;
export type VolumeReference = Record<(typeof VOLUME_REFERENCE_KEYS)[number], number>;
export type VolumeReferenceOverrides = Partial<Record<Muscle, VolumeReference>>;

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const same = (a: VolumeReference, b: VolumeReference) => VOLUME_REFERENCE_KEYS.every((key) => a[key] === b[key]);
const copy = ({ mv, mev, mavLow, mavHigh, mrv }: VolumeReference): VolumeReference => ({ mv, mev, mavLow, mavHigh, mrv });

/** Optional sport reference lines for fractional volume. They never define a direct-set goal. */
export class VolumeReferences {
  private static rowError(row: unknown): string | null {
    if (!record(row) || Object.keys(row).length !== VOLUME_REFERENCE_KEYS.length ||
      !VOLUME_REFERENCE_KEYS.every((key) => Object.hasOwn(row, key))) {
      return "укажи все пять ориентиров: MV, MEV, границы MAV и MRV";
    }
    let previous = 0;
    for (const key of VOLUME_REFERENCE_KEYS) {
      const n = row[key];
      // Set-equivalents are counted in halves. No population or sport maximum is imposed.
      if (typeof n !== "number" || n < 0 || !Number.isSafeInteger(n * 2)) {
        return "введи неотрицательные числа с шагом 0,5 подхода";
      }
      if (n < previous) return "соблюдай порядок MV ≤ MEV ≤ MAV от ≤ MAV до ≤ MRV";
      previous = n;
    }
    return null;
  }

  static resolve(muscle: Muscle, overrides?: VolumeReferenceOverrides): VolumeReference {
    const row = overrides?.[muscle];
    // Old accounts and malformed cached rows do not break analysis. Saving uses strict validation below.
    return copy(row && this.rowError(row) === null ? row : MUSCLES.find((zone) => zone.id === muscle)!);
  }

  static validationMessage(value: unknown): string | null {
    if (value === undefined) return null;
    if (!record(value) || Object.keys(value).some((key) => !MUSCLES.some((zone) => zone.id === key))) {
      return "Некорректная группа в ориентирах объёма";
    }
    for (const zone of MUSCLES) {
      if (!Object.hasOwn(value, zone.id)) continue;
      const error = this.rowError(value[zone.id]);
      if (error) return `${zone.name}: ${error}.`;
    }
    return null;
  }

  /** Stable representation for storage: only actual overrides, in catalog/field order. */
  static parse(value: unknown): VolumeReferenceOverrides | undefined {
    const error = this.validationMessage(value);
    if (error) throw new RangeError(error);
    const source = value as VolumeReferenceOverrides | undefined;
    const result: VolumeReferenceOverrides = {};
    for (const zone of MUSCLES) {
      const row = source?.[zone.id];
      if (row && !same(zone, row)) result[zone.id] = copy(row);
    }
    return Object.keys(result).length ? result : undefined;
  }

  /** Edit one settings draft row; allow intermediate invalid input, but never silently sort it. */
  static withDraftRow(overrides: VolumeReferenceOverrides | undefined, muscle: Muscle, row?: VolumeReference): VolumeReferenceOverrides | undefined {
    const next = { ...overrides };
    if (!row || same(row, this.resolve(muscle))) delete next[muscle];
    else next[muscle] = copy(row);
    return Object.keys(next).length ? next : undefined;
  }
}
