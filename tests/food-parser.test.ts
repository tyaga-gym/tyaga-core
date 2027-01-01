import test from "node:test";
import assert from "node:assert/strict";
import { normalizeRuFoodQuery, searchSeedCatalog } from "../src/data/FoodCatalogSeed";
import {
  computeRecipeMacros,
  parseBotMessage,
  parseReplyEditInstruction,
  resolveCookingState,
  splitFoodSegments,
  toggleRawCookedMacros,
} from "../src/domain/FoodTextParser";

test("normalizeRuFoodQuery replaces ё→е while strictly preserving й", () => {
  assert.equal(normalizeRuFoodQuery("Йогурт, вёдро, майонез вв 5%"), "йогурт , ведро , майонез вкусвилл 5%");
  const hits = searchSeedCatalog("йогурт греческий", 3);
  assert.ok(hits.length > 0);
  assert.ok(hits[0].canonicalName.toLowerCase().includes("йогурт"));
});

test("resolveCookingState handles explicit markers, mass heuristics, and 86..149g gray zone", () => {
  assert.equal(resolveCookingState("гречка сухая", "grain_dry", 100).state, "raw_dry");
  assert.equal(resolveCookingState("гречка варёная", "grain_cooked", 100).state, "cooked_boiled");
  assert.equal(resolveCookingState("курица на гриле", "meat_fish_cooked", 180).state, "cooked_dry_heat");

  assert.equal(resolveCookingState("гречка", "grain_cooked", 200).state, "cooked_boiled");
  assert.equal(resolveCookingState("гречка", "grain_dry", 70).state, "raw_dry");
  const gray = resolveCookingState("гречка", "grain_cooked", 100);
  assert.equal(gray.needsClarification, true);
  assert.equal(gray.reason, "gray_zone");

  // Remembers user preference
  const pref = resolveCookingState("гречка", "grain_cooked", 100, { defaultGrainMode: "raw_dry" });
  assert.equal(pref.state, "raw_dry");
  assert.equal(pref.needsClarification, false);
});

test("toggleRawCookedMacros conserves nutrients using yield factor Y", () => {
  const dry = { kcal: 343, proteinG: 13.3, fatG: 3.4, carbsG: 71.5, fiberG: 10, polyolsG: 0, alcoholG: 0 };
  const cooked = toggleRawCookedMacros(dry, "raw_dry", 3.0);
  assert.equal(cooked.nextState, "cooked_boiled");
  assert.ok(Math.abs(cooked.nextMacrosPer100g.kcal - 114.3) < 0.2);

  const back = toggleRawCookedMacros(cooked.nextMacrosPer100g, "cooked_boiled", 3.0);
  assert.equal(back.nextState, "raw_dry");
  assert.ok(Math.abs(back.nextMacrosPer100g.kcal - 343) < 0.6);
});

test("parseBotMessage recognizes bodyweight, creatine, day close, repeat, and linking", () => {
  assert.deepEqual(parseBotMessage("вес 82,4 утром", "2027-01-01"), {
    kind: "log_body_weight",
    weightKg: 82.4,
    note: "утром",
    logDate: "2027-01-01",
  });
  assert.equal(parseBotMessage("начал креатин", "2027-01-01").kind, "creatine_event");
  assert.equal(parseBotMessage("перестал пить креатин", "2027-01-01").kind, "creatine_event");
  const close = parseBotMessage("на сегодня всё", "2027-01-01");
  assert.equal(close.kind, "close_day");
  const inc = parseBotMessage("считал не всё", "2027-01-01");
  assert.equal(inc.kind, "close_day");
  if (inc.kind === "close_day") assert.equal(inc.markIncomplete, true);
  assert.equal(parseBotMessage("как вчера завтрак", "2027-01-01").kind, "repeat_meal");
  assert.equal(parseBotMessage("/start lnk_abcdefghij0123456789XYZ", "2027-01-01").kind, "link_account");
});

test("splitFoodSegments parses Russian household measures and yesterday preamble", () => {
  const segs = splitFoodSegments(
    "вчера вечером 200г гречки варёной, 180г куриной грудки на гриле, ст.л. оливкового масла",
    "2027-01-02",
  );
  assert.equal(segs.length, 3);
  assert.equal(segs[0].dateIso, "2027-01-01");
  assert.equal(segs[0].grams, 200);
  assert.equal(segs[0].weightStateHint, "cooked_boiled");
  assert.equal(segs[1].grams, 180);
  assert.equal(segs[1].weightStateHint, "cooked_dry_heat");
  assert.equal(segs[2].grams, 15);
  assert.equal(segs[2].unitLabel, "ст.л.");

  const pack = splitFoodSegments("пачка творога савушкин 5%", "2027-01-02");
  assert.equal(pack[0].grams, 350);
});

test("parseReplyEditInstruction parses deterministic reply edits", () => {
  assert.deepEqual(parseReplyEditInstruction("без соуса"), { kind: "remove_sauce" });
  assert.deepEqual(parseReplyEditInstruction("не 200 а 120"), {
    kind: "replace_weight",
    fromGrams: 200,
    toGrams: 120,
  });
  assert.deepEqual(parseReplyEditInstruction("250г"), { kind: "set_weight", grams: 250 });
  assert.deepEqual(parseReplyEditInstruction("добавь яйцо"), { kind: "add_text", text: "яйцо" });
});

test("computeRecipeMacros calculates pot yield and flags NUT-12 outliers", () => {
  const ok = computeRecipeMacros(
    [
      {
        name: "говядина",
        grams: 500,
        macrosPer100g: { kcal: 143, proteinG: 21.4, fatG: 6.2, carbsG: 0, fiberG: 0, polyolsG: 0, alcoholG: 0 },
      },
      {
        name: "картофель",
        grams: 400,
        macrosPer100g: { kcal: 77, proteinG: 2, fatG: 0.1, carbsG: 17.5, fiberG: 2.2, polyolsG: 0, alcoholG: 0 },
      },
    ],
    1800,
    6,
  );
  assert.equal(ok.yieldWarning, false);
  assert.equal(ok.yieldRatio, 2.0);
  assert.ok(ok.per100gCooked && ok.per100gCooked.kcal > 50);

  const bad = computeRecipeMacros(
    [
      {
        name: "гречка",
        grams: 200,
        macrosPer100g: { kcal: 343, proteinG: 13, fatG: 3, carbsG: 71, fiberG: 10, polyolsG: 0, alcoholG: 0 },
      },
    ],
    1500, // forgotten pot tare
  );
  assert.equal(bad.yieldWarning, true);
});
