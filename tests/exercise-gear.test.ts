import assert from "node:assert/strict";
import test from "node:test";
import { gearFor, gearNames, hasGear, type Gear } from "../src/domain/ExerciseGear";
import { resistanceNotes } from "../src/domain/ResistanceCatalog";
import { EXERCISES, exerciseById } from "../src/lib/catalog";
import type { Exercise } from "../src/lib/types";

const all = Object.keys(gearNames) as Gear[];
const exercise = (id: string) => {
  const e = exerciseById(id);
  assert.ok(e, id);
  return e;
};
function expectGear(ids: string[], ...required: Gear[]) {
  for (const id of ids) assert.deepEqual(gearFor(exercise(id)), required, id);
}

test("Охват точно совпадает с 94 редакционными разборами; у каждой категории есть карточки и уникальная короткая подпись", () => {
  const reviewed = EXERCISES.filter(e => resistanceNotes(e));
  assert.equal(reviewed.length, 94);
  assert.deepEqual(EXERCISES.filter(e => gearFor(e) !== undefined).map(e => e.id), reviewed.map(e => e.id));
  const used = new Set<Gear>();
  for (const e of reviewed) {
    const required = gearFor(e);
    assert.ok(required, e.id);
    assert.equal(new Set(required).size, required.length, e.id);
    for (const category of required) {
      assert.ok(Object.hasOwn(gearNames, category), e.id);
      used.add(category);
    }
  }
  assert.deepEqual(used, new Set(all));
  assert.equal(new Set(Object.values(gearNames)).size, all.length);
  for (const label of Object.values(gearNames)) {
    assert.match(label, /[а-яё]/iu);
    assert.equal(label, label.trim());
    assert.ok(label.length <= 24, label);
  }
});

test("Без фильтра подходят все разобранные варианты, с пустым — только пять без снарядов и опор", () => {
  const free = EXERCISES.filter(e => hasGear(e, [])).map(e => e.id).sort();
  assert.deepEqual(free, ["body-squat", "calf-standing", "crunch", "glute-bridge", "pushup"]);
  expectGear(free);
  for (const e of EXERCISES) {
    const required = gearFor(e);
    assert.equal(hasGear(e), !!resistanceNotes(e), e.id);
    assert.equal(hasGear(e, all), !!resistanceNotes(e), e.id);
    if (!required) continue;
    assert.ok(hasGear(e, Object.freeze([...required].reverse())), e.id);
    for (const key of required) {
      const almost = all.filter(k => k !== key);
      assert.equal(hasGear(e, [...almost, ...almost]), false, `${e.id}: нельзя без ${key}`);
    }
  }
});

test("Свой вес не означает отсутствие опоры: отличаем вис, брусья, гравитрон, груз, ролик и специальную скамью", () => {
  expectGear(["pullup", "hanging-leg-raise"], "bar");
  expectGear(["pullup-weighted"], "bar", "extra");
  expectGear(["dip-bodyweight"], "parallel");
  expectGear(["dip-weighted"], "parallel", "extra");
  expectGear(["pullup-assisted", "seated-dip-machine"], "machine");
  expectGear(["back-extension"], "hyper");
  expectGear(["back-extension-weighted"], "hyper", "extra");
  expectGear(["crunch-incline-plate"], "plate", "incline");
  expectGear(["ab-roller"], "roller");
  assert.equal(hasGear(exercise("pullup-assisted"), ["bar", "extra"]), false);
  assert.equal(hasGear(exercise("dip-weighted"), ["parallel"]), false);
  assert.equal(hasGear(exercise("crunch-incline-plate"), ["barbell", "bench", "extra"]), false);
});

test("Снаряд без нужной опоры не подходит: скамья, спинка, Скотт, тумба, стойки, шарнир и специальные грифы", () => {
  expectGear(["bench", "close-grip-bench"], "barbell", "bench", "rack");
  expectGear(["incline-bar"], "barbell", "incline", "rack");
  expectGear(["squat", "front-squat", "lunge-bar", "ohp-bar", "push-press"], "barbell", "rack");
  expectGear(["barbell-hip-thrust"], "barbell", "bench");
  expectGear(["deadlift-bar", "deadlift-stiff", "rdl", "row-bent-bar", "row-yates", "shrug-bar", "curl-bar"], "barbell");
  expectGear(["trap-bar-deadlift"], "trap");
  expectGear(["landmine-row", "meadows-row"], "barbell", "landmine");
  expectGear(["curl-reverse-ez"], "ez");
  expectGear(["curl-preacher-ez"], "ez", "preacher");
  expectGear(["skullcrusher-ez"], "ez", "incline");
  expectGear(["curl-preacher-machine"], "machine");
  expectGear(["curl", "hammer", "goblet", "db-rdl", "lateral", "lunge-reverse"], "dumbbell");
  expectGear(["flat-db-press", "fly-db-flat", "db-row", "triceps-db", "bulgarian-split-squat"], "dumbbell", "bench");
  expectGear(["incline-db", "ohp", "hammer-seated", "shrug-db-incline", "curl-incline-db"], "dumbbell", "incline");
  expectGear(["step-up-db"], "dumbbell", "step");
  assert.equal(hasGear(exercise("curl-preacher-ez"), ["ez", "bench", "incline"]), false);
  assert.equal(hasGear(exercise("flat-db-press"), ["dumbbell", "incline"]), false);
});

test("Блок, самостоятельная машина и шарнир не смешиваются из-за общего правила веса или случайной подстроки", () => {
  expectGear(["fly", "high-cable-fly", "lat-pulldown", "pulldown-reverse", "pulldown-neutral", "row", "row-v-grip",
    "row-single-cable", "pullover-cable", "facepull-er", "lateral-cable-single", "triceps-push", "extension-overhead-cable",
    "french-press-cable", "extension-v-pushdown", "curl-cable", "cable-crunch", "woodchopper-cable"], "cable");
  expectGear(["pec-deck-fly", "rear-delt-fly", "t-bar-row", "row-chest-supported", "hammer-row-machine", "chest-press-machine",
    "incline-chest-press-machine", "shoulder-press-machine", "lateral-machine", "crunch-machine", "leg-extension", "legpress",
    "legcurl-seated", "legcurl-prone", "hack-squat", "smith-squat", "pendulum-squat", "calf-legpress", "calf-seated", "calf-standing-machine"], "machine");
  const renamed = { ...exercise("row-yates"), name: "Молотки в кроссовере на скамье Скотта", nameEn: "Dumbbell press",
    variant: "С гантелью на брусьях", equipment: "dumbbells" as const, recording: exercise("fly").recording };
  assert.deepEqual(gearFor(renamed), ["barbell"]);
  const result = gearFor(renamed)!;
  assert.ok(Reflect.set(result, 0, "cable") || Object.isFrozen(result));
  expectGear(["row-yates"], "barbell");
});

test("Нет подбора по совпавшему ID у чужой, архивной, незнакомой, временной или непроверенной карточки", () => {
  const e = exercise("bench");
  const source: Exercise["source"] = {
    provider: "wger", release: "test", importedAt: "2026-01-01",
    record: { id: e.id, sourceId: 1, uuid: "test", contentHash: "test", name: e.name, nameEn: e.nameEn, language: "ru",
      instructions: "", category: "", equipment: [], muscles: [], secondaryMuscles: [], aliases: [], variationGroup: null,
      sourceUpdatedAt: "", attributions: [], adaptation: "", loggable: true },
  };
  const excluded: (Exercise | undefined)[] = [
    undefined, exerciseById("bench", 1), { ...e, source }, { ...e, catalogRevision: 1 },
    { ...e, custom: { familyId: e.familyId, declaredZones: e.primary, basedOnExerciseId: e.id } },
    { ...e, recording: { ...e.recording, type: "duration" } },
    { ...e, recording: { ...e.recording, loadMode: "legacy_unspecified" } },
    { ...e, provenance: { ...e.provenance, reviewStatus: "legacy-unreviewed" } },
    { ...e, provenance: { ...e.provenance, reviewStatus: "source-unreviewed" } },
    { ...e, provenance: { ...e.provenance, reviewStatus: "user-declared" } },
    ...["bench-custom", "curl-barbell-cable", "", "__proto__", "constructor", "toString"].map(id => ({ ...e, id })),
  ];
  for (const item of excluded) {
    assert.equal(gearFor(item), undefined, item?.id ?? "нет упражнения");
    assert.equal(hasGear(item), false, item?.id ?? "нет упражнения");
    assert.equal(hasGear(item, []), false, item?.id ?? "нет упражнения");
    assert.equal(hasGear(item, all), false, item?.id ?? "нет упражнения");
  }
});
