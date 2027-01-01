import assert from "node:assert/strict";
import test from "node:test";
import {
  applyClarificationChip,
  buildSecondFrameSummary,
  computePhotoUncertaintyAndQuestions,
  evaluatePhotoTriage,
  parseGs1DataMatrixToEan13,
  updateDraftIngredient,
  validateKitchenScaleReading,
  type PhotoTriageSignals,
} from "../src/domain/PhotoAnalysisEngine";

const cleanSignals: PhotoTriageSignals = {
  isFoodOrPackage: 0.96,
  sceneType: "single_dish",
  sceneConfidence: 0.91,
  blurWeightedScore: 0.4,
  blurExtremeProb: 0.02,
  tooDarkProb: 0.05,
  overexposedProb: 0.04,
  coveredOrClosedProb: 0.03,
  tooFarProb: 0.05,
  croppedProb: 0.04,
  labelReadableProb: 0.9,
  packagedFrontOnlyProb: 0.05,
  scaleDisplayVisibleProb: 0.1,
  depthAmbiguityProb: 0.2,
};

test("parseGs1DataMatrixToEan13 extracts valid EAN-13 from Chestny ZNAK GS1 string", () => {
  const res = parseGs1DataMatrixToEan13("]d20104607223115403215abc\u001d93dGVz");
  assert.equal(res.isChestnyZnak, true);
  assert.equal(res.rawGtin14, "04607223115403");
  assert.equal(res.ean13, "4607223115403");
  assert.equal(typeof res.valid, "boolean");

  const upc = parseGs1DataMatrixToEan13("036000291452");
  assert.equal(upc.valid, true);
  assert.equal(upc.ean13, "0036000291452");
  assert.equal(upc.format, "UPC-A");
});

test("evaluatePhotoTriage gates blur, darkness, closed lid, non-food, front pack and scale", () => {
  assert.equal(evaluatePhotoTriage(cleanSignals).decision, "proceed");
  assert.equal(evaluatePhotoTriage({ ...cleanSignals, isFoodOrPackage: 0.1 }).reasonCode, "not_food");
  assert.equal(evaluatePhotoTriage({ ...cleanSignals, blurWeightedScore: 2.4 }).reasonCode, "blurry");
  assert.equal(evaluatePhotoTriage({ ...cleanSignals, tooDarkProb: 0.82 }).reasonCode, "too_dark");
  assert.equal(evaluatePhotoTriage({ ...cleanSignals, overexposedProb: 0.85 }).reasonCode, "overexposed");
  assert.equal(evaluatePhotoTriage({ ...cleanSignals, coveredOrClosedProb: 0.88 }).reasonCode, "covered");
  assert.equal(
    evaluatePhotoTriage({ ...cleanSignals, sceneType: "nutrition_label", labelReadableProb: 0.3 }).reasonCode,
    "label_unreadable",
  );
  const front = evaluatePhotoTriage({ ...cleanSignals, sceneType: "packaged_front", packagedFrontOnlyProb: 0.86 });
  assert.equal(front.decision, "front_pack_prompt");
  assert.equal(front.allowForcePhotoEstimate, true);

  const scale = evaluatePhotoTriage({ ...cleanSignals, sceneType: "dish_on_scale", scaleDisplayVisibleProb: 0.88 });
  assert.equal(scale.mediaResolution, "high");
  assert.equal(scale.activateScaleOcr, true);
});

test("validateKitchenScaleReading distinguishes zeroed net weight vs forgotten tare", () => {
  const netSingle = validateKitchenScaleReading(
    200,
    { detected: true, readingValue: 212, unit: "g", ocrConfidence: 0.92, vesselOnScale: true },
    1,
  );
  assert.equal(netSingle.status, "net_confirmed");
  assert.equal(netSingle.scaledCv, 0.05);

  const netComposite = validateKitchenScaleReading(
    300,
    { detected: true, readingValue: 330, unit: "g", ocrConfidence: 0.9, vesselOnScale: true },
    3,
  );
  assert.equal(netComposite.status, "net_confirmed");
  assert.equal(netComposite.scaledCv, 0.08);

  const tare = validateKitchenScaleReading(
    310,
    { detected: true, readingValue: 690, unit: "g", ocrConfidence: 0.91, vesselOnScale: true },
    2,
  );
  assert.equal(tare.status, "possible_tare_included");
  assert.equal(tare.deltaGrams, 380);

  const lowConf = validateKitchenScaleReading(
    200,
    { detected: true, readingValue: 205, unit: "g", ocrConfidence: 0.4, vesselOnScale: false },
    1,
  );
  assert.equal(lowConf.status, "ignored");
});

test("computePhotoUncertaintyAndQuestions caps questions at 2 and narrows sigma after chip", () => {
  const { draft, questions } = computePhotoUncertaintyAndQuestions({
    dishSummary: "Жареная гречка с куриной грудкой в глубокой тарелке",
    sceneType: "single_dish",
    ingredients: [
      {
        id: "i1",
        name: "Гречка варёная",
        grams: 220,
        gramsMin: 150,
        gramsMax: 300,
        state: "cooked_boiled",
        category: "grain_cooked",
        visibility: 0.7,
        per100g: { kcal: 110, proteinG: 4.2, fatG: 1.1, carbsG: 21, fiberG: 2.7, polyolsG: 0, alcoholG: 0 },
        sourceLayer: "L2_catalog",
      },
      {
        id: "i2",
        name: "Куриная грудка жареная",
        grams: 160,
        gramsMin: 110,
        gramsMax: 220,
        state: "cooked_dry_heat",
        category: "meat_fish_cooked",
        visibility: 0.8,
        per100g: { kcal: 165, proteinG: 31, fatG: 3.6, carbsG: 0, fiberG: 0, polyolsG: 0, alcoholG: 0 },
        sourceLayer: "L2_catalog",
      },
    ],
    visualVisibility: 0.55,
    depthAmbiguity: true,
    sourceType: "photo_plate",
    clarificationApplied: false,
    appliedAnswers: [],
    needsHiddenFatAudit: true,
  });

  assert.equal(draft.route, "clarify");
  assert.ok(questions.length >= 1 && questions.length <= 2);

  const after = applyClarificationChip(draft, "q_fat", "oil_1tbsp");
  assert.equal(after.draft.clarificationApplied, true);
  assert.equal(after.draft.sourceType, "photo_plate_clarified");
  assert.ok(after.draft.totalMacros.kcal > draft.totalMacros.kcal + 100);
  assert.ok(after.draft.effectiveCv < 0.25);

  const edited = updateDraftIngredient(after.draft, 0, { grams: 250 });
  assert.equal(edited.draft.ingredients[0].grams, 250);

  const summary = buildSecondFrameSummary(edited.draft);
  assert.match(summary, /Первый кадр блюда/);
  assert.ok(summary.length <= 1400);
});
