import { fmt } from "../lib/model";
import { quantity } from "../lib/quantity";

/**
 * How a tonnage figure is shown. A session with no countable free-weight work
 * (a literal import with an unknown weight rule, machines, bodyweight) has no
 * tonnage: that is "—" with a reason, never "0 т" — a zero reads as "you did
 * nothing", and it is also the wrong number to compare with.
 */
export class VolumeLabel {
  static readonly NONE = "—";
  /** "3,4 т", "480 кг" when it would round to 0,0 т, or "—" when there is none. */
  static short(kg: number) {
    if (!(kg > 0)) return this.NONE;
    const tons = Math.round(kg / 100) / 10;
    return tons > 0 ? `${fmt(tons)} т` : `${fmt(Math.round(kg))} кг`;
  }
  /** Keep recorded kilogram precision in the readout, not the rounded tonnage of a chart label. */
  static kilograms(kg: number) {
    return kg > 0 ? `${kg.toLocaleString("ru-RU", { maximumFractionDigits: 3 })} кг` : this.NONE;
  }
  /** Why there is no number. */
  static reason(omittedSets: number) {
    return omittedSets > 0
      ? "Вес записан без правила: из файла не ясно, считать ли гриф. Подходы на тренажёре и с весом тела в тоннаж не входят."
      : "Нет подходов со свободным весом";
  }
  /** Machine work is excluded by design; only unclassified sets have an unknown rule. */
  static overviewCaption(kg: number, unknownSets: number) {
    const unknown = unknownSets > 0
      ? quantity(unknownSets, "подход", "подхода", "подходов") + " без правила веса"
      : "";
    if (kg > 0) return unknown ? "Свободные веса · " + unknown : "Свободные веса";
    return unknown || "Нет учтённых подходов со свободным весом";
  }
  /** A short visible caption for rows, empty when a number is shown. */
  static caption(kg: number, omittedSets: number) {
    return kg > 0 ? "" : omittedSets > 0 ? "тоннаж не считается" : "";
  }
}
