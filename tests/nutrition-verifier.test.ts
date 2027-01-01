import test from "node:test";
import assert from "node:assert/strict";
import {
  buildEntryMacrosAndUncertainty,
  computeAtwaterKcal,
  SOURCE_ERROR_PROFILE,
  validateGs1Barcode,
  verifyNutritionItem,
} from "../src/domain/NutritionVerifier";

test("NUT-01 rejects negative, NaN, and non-positive portions", () => {
  const neg = verifyNutritionItem({
    macrosPer100g: { kcal: 100, proteinG: -1, fatG: 2, carbsG: 10 },
    portionGrams: 100,
    sourceType: "weighed_db",
  });
  assert.equal(neg.status, "REJECT");
  assert.equal(neg.violations[0].ruleId, "NUT-01");

  const zeroG = verifyNutritionItem({
    macrosPer100g: { kcal: 100, proteinG: 10, fatG: 2, carbsG: 10 },
    portionGrams: 0,
    sourceType: "weighed_db",
  });
  assert.equal(zeroG.status, "REJECT");
  assert.equal(zeroG.violations[0].ruleId, "NUT-01");
});

test("NUT-02 handles mass conservation rounding and >105g rejection", () => {
  const rounded = verifyNutritionItem({
    macrosPer100g: { kcal: 560, proteinG: 30, fatG: 35, carbsG: 36.2 },
    portionGrams: 100,
    sourceType: "label_ocr",
  });
  assert.equal(rounded.status, "FLAG_UNCERTAIN");
  assert.ok(rounded.violations.some((v) => v.ruleId === "NUT-02"));

  const norm = verifyNutritionItem({
    macrosPer100g: { kcal: 590, proteinG: 30, fatG: 40, carbsG: 34 },
    portionGrams: 100,
    sourceType: "label_ocr",
  });
  assert.ok(norm.violations.some((v) => v.ruleId === "NUT-02" && v.policy === "AUTO_FIX"));
  const sum =
    norm.normalizedMacrosPer100g.proteinG +
    norm.normalizedMacrosPer100g.fatG +
    norm.normalizedMacrosPer100g.carbsG;
  assert.ok(Math.abs(sum - 100) <= 0.3);

  const bad = verifyNutritionItem({
    macrosPer100g: { kcal: 600, proteinG: 40, fatG: 40, carbsG: 30 },
    portionGrams: 100,
    sourceType: "label_ocr",
  });
  assert.equal(bad.status, "REJECT");
  assert.equal(bad.violations[0].ruleId, "NUT-02");
});

test("NUT-03 caps 900..905 and NUT-04 auto-converts kJ to kcal before cap", () => {
  const kj = verifyNutritionItem({
    macrosPer100g: { kcal: 1435, proteinG: 13.3, fatG: 3.4, carbsG: 71.5, fiberG: 0 },
    portionGrams: 100,
    sourceType: "label_ocr",
  });
  assert.equal(kj.status, "AUTO_FIX");
  assert.ok(kj.violations.some((v) => v.ruleId === "NUT-04"));
  assert.ok(kj.normalizedMacrosPer100g.kcal > 335 && kj.normalizedMacrosPer100g.kcal < 350);

  const oil = verifyNutritionItem({
    macrosPer100g: { kcal: 904, proteinG: 0, fatG: 100, carbsG: 0 },
    portionGrams: 15,
    sourceType: "verified_barcode",
  });
  assert.equal(oil.normalizedMacrosPer100g.kcal, 900);
  assert.ok(oil.violations.some((v) => v.ruleId === "NUT-03"));

  const impossible = verifyNutritionItem({
    macrosPer100g: { kcal: 980, proteinG: 0, fatG: 100, carbsG: 0 },
    portionGrams: 15,
    sourceType: "verified_barcode",
  });
  assert.equal(impossible.status, "REJECT");
  assert.ok(impossible.violations.some((v) => v.ruleId === "NUT-03"));
});

test("NUT-05 passes TR CU 022/2011 rounding and NUT-06 accepts polyol protein bars", () => {
  // Valid protein bar with fiber + maltitol
  const bar = verifyNutritionItem({
    macrosPer100g: { kcal: 305, proteinG: 33.3, fatG: 11.7, carbsG: 5, fiberG: 25, polyolsG: 8 },
    portionGrams: 60,
    sourceType: "label_ocr",
    category: "bar",
  });
  assert.equal(bar.status, "PASS");
  assert.ok(computeAtwaterKcal(bar.normalizedMacrosPer100g) > 290);

  // Bar with erythritol declared inside total carbs (label kcal < Atwater)
  const erythritolBar = verifyNutritionItem({
    macrosPer100g: { kcal: 245, proteinG: 30, fatG: 8, carbsG: 26, fiberG: 0, polyolsG: 0 },
    portionGrams: 60,
    sourceType: "label_ocr",
    category: "bar",
  });
  assert.equal(erythritolBar.status, "FLAG_UNCERTAIN");
  assert.ok(erythritolBar.violations.some((v) => v.ruleId === "NUT-06"));
  assert.equal(erythritolBar.normalizedMacrosPer100g.kcal, 245); // preserves label kcal
});

test("NUT-07 rejects gross Atwater gap for OFF L3 and auto-fixes LLM draft", () => {
  const offBad = verifyNutritionItem({
    macrosPer100g: { kcal: 500, proteinG: 10, fatG: 5, carbsG: 20 },
    portionGrams: 100,
    sourceType: "verified_barcode",
    originKind: "off_l3",
  });
  assert.equal(offBad.status, "REJECT");
  assert.ok(offBad.violations.some((v) => v.ruleId === "NUT-07"));

  const llmFix = verifyNutritionItem({
    macrosPer100g: { kcal: 500, proteinG: 10, fatG: 5, carbsG: 20 },
    portionGrams: 100,
    sourceType: "text_portion_est",
    originKind: "llm",
  });
  assert.equal(llmFix.status, "AUTO_FIX");
  assert.equal(llmFix.normalizedMacrosPer100g.kcal, 165);
  assert.ok(llmFix.adjustedCv > SOURCE_ERROR_PROFILE.text_portion_est.cv);
});

test("NUT-08..NUT-10 detect humidity mismatch, unrealistic portion, and impossible category macros", () => {
  const dryAsCooked = verifyNutritionItem({
    macrosPer100g: { kcal: 343, proteinG: 13.3, fatG: 3.4, carbsG: 71.5 },
    portionGrams: 200,
    sourceType: "weighed_db",
    category: "grain_cooked",
  });
  assert.ok(dryAsCooked.violations.some((v) => v.ruleId === "NUT-08"));

  const oilHuge = verifyNutritionItem({
    macrosPer100g: { kcal: 884, proteinG: 0, fatG: 100, carbsG: 0 },
    portionGrams: 1500,
    sourceType: "photo_plate",
    category: "oil_fat",
  });
  assert.equal(oilHuge.status, "REJECT");
  assert.ok(oilHuge.violations.some((v) => v.ruleId === "NUT-09"));

  const appleProtein = verifyNutritionItem({
    macrosPer100g: { kcal: 160, proteinG: 30, fatG: 0.2, carbsG: 10 },
    portionGrams: 150,
    sourceType: "llm_fallback_est",
    category: "fruit_veg",
  });
  assert.equal(appleProtein.status, "REJECT");
  assert.ok(appleProtein.violations.some((v) => v.ruleId === "NUT-10"));
});

test("NUT-11 validates GS1 check digit and flags local weight prefixes 20..29", () => {
  assert.equal(validateGs1Barcode("4607065370108").valid, false);
  // Real EAN-13 example: 4006381333931
  const validGlobal = validateGs1Barcode("4006381333931");
  assert.equal(validGlobal.valid, true);
  assert.equal(validGlobal.isLocalWeightCode, false);

  // Prefix 22 weight barcode with valid mod-10 digit: 220000000001 -> weighted sum = 2*1+2*3+1*3 = 11 -> check = 9
  const localWeight = validateGs1Barcode("2200000000019");
  assert.equal(localWeight.valid, true);
  assert.equal(localWeight.isLocalWeightCode, true);
  const res = verifyNutritionItem({
    macrosPer100g: { kcal: 120, proteinG: 20, fatG: 4, carbsG: 0 },
    portionGrams: 350,
    sourceType: "verified_barcode",
    barcodeEan: "2200000000019",
  });
  assert.ok(res.violations.some((v) => v.ruleId === "NUT-11"));
});

test("NUT-12..NUT-14 check recipe yield corridor, hidden fats audit, and daily anomaly", () => {
  const res = verifyNutritionItem({
    macrosPer100g: { kcal: 220, proteinG: 18, fatG: 12, carbsG: 10 },
    portionGrams: 300,
    sourceType: "photo_plate",
    category: "prepared_dish",
    recipeYieldRatio: 7.2,
    photoNeedsHiddenFatAudit: true,
    hasHiddenFatsLogged: false,
    projectedDayKcal: 8500,
  });
  assert.ok(res.violations.some((v) => v.ruleId === "NUT-12"));
  assert.ok(res.violations.some((v) => v.ruleId === "NUT-13"));
  assert.ok(res.violations.some((v) => v.ruleId === "NUT-14"));
  assert.equal(res.adjustedCv, 0.3);
  assert.equal(res.requiresUserConfirmation, true);
});

test("buildEntryMacrosAndUncertainty computes canonical sigma and rho_intra", () => {
  const scaled = buildEntryMacrosAndUncertainty(
    { kcal: 200, proteinG: 20, fatG: 8, carbsG: 12, fiberG: 2, polyolsG: 0, alcoholG: 0 },
    250,
    "photo_plate",
  );
  assert.equal(scaled.macros.kcal, 500);
  assert.equal(scaled.sigmaKcal, 125); // 500 * 0.25
  assert.equal(scaled.rhoIntra, 0.7);
  assert.equal(scaled.confidence, 0.55);
});
