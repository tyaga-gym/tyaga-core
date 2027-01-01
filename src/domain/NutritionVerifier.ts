// ============================================================================
// TYAGA — NutritionVerifier (Deterministic, Zero-Deps, Fixed-Point Ready)
// Mirrors BiomechanicalVerifier INV-01..15 for food & macro validation:
//   NUT-01..NUT-14 enforcing TR CU 022/2011 Atwater rounding, polyols/fiber,
//   mass conservation, kJ auto-conversion, GS1 check digit, yield corridor,
//   hidden fats audit, and canonical source error profiles (CV%, rho_intra).
// ============================================================================

export type MealSlot =
  | "breakfast"
  | "lunch"
  | "dinner"
  | "snack"
  | "pre_workout"
  | "post_workout"
  | "other";

export type WeightState =
  | "raw_dry"
  | "cooked_boiled"
  | "cooked_dry_heat"
  | "as_packaged";

export type NutritionSourceType =
  | "verified_barcode"
  | "weighed_db"
  | "label_ocr"
  | "homemade_recipe"
  | "quick_manual_kcal"
  | "text_portion_est"
  | "photo_plate_clarified"
  | "photo_plate"
  | "llm_fallback_est";

export type InputChannel =
  | "telegram_text"
  | "telegram_voice"
  | "telegram_photo"
  | "telegram_barcode"
  | "app"
  | "mini_app"
  | "import";

export type DayCompletionStatus =
  | "open"
  | "closed_explicit"
  | "closed_auto"
  | "incomplete_explicit"
  | "incomplete_auto";

export type FoodCategory =
  | "grain_dry"
  | "grain_cooked"
  | "meat_fish_raw"
  | "meat_fish_cooked"
  | "dairy"
  | "egg"
  | "fruit_veg"
  | "legume_dry"
  | "legume_cooked"
  | "oil_fat"
  | "sauce"
  | "nuts_chocolate"
  | "bar"
  | "dessert"
  | "low_carb"
  | "beverage_low_fat"
  | "beverage"
  | "bread_bakery"
  | "prepared_dish"
  | "other";

export interface MacroProfile {
  kcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
  fiberG: number;
  polyolsG: number;
  alcoholG: number;
}

export interface FoodEntry {
  id: string;
  userId: string;
  logDate: string; // YYYY-MM-DD
  mealSlot: MealSlot;
  localTimeHhmm: string | null;
  tzOffsetMin: number;
  foodRefType: "catalog" | "off_cache" | "user_food" | "user_recipe" | "ad_hoc";
  foodRefId: string | null;
  displayName: string;
  grams: number;
  weightState: WeightState;
  yieldFactorApplied: number;
  macros: MacroProfile;
  sourceType: NutritionSourceType;
  confidence: number;
  sigmaKcal: number;
  rhoIntra: number;
  inputChannel: InputChannel;
  entryKind: "item" | "legacy_manual_total" | "manual_adjustment";
  telegramChatId: number | null;
  telegramMessageId: number | null;
  botCardMessageId: number | null;
  clientMutationId?: string | null;
  sourceSessionId?: string | null;
  sourceCvOverride?: number | null;
  clarificationApplied?: boolean;
  revision: number;
  updatedAtMs: number;
  deletedAtMs: number | null;
}

export type VerifierRulePolicy = "PASS" | "AUTO_FIX" | "FLAG_UNCERTAIN" | "REJECT";

export interface VerifierViolation {
  ruleId: `NUT-${string}`;
  policy: Exclude<VerifierRulePolicy, "PASS">;
  messageRu: string;
  field?: string;
  originalValue?: number;
  fixedValue?: number;
}

export interface VerificationResult {
  status: VerifierRulePolicy;
  normalizedMacrosPer100g: MacroProfile;
  adjustedCv: number;
  adjustedConfidence: number;
  violations: VerifierViolation[];
  requiresUserConfirmation: boolean;
}

export interface DailyNutritionAggregate {
  userId: string;
  logDate: string;
  entryMode: "entries" | "manual_override" | "hybrid_legacy";
  totals: MacroProfile;
  entriesCount: number;
  dayStatus: DayCompletionStatus;
  trainingDayType: "legs" | "pull" | "push" | "rest" | "deload";
  varRandDay: number;
  sdCorrDay: number;
  sigmaKcalDay: number;
  weightedConfidence: number;
  photoKcalShare: number;
  weighedKcalShare: number;
  hasMergeAmbiguity: boolean;
  revision: number;
  updatedAtMs: number;
  deletedAtMs: number | null;
}

export interface CatalogFoodMatch {
  sourceLayer: "L1_user" | "L1_recipe" | "L2_catalog" | "L3_off_cache";
  refId: string;
  canonicalName: string;
  brand: string | null;
  barcodeEan: string | null;
  defaultState: WeightState;
  yieldFactorDefault: number;
  defaultPackageGrams: number | null;
  macrosPer100g: MacroProfile;
  matchScore: number;
  licenseAttribution: string | null;
  category?: FoodCategory;
}

export type BotCommandIntent =
  | {
      kind: "log_food";
      rawText?: string;
      mediaType?: "voice" | "photo";
      targetDateHint?: "today" | "yesterday" | string;
      mealSlotHint?: MealSlot;
    }
  | { kind: "edit_entry_by_reply"; botCardMessageId: number; instructionText: string }
  | { kind: "edit_source_message"; telegramMessageId: number; newText: string }
  | { kind: "log_body_weight"; weightKg: number; note?: string; logDate?: string }
  | { kind: "creatine_event"; action: "start" | "stop"; effectiveDate: string }
  | { kind: "repeat_meal"; sourceDate: string; mealSlot?: MealSlot }
  | { kind: "close_day"; logDate: string; markIncomplete: boolean }
  | { kind: "checkin_decision"; checkinId: string; acceptTargetKcal: boolean }
  | { kind: "link_account"; rawToken: string };

export interface SourceErrorProfile {
  readonly cv: number;
  readonly rhoIntra: number;
  readonly confidence: number;
}

export const SOURCE_ERROR_PROFILE: Readonly<Record<NutritionSourceType, SourceErrorProfile>> = {
  verified_barcode: { cv: 0.05, rhoIntra: 0.25, confidence: 0.95 },
  weighed_db: { cv: 0.05, rhoIntra: 0.25, confidence: 0.93 },
  label_ocr: { cv: 0.06, rhoIntra: 0.25, confidence: 0.9 },
  homemade_recipe: { cv: 0.08, rhoIntra: 0.35, confidence: 0.87 },
  quick_manual_kcal: { cv: 0.1, rhoIntra: 0.6, confidence: 0.75 },
  text_portion_est: { cv: 0.16, rhoIntra: 0.55, confidence: 0.7 },
  photo_plate_clarified: { cv: 0.13, rhoIntra: 0.35, confidence: 0.78 },
  photo_plate: { cv: 0.25, rhoIntra: 0.7, confidence: 0.55 },
  llm_fallback_est: { cv: 0.28, rhoIntra: 0.75, confidence: 0.45 },
};

const POLICY_RANK: Readonly<Record<VerifierRulePolicy, number>> = {
  PASS: 0,
  AUTO_FIX: 1,
  FLAG_UNCERTAIN: 2,
  REJECT: 3,
};

const MAX_CV = 0.35;

const round1 = (v: number): number => Math.round(v * 10) / 10;
const round2 = (v: number): number => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function worstPolicy(a: VerifierRulePolicy, b: VerifierRulePolicy): VerifierRulePolicy {
  return POLICY_RANK[b] > POLICY_RANK[a] ? b : a;
}

/**
 * Exact scaled-integer Atwater calculation (TR CU 022/2011 Annex 4).
 * Matches Lean 4 `NutritionSpec.atwaterDkcal` (1 g = 10 dg, 1 kcal = 10 dkcal).
 */
export function atwaterDkcalFromDg(
  proteinDg: number,
  carbsDg: number,
  fatDg: number,
  fiberDg = 0,
  polyolsNonErythritolDg = 0,
  alcoholDg = 0,
): number {
  const num =
    40 * proteinDg +
    40 * carbsDg +
    90 * fatDg +
    20 * fiberDg +
    24 * polyolsNonErythritolDg +
    70 * alcoholDg;
  return Math.trunc(num / 10);
}

/** Atwater kcal using TR CU 022/2011 coefficients (polyols = non-erythritol; 0 kcal/g erythritol). */
export function computeAtwaterKcal(macros: Omit<MacroProfile, "kcal">): number {
  const pDg = Math.max(0, Math.round(macros.proteinG * 10));
  const cDg = Math.max(0, Math.round(macros.carbsG * 10));
  const fDg = Math.max(0, Math.round(macros.fatG * 10));
  const fibDg = Math.max(0, Math.round((macros.fiberG || 0) * 10));
  const polDg = Math.max(0, Math.round((macros.polyolsG || 0) * 10));
  const alcDg = Math.max(0, Math.round((macros.alcoholG || 0) * 10));
  return round1(atwaterDkcalFromDg(pDg, cDg, fDg, fibDg, polDg, alcDg) / 10);
}

/** Lower-bound Atwater kcal assuming carbs may contain zero-kcal erythritol/polyols (NUT-06). */
function computeAtwaterMinWithoutCarbsKcal(macros: Omit<MacroProfile, "kcal">): number {
  return 4 * macros.proteinG + 9 * macros.fatG + 2 * (macros.fiberG || 0) + 7 * (macros.alcoholG || 0);
}

export interface Gs1ValidationResult {
  valid: boolean;
  normalized: string;
  format: "EAN-13" | "EAN-8" | "invalid";
  isLocalWeightCode: boolean;
}

/** Validates EAN-8 / EAN-13 GS1 mod-10 check digit and flags local weight prefixes 20..29 (NUT-11). */
export function validateGs1Barcode(raw: string): Gs1ValidationResult {
  const normalized = raw.trim().replace(/\s+/g, "");
  if (!/^\d+$/.test(normalized) || (normalized.length !== 8 && normalized.length !== 13)) {
    return { valid: false, normalized, format: "invalid", isLocalWeightCode: false };
  }
  const digits = normalized.split("").map(Number);
  const check = digits[digits.length - 1];
  const payload = digits.slice(0, -1);
  let sum = 0;
  for (let i = payload.length - 1, pos = 0; i >= 0; i--, pos++) {
    sum += payload[i] * (pos % 2 === 0 ? 3 : 1);
  }
  const expected = (10 - (sum % 10)) % 10;
  if (check !== expected) {
    return { valid: false, normalized, format: "invalid", isLocalWeightCode: false };
  }
  const prefix2 = Number(normalized.slice(0, 2));
  const isLocalWeightCode = normalized.length === 13 && prefix2 >= 20 && prefix2 <= 29;
  return {
    valid: true,
    normalized,
    format: normalized.length === 13 ? "EAN-13" : "EAN-8",
    isLocalWeightCode,
  };
}

export interface NutritionVerifyInput {
  macrosPer100g: Partial<MacroProfile> & {
    kcal: number;
    proteinG: number;
    fatG: number;
    carbsG: number;
  };
  portionGrams: number;
  sourceType: NutritionSourceType;
  originKind?: "llm" | "off_l3" | "label" | "catalog" | "recipe" | "user";
  category?: FoodCategory;
  weightState?: WeightState;
  barcodeEan?: string | null;
  recipeYieldRatio?: number | null;
  /** True if photo_plate has fried/salad/restaurant tags. */
  photoNeedsHiddenFatAudit?: boolean;
  /** True if VLM returned at least one hidden fat/oil/sauce item. */
  hasHiddenFatsLogged?: boolean;
  /** Projected daily total kcal including this entry (NUT-14). */
  projectedDayKcal?: number;
  /** Projected daily total protein g including this entry (NUT-14). */
  projectedDayProteinG?: number;
  /** Optional explicit meal total kcal (for NUT-09). */
  mealTotalKcal?: number;
}

const PORTION_SOFT_CAP_BY_CATEGORY: Partial<Record<FoodCategory, number>> = {
  oil_fat: 120,
  sauce: 200,
  nuts_chocolate: 300,
  beverage: 2000,
  beverage_low_fat: 2000,
};

const FRIED_OR_RICH_CATEGORIES = new Set<FoodCategory>(["prepared_dish", "meat_fish_cooked"]);

/**
 * Deterministic nutrition invariant verifier (NUT-01..NUT-14).
 * Pure, zero-deps, executes in strict order: NUT-01..03 -> NUT-04 -> NUT-05..07 -> NUT-08..14.
 */
export function verifyNutritionItem(input: NutritionVerifyInput): VerificationResult {
  const violations: VerifierViolation[] = [];
  let status: VerifierRulePolicy = "PASS";
  const profile = SOURCE_ERROR_PROFILE[input.sourceType];
  let cv = profile.cv;
  let confidence = profile.confidence;
  let requiresUserConfirmation = false;

  const raw = input.macrosPer100g;
  const macros: MacroProfile = {
    kcal: Number(raw.kcal),
    proteinG: Number(raw.proteinG),
    fatG: Number(raw.fatG),
    carbsG: Number(raw.carbsG),
    fiberG: raw.fiberG === undefined ? 0 : Number(raw.fiberG),
    polyolsG: raw.polyolsG === undefined ? 0 : Number(raw.polyolsG),
    alcoholG: raw.alcoholG === undefined ? 0 : Number(raw.alcoholG),
  };

  const failReject = (ruleId: `NUT-${string}`, messageRu: string, field?: string, originalValue?: number): VerificationResult => {
    violations.push({ ruleId, policy: "REJECT", messageRu, field, originalValue });
    return {
      status: "REJECT",
      normalizedMacrosPer100g: macros,
      adjustedCv: MAX_CV,
      adjustedConfidence: 0,
      violations,
      requiresUserConfirmation: true,
    };
  };

  // NUT-01: Non-negativity, finiteness, positive portion mass
  const fields: Array<[keyof MacroProfile, number]> = [
    ["kcal", macros.kcal],
    ["proteinG", macros.proteinG],
    ["fatG", macros.fatG],
    ["carbsG", macros.carbsG],
    ["fiberG", macros.fiberG],
    ["polyolsG", macros.polyolsG],
    ["alcoholG", macros.alcoholG],
  ];
  for (const [k, v] of fields) {
    if (!Number.isFinite(v) || v < 0) {
      return failReject("NUT-01", `Отрицательное или некорректное значение поля ${k}`, k, v);
    }
  }
  if (!Number.isFinite(input.portionGrams) || input.portionGrams <= 0) {
    return failReject("NUT-01", "Масса порции должна быть больше нуля", "portionGrams", input.portionGrams);
  }

  // NUT-02: Mass conservation per 100g (P + F + C_total + Alc <= 100 + 2g rounding)
  const macroSum = macros.proteinG + macros.fatG + macros.carbsG + macros.alcoholG;
  if (macroSum > 105) {
    return failReject("NUT-02", "Сумма БЖУ и алкоголя превышает 105 г на 100 г продукта", "macroSum", round1(macroSum));
  }
  if (macroSum > 102) {
    const scale = 100 / macroSum;
    macros.proteinG = round1(macros.proteinG * scale);
    macros.fatG = round1(macros.fatG * scale);
    macros.carbsG = round1(macros.carbsG * scale);
    macros.alcoholG = round1(macros.alcoholG * scale);
    status = worstPolicy(status, "FLAG_UNCERTAIN");
    violations.push({
      ruleId: "NUT-02",
      policy: "AUTO_FIX",
      messageRu: "Сумма БЖУ (102–105 г) нормализована к 100 г",
      field: "macroSum",
      originalValue: round1(macroSum),
      fixedValue: 100,
    });
    confidence = Math.max(0.2, confidence - 0.1);
  } else if (macroSum > 100) {
    status = worstPolicy(status, "FLAG_UNCERTAIN");
    violations.push({
      ruleId: "NUT-02",
      policy: "FLAG_UNCERTAIN",
      messageRu: "Сумма БЖУ слегка выше 100 г (округление этикетки)",
      field: "macroSum",
      originalValue: round1(macroSum),
    });
  }

  // NUT-04 (checked before hard energy cap >905 so kJ labels auto-convert cleanly)
  const atwaterBefore = computeAtwaterKcal(macros);
  let convertedKj = false;
  if (macros.kcal > 200 && atwaterBefore > 0) {
    const ratio = macros.kcal / atwaterBefore;
    if (ratio >= 3.85 && ratio <= 4.55) {
      const orig = macros.kcal;
      macros.kcal = round1(macros.kcal / 4.184);
      convertedKj = true;
      status = worstPolicy(status, "AUTO_FIX");
      violations.push({
        ruleId: "NUT-04",
        policy: "AUTO_FIX",
        messageRu: "Обнаружены кДж вместо ккал — выполнено автоделение на 4.184",
        field: "kcal",
        originalValue: orig,
        fixedValue: macros.kcal,
      });
    }
  }

  // NUT-03: Energy density corridor [0, 900] kcal/100g (905 tolerance)
  if (macros.kcal > 905) {
    return failReject("NUT-03", "Калорийность превышает физический максимум 900 ккал/100 г", "kcal", macros.kcal);
  }
  if (macros.kcal > 900) {
    const orig = macros.kcal;
    macros.kcal = 900;
    status = worstPolicy(status, "AUTO_FIX");
    violations.push({
      ruleId: "NUT-03",
      policy: "AUTO_FIX",
      messageRu: "Калорийность ограничена физическим пределом 900 ккал/100 г",
      field: "kcal",
      originalValue: orig,
      fixedValue: 900,
    });
  }

  // NUT-05 / NUT-06 / NUT-07: Atwater consistency (TR CU 022/2011)
  const atwater = computeAtwaterKcal(macros);
  const diff = Math.abs(macros.kcal - atwater);
  const passTol = Math.max(15, 0.08 * atwater);
  const grossTol = Math.max(35, 0.2 * atwater);
  const isPolyolCategory =
    input.category === "bar" || input.category === "dessert" || input.category === "low_carb";

  if (!convertedKj && diff > passTol) {
    const minPolyolKcal = computeAtwaterMinWithoutCarbsKcal(macros);
    const explainedByPolyols =
      isPolyolCategory && macros.kcal < atwater && macros.kcal >= minPolyolKcal - 15;
    if (explainedByPolyols) {
      // NUT-06: Trust label kcal (erythritol 0 kcal/g, maltitol 2.4 kcal/g)
      status = worstPolicy(status, "FLAG_UNCERTAIN");
      confidence = Math.max(0.2, confidence - 0.05);
      violations.push({
        ruleId: "NUT-06",
        policy: "FLAG_UNCERTAIN",
        messageRu: "Калорийность ниже формулы Атуотера — вероятны полиолы или пищевые волокна",
        field: "kcal",
        originalValue: macros.kcal,
      });
    } else if (diff > grossTol) {
      // NUT-07: Gross gap
      if (input.originKind === "off_l3") {
        return failReject(
          "NUT-07",
          "Грубое расхождение калорийности с БЖУ в базе штрихкодов — требуется фото этикетки",
          "kcal",
          macros.kcal,
        );
      }
      const orig = macros.kcal;
      macros.kcal = round1(atwater);
      cv = Math.min(MAX_CV, round2(cv * 1.3));
      confidence = Math.max(0.2, confidence - 0.15);
      status = worstPolicy(status, "AUTO_FIX");
      requiresUserConfirmation = true;
      violations.push({
        ruleId: "NUT-07",
        policy: "AUTO_FIX",
        messageRu: "Калорийность пересчитана по БЖУ из-за грубого расхождения",
        field: "kcal",
        originalValue: orig,
        fixedValue: macros.kcal,
      });
    } else {
      status = worstPolicy(status, "FLAG_UNCERTAIN");
      confidence = Math.max(0.2, confidence - 0.05);
      violations.push({
        ruleId: "NUT-05",
        policy: "FLAG_UNCERTAIN",
        messageRu: "Небольшое расхождение с расчётом Атуотера (вне допуска округления)",
        field: "kcal",
        originalValue: macros.kcal,
      });
    }
  }

  // NUT-08: Humidity plausibility (raw vs cooked mismatch)
  let humidityFlagged = false;
  if (input.category === "grain_dry" && (macros.kcal < 280 || macros.kcal > 420)) {
    humidityFlagged = true;
  } else if (input.category === "grain_cooked" && (macros.kcal < 60 || macros.kcal > 190)) {
    humidityFlagged = true;
  } else if (input.category === "meat_fish_raw" && (macros.proteinG < 12 || macros.proteinG > 26)) {
    humidityFlagged = true;
  } else if (input.category === "meat_fish_cooked" && (macros.proteinG < 18 || macros.proteinG > 36)) {
    humidityFlagged = true;
  }
  if (humidityFlagged) {
    status = worstPolicy(status, "FLAG_UNCERTAIN");
    cv = Math.min(MAX_CV, round2(cv * 1.2));
    confidence = Math.max(0.2, confidence - 0.1);
    requiresUserConfirmation = true;
    violations.push({
      ruleId: "NUT-08",
      policy: "FLAG_UNCERTAIN",
      messageRu: "Плотность продукта не совпадает с указанным состоянием (сырой / готовый)",
      field: "weightState",
      originalValue: macros.kcal,
    });
  }

  // NUT-09: Portion mass & meal kcal sanity bounds
  const softCap = (input.category && PORTION_SOFT_CAP_BY_CATEGORY[input.category]) ?? 1200;
  if (input.portionGrams > softCap * 3) {
    return failReject("NUT-09", `Нереалистичная масса порции (${input.portionGrams} г)`, "portionGrams", input.portionGrams);
  }
  if (input.portionGrams > softCap) {
    status = worstPolicy(status, "FLAG_UNCERTAIN");
    requiresUserConfirmation = true;
    violations.push({
      ruleId: "NUT-09",
      policy: "FLAG_UNCERTAIN",
      messageRu: `Необычно большая порция (${input.portionGrams} г > ${softCap} г) — проверь вес`,
      field: "portionGrams",
      originalValue: input.portionGrams,
    });
  }
  if (input.mealTotalKcal !== undefined && input.mealTotalKcal > 3500) {
    status = worstPolicy(status, "FLAG_UNCERTAIN");
    requiresUserConfirmation = true;
    violations.push({
      ruleId: "NUT-09",
      policy: "FLAG_UNCERTAIN",
      messageRu: "Приём пищи превышает 3 500 ккал — проверь граммовки",
      field: "mealTotalKcal",
      originalValue: input.mealTotalKcal,
    });
  }

  // NUT-10: Category macro profile sanity (blocks e.g. 30g protein in apple)
  if (input.category === "fruit_veg" && (macros.proteinG > 6 || macros.fatG > 5)) {
    return failReject("NUT-10", "Нехарактерный состав БЖУ для фрукта или овоща", "proteinG", macros.proteinG);
  }
  if (
    (input.category === "meat_fish_raw" || input.category === "meat_fish_cooked") &&
    macros.carbsG > 5
  ) {
    return failReject("NUT-10", "В чистом мясе или рыбе не может быть >5 г углеводов на 100 г", "carbsG", macros.carbsG);
  }
  if (input.category === "beverage_low_fat" && macros.fatG > 1) {
    return failReject("NUT-10", "В нежирном напитке не может быть >1 г жиров на 100 г", "fatG", macros.fatG);
  }

  // NUT-11: GS1 barcode check digit and local weight prefix 20..29
  if (input.barcodeEan !== undefined && input.barcodeEan !== null && input.barcodeEan.trim() !== "") {
    const gs1 = validateGs1Barcode(input.barcodeEan);
    if (!gs1.valid) {
      return failReject("NUT-11", "Некорректная контрольная цифра штрихкода EAN", "barcodeEan");
    }
    if (gs1.isLocalWeightCode) {
      status = worstPolicy(status, "FLAG_UNCERTAIN");
      violations.push({
        ruleId: "NUT-11",
        policy: "FLAG_UNCERTAIN",
        messageRu: "Весовой локальный штрихкод (префикс 20–29) — сохраняется только лично",
        field: "barcodeEan",
      });
    }
  }

  // NUT-12: Recipe yield corridor [0.35, 5.50]
  if (input.recipeYieldRatio !== undefined && input.recipeYieldRatio !== null) {
    if (!Number.isFinite(input.recipeYieldRatio) || input.recipeYieldRatio < 0.35 || input.recipeYieldRatio > 5.5) {
      status = worstPolicy(status, "FLAG_UNCERTAIN");
      requiresUserConfirmation = true;
      violations.push({
        ruleId: "NUT-12",
        policy: "FLAG_UNCERTAIN",
        messageRu: "Выход готового блюда вне коридора 0.35–5.50 — проверь, вычтен ли вес кастрюли",
        field: "recipeYieldRatio",
        originalValue: round2(input.recipeYieldRatio),
      });
    }
  }

  // NUT-13: Hidden fats audit for plate photos
  const needsHiddenFatAudit =
    input.sourceType === "photo_plate" &&
    (input.photoNeedsHiddenFatAudit === true ||
      (input.category !== undefined && FRIED_OR_RICH_CATEGORIES.has(input.category)));
  if (needsHiddenFatAudit && !input.hasHiddenFatsLogged) {
    status = worstPolicy(status, "AUTO_FIX");
    cv = Math.min(MAX_CV, Math.max(cv, 0.3));
    confidence = Math.max(0.2, confidence - 0.1);
    violations.push({
      ruleId: "NUT-13",
      policy: "AUTO_FIX",
      messageRu: "Масло/соус не видны на фото — погрешность расширена до ±30%",
      field: "hiddenFats",
    });
  }

  // NUT-14: Daily anomaly guard (>8000 kcal or >450g protein)
  if (
    (input.projectedDayKcal !== undefined && input.projectedDayKcal > 8000) ||
    (input.projectedDayProteinG !== undefined && input.projectedDayProteinG > 450)
  ) {
    status = worstPolicy(status, "FLAG_UNCERTAIN");
    requiresUserConfirmation = true;
    violations.push({
      ruleId: "NUT-14",
      policy: "FLAG_UNCERTAIN",
      messageRu: "Суточная сумма превышает 8 000 ккал или 450 г белка — подтверди, что нет дубля",
      field: "projectedDayKcal",
      originalValue: input.projectedDayKcal,
    });
  }

  return {
    status,
    normalizedMacrosPer100g: {
      kcal: round1(macros.kcal),
      proteinG: round1(macros.proteinG),
      fatG: round1(macros.fatG),
      carbsG: round1(macros.carbsG),
      fiberG: round1(macros.fiberG),
      polyolsG: round1(macros.polyolsG),
      alcoholG: round1(macros.alcoholG),
    },
    adjustedCv: round2(clamp(cv, 0.03, MAX_CV)),
    adjustedConfidence: round2(clamp(confidence, 0, 1)),
    violations,
    requiresUserConfirmation,
  };
}

/** Scales per-100g macros by portion mass and attaches canonical sigma/rho/confidence. */
export function buildEntryMacrosAndUncertainty(
  macrosPer100g: MacroProfile,
  grams: number,
  sourceType: NutritionSourceType,
  overrideCv?: number,
  overrideConfidence?: number,
): {
  macros: MacroProfile;
  sigmaKcal: number;
  rhoIntra: number;
  confidence: number;
} {
  const factor = grams / 100;
  const macros: MacroProfile = {
    kcal: round1(macrosPer100g.kcal * factor),
    proteinG: round1(macrosPer100g.proteinG * factor),
    fatG: round1(macrosPer100g.fatG * factor),
    carbsG: round1(macrosPer100g.carbsG * factor),
    fiberG: round1((macrosPer100g.fiberG || 0) * factor),
    polyolsG: round1((macrosPer100g.polyolsG || 0) * factor),
    alcoholG: round1((macrosPer100g.alcoholG || 0) * factor),
  };
  const prof = SOURCE_ERROR_PROFILE[sourceType];
  const cv = overrideCv !== undefined ? clamp(overrideCv, 0.03, MAX_CV) : prof.cv;
  const confidence = overrideConfidence !== undefined ? clamp(overrideConfidence, 0, 1) : prof.confidence;
  const sigmaKcal = round1(macros.kcal * cv);
  return {
    macros,
    sigmaKcal,
    rhoIntra: prof.rhoIntra,
    confidence: round2(confidence),
  };
}
