import { ROW_GRIPS } from "./RegionalVolume";
import { entrySpec } from "../lib/catalog";
import { isCalendarDate } from "../lib/calendar";
import { makeSets } from "../lib/model";
import type { Routine } from "../lib/types";
import { TrainingProgram } from "./TrainingProgram";

// Editable double-progression templates. Not a new Laid version: no TM, wave or imported weights.
type Movement = {
  id: string; sets: number; min: number; max: number;
  grip?: string; pair?: string; optional?: boolean;
};
type Day = { name: string; movements: Movement[] };
type Schedule = readonly (Day | null)[];
const movement = (id: string, sets: number, min: number, max: number, options?: Partial<Pick<Movement, "grip" | "pair" | "optional">>): Movement =>
  ({ id, sets, min, max, ...options });
const day = (name: string, ...movements: Movement[]): Day => ({ name, movements });
const pair = (key: string, ...items: Movement[]) => items.map((item) => ({ ...item, pair: key }));
const bench = movement("bench", 4, 4, 6);
const squat = movement("squat", 4, 5, 8);
const trap = movement("trap-bar-deadlift", 3, 4, 6);
const hack = movement("hack-squat", 3, 8, 12);
const split = movement("bulgarian-split-squat", 2, 8, 10);
const hinge = movement("rdl", 3, 8, 10);
const extension = movement("leg-extension", 3, 10, 15);
const curl = movement("legcurl-seated", 3, 10, 14);
const calves = movement("calf-standing-machine", 3, 10, 15, { optional: true });
const calfPress = movement("calf-legpress", 4, 12, 15, { optional: true });
const abs = movement("cable-crunch", 3, 10, 15, { optional: true });
const legRaise = movement("hanging-leg-raise", 3, 10, 15, { optional: true });
const incline = movement("incline-db", 3, 8, 12);
const ohp = movement("ohp-bar", 4, 5, 8);
const dips = movement("dip-weighted", 3, 8, 12);
const lateral = movement("lateral", 3, 12, 15);
const cable = movement("lateral-cable-single", 3, 12, 15);
const overhead = movement("extension-overhead-cable", 3, 10, 14);
const pushdown = movement("extension-v-pushdown", 3, 10, 15);
const pullup = movement("pullup-weighted", 3, 6, 10);
const pulldown = movement("lat-pulldown", 3, 8, 12);
const closeRow = movement("row-chest-supported", 3, 8, 12, { grip: ROW_GRIPS.close });
const wideRow = movement("row-chest-supported", 3, 8, 12, { grip: ROW_GRIPS.wide });
const rear = movement("rear-delt-fly", 3, 12, 15);
const preacher = movement("curl-preacher-ez", 3, 8, 12);
const inclineCurl = movement("curl-incline-db", 3, 10, 14);

export const ADAPTIVE = {
  Balanced: [
    day("Верх", bench, closeRow, incline, pulldown, cable, overhead),
    day("Низ А", squat, hinge, extension, curl, calves, abs),
    null,
    day("Жимы", movement("bench", 3, 8, 10), movement("ohp-bar", 3, 6, 10), dips, { ...lateral, sets: 4 }, pushdown),
    day("Тяги", { ...pullup, sets: 4 }, wideRow, rear, preacher, inclineCurl),
    day("Низ Б", trap, hack, split, { ...extension, sets: 2 }, { ...curl, sets: 2 }, calfPress, legRaise),
    null,
  ],
  Express: [
    day("Верх А", bench, pullup, ...pair("А", incline, wideRow), ...pair("Б", cable, preacher)),
    day("Низ А", squat, hinge, ...pair("А", extension, curl), ...pair("Б", calves, abs)),
    null,
    day("Верх Б", ohp, closeRow, ...pair("А", dips, rear), ...pair("Б", overhead, inclineCurl)),
    day("Низ Б", trap, hack, split, ...pair("А", curl, calfPress), legRaise),
    null, null,
  ],
  Classic: [
    day("Ноги А", squat, hack, extension, curl, { ...calves, sets: 4 }),
    day("Жимы А", bench, incline, movement("pec-deck-fly", 3, 10, 15), cable, overhead),
    day("Тяги А", trap, pullup, closeRow, { ...rear, sets: 4 }, preacher),
    null,
    day("Ноги Б", movement("squat", 3, 8, 10), hinge, split, extension, curl, { ...calfPress, sets: 3 }),
    day("Жимы Б", ohp, dips, lateral, pushdown, abs),
    day("Тяги Б", { ...wideRow, sets: 4 }, pulldown, movement("facepull-er", 2, 15, 20),
      { ...inclineCurl, sets: 2 }, movement("hammer-seated", 2, 10, 14), legRaise),
    null,
  ],
} satisfies Record<string, Schedule>;
export type AdaptiveVariant = keyof typeof ADAPTIVE;

/** Preview and persistence use the same filtered movements, including superset membership. */
export function adaptiveDays(variant: AdaptiveVariant, extras: boolean) {
  return ADAPTIVE[variant].map((item, index) => {
    if (!item) return null;
    const selected = item.movements.filter((m) => extras || !m.optional);
    const movements = selected.map((m) => m.pair && !selected.some((other) => m !== other && m.pair === other.pair)
      ? { ...m, pair: undefined } : m);
    return { name: `${variant} · ${item.name}`, index, movements, sets: movements.reduce((n, m) => n + m.sets, 0) };
  });
}

type PlanDay = NonNullable<ReturnType<typeof adaptiveDays>[number]>;
export function adaptiveRoutine(variant: AdaptiveVariant, plan: PlanDay, schedule: boolean, start: string): Routine {
  const rolling = variant === "Classic" && schedule;
  if (rolling && !isCalendarDate(start)) throw new Error("Укажи дату начала цикла");
  return {
    ...TrainingProgram.empty(),
    name: plan.name,
    notes: [
      "Оставляй 1–3 повтора в запасе. Сначала добавляй повторы в диапазоне, затем вес.",
      variant === "Express" ? "Чередуй упражнения суперсета. Если подходы закончились не одновременно, заверши оставшиеся отдельно." : "",
      ...plan.movements.flatMap((m) => m.grip ? [`Тяга с упором: ${m.grip.toLowerCase()}.`] : []),
    ].filter(Boolean).join("\n"),
    days: schedule && !rolling ? [plan.index] : [],
    ...(rolling ? { eightDayCycle: { start, day: plan.index + 1 } } : {}),
    historyScope: "routine",
    progression: "double",
    restSeconds: 180,
    exercises: plan.movements.map((m) => ({
      ...entrySpec(m.id), repMin: m.min, repMax: m.max,
      sets: makeSets(m.sets, 0, m.min, null),
      ...(m.grip ? { execution: { grip: m.grip } } : {}),
      ...(m.pair ? { supersetId: `${variant}-${plan.index}-${m.pair}` } : {}),
    })),
  };
}
