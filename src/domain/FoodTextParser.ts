// ============================================================================
// TYAGA — FoodTextParser (Zero-Deps Russian Meal, Yield & Command Parser)
// Handles:
//   - Natural Russian food text + household measures (ст.л., ч.л., стакан, пачка, шт)
//   - Raw vs cooked disambiguation & yield-factor macro toggle (N_cooked = N_raw / Y)
//   - Bodyweight ("вес 82.4"), creatine ("начал креатин"), close/incomplete day,
//     repeat ("как вчера завтрак"), recipes ("рецепт борщ: ..."), reply edits
// ============================================================================

import { addCalendarDays, isCalendarDate } from "../lib/calendar";
import { findSeedById, normalizeRuFoodQuery, searchSeedCatalog } from "../data/FoodCatalogSeed";
import type {
  BotCommandIntent,
  FoodCategory,
  MacroProfile,
  MealSlot,
  WeightState,
} from "./NutritionVerifier";

export interface YieldFactorEntry {
  readonly key: string;
  readonly defaultYield: number;
  readonly minYield: number;
  readonly maxYield: number;
  readonly drySeedId?: string;
  readonly cookedSeedId?: string;
}

/** Canonical RF/CIS yield factors (Y = m_cooked / m_raw). */
export const YIELD_FACTORS_RU: Readonly<Record<string, YieldFactorEntry>> = {
  buckwheat: { key: "buckwheat", defaultYield: 3.0, minYield: 2.5, maxYield: 3.6, drySeedId: "usda_buckwheat_dry", cookedSeedId: "usda_buckwheat_cooked" },
  rice_white: { key: "rice_white", defaultYield: 2.8, minYield: 2.65, maxYield: 3.0, drySeedId: "usda_rice_white_dry", cookedSeedId: "usda_rice_white_cooked" },
  rice_brown: { key: "rice_brown", defaultYield: 2.8, minYield: 2.6, maxYield: 3.0, drySeedId: "usda_rice_brown_dry", cookedSeedId: "usda_rice_brown_cooked" },
  oats: { key: "oats", defaultYield: 4.1, minYield: 3.5, maxYield: 5.45, drySeedId: "usda_oats_dry", cookedSeedId: "usda_oats_cooked" },
  pasta: { key: "pasta", defaultYield: 2.25, minYield: 2.1, maxYield: 2.4, drySeedId: "usda_pasta_dry", cookedSeedId: "usda_pasta_cooked" },
  barley: { key: "barley", defaultYield: 3.2, minYield: 2.8, maxYield: 3.8, drySeedId: "usda_barley_dry", cookedSeedId: "usda_barley_cooked" },
  potato_boiled: { key: "potato_boiled", defaultYield: 0.97, minYield: 0.95, maxYield: 0.99, drySeedId: "usda_potato_raw", cookedSeedId: "usda_potato_boiled" },
  potato_baked: { key: "potato_baked", defaultYield: 0.8, minYield: 0.78, maxYield: 0.85, drySeedId: "usda_potato_raw", cookedSeedId: "usda_potato_baked" },
  potato_fried: { key: "potato_fried", defaultYield: 0.68, minYield: 0.6, maxYield: 0.75 },
  chicken_breast: { key: "chicken_breast", defaultYield: 0.75, minYield: 0.72, maxYield: 0.8, drySeedId: "usda_chicken_breast_raw", cookedSeedId: "usda_chicken_breast_cooked" },
  chicken_thigh: { key: "chicken_thigh", defaultYield: 0.73, minYield: 0.68, maxYield: 0.79, drySeedId: "usda_chicken_thigh_raw", cookedSeedId: "usda_chicken_thigh_cooked" },
  beef: { key: "beef", defaultYield: 0.63, minYield: 0.6, maxYield: 0.65, drySeedId: "usda_beef_lean_raw", cookedSeedId: "usda_beef_lean_cooked" },
  beef_mince: { key: "beef_mince", defaultYield: 0.75, minYield: 0.7, maxYield: 0.81 },
  pork: { key: "pork", defaultYield: 0.72, minYield: 0.65, maxYield: 0.78 },
  fish: { key: "fish", defaultYield: 0.82, minYield: 0.78, maxYield: 0.88 },
  egg: { key: "egg", defaultYield: 0.89, minYield: 0.88, maxYield: 0.92 },
  lentils: { key: "lentils", defaultYield: 2.8, minYield: 2.7, maxYield: 3.05, drySeedId: "usda_lentils_dry", cookedSeedId: "usda_lentils_cooked" },
  beans: { key: "beans", defaultYield: 2.6, minYield: 2.5, maxYield: 2.7 },
  chickpeas: { key: "chickpeas", defaultYield: 2.3, minYield: 2.2, maxYield: 2.4 },
};

/** Default RF household measure conversions (grams). */
export const HOUSEHOLD_MEASURES_RU = {
  tbspOilG: 15,
  tbspDairyG: 20,
  tbspHoneyG: 25,
  tbspDryG: 20,
  tspOilG: 5,
  tspSugarG: 7,
  glassWaterG: 250,
  glassMilkG: 255,
  sliceBreadG: 30,
  packTvorogG: 180,
  canTunaG: 130,
  portionSideG: 200,
  portionSoupG: 300,
  eggC0G: 65,
  eggC1G: 55,
  eggC2G: 45,
} as const;

const RAW_MARKERS = /(сух|сыр(?:ой|ая|ое|ые|ого|ому|ых|ую)|до\s+варки|до\s+готовки|в\s+сухом|в\s+сыром|невар|из\s+пачк)/u;
const BOILED_MARKERS = /(вар[её]н|отвар|сварен|готов|на\s+пару|паров|каша|гарнир)/u;
const DRY_HEAT_MARKERS = /(жарен|пожар|на\s+сковород|на\s+грил|гриль|запеч|в\s+духовк|аэрогрил|туш[её]н|су-вид)/u;

export interface UserCookingPrefs {
  defaultGrainMode?: "raw_dry" | "cooked_boiled" | null;
  defaultMeatMode?: "raw_dry" | "cooked_dry_heat" | null;
}

export interface CookingStateResolution {
  state: WeightState;
  explicit: boolean;
  needsClarification: boolean;
  reason: "explicit_marker" | "user_pref" | "mass_heuristic" | "gray_zone" | "default";
}

const GRAIN_CATEGORIES = new Set<FoodCategory>(["grain_dry", "grain_cooked", "legume_dry", "legume_cooked"]);
const MEAT_CATEGORIES = new Set<FoodCategory>(["meat_fish_raw", "meat_fish_cooked"]);

/** Deterministic Russian raw-vs-cooked disambiguator (spec §2.2). */
export function resolveCookingState(
  rawText: string,
  category: FoodCategory | undefined,
  grams: number,
  userPrefs: UserCookingPrefs = {},
): CookingStateResolution {
  const norm = normalizeRuFoodQuery(rawText);

  if (RAW_MARKERS.test(norm)) {
    return { state: "raw_dry", explicit: true, needsClarification: false, reason: "explicit_marker" };
  }
  if (DRY_HEAT_MARKERS.test(norm)) {
    return { state: "cooked_dry_heat", explicit: true, needsClarification: false, reason: "explicit_marker" };
  }
  if (BOILED_MARKERS.test(norm)) {
    return { state: "cooked_boiled", explicit: true, needsClarification: false, reason: "explicit_marker" };
  }

  if (category && GRAIN_CATEGORIES.has(category)) {
    if (userPrefs.defaultGrainMode) {
      return { state: userPrefs.defaultGrainMode, explicit: false, needsClarification: false, reason: "user_pref" };
    }
    if (grams >= 150) {
      return { state: "cooked_boiled", explicit: false, needsClarification: false, reason: "mass_heuristic" };
    }
    if (grams <= 85) {
      return { state: "raw_dry", explicit: false, needsClarification: false, reason: "mass_heuristic" };
    }
    // Gray zone 86..149 g: >180 kcal error risk → ask 1 tap [Сухая] / [Варёная]
    return { state: "cooked_boiled", explicit: false, needsClarification: true, reason: "gray_zone" };
  }

  if (category && MEAT_CATEGORIES.has(category)) {
    if (/(пачк|лоток|подложк)/u.test(norm) || grams >= 400) {
      return { state: "raw_dry", explicit: false, needsClarification: false, reason: "mass_heuristic" };
    }
    if (userPrefs.defaultMeatMode) {
      return { state: userPrefs.defaultMeatMode, explicit: false, needsClarification: false, reason: "user_pref" };
    }
    return { state: "cooked_dry_heat", explicit: false, needsClarification: false, reason: "default" };
  }

  return { state: "as_packaged", explicit: false, needsClarification: false, reason: "default" };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Toggles macrosPer100g between raw and cooked via conservation of nutrients:
 *   N_cooked_100 = N_raw_100 / Y
 *   N_raw_100    = N_cooked_100 * Y
 */
export function toggleRawCookedMacros(
  macrosPer100g: MacroProfile,
  currentState: WeightState,
  yieldFactor: number,
): { nextState: WeightState; nextMacrosPer100g: MacroProfile } {
  const safeY = Number.isFinite(yieldFactor) && yieldFactor > 0.2 ? yieldFactor : 1.0;
  const goingToCooked = currentState === "raw_dry" || currentState === "as_packaged";
  const mult = goingToCooked ? 1 / safeY : safeY;
  const nextState: WeightState = goingToCooked ? "cooked_boiled" : "raw_dry";
  return {
    nextState,
    nextMacrosPer100g: {
      kcal: round1(macrosPer100g.kcal * mult),
      proteinG: round1(macrosPer100g.proteinG * mult),
      fatG: round1(macrosPer100g.fatG * mult),
      carbsG: round1(macrosPer100g.carbsG * mult),
      fiberG: round1((macrosPer100g.fiberG || 0) * mult),
      polyolsG: round1((macrosPer100g.polyolsG || 0) * mult),
      alcoholG: round1((macrosPer100g.alcoholG || 0) * mult),
    },
  };
}

export function detectMealSlot(rawText: string, localHour?: number): MealSlot {
  const norm = normalizeRuFoodQuery(rawText);
  if (/завтрак/u.test(norm)) return "breakfast";
  if (/обед/u.test(norm)) return "lunch";
  if (/ужин/u.test(norm)) return "dinner";
  if (/(до тренировк|перед тренировк|предтрен)/u.test(norm)) return "pre_workout";
  if (/(после тренировк|после зала)/u.test(norm)) return "post_workout";
  if (/перекус/u.test(norm)) return "snack";
  if (localHour !== undefined) {
    if (localHour >= 5 && localHour < 11) return "breakfast";
    if (localHour >= 11 && localHour < 16) return "lunch";
    if (localHour >= 16 && localHour < 22) return "dinner";
    return "snack";
  }
  return "other";
}

function parseDateHint(norm: string, todayIso: string): string | undefined {
  if (/позавчер/u.test(norm)) return addCalendarDays(todayIso, -2);
  if (/вчер/u.test(norm)) return addCalendarDays(todayIso, -1);
  const dm = norm.match(/\b(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?\b/);
  if (dm) {
    const day = dm[1].padStart(2, "0");
    const month = dm[2].padStart(2, "0");
    const year = dm[3] ? (dm[3].length === 2 ? `20${dm[3]}` : dm[3]) : todayIso.slice(0, 4);
    const iso = `${year}-${month}-${day}`;
    if (isCalendarDate(iso)) return iso;
  }
  return undefined;
}

/** Classifies a raw Telegram message into a deterministic command intent (0 LLM tokens). */
export function parseBotMessage(rawText: string, todayIso: string): BotCommandIntent {
  const trimmed = rawText.trim();
  const norm = normalizeRuFoodQuery(trimmed);

  // /start lnk_<token>
  const startMatch = trimmed.match(/^\/start\s+lnk_([A-Za-z0-9_-]{20,60})$/);
  if (startMatch) {
    return { kind: "link_account", rawToken: startMatch[1] };
  }

  // Bodyweight entry: "вес 82.4", "82,4", "82.4 кг натощак"
  const bwMatch = norm.match(/^(?:вес\s*)?(\d{2,3}(?:\.\d{1,2})?)(?:\s*кг)?(?:\s+(.+))?$/u);
  if (bwMatch) {
    const kg = Number(bwMatch[1]);
    const tail = (bwMatch[2] ?? "").trim();
    const looksLikeWeight =
      /^вес\b/u.test(norm) ||
      tail === "" ||
      /^(кг|утром|натощак|после|вечером)/u.test(tail);
    if (looksLikeWeight && kg >= 30 && kg <= 250) {
      return {
        kind: "log_body_weight",
        weightKg: Math.round(kg * 100) / 100,
        note: tail && tail !== "кг" ? tail.slice(0, 200) : undefined,
        logDate: parseDateHint(norm, todayIso) ?? todayIso,
      };
    }
  }

  // Creatine start / stop
  if (/(начал|пью|принимаю|запускаю)\s+(пить\s+)?креатин/u.test(norm)) {
    return { kind: "creatine_event", action: "start", effectiveDate: parseDateHint(norm, todayIso) ?? todayIso };
  }
  if (/(перестал|закончил|бросил|отменил)\s+(пить\s+)?креатин/u.test(norm)) {
    return { kind: "creatine_event", action: "stop", effectiveDate: parseDateHint(norm, todayIso) ?? todayIso };
  }

  // Day close / incomplete markers
  if (/(на сегодня вс[е]|закрой день|закрыть день|больше не ем)/u.test(norm)) {
    return { kind: "close_day", logDate: parseDateHint(norm, todayIso) ?? todayIso, markIncomplete: false };
  }
  if (/(считал не вс[е]|неполный день|забыл остальное|не вс[е] записал)/u.test(norm)) {
    return { kind: "close_day", logDate: parseDateHint(norm, todayIso) ?? todayIso, markIncomplete: true };
  }

  // Repeat yesterday's meal / day
  if (/^(как вчера|повтори(?:ть)? вчера(?:шний)?)/u.test(norm)) {
    const slot = /завтрак/u.test(norm)
      ? "breakfast"
      : /обед/u.test(norm)
        ? "lunch"
        : /ужин/u.test(norm)
          ? "dinner"
          : undefined;
    return { kind: "repeat_meal", sourceDate: addCalendarDays(todayIso, -1), mealSlot: slot };
  }

  return {
    kind: "log_food",
    rawText: trimmed,
    targetDateHint: parseDateHint(norm, todayIso) ?? "today",
    mealSlotHint: detectMealSlot(norm),
  };
}

export interface ParsedFoodSegment {
  rawSegment: string;
  query: string;
  grams: number | null;
  unitLabel: string | null;
  quantityCount: number;
  weightStateHint: WeightState | null;
  dateIso: string;
  mealSlot: MealSlot;
}

/** Splits natural Russian food text into items and resolves household measures. */
export function splitFoodSegments(
  rawText: string,
  todayIso: string,
  localHour?: number,
): ParsedFoodSegment[] {
  const normFull = normalizeRuFoodQuery(rawText);
  const dateIso = parseDateHint(normFull, todayIso) ?? todayIso;
  const mealSlot = detectMealSlot(normFull, localHour);

  // Strip leading date/meal preamble
  const cleaned = normFull
    .replace(/^(вчера|позавчера)(\s+вечером|\s+утром|\s+днем)?\s+/u, "")
    .replace(/^(забыл\s+записать|добавь|запиши)\s+/u, "")
    .replace(/^(завтрак|обед|ужин|перекус)\s*[:,-]?\s*/u, "")
    .trim();

  const parts = cleaned
    .split(/(?:\s*,\s*|\s*\+\s*|\n+|\s+и\s+)/u)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);

  const out: ParsedFoodSegment[] = [];
  for (const part of parts) {
    let query = part;
    let grams: number | null = null;
    let unitLabel: string | null = null;
    let quantityCount = 1;

    // 1. Explicit grams / ml: "200г", "200 г", "300 мл" (no ASCII \b since JS \b fails on Cyrillic)
    const gMatch = part.match(/(\d+(?:\.\d+)?)\s*(?:г|гр|грамм\p{L}*|мл|миллилитр\p{L}*)(?=$|[\s,.])/u);
    if (gMatch) {
      grams = Number(gMatch[1]);
      unitLabel = /мл/u.test(gMatch[0]) ? "мл" : "г";
      query = part.replace(gMatch[0], " ").replace(/\s+/g, " ").trim();
    } else if (/(\d+(?:\.\d+)?)?\s*ст\.?\s*л\.?(?=$|[\s,.])/u.test(part)) {
      const m = part.match(/(\d+(?:\.\d+)?)?\s*ст\.?\s*л\.?(?=$|[\s,.])/u)!;
      const cnt = m[1] ? Number(m[1]) : 1;
      quantityCount = cnt;
      unitLabel = "ст.л.";
      query = part.replace(m[0], " ").replace(/\s+/g, " ").trim();
      if (/масл/u.test(query)) grams = cnt * HOUSEHOLD_MEASURES_RU.tbspOilG;
      else if (/(сметан|майонез|соус)/u.test(query)) grams = cnt * HOUSEHOLD_MEASURES_RU.tbspDairyG;
      else if (/мед/u.test(query)) grams = cnt * HOUSEHOLD_MEASURES_RU.tbspHoneyG;
      else grams = cnt * HOUSEHOLD_MEASURES_RU.tbspDryG;
    } else if (/(\d+(?:\.\d+)?)?\s*ч\.?\s*л\.?(?=$|[\s,.])/u.test(part)) {
      const m = part.match(/(\d+(?:\.\d+)?)?\s*ч\.?\s*л\.?(?=$|[\s,.])/u)!;
      const cnt = m[1] ? Number(m[1]) : 1;
      quantityCount = cnt;
      unitLabel = "ч.л.";
      query = part.replace(m[0], " ").replace(/\s+/g, " ").trim();
      grams = /масл/u.test(query) ? cnt * HOUSEHOLD_MEASURES_RU.tspOilG : cnt * HOUSEHOLD_MEASURES_RU.tspSugarG;
    } else if (/(\d+(?:\.\d+)?)?\s*стакан\p{L}*(?=$|[\s,.])/u.test(part)) {
      const m = part.match(/(\d+(?:\.\d+)?)?\s*стакан\p{L}*(?=$|[\s,.])/u)!;
      const cnt = m[1] ? Number(m[1]) : 1;
      quantityCount = cnt;
      unitLabel = "стакан";
      query = part.replace(m[0], " ").replace(/\s+/g, " ").trim();
      grams = /(молок|кефир|ряженк|йогурт)/u.test(query)
        ? cnt * HOUSEHOLD_MEASURES_RU.glassMilkG
        : cnt * HOUSEHOLD_MEASURES_RU.glassWaterG;
    } else if (/(\d+(?:\.\d+)?)?\s*(пачк\p{L}*|упаковк\p{L}*)(?=$|[\s,.])/u.test(part)) {
      const m = part.match(/(\d+(?:\.\d+)?)?\s*(пачк\p{L}*|упаковк\p{L}*)(?=$|[\s,.])/u)!;
      const cnt = m[1] ? Number(m[1]) : 1;
      quantityCount = cnt;
      unitLabel = "пачка";
      query = part.replace(m[0], " ").replace(/\s+/g, " ").trim();
      const seed = searchSeedCatalog(query, 1)[0];
      grams = cnt * (seed?.defaultPackageGrams ?? HOUSEHOLD_MEASURES_RU.packTvorogG);
    } else if (/(\d+(?:\.\d+)?)?\s*(банк\p{L}*)(?=$|[\s,.])/u.test(part)) {
      const m = part.match(/(\d+(?:\.\d+)?)?\s*(банк\p{L}*)(?=$|[\s,.])/u)!;
      const cnt = m[1] ? Number(m[1]) : 1;
      quantityCount = cnt;
      unitLabel = "банка";
      query = part.replace(m[0], " ").replace(/\s+/g, " ").trim();
      const seed = searchSeedCatalog(query, 1)[0];
      grams = cnt * (seed?.defaultPackageGrams ?? HOUSEHOLD_MEASURES_RU.canTunaG);
    } else if (/(\d+(?:\.\d+)?)?\s*(куск\p{L}*|кусоч\p{L}*|ломтик\p{L}*)(?=$|[\s,.])/u.test(part)) {
      const m = part.match(/(\d+(?:\.\d+)?)?\s*(куск\p{L}*|кусоч\p{L}*|ломтик\p{L}*)(?=$|[\s,.])/u)!;
      const cnt = m[1] ? Number(m[1]) : 1;
      quantityCount = cnt;
      unitLabel = "кусок";
      query = part.replace(m[0], " ").replace(/\s+/g, " ").trim();
      grams = cnt * HOUSEHOLD_MEASURES_RU.sliceBreadG;
    } else if (/(\d+(?:\.\d+)?)\s*(?:шт\.?(?=$|\s)|)\s*(\p{L}.*)/u.test(part)) {
      const m = part.match(/^(\d+(?:\.\d+)?)\s*(?:шт\.?\s+)?(\p{L}.*)/u);
      if (m) {
        const cnt = Number(m[1]);
        if (cnt > 0 && cnt <= 25) {
          quantityCount = cnt;
          unitLabel = "шт";
          query = m[2].trim();
          const seedHit = searchSeedCatalog(query, 1)[0];
          const seedObj = seedHit ? findSeedById(seedHit.refId) : null;
          if (/яйц/u.test(query)) {
            const eggG = /с0/u.test(query)
              ? HOUSEHOLD_MEASURES_RU.eggC0G
              : /с2/u.test(query)
                ? HOUSEHOLD_MEASURES_RU.eggC2G
                : HOUSEHOLD_MEASURES_RU.eggC1G;
            grams = cnt * eggG;
          } else if (seedObj?.unitGrams) {
            grams = cnt * seedObj.unitGrams;
          }
        }
      }
    }

    // Fallback default package/portion weight for single-word lookups like "шаурма"
    if (grams === null) {
      const seedHit = searchSeedCatalog(query, 1)[0];
      const seedObj = seedHit ? findSeedById(seedHit.refId) : null;
      if (seedObj?.unitGrams) {
        grams = seedObj.unitGrams;
        unitLabel = "порция";
      } else if (seedObj?.defaultPackageGrams && seedHit.category === "dairy") {
        grams = seedObj.defaultPackageGrams;
        unitLabel = "упаковка";
      } else if (/суп|борщ/u.test(query)) {
        grams = HOUSEHOLD_MEASURES_RU.portionSoupG;
        unitLabel = "порция";
      }
    }

    const weightStateHint: WeightState | null = RAW_MARKERS.test(part)
      ? "raw_dry"
      : DRY_HEAT_MARKERS.test(part)
        ? "cooked_dry_heat"
        : BOILED_MARKERS.test(part)
          ? "cooked_boiled"
          : null;

    if (query.length >= 2) {
      out.push({
        rawSegment: part,
        query,
        grams: grams !== null ? Math.round(grams * 10) / 10 : null,
        unitLabel,
        quantityCount,
        weightStateHint,
        dateIso,
        mealSlot,
      });
    }
  }
  return out;
}

export type ReplyEditAction =
  | { kind: "remove_sauce" }
  | { kind: "set_weight"; grams: number }
  | { kind: "replace_weight"; fromGrams: number; toGrams: number }
  | { kind: "toggle_raw_cooked" }
  | { kind: "delete" }
  | { kind: "add_text"; text: string }
  | { kind: "unknown"; text: string };

/** Parses deterministic reply edits ("без соуса", "не 200 а 120", "250г", "добавь яйцо"). */
export function parseReplyEditInstruction(rawText: string): ReplyEditAction {
  const norm = normalizeRuFoodQuery(rawText);
  if (/^(удал|отмен|убери вс[е])/u.test(norm)) return { kind: "delete" };
  if (/без\s+(соус|масл|майонез|заправк)/u.test(norm)) return { kind: "remove_sauce" };
  if (/(сыр|готов|вар[её]н|сух)/u.test(norm) && !/\d/.test(norm)) return { kind: "toggle_raw_cooked" };

  const repl = norm.match(/не\s+(\d+(?:\.\d+)?)\s*(?:г|гр)?\s*(?:а|,)?\s*(\d+(?:\.\d+)?)\s*(?:г|гр)?/u);
  if (repl) {
    return { kind: "replace_weight", fromGrams: Number(repl[1]), toGrams: Number(repl[2]) };
  }
  const setW = norm.match(/^(\d+(?:\.\d+)?)\s*(?:г|гр|мл)?$/u);
  if (setW) {
    return { kind: "set_weight", grams: Number(setW[1]) };
  }
  const add = norm.match(/^(?:добавь|еще|плюс|\+)\s+(.+)/u);
  if (add) {
    return { kind: "add_text", text: add[1].trim() };
  }
  return { kind: "unknown", text: rawText.trim() };
}

export interface RecipeIngredientInput {
  name: string;
  grams: number;
  macrosPer100g: MacroProfile;
}

export interface ComputedRecipe {
  totalRawGrams: number;
  cookedWeightGrams: number | null;
  servingsCount: number | null;
  yieldRatio: number | null;
  yieldWarning: boolean;
  totalMacros: MacroProfile;
  per100gCooked: MacroProfile | null;
  perServing: MacroProfile | null;
}

/** Computes "pot/pan" multi-serving recipe macros with NUT-12 yield check [0.35, 5.50]. */
export function computeRecipeMacros(
  ingredients: readonly RecipeIngredientInput[],
  cookedWeightGrams?: number | null,
  servingsCount?: number | null,
): ComputedRecipe {
  let totalRawGrams = 0;
  const totalMacros: MacroProfile = {
    kcal: 0,
    proteinG: 0,
    fatG: 0,
    carbsG: 0,
    fiberG: 0,
    polyolsG: 0,
    alcoholG: 0,
  };
  for (const ing of ingredients) {
    if (ing.grams <= 0) continue;
    totalRawGrams += ing.grams;
    const f = ing.grams / 100;
    totalMacros.kcal += ing.macrosPer100g.kcal * f;
    totalMacros.proteinG += ing.macrosPer100g.proteinG * f;
    totalMacros.fatG += ing.macrosPer100g.fatG * f;
    totalMacros.carbsG += ing.macrosPer100g.carbsG * f;
    totalMacros.fiberG += (ing.macrosPer100g.fiberG || 0) * f;
    totalMacros.polyolsG += (ing.macrosPer100g.polyolsG || 0) * f;
    totalMacros.alcoholG += (ing.macrosPer100g.alcoholG || 0) * f;
  }

  const r = (m: MacroProfile): MacroProfile => ({
    kcal: round1(m.kcal),
    proteinG: round1(m.proteinG),
    fatG: round1(m.fatG),
    carbsG: round1(m.carbsG),
    fiberG: round1(m.fiberG),
    polyolsG: round1(m.polyolsG),
    alcoholG: round1(m.alcoholG),
  });
  const scale = (m: MacroProfile, mult: number): MacroProfile =>
    r({
      kcal: m.kcal * mult,
      proteinG: m.proteinG * mult,
      fatG: m.fatG * mult,
      carbsG: m.carbsG * mult,
      fiberG: m.fiberG * mult,
      polyolsG: m.polyolsG * mult,
      alcoholG: m.alcoholG * mult,
    });

  const hasCooked =
    cookedWeightGrams !== undefined && cookedWeightGrams !== null && cookedWeightGrams > 0;
  const hasServings =
    servingsCount !== undefined && servingsCount !== null && servingsCount > 0;
  const yieldRatio =
    hasCooked && totalRawGrams > 0 ? Math.round((cookedWeightGrams / totalRawGrams) * 100) / 100 : null;
  const yieldWarning = yieldRatio !== null && (yieldRatio < 0.35 || yieldRatio > 5.5);

  return {
    totalRawGrams: round1(totalRawGrams),
    cookedWeightGrams: hasCooked ? round1(cookedWeightGrams) : null,
    servingsCount: hasServings ? round1(servingsCount) : null,
    yieldRatio,
    yieldWarning,
    totalMacros: r(totalMacros),
    per100gCooked: hasCooked ? scale(totalMacros, 100 / cookedWeightGrams) : null,
    perServing: hasServings ? scale(totalMacros, 1 / servingsCount) : null,
  };
}
