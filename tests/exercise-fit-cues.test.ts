import assert from "node:assert/strict";
import test from "node:test";
import type { BiomechanicsProfile } from "../src/domain/BiomechanicsProfile";
import { fitCue } from "../src/domain/ExerciseFitCues";
import { EXERCISES, exerciseById } from "../src/lib/catalog";
import type { ExecutionProfile, Exercise } from "../src/lib/types";

const legs = { measurements: { femurCm: 47.5, tibiaCm: 40 } };
const arms = { measurements: { upperArmCm: 33, forearmCm: 26.5 } };
const mode = { longLevers: true };
const all = { ...mode, biacromialCm: 41.5, measurements: { ...legs.measurements, ...arms.measurements,
  armCm: 68, torsoCm: 55, ankleLeftCm: 0, ankleRightCm: 7.5 } };
function cue(id: string, profile: Partial<BiomechanicsProfile>, execution?: ExecutionProfile) {
  const exercise = exerciseById(id);
  assert.ok(exercise, id);
  return fitCue(exercise, profile, execution);
}

test("Своим, архивным, внешним, непроверенным и временным вариантам нельзя присвоить даже приоритет режима", () => {
  const e = exerciseById("db-row")!;
  const excluded: (Exercise | undefined)[] = [undefined, exerciseById(e.id, 1), { ...e, catalogRevision: 1 },
    { ...e, provenance: { ...e.provenance, reviewStatus: "user-declared" } },
    { ...e, custom: { familyId: e.familyId, declaredZones: e.primary, basedOnExerciseId: e.id } },
    { ...e, source: { provider: "wger", release: "test", importedAt: "test", record: {
      id: e.id, sourceId: 1, uuid: "test", contentHash: "test", name: e.name, nameEn: e.nameEn, language: "ru",
      instructions: "", category: "", equipment: [], muscles: [], secondaryMuscles: [], variationGroup: null,
      aliases: [], sourceUpdatedAt: "", attributions: [], adaptation: "", loggable: true,
    } } }, { ...e, recording: { ...e.recording, type: "duration" } }, { ...e, id: "unknown" }, { ...e, id: "constructor" }];
  for (const ex of excluded) assert.equal(fitCue(ex, all, { elbowFlexionDeg: 90 }), undefined);
});

test("При бедре длиннее голени приоритет получают только спинка жима и направляющие гакка, а присед остаётся вариантом", () => {
  const ids = EXERCISES.filter(e => fitCue(e, legs)?.advantage).map(e => e.id).sort();
  assert.deepEqual(ids, ["hack-squat", "legpress"]);
  assert.match(cue("legpress", legs)!.advantage!, /Бедро длиннее голени.*[Оо]пора спины/);
  assert.match(cue("hack-squat", legs)!.advantage!, /[Нн]аправляющие/);
  assert.match(cue("squat", legs)!.text, /стойки.*стопой/);
  assert.doesNotMatch(cue("squat", legs)!.text, /нельзя|запрещ|избегай|противопоказ/);
  for (const id of ["hack-squat", "legpress", "squat"]) {
    assert.equal(cue(id, legs)!.basis, "measurements");
    for (const femurCm of [40, 35]) assert.equal(cue(id, { measurements: { femurCm, tibiaCm: 40 } })?.advantage, undefined);
    for (const femurCm of [undefined, NaN, 47.52, Infinity, 121]) {
      assert.equal(cue(id, { measurements: { femurCm, tibiaCm: 40 } }), undefined);
    }
  }
});

test("Тест у стены: ноль валиден; неполная пара, одинаковые стороны и ошибки не задают сторону или глубину", () => {
  for (const id of ["squat", "front-squat", "legpress", "smith-squat", "hack-squat", "pendulum-squat"]) {
    const left = cue(id, all, { footHeight: "low", squatDepth: "below" })!;
    assert.match(left.text, /левую пятку/);
    assert.doesNotMatch(left.text, /глубин|параллел|подпятник/);
    assert.equal(left.text.includes("низкой постановке"), id === "legpress");
    assert.equal(left.advantage, cue(id, legs)?.advantage);
    const right = cue(id, { measurements: { ankleLeftCm: 8, ankleRightCm: 0, tibiaCm: NaN } })!;
    assert.match(right.text, /правую пятку/);
    assert.equal(right.advantage, undefined);
    for (const ankleRightCm of [undefined, -1, 8, 31, 8.55]) {
      assert.equal(cue(id, { measurements: { ankleLeftCm: 8, ankleRightCm } }), undefined);
    }
  }
});

test("Высота хвата в румынской тяге только по прямой руке, корпусу и собственному углу от пола", () => {
  const m = { measurements: { armCm: 40, torsoCm: 55 } };
  for (const id of ["rdl", "db-rdl"]) {
    assert.match(cue(id, m, { torsoAngle: 0 })!.text, /вертикальной руке.*ниже таза/);
    assert.match(cue(id, m, { torsoAngle: 90 })!.text, /выше таза/);
    assert.equal(cue(id, arms, { torsoAngle: 60 }), undefined);
    assert.equal(cue(id, { measurements: { ...arms.measurements, torsoCm: 55 } }, { torsoAngle: 60 }), undefined);
    for (const torsoAngle of [undefined, NaN, 91, -5]) {
      const fallback = cue(id, m, { torsoAngle, rdlKnee: "bent" })!;
      assert.match(fallback.text, /сгибание коленей/);
      assert.doesNotMatch(fallback.text, /выше таза|ниже таза|на уровне таза/);
    }
    assert.equal(cue(id, m)!.advantage, undefined);
  }
  assert.equal(cue("deadlift-bar", m, { torsoAngle: 0 }), undefined);
  assert.match(cue("lateral", m)!.text, /плеча до хвата/);
  assert.equal(cue("lateral", arms), undefined);
});

test("Биакромиальная ширина и фактический хват сравниваются только у подходящих вариантов", () => {
  const p = { biacromialCm: 41.5 };
  assert.match(cue("bench", p, { gripWidthCm: 50 })!.text, /шире плеч/);
  assert.match(cue("incline-bar", p, { gripWidthCm: 35 })!.text, /уже плеч/);
  assert.match(cue("row", p, { gripWidthCm: 41.5 })!.text, /на ширине плеч.*в конце тяги/);
  assert.match(cue("bench", p)!.text, /Сравни расстояние/);
  assert.deepEqual(cue("bench", p, { gripWidthCm: 999, grip: "узкий" }), cue("bench", p));
  for (const id of ["db-row", "row-single-cable", "flat-db-press", "incline-db", "squat"]) {
    assert.equal(cue(id, p, { gripWidthCm: 60 }), undefined);
  }
  for (const biacromialCm of [null, 29, 61, 40.55, NaN, Infinity]) {
    assert.equal(cue("bench", { biacromialCm }, { gripWidthCm: 60 }), undefined);
  }
});

test("Модель локтя отделена от высоты хвата, пути локтя и угла жима", () => {
  const p = { ...arms, biacromialCm: 40 };
  const execution = { gripWidthCm: 120, elbowFlexionDeg: 90 };
  assert.match(cue("bench", p, execution)!.text, /Вертикальное предплечье.*Сверь замеры/);
  assert.doesNotMatch(cue("row", p, execution)!.text, /Вертикальное предплечье/);
  assert.match(cue("flat-db-press", p, execution)!.text, /запястья.*внизу жима/);
  assert.match(cue("db-row", arms, { elbowFlexionDeg: 0 })!.text, /конце тяги/);
  assert.deepEqual(cue("db-row", arms, { elbowFlexionDeg: 151, pressElbows: "flared" }), cue("db-row", arms));
  assert.equal(cue("bench", { measurements: { armCm: 70, forearmCm: 27 } }, execution), undefined);
  assert.equal(cue("bench", { measurements: { upperArmCm: 32, forearmCm: NaN } }, execution), undefined);
});

test("Длинные рычаги — явное предпочтение опоры или отдельного пути кистей, не диагноз по замерам", () => {
  const preferred = ["db-row", "flat-db-press", "hammer-row-machine", "incline-db", "row-chest-supported", "row-single-cable"];
  assert.deepEqual(EXERCISES.filter(e => fitCue(e, mode)?.advantage).map(e => e.id).sort(), preferred);
  for (const id of preferred) {
    const pref = cue(id, mode)!;
    assert.equal(pref.basis, "preference");
    assert.match(pref.advantage!, /Режим «Длинные рычаги»/);
    const measured = cue(id, { ...all, longLevers: false })!;
    assert.equal(measured.advantage, undefined);
    assert.equal(measured.basis, "measurements");
    assert.deepEqual(cue(id, all), { ...measured, advantage: pref.advantage });
    assert.equal(cue(id, legs), undefined);
    assert.equal(cue(id, { longLevers: "true" as unknown as boolean }), undefined);
  }
  assert.match(cue("row-chest-supported", mode)!.advantage!, /упор грудью/);
  assert.match(cue("incline-db", mode)!.advantage!, /гантели.*грифом/);
  assert.doesNotMatch(cue("db-row", mode, { elbowPath: "flared" })!.text, /вдоль корпуса/);
});

test("Техника сама не создаёт персонализацию, сырой ввод и численные данные не выводятся и не изменяются", () => {
  const profile = Object.freeze({ ...all, measurements: Object.freeze({ ...all.measurements }) });
  const execution = Object.freeze({ torsoAngle: 37, gripWidthCm: 70, elbowFlexionDeg: 115, grip: "SECRET" });
  for (const exercise of EXERCISES) {
    assert.equal(fitCue(exercise, {}, execution), undefined, exercise.id);
    const result = fitCue(exercise, profile, execution);
    if (!result) continue;
    assert.deepEqual(fitCue(exercise, profile, execution), result);
    assert.match(result.text, /[а-яё]/i);
    assert.doesNotMatch(JSON.stringify(result), /\d|%|SECRET|безопас|травм|риск|противопоказ|оптимал|норматив/i);
  }
});
