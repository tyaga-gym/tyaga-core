import assert from "node:assert/strict";
import test from "node:test";
import { entrySpec, exerciseById, exerciseCatalog, recordingLabel } from "../src/lib/catalog";
import { EXERCISE_PROFILES_V3 } from "../src/domain/BiomechanicsCatalogV3";
import { SEED_KINEMATICS_74 } from "../src/domain/KinematicSeed74";
import { ImportNameMatcher } from "../src/domain/ImportNameMatcher";
import { TrainingVolume } from "../src/domain/TrainingVolume";

const back = "back-extension-weighted";
const press = "french-press-cable";
const first = (text: string) => exerciseCatalog.search({ text })[0]?.id;

test("Обычная гиперэкстензия, дополнительный вес и варианты французского жима находятся отдельно", () => {
  assert.equal(first("гиперэкстензия"), "back-extension");
  for (const q of ["Гиперэкстензия с весом", "гипер с блином", "гипер с весом", "weighted hyperextension"]) {
    assert.equal(first(q), back, q);
  }
  for (const q of ["Французский жим в блоке", "французский жим на блоке", "франц кроссовер", "cable french press"]) {
    assert.equal(first(q), press, q);
  }
  assert.equal(first("французский жим лёжа"), "skullcrusher-ez");
  assert.equal(first("разгибания с канатом из-за головы"), "extension-overhead-cable");
  assert.equal(exerciseById("back-extension")?.recording.loadMode, "bodyweight");
  assert.equal(exerciseById(back)?.recording.loadMode, "added_bodyweight");
  assert.equal(exerciseById(press)?.recording.loadMode, "machine_stack");
  assert.ok(exerciseCatalog.search({ zone: "triceps" }).some((e) => e.id === press));
  assert.ok(exerciseCatalog.search({ zone: "back" }).some((e) => e.id === back));
});

test("Добавочный груз и стек имеют собственные правила записи и не дают ложного 1ПМ", () => {
  const set = { id: "s", weight: 12.5, reps: 10, rir: 2, done: true, warmup: false };
  for (const [id, family, label] of [[back, "hinge_iso", "кг дополнительного веса"], [press, "triceps_overhead", "кг на тренажёре"]]) {
    const entry = { ...entrySpec(id), sets: [set] };
    assert.equal(recordingLabel(entry), label);
    assert.equal(TrainingVolume.e1rm(set, entry), null);
    assert.equal(EXERCISE_PROFILES_V3[id].family, family);
    assert.ok(SEED_KINEMATICS_74[id]);
  }
});

test("Импорт различает гиперэкстензию без груза и с грузом и не подменяет французский жим штангой", () => {
  assert.equal(ImportNameMatcher.classify("Back Extension").exercise?.id, "back-extension");
  assert.equal(ImportNameMatcher.classify("Back Extension", [], true).exercise?.id, back);
  assert.equal(ImportNameMatcher.classify("Back Extension (Weighted)").exercise?.id, back);
  assert.equal(ImportNameMatcher.classify("Weighted Hyperextension").exercise?.id, back);
  assert.equal(ImportNameMatcher.classify("Back Extension (Machine)", [], true).exercise, null);
  assert.equal(ImportNameMatcher.classify("French Press (Barbell)").exercise, null);
  assert.equal(ImportNameMatcher.classify("French Press (Cable)").exercise?.id, press);
  assert.equal(ImportNameMatcher.classify("Французский жим в блоке").exercise?.id, press);
});
