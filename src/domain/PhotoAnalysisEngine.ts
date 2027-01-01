// ============================================================================
// TYAGA — PhotoAnalysisEngine (Pure Deterministic, Zero-Deps)
// Implements Spec §1.3 & §4.1–§4.2:
//   - GS1 DataMatrix («Честный ЗНАК») -> EAN-13 parser + mod-10 validation
//   - Stage 1 triage gate evaluator (10 calibrated signals)
//   - Kitchen scale OCR plausibility & forgotten-tare detector
//   - Value-of-Information (Δσ_kcal / F(q)) ranking (max 2 questions)
//   - 8 RF/CIS deterministic zero-VLM clarification chip recalculators
//   - Compact Russian Frame-1 summary for multi-photo sessions
// ============================================================================

import {
  buildEntryMacrosAndUncertainty,
  validateGs1Barcode,
  type FoodCategory,
  type MacroProfile,
  type NutritionSourceType,
  type WeightState,
} from "./NutritionVerifier";

export interface Gs1DataMatrixResult {
  valid: boolean;
  ean13: string;
  rawGtin14: string | null;
  isChestnyZnak: boolean;
  format: "EAN-13" | "EAN-8" | "UPC-A" | "GS1_DATAMATRIX" | "invalid";
}

/**
 * Parses plain EAN-13 / EAN-8 / UPC-A OR GS1 DataMatrix («Честный ЗНАК») codes.
 * Examples:
 *   "010460722311540321abc..." -> { valid: true, ean13: "4607223115403", rawGtin14: "04607223115403", isChestnyZnak: true }
 *   "]d2(01)04607223115403"    -> same
 *   "4607223115403"            -> { valid: true, ean13: "4607223115403", isChestnyZnak: false }
 */
export function parseGs1DataMatrixToEan13(rawInput: string): Gs1DataMatrixResult {
  const cleaned = rawInput
    .replace(/^\]d2/i, "")
    .replaceAll(String.fromCharCode(29), "")
    .trim();

  // Check GS1 Application Identifier (01) + 14-digit GTIN
  const aiMatch = cleaned.match(/^\(?01\)?(\d{14})/);
  if (aiMatch) {
    const gtin14 = aiMatch[1];
    const isChestnyZnak = cleaned.length > 16 || cleaned.includes("21");
    if (gtin14.startsWith("0")) {
      const candidateEan13 = gtin14.slice(1);
      const check = validateGs1Barcode(candidateEan13);
      return {
        valid: check.valid,
        ean13: check.valid ? check.normalized : candidateEan13,
        rawGtin14: gtin14,
        isChestnyZnak,
        format: check.valid ? "GS1_DATAMATRIX" : "invalid",
      };
    }
    return {
      valid: false,
      ean13: gtin14,
      rawGtin14: gtin14,
      isChestnyZnak,
      format: "invalid",
    };
  }

  const digits = cleaned.replace(/\D/g, "");
  // UPC-A (12 digits) -> prepend 0 to form EAN-13
  if (digits.length === 12) {
    const ean13 = "0" + digits;
    const check = validateGs1Barcode(ean13);
    return {
      valid: check.valid,
      ean13: check.normalized,
      rawGtin14: null,
      isChestnyZnak: false,
      format: check.valid ? "UPC-A" : "invalid",
    };
  }

  const check = validateGs1Barcode(digits);
  return {
    valid: check.valid,
    ean13: check.normalized,
    rawGtin14: null,
    isChestnyZnak: false,
    format: check.valid ? check.format : "invalid",
  };
}

export type PhotoSceneType =
  | "single_dish"
  | "multi_dish_table"
  | "nutrition_label"
  | "barcode"
  | "dish_on_scale"
  | "packaged_front"
  | "drink_opaque"
  | "other";

export interface PhotoTriageSignals {
  isFoodOrPackage: number; // 0..1
  sceneType: PhotoSceneType;
  sceneConfidence: number; // 0..1
  blurWeightedScore: number; // 0..3
  blurExtremeProb: number; // P(3) 0..1
  tooDarkProb: number; // 0..1
  overexposedProb: number; // 0..1
  coveredOrClosedProb: number; // 0..1
  tooFarProb: number; // 0..1
  croppedProb: number; // 0..1
  labelReadableProb: number; // 0..1
  packagedFrontOnlyProb: number; // 0..1
  scaleDisplayVisibleProb: number; // 0..1
  depthAmbiguityProb: number; // 0..1
}

export interface PhotoTriageDecision {
  decision: "proceed" | "reject_reshoot" | "front_pack_prompt";
  mediaResolution: "medium" | "high";
  reasonCode:
    | "ok"
    | "not_food"
    | "blurry"
    | "too_dark"
    | "overexposed"
    | "covered"
    | "too_far"
    | "cropped"
    | "label_unreadable"
    | "packaged_front";
  userMessageRu: string | null;
  allowForcePhotoEstimate: boolean;
  activateScaleOcr: boolean;
  depthAmbiguity: boolean;
  sceneType: PhotoSceneType;
}

/**
 * Evaluates Stage 1 calibrated triage probabilities against Spec §4.1 thresholds.
 * Rejects unreadable/blurry/dark/covered frames before paying for a VLM call.
 */
export function evaluatePhotoTriage(signals: PhotoTriageSignals): PhotoTriageDecision {
  const effectiveScene: PhotoSceneType = signals.sceneConfidence >= 0.6 ? signals.sceneType : "single_dish";
  const isLabelOrBarcode = effectiveScene === "nutrition_label" || effectiveScene === "barcode";
  const activateScaleOcr =
    effectiveScene === "dish_on_scale" || signals.scaleDisplayVisibleProb >= 0.65;
  const depthAmbiguity = signals.depthAmbiguityProb >= 0.7;
  const mediaResolution: "medium" | "high" =
    isLabelOrBarcode || activateScaleOcr ? "high" : "medium";

  const base = {
    mediaResolution,
    activateScaleOcr,
    depthAmbiguity,
    sceneType: effectiveScene,
  };

  if (signals.isFoodOrPackage < 0.25) {
    return {
      ...base,
      decision: "reject_reshoot",
      reasonCode: "not_food",
      userMessageRu: "На фото не видно еды или упаковки — снимите блюдо, этикетку или штрихкод.",
      allowForcePhotoEstimate: false,
    };
  }
  if (signals.blurWeightedScore >= 2.2 || signals.blurExtremeProb >= 0.7) {
    return {
      ...base,
      decision: "reject_reshoot",
      reasonCode: "blurry",
      userMessageRu: "Снимок смазан — сделайте кадр чуть чётче, чтобы я точно узнал ингредиенты.",
      allowForcePhotoEstimate: true,
    };
  }
  if (signals.tooDarkProb >= 0.75) {
    return {
      ...base,
      decision: "reject_reshoot",
      reasonCode: "too_dark",
      userMessageRu: "Слишком темно — подойдите ближе к свету или включите вспышку.",
      allowForcePhotoEstimate: true,
    };
  }
  if (signals.overexposedProb >= 0.8) {
    return {
      ...base,
      decision: "reject_reshoot",
      reasonCode: "overexposed",
      userMessageRu: "Сильный блик или пересвет — чуть наклоните камеру.",
      allowForcePhotoEstimate: true,
    };
  }
  if (!isLabelOrBarcode && signals.coveredOrClosedProb >= 0.75) {
    return {
      ...base,
      decision: "reject_reshoot",
      reasonCode: "covered",
      userMessageRu: "Крышка или контейнер закрывают блюдо — снимите открытую тарелку.",
      allowForcePhotoEstimate: false,
    };
  }
  if (signals.tooFarProb >= 0.8) {
    return {
      ...base,
      decision: "reject_reshoot",
      reasonCode: "too_far",
      userMessageRu: "Блюдо слишком далеко — снимите тарелку целиком с расстояния 30–40 см.",
      allowForcePhotoEstimate: true,
    };
  }
  if (signals.croppedProb >= 0.8) {
    return {
      ...base,
      decision: "reject_reshoot",
      reasonCode: "cropped",
      userMessageRu: "Тарелка обрезана — чуть отдалите камеру, чтобы блюдо поместилось целиком.",
      allowForcePhotoEstimate: true,
    };
  }
  if (effectiveScene === "nutrition_label" && signals.labelReadableProb < 0.55) {
    return {
      ...base,
      decision: "reject_reshoot",
      reasonCode: "label_unreadable",
      userMessageRu: "Текст таблицы БЖУ нечитаем — поднесите камеру ближе и сфокусируйтесь на цифрах.",
      allowForcePhotoEstimate: false,
    };
  }
  if (effectiveScene === "packaged_front" && signals.packagedFrontOnlyProb >= 0.75) {
    return {
      ...base,
      decision: "front_pack_prompt",
      reasonCode: "packaged_front",
      userMessageRu:
        "Поверните упаковку и сфотографируйте таблицу БЖУ или штрихкод — посчитаю с точностью до грамма.",
      allowForcePhotoEstimate: true,
    };
  }

  return {
    ...base,
    decision: "proceed",
    reasonCode: "ok",
    userMessageRu: null,
    allowForcePhotoEstimate: false,
  };
}

export interface KitchenScaleOcr {
  detected: boolean;
  readingValue: number;
  unit: "g" | "ml" | "oz" | "lb_oz" | "unknown";
  ocrConfidence: number;
  vesselOnScale: boolean;
}

export interface KitchenScaleCheckResult {
  status: "ignored" | "net_confirmed" | "possible_tare_included";
  readingGrams: number | null;
  scaledCv: number | null;
  ratioToVisual: number | null;
  deltaGrams: number | null;
}

/**
 * Plausibility check for kitchen scale OCR to prevent logging plate weight as food.
 * Spec §4.1: net match upgrades CV to 0.05 (single) or 0.08 (composite).
 */
export function validateKitchenScaleReading(
  visualMassG: number,
  ocr: KitchenScaleOcr | null | undefined,
  ingredientCount: number,
): KitchenScaleCheckResult {
  if (!ocr || !ocr.detected || ocr.ocrConfidence < 0.7 || !Number.isFinite(ocr.readingValue)) {
    return { status: "ignored", readingGrams: null, scaledCv: null, ratioToVisual: null, deltaGrams: null };
  }

  const readingG =
    ocr.unit === "oz" ? Math.round(ocr.readingValue * 28.35) : Math.round(ocr.readingValue);
  if (readingG <= 0 || readingG > 3000) {
    return { status: "ignored", readingGrams: null, scaledCv: null, ratioToVisual: null, deltaGrams: null };
  }

  const safeVisual = Math.max(10, visualMassG);
  const ratio = readingG / safeVisual;
  const delta = readingG - safeVisual;

  // Net zeroed scale
  if (ratio >= 0.65 && ratio <= 1.45 && Math.abs(delta) <= Math.max(120, 0.45 * safeVisual)) {
    return {
      status: "net_confirmed",
      readingGrams: readingG,
      scaledCv: ingredientCount <= 1 ? 0.05 : 0.08,
      ratioToVisual: Math.round(ratio * 100) / 100,
      deltaGrams: Math.round(delta),
    };
  }

  // Possible forgotten plate/bowl tare (180–750g extra)
  if (ocr.vesselOnScale && ratio > 1.55 && delta >= 180 && delta <= 750) {
    return {
      status: "possible_tare_included",
      readingGrams: readingG,
      scaledCv: null,
      ratioToVisual: Math.round(ratio * 100) / 100,
      deltaGrams: Math.round(delta),
    };
  }

  return { status: "ignored", readingGrams: null, scaledCv: null, ratioToVisual: null, deltaGrams: null };
}

export interface DraftIngredient {
  id: string;
  name: string;
  grams: number;
  gramsMin: number;
  gramsMax: number;
  state: WeightState;
  category: FoodCategory;
  visibility: number; // 0..1
  per100g: MacroProfile;
  sourceLayer: "L1_user" | "L1_recipe" | "L2_catalog" | "L3_off_cache" | "llm_fallback";
  isHiddenFat?: boolean;
  isForeground?: boolean;
}

export type ClarificationKind =
  | "hidden_fat"
  | "bowl_portion"
  | "closed_dish"
  | "opaque_drink"
  | "packaged_front"
  | "multi_plate"
  | "cooking_state_cut"
  | "scale_tare";

export interface ClarificationOption {
  id: string;
  labelRu: string;
  priorProb: number;
  expectedDeltaKcal: number;
  residualSigmaKcal: number;
}

export interface ClarificationQuestion {
  id: string;
  kind: ClarificationKind;
  promptRu: string;
  friction: number; // 1.0 chip, 1.55 2nd frame, 2.0 manual
  options: ClarificationOption[];
  expectedErrorReductionKcal: number;
  score: number;
}

export interface PhotoDraftState {
  dishSummary: string;
  sceneType: PhotoSceneType;
  ingredients: DraftIngredient[];
  visualVisibility: number; // 0..1
  depthAmbiguity: boolean;
  kitchenScale?: KitchenScaleCheckResult;
  totalMacros: MacroProfile;
  totalGrams: number;
  sigmaKcal: number;
  initialSigmaKcal: number;
  effectiveCv: number;
  rhoIntra: number;
  sourceType: NutritionSourceType;
  clarificationApplied: boolean;
  appliedAnswers: Array<{ questionId: string; optionId: string; labelRu: string }>;
  allowSecondFrame: boolean;
  needsHiddenFatAudit: boolean;
  route: "optimistic_commit" | "clarify";
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const round2 = (v: number) => Math.round(v * 100) / 100;

export function recomputeDraftTotals(draft: Pick<PhotoDraftState, "ingredients" | "sourceType" | "clarificationApplied" | "kitchenScale">): {
  totalMacros: MacroProfile;
  totalGrams: number;
  portionSigmaKcal: number;
  effectiveCv: number;
  rhoIntra: number;
} {
  const totalMacros: MacroProfile = {
    kcal: 0,
    proteinG: 0,
    fatG: 0,
    carbsG: 0,
    fiberG: 0,
    polyolsG: 0,
    alcoholG: 0,
  };
  let totalGrams = 0;
  const sigmas: number[] = [];

  for (const ing of draft.ingredients) {
    const g = Math.max(0, ing.grams);
    const factor = g / 100;
    totalGrams += g;
    totalMacros.kcal += ing.per100g.kcal * factor;
    totalMacros.proteinG += ing.per100g.proteinG * factor;
    totalMacros.fatG += ing.per100g.fatG * factor;
    totalMacros.carbsG += ing.per100g.carbsG * factor;
    totalMacros.fiberG += (ing.per100g.fiberG || 0) * factor;
    totalMacros.polyolsG += (ing.per100g.polyolsG || 0) * factor;
    totalMacros.alcoholG += (ing.per100g.alcoholG || 0) * factor;

    const ePerGram = ing.per100g.kcal / 100;
    const span = Math.max(0, ing.gramsMax - ing.gramsMin);
    const sigmaG = span > 0 ? span / 2.56 : g * (draft.clarificationApplied ? 0.13 : 0.22);
    sigmas.push(ePerGram * sigmaG);
  }

  // Correlated plate-scale variance (rho_scale = 0.50)
  const rhoScale = 0.5;
  let varPort = 0;
  for (let i = 0; i < sigmas.length; i++) {
    varPort += sigmas[i] * sigmas[i];
    for (let j = i + 1; j < sigmas.length; j++) {
      varPort += 2 * rhoScale * sigmas[i] * sigmas[j];
    }
  }

  let portionSigmaKcal = Math.sqrt(Math.max(0, varPort));
  let rhoIntra = draft.clarificationApplied ? 0.35 : 0.7;

  if (draft.kitchenScale?.status === "net_confirmed" && draft.kitchenScale.scaledCv) {
    portionSigmaKcal = totalMacros.kcal * draft.kitchenScale.scaledCv;
    rhoIntra = 0.25;
  } else if (draft.sourceType === "photo_plate_clarified" || draft.clarificationApplied) {
    const capSigma = totalMacros.kcal * 0.16;
    if (portionSigmaKcal > capSigma) portionSigmaKcal = Math.max(totalMacros.kcal * 0.11, capSigma * 0.85);
    rhoIntra = 0.35;
  } else if (draft.sourceType === "label_ocr" || draft.sourceType === "verified_barcode") {
    portionSigmaKcal = totalMacros.kcal * 0.06;
    rhoIntra = 0.25;
  }

  const effectiveCv =
    totalMacros.kcal > 0
      ? Math.min(0.35, Math.max(0.05, portionSigmaKcal / totalMacros.kcal))
      : 0.25;

  return {
    totalMacros: {
      kcal: round1(totalMacros.kcal),
      proteinG: round1(totalMacros.proteinG),
      fatG: round1(totalMacros.fatG),
      carbsG: round1(totalMacros.carbsG),
      fiberG: round1(totalMacros.fiberG),
      polyolsG: round1(totalMacros.polyolsG),
      alcoholG: round1(totalMacros.alcoholG),
    },
    totalGrams: Math.round(totalGrams),
    portionSigmaKcal: round1(portionSigmaKcal),
    effectiveCv: round2(effectiveCv),
    rhoIntra,
  };
}

function scoreQuestionOptions(
  options: ClarificationOption[],
  varPort: number,
  friction: number,
  overrideVarExpl?: number,
): { varExpl: number; varRes: number; deltaSigma: number; score: number } {
  const mean = options.reduce((s, o) => s + o.priorProb * o.expectedDeltaKcal, 0);
  const computedVarExpl = options.reduce(
    (s, o) => s + o.priorProb * (o.expectedDeltaKcal - mean) ** 2,
    0,
  );
  const varExpl = overrideVarExpl ?? computedVarExpl;
  const varRes = options.reduce((s, o) => s + o.priorProb * o.residualSigmaKcal ** 2, 0);
  const sigmaTotal = Math.sqrt(Math.max(1, varPort + varExpl + varRes));
  const sigmaAfter = Math.sqrt(Math.max(0, sigmaTotal * sigmaTotal - varExpl));
  const deltaSigma = Math.max(0, sigmaTotal - sigmaAfter);
  return {
    varExpl,
    varRes,
    deltaSigma: round1(deltaSigma),
    score: round1(deltaSigma / Math.max(0.5, friction)),
  };
}

function buildCandidateQuestions(draft: PhotoDraftState, varPort: number): ClarificationQuestion[] {
  const appliedIds = new Set(draft.appliedAnswers.map((a) => a.questionId));
  const candidates: ClarificationQuestion[] = [];
  const lowerSummary = draft.dishSummary.toLowerCase();
  const hasGrainOrMeat = draft.ingredients.some((i) =>
    ["grain_dry", "grain_cooked", "meat_fish_raw", "meat_fish_cooked"].includes(i.category),
  );
  const hasFriedOrSalad =
    draft.ingredients.some((i) => i.isHiddenFat || i.category === "oil_fat" || i.category === "sauce") ||
    /(жарен|салат|сковород|овощ|котлет|сырник|омлет|яичниц|стейк|оливье|цезарь|гречк|рис|паст|макарон)/.test(
      lowerSummary,
    );
  const isBowlOrSoup =
    draft.depthAmbiguity ||
    /(суп|борщ|солянк|том ям|уха|бульон|каш|плов|рагу|поке|боул|гречк|овс)/.test(lowerSummary);
  const isClosedDish =
    /(шаурм|бургер|пирож|блин|сэндвич|бутер|пельмен|вареник|мант|хинкал|хачапур|шаверм|ролл|суши|чебурек)/.test(
      lowerSummary,
    );
  const isDrink =
    draft.sceneType === "drink_opaque" ||
    /(кофе|капучино|латте|раф|матча|протеин|коктейл|шейк|какао|смузи)/.test(lowerSummary);

  // Case 8: Forgotten tare on kitchen scale (highest priority!)
  if (draft.kitchenScale?.status === "possible_tare_included" && !appliedIds.has("q_tare")) {
    const scaleG = draft.kitchenScale.readingGrams ?? Math.round(draft.totalGrams + 350);
    const visG = Math.max(50, draft.totalGrams);
    const options: ClarificationOption[] = [
      { id: "tare_zeroed", labelRu: `Обнулены · ${scaleG} г`, priorProb: 0.45, expectedDeltaKcal: draft.totalMacros.kcal * 0.55, residualSigmaKcal: 25 },
      { id: "with_plate", labelRu: `С тарелкой · ~${visG} г`, priorProb: 0.55, expectedDeltaKcal: 0, residualSigmaKcal: 65 },
    ];
    const s = scoreQuestionOptions(options, varPort, 1.0);
    candidates.push({
      id: "q_tare",
      kind: "scale_tare",
      promptRu: `На весах ${scaleG} г — весы обнуляли перед тем, как положить еду?`,
      friction: 1.0,
      options,
      expectedErrorReductionKcal: s.deltaSigma,
      score: Math.max(120, s.score),
    });
  }

  // Case 1: Hidden fats / oils / dressing
  if (hasFriedOrSalad && !appliedIds.has("q_fat")) {
    const options: ClarificationOption[] = [
      { id: "no_oil", labelRu: "Без масла", priorProb: 0.25, expectedDeltaKcal: 0, residualSigmaKcal: 15 },
      { id: "oil_1tsp", labelRu: "~1 ч.л. (+45)", priorProb: 0.35, expectedDeltaKcal: 45, residualSigmaKcal: 20 },
      { id: "oil_1tbsp", labelRu: "Жарили ~1 ст.л. (+120)", priorProb: 0.28, expectedDeltaKcal: 120, residualSigmaKcal: 30 },
      { id: "dressing_2tbsp", labelRu: "Заправка ~2 ст.л.", priorProb: 0.12, expectedDeltaKcal: 165, residualSigmaKcal: 40 },
    ];
    const s = scoreQuestionOptions(options, varPort, 1.0);
    candidates.push({
      id: "q_fat",
      kind: "hidden_fat",
      promptRu: "Как готовили или чем заправлено?",
      friction: 1.0,
      options,
      expectedErrorReductionKcal: s.deltaSigma,
      score: s.score,
    });
  }

  // Case 2: Deep bowl / soup / porridge / plov
  if (isBowlOrSoup && !appliedIds.has("q_bowl")) {
    const options: ClarificationOption[] = [
      { id: "small", labelRu: "Маленькая ~220 г", priorProb: 0.25, expectedDeltaKcal: -draft.totalMacros.kcal * 0.32, residualSigmaKcal: 35 },
      { id: "standard", labelRu: "Обычная ~330 г", priorProb: 0.5, expectedDeltaKcal: 0, residualSigmaKcal: 40 },
      { id: "large", labelRu: "Большая ~480 г", priorProb: 0.25, expectedDeltaKcal: draft.totalMacros.kcal * 0.42, residualSigmaKcal: 55 },
    ];
    const s = scoreQuestionOptions(options, varPort, 1.0, varPort * 0.55);
    candidates.push({
      id: "q_bowl",
      kind: "bowl_portion",
      promptRu: "Какого размера порция в тарелке?",
      friction: 1.0,
      options,
      expectedErrorReductionKcal: s.deltaSigma,
      score: s.score,
    });
  }

  // Case 3: Closed / layered dish
  if (isClosedDish && !appliedIds.has("q_closed")) {
    const options: ClarificationOption[] = [
      { id: "mini", labelRu: "Мини ~280 г", priorProb: 0.25, expectedDeltaKcal: -140, residualSigmaKcal: 45 },
      { id: "standard", labelRu: "Стандарт ~400 г", priorProb: 0.5, expectedDeltaKcal: 0, residualSigmaKcal: 55 },
      { id: "large", labelRu: "Большая ~550 г", priorProb: 0.25, expectedDeltaKcal: 185, residualSigmaKcal: 70 },
    ];
    const s = scoreQuestionOptions(options, varPort, 1.0);
    candidates.push({
      id: "q_closed",
      kind: "closed_dish",
      promptRu: "Какой размер или количество порции?",
      friction: 1.0,
      options,
      expectedErrorReductionKcal: s.deltaSigma,
      score: s.score,
    });
  }

  // Case 4: Opaque drink
  if (isDrink && !appliedIds.has("q_drink")) {
    const options: ClarificationOption[] = [
      { id: "coffee_regular", labelRu: "Обычн. молоко, без сахара", priorProb: 0.35, expectedDeltaKcal: 120, residualSigmaKcal: 20 },
      { id: "coffee_oat", labelRu: "На растительном", priorProb: 0.2, expectedDeltaKcal: 145, residualSigmaKcal: 25 },
      { id: "coffee_syrup", labelRu: "С сиропом / сахаром", priorProb: 0.25, expectedDeltaKcal: 215, residualSigmaKcal: 35 },
      { id: "protein_water", labelRu: "Протеин на воде", priorProb: 0.2, expectedDeltaKcal: 120, residualSigmaKcal: 15 },
    ];
    const s = scoreQuestionOptions(options, varPort, 1.0);
    candidates.push({
      id: "q_drink",
      kind: "opaque_drink",
      promptRu: "Что в стакане и есть ли сахар/сироп?",
      friction: 1.0,
      options,
      expectedErrorReductionKcal: s.deltaSigma,
      score: s.score,
    });
  }

  // Case 5: Packaged front only (when user forced estimate)
  if (draft.sceneType === "packaged_front" && !appliedIds.has("q_pack")) {
    const options: ClarificationOption[] = [
      { id: "estimate_pack", labelRu: "Стандартная пачка", priorProb: 1, expectedDeltaKcal: 0, residualSigmaKcal: 55 },
    ];
    const s = scoreQuestionOptions(options, varPort, 1.55, varPort * 0.65);
    candidates.push({
      id: "q_pack",
      kind: "packaged_front",
      promptRu: "Поверните упаковку — этикетка или штрихкод дадут точность до грамма.",
      friction: 1.55,
      options,
      expectedErrorReductionKcal: s.deltaSigma,
      score: s.score,
    });
  }

  // Case 6: Multi-plate / shared table
  if (draft.sceneType === "multi_dish_table" && !appliedIds.has("q_table")) {
    const options: ClarificationOption[] = [
      { id: "all_mine", labelRu: "Всё в кадре моё", priorProb: 0.35, expectedDeltaKcal: 0, residualSigmaKcal: 65 },
      { id: "front_plate", labelRu: "Только ближняя тарелка", priorProb: 0.35, expectedDeltaKcal: -draft.totalMacros.kcal * 0.45, residualSigmaKcal: 50 },
      { id: "half_eaten", labelRu: "Съел половину", priorProb: 0.3, expectedDeltaKcal: -draft.totalMacros.kcal * 0.5, residualSigmaKcal: 45 },
    ];
    const s = scoreQuestionOptions(options, varPort, 1.0);
    candidates.push({
      id: "q_table",
      kind: "multi_plate",
      promptRu: "Что именно из кадра вы съели?",
      friction: 1.0,
      options,
      expectedErrorReductionKcal: s.deltaSigma,
      score: s.score,
    });
  }

  // Case 7: Grain / meat state or cut
  if (hasGrainOrMeat && !appliedIds.has("q_cut")) {
    const options: ClarificationOption[] = [
      { id: "cooked_as_shown", labelRu: "Готовая (как на фото)", priorProb: 0.6, expectedDeltaKcal: 0, residualSigmaKcal: 35 },
      { id: "lean_cut", labelRu: "Постная часть", priorProb: 0.2, expectedDeltaKcal: -55, residualSigmaKcal: 25 },
      { id: "fatty_cut", labelRu: "Жирная часть", priorProb: 0.2, expectedDeltaKcal: 95, residualSigmaKcal: 35 },
    ];
    const s = scoreQuestionOptions(options, varPort, 1.0);
    candidates.push({
      id: "q_cut",
      kind: "cooking_state_cut",
      promptRu: "Уточните вид гарнира или мяса:",
      friction: 1.0,
      options,
      expectedErrorReductionKcal: s.deltaSigma,
      score: s.score,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

/**
 * Computes uncertainty totals and picks at most 2 highest-VoI clarification questions.
 * Spec §4.1 thresholds:
 *   - optimistic commit if sigma < 65 kcal or CV < 12% (and no tare / front-pack flag)
 *   - q1 if sigma >= 65 and deltaSigma(q1) >= 20
 *   - q2 only if marginal deltaSigma >= 15
 */
export function computePhotoUncertaintyAndQuestions(
  rawDraft: Omit<
    PhotoDraftState,
    "totalMacros" | "totalGrams" | "sigmaKcal" | "initialSigmaKcal" | "effectiveCv" | "rhoIntra" | "allowSecondFrame" | "route"
  > & {
    initialSigmaKcal?: number;
  },
): { draft: PhotoDraftState; questions: ClarificationQuestion[] } {
  const totals = recomputeDraftTotals(rawDraft);
  const draft: PhotoDraftState = {
    ...rawDraft,
    totalMacros: totals.totalMacros,
    totalGrams: totals.totalGrams,
    sigmaKcal: totals.portionSigmaKcal,
    initialSigmaKcal: rawDraft.initialSigmaKcal ?? totals.portionSigmaKcal,
    effectiveCv: totals.effectiveCv,
    rhoIntra: totals.rhoIntra,
    allowSecondFrame: false,
    route: "optimistic_commit",
  };

  const varPort = totals.portionSigmaKcal ** 2;
  const allCandidates = buildCandidateQuestions(draft, varPort);
  const hasTareFlag = draft.kitchenScale?.status === "possible_tare_included";
  const isFrontPack = draft.sceneType === "packaged_front";

  const selected: ClarificationQuestion[] = [];
  if (hasTareFlag || isFrontPack || (draft.sigmaKcal >= 65 && draft.effectiveCv >= 0.12)) {
    const q1 = allCandidates[0];
    if (q1 && (hasTareFlag || isFrontPack || q1.expectedErrorReductionKcal >= 20)) {
      selected.push(q1);
      const q2 = allCandidates[1];
      if (q2 && q2.expectedErrorReductionKcal >= 15) {
        selected.push(q2);
      }
    }
  }

  draft.allowSecondFrame =
    draft.effectiveCv > 0.22 &&
    (draft.visualVisibility < 0.65 ||
      draft.depthAmbiguity ||
      draft.sceneType === "multi_dish_table" ||
      draft.sceneType === "packaged_front" ||
      allCandidates.some((q) => q.kind === "closed_dish" || q.kind === "bowl_portion"));

  draft.route = selected.length > 0 ? "clarify" : "optimistic_commit";
  return { draft, questions: selected };
}

/**
 * Deterministic zero-VLM recalculation when user taps a clarification chip (<1 ms).
 * Covers all 8 RF/CIS cases from Spec §4.2.
 */
export function applyClarificationChip(
  draft: PhotoDraftState,
  questionId: string,
  optionId: string,
): { draft: PhotoDraftState; questions: ClarificationQuestion[] } {
  let ingredients = draft.ingredients.map((i) => ({
    ...i,
    per100g: { ...i.per100g },
  }));
  let sourceType: NutritionSourceType = draft.clarificationApplied
    ? draft.sourceType
    : "photo_plate_clarified";
  let kitchenScale = draft.kitchenScale;
  let labelRu = optionId;

  const scaleAll = (factor: number, tightenSpan = 0.55) => {
    ingredients = ingredients.map((i) => {
      const nextG = Math.max(1, Math.round(i.grams * factor));
      const half = Math.max(5, Math.round(((i.gramsMax - i.gramsMin) / 2) * factor * tightenSpan));
      return {
        ...i,
        grams: nextG,
        gramsMin: Math.max(1, nextG - half),
        gramsMax: nextG + half,
      };
    });
  };

  if (questionId === "q_tare") {
    if (optionId === "tare_zeroed" && draft.kitchenScale?.readingGrams) {
      const factor = draft.kitchenScale.readingGrams / Math.max(10, draft.totalGrams);
      scaleAll(factor, 0.25);
      kitchenScale = { ...draft.kitchenScale, status: "net_confirmed", scaledCv: ingredients.length <= 1 ? 0.05 : 0.08 };
      sourceType = ingredients.length <= 1 ? "weighed_db" : "homemade_recipe";
      labelRu = `Весы обнулены (${draft.kitchenScale.readingGrams} г)`;
    } else {
      kitchenScale = draft.kitchenScale ? { ...draft.kitchenScale, status: "ignored" } : undefined;
      labelRu = "Вес с тарелкой (визуальная оценка)";
    }
  } else if (questionId === "q_fat") {
    // Remove previously auto-added hidden fat row before inserting new choice
    ingredients = ingredients.filter((i) => i.id !== "__hidden_fat__");
    if (optionId === "no_oil") {
      labelRu = "Без масла";
    } else if (optionId === "oil_1tsp") {
      labelRu = "~1 ч.л. масла";
      ingredients.push({
        id: "__hidden_fat__",
        name: "Масло растительное (1 ч.л.)",
        grams: 5,
        gramsMin: 4,
        gramsMax: 6,
        state: "as_packaged",
        category: "oil_fat",
        visibility: 1,
        per100g: { kcal: 884, proteinG: 0, fatG: 100, carbsG: 0, fiberG: 0, polyolsG: 0, alcoholG: 0 },
        sourceLayer: "L2_catalog",
        isHiddenFat: true,
      });
    } else if (optionId === "oil_1tbsp") {
      labelRu = "Жарка ~1 ст.л. масла";
      ingredients.push({
        id: "__hidden_fat__",
        name: "Масло для жарки (1 ст.л.)",
        grams: 13.5,
        gramsMin: 10,
        gramsMax: 16,
        state: "as_packaged",
        category: "oil_fat",
        visibility: 1,
        per100g: { kcal: 884, proteinG: 0, fatG: 100, carbsG: 0, fiberG: 0, polyolsG: 0, alcoholG: 0 },
        sourceLayer: "L2_catalog",
        isHiddenFat: true,
      });
    } else if (optionId === "dressing_2tbsp") {
      labelRu = "Заправка ~2 ст.л.";
      ingredients.push({
        id: "__hidden_fat__",
        name: "Заправка / соус (2 ст.л.)",
        grams: 30,
        gramsMin: 24,
        gramsMax: 36,
        state: "as_packaged",
        category: "sauce",
        visibility: 1,
        per100g: { kcal: 550, proteinG: 1, fatG: 58, carbsG: 6, fiberG: 0, polyolsG: 0, alcoholG: 0 },
        sourceLayer: "L2_catalog",
        isHiddenFat: true,
      });
    }
  } else if (questionId === "q_bowl") {
    const targetG = optionId === "small" ? 220 : optionId === "large" ? 480 : 330;
    scaleAll(targetG / Math.max(20, draft.totalGrams), 0.5);
    labelRu = optionId === "small" ? "Маленькая ~220 г" : optionId === "large" ? "Большая ~480 г" : "Обычная ~330 г";
  } else if (questionId === "q_closed") {
    const targetG = optionId === "mini" ? 280 : optionId === "large" ? 550 : 400;
    scaleAll(targetG / Math.max(40, draft.totalGrams), 0.55);
    labelRu = optionId === "mini" ? "Мини ~280 г" : optionId === "large" ? "Большая ~550 г" : "Стандарт ~400 г";
  } else if (questionId === "q_drink") {
    const drinkMacros: Record<string, { name: string; per100g: MacroProfile; grams: number }> = {
      coffee_regular: {
        name: "Капучино / латте (обычн. молоко)",
        grams: 300,
        per100g: { kcal: 42, proteinG: 2.3, fatG: 2.2, carbsG: 3.3, fiberG: 0, polyolsG: 0, alcoholG: 0 },
      },
      coffee_oat: {
        name: "Капучино / латте (растит. молоко)",
        grams: 300,
        per100g: { kcal: 48, proteinG: 0.9, fatG: 1.6, carbsG: 7.2, fiberG: 0.4, polyolsG: 0, alcoholG: 0 },
      },
      coffee_syrup: {
        name: "Латте с сиропом / сахаром",
        grams: 320,
        per100g: { kcal: 68, proteinG: 2.1, fatG: 2.0, carbsG: 10.4, fiberG: 0, polyolsG: 0, alcoholG: 0 },
      },
      protein_water: {
        name: "Протеиновый коктейль на воде",
        grams: 300,
        per100g: { kcal: 40, proteinG: 8.0, fatG: 0.5, carbsG: 1.0, fiberG: 0, polyolsG: 0, alcoholG: 0 },
      },
    };
    const chosen = drinkMacros[optionId] ?? drinkMacros.coffee_regular;
    labelRu = chosen.name;
    ingredients = [
      {
        id: "__drink__",
        name: chosen.name,
        grams: chosen.grams,
        gramsMin: Math.round(chosen.grams * 0.9),
        gramsMax: Math.round(chosen.grams * 1.1),
        state: "as_packaged",
        category: "beverage",
        visibility: 1,
        per100g: chosen.per100g,
        sourceLayer: "L2_catalog",
      },
    ];
  } else if (questionId === "q_table") {
    if (optionId === "front_plate") {
      const fg = ingredients.filter((i) => i.isForeground !== false);
      ingredients = fg.length > 0 && fg.length < ingredients.length ? fg : ingredients.slice(0, Math.max(1, Math.ceil(ingredients.length / 2)));
      labelRu = "Только ближняя тарелка";
    } else if (optionId === "half_eaten") {
      scaleAll(0.5, 0.7);
      labelRu = "Съел половину";
    } else {
      labelRu = "Всё в кадре моё";
    }
  } else if (questionId === "q_cut") {
    if (optionId === "lean_cut") {
      ingredients = ingredients.map((i) =>
        i.category === "meat_fish_cooked" || i.category === "meat_fish_raw"
          ? { ...i, per100g: { ...i.per100g, fatG: round1(Math.max(1, i.per100g.fatG * 0.45)), kcal: round1(Math.max(85, i.per100g.kcal * 0.78)) } }
          : i,
      );
      labelRu = "Постная часть";
    } else if (optionId === "fatty_cut") {
      ingredients = ingredients.map((i) =>
        i.category === "meat_fish_cooked" || i.category === "meat_fish_raw"
          ? { ...i, per100g: { ...i.per100g, fatG: round1(i.per100g.fatG * 1.9 + 5), kcal: round1(i.per100g.kcal * 1.32 + 30) } }
          : i,
      );
      labelRu = "Жирная часть";
    } else {
      labelRu = "Готовая (как на фото)";
    }
  }

  const appliedAnswers = [
    ...draft.appliedAnswers.filter((a) => a.questionId !== questionId),
    { questionId, optionId, labelRu },
  ];

  return computePhotoUncertaintyAndQuestions({
    dishSummary: draft.dishSummary,
    sceneType: draft.sceneType,
    ingredients,
    visualVisibility: Math.min(1, draft.visualVisibility + 0.2),
    depthAmbiguity: questionId === "q_bowl" ? false : draft.depthAmbiguity,
    kitchenScale,
    sourceType,
    clarificationApplied: true,
    appliedAnswers,
    needsHiddenFatAudit: questionId === "q_fat" ? false : draft.needsHiddenFatAudit,
    initialSigmaKcal: draft.initialSigmaKcal,
  });
}

/** Adjusts grams or removes an ingredient directly inside the photo review sheet. */
export function updateDraftIngredient(
  draft: PhotoDraftState,
  index: number,
  patch: { grams?: number; remove?: boolean },
): { draft: PhotoDraftState; questions: ClarificationQuestion[] } {
  const next = draft.ingredients.map((i) => ({ ...i, per100g: { ...i.per100g } }));
  if (index >= 0 && index < next.length) {
    if (patch.remove) {
      next.splice(index, 1);
    } else if (typeof patch.grams === "number" && Number.isFinite(patch.grams)) {
      const g = Math.max(1, Math.min(3000, Math.round(patch.grams)));
      const orig = next[index];
      orig.grams = g;
      orig.gramsMin = Math.max(1, Math.round(g * 0.92));
      orig.gramsMax = Math.round(g * 1.08);
    }
  }
  return computePhotoUncertaintyAndQuestions({
    ...draft,
    ingredients: next,
    clarificationApplied: true,
    sourceType: draft.sourceType === "photo_plate" ? "photo_plate_clarified" : draft.sourceType,
    initialSigmaKcal: draft.initialSigmaKcal,
  });
}

/**
 * Compact Russian structured text summary of Frame 1 (<= 350 tokens) passed
 * alongside Frame 2 bytes so Frame 1's raw image is NEVER persisted anywhere.
 */
export function buildSecondFrameSummary(draft: PhotoDraftState): string {
  const items = draft.ingredients
    .slice(0, 12)
    .map((i) => `- ${i.name}: ${Math.round(i.grams)} г (${i.gramsMin}–${i.gramsMax} г), ${i.state}`)
    .join("\n");
  const answers =
    draft.appliedAnswers.length > 0
      ? `\nУточнения пользователя: ${draft.appliedAnswers.map((a) => a.labelRu).join("; ")}.`
      : "";
  return [
    `Первый кадр блюда: «${draft.dishSummary}» (~${Math.round(draft.totalMacros.kcal)} ± ${Math.round(draft.sigmaKcal)} ккал).`,
    `Распознанные ингредиенты:\n${items}`,
    answers,
    `Используй второй кадр (боковой ракурс, этикетка или весы), чтобы уточнить массу, состав и скрытые жиры БЕЗ создания дубликата.`,
  ]
    .join("\n")
    .slice(0, 1400);
}

/** Helper to compute final FoodEntry uncertainty payload from a committed PhotoDraftState. */
export function finalizePhotoDraftUncertainty(draft: PhotoDraftState) {
  const base = buildEntryMacrosAndUncertainty(
    {
      kcal: draft.totalGrams > 0 ? (draft.totalMacros.kcal * 100) / draft.totalGrams : 0,
      proteinG: draft.totalGrams > 0 ? (draft.totalMacros.proteinG * 100) / draft.totalGrams : 0,
      fatG: draft.totalGrams > 0 ? (draft.totalMacros.fatG * 100) / draft.totalGrams : 0,
      carbsG: draft.totalGrams > 0 ? (draft.totalMacros.carbsG * 100) / draft.totalGrams : 0,
      fiberG: draft.totalGrams > 0 ? (draft.totalMacros.fiberG * 100) / draft.totalGrams : 0,
      polyolsG: draft.totalGrams > 0 ? (draft.totalMacros.polyolsG * 100) / draft.totalGrams : 0,
      alcoholG: draft.totalGrams > 0 ? (draft.totalMacros.alcoholG * 100) / draft.totalGrams : 0,
    },
    Math.max(1, draft.totalGrams),
    draft.sourceType,
    draft.effectiveCv,
  );
  return {
    ...base,
    sigmaKcal: round1(draft.sigmaKcal),
    rhoIntra: draft.rhoIntra,
    effectiveCv: draft.effectiveCv,
  };
}
