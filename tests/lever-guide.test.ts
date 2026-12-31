import assert from "node:assert/strict";
import test from "node:test";
import { BiomechanicsProfileStore, DEFAULT_BIOMECHANICS_PROFILE } from "../src/domain/BiomechanicsProfile";
import { ExecutionIdentity } from "../src/domain/ExecutionIdentity";
import { ExerciseSwap } from "../src/domain/ExerciseSwap";
import { leverGuide, leverMovement, sideProjection } from "../src/domain/LeverGuide";
import { normalizeLeverMeasurements, parseLeverInput, measurementSummary } from "../src/domain/LeverMeasurements";
import { setEmphasis } from "../src/domain/MuscleEmphasis";
import { regionalVolume, volumeEntry } from "../src/domain/RegionalVolume";
import { lowerBodyGuide, recordedTechnique, techniqueNote, withSetTechnique } from "../src/domain/SetTechnique";
import { exerciseById, makeWorkout } from "../src/lib/model";

const measurements = { femurCm: 48, tibiaCm: 40, torsoCm: 50, armCm: 65, ankleLeftCm: 0, ankleRightCm: 8.5 };
const profile = { ...DEFAULT_BIOMECHANICS_PROFILE, measurements };

test("Сантиметры: пустой ввод, 0, запятая, границы и защита от ошибок единиц", () => {
  assert.equal(parseLeverInput("armCm", "  "), undefined);
  assert.equal(parseLeverInput("armCm", " 65,5 "), 65.5);
  assert.equal(parseLeverInput("ankleLeftCm", "0"), 0);
  for (const raw of ["0", "NaN", "-20", "123", "2e1", "3,20", "0x20", " 40 см ", "40."]) {
    assert.equal(parseLeverInput("torsoCm", raw), null);
  }
  for (const raw of ["-1", "30,1", "Infinity", ".5"]) assert.equal(parseLeverInput("ankleRightCm", raw), null);
  assert.deepEqual(normalizeLeverMeasurements({ ...measurements, extra: 2, armCm: 65.04 }),
    { femurCm: 48, tibiaCm: 40, torsoCm: 50, ankleLeftCm: 0, ankleRightCm: 8.5 });
  assert.equal(normalizeLeverMeasurements(Object.create({ femurCm: 52 })), undefined);
  assert.deepEqual(measurementSummary({}), []);
  assert.match(measurementSummary(measurements).join(" "), /Бедро \/ голень: 1,20/);
});

test("Пропорции: старая запись сохраняет замеры, ошибочная не стирает, явное удаление не отменяется сменой режима", () => {
  const map = new Map<string, string>();
  const storage = { getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); } };
  const save = (next: typeof DEFAULT_BIOMECHANICS_PROFILE) => BiomechanicsProfileStore.trySave(next, storage, "a");
  assert.deepEqual(save(profile), profile);
  assert.equal(save({ ...profile, measurements: { ...measurements, ankleLeftCm: NaN } }), null);
  assert.deepEqual(save({ longLevers: true, biacromialCm: 43 })?.measurements, measurements);
  assert.deepEqual(save({ ...profile, measurements: undefined }), DEFAULT_BIOMECHANICS_PROFILE);
  assert.deepEqual(save(DEFAULT_BIOMECHANICS_PROFILE), DEFAULT_BIOMECHANICS_PROFILE);
  assert.equal(BiomechanicsProfileStore.measurementsCleared(storage, "a"), true);
  assert.equal(BiomechanicsProfileStore.measurementsCleared(storage, "b"), false);
});

test("Геометрия: отсчёт от пола, 0 не пропуск, хват выше или ниже таза, угол не выдумывается", () => {
  assert.deepEqual(sideProjection(measurements, 0), { shoulderAheadCm: 50, gripBelowHipCm: 65 });
  assert.deepEqual(sideProjection(measurements, 30), { shoulderAheadCm: 43, gripBelowHipCm: 40 });
  assert.deepEqual(sideProjection(measurements, 90), { shoulderAheadCm: 0, gripBelowHipCm: 15 });
  assert.equal(sideProjection({ armCm: 40, torsoCm: 50 }, 90)?.gripBelowHipCm, -10);
  assert.equal(sideProjection({ torsoCm: 50 }, 60)?.gripBelowHipCm, undefined);
  for (const angle of [undefined, -5, NaN, 99, Infinity]) assert.equal(sideProjection(measurements, angle), undefined);
  assert.equal(sideProjection({ armCm: 40 }, 0), undefined);
  assert.match(leverGuide("rdl", measurements, { torsoAngle: 30 })!.explanation, /40 см ниже таза/);
  assert.match(leverGuide("rdl", { armCm: 40, torsoCm: 50 }, { torsoAngle: 90 })!.explanation, /10 см выше таза/);
  assert.match(leverGuide("rdl", measurements)!.explanation, /укажи угол/);
  assert.doesNotMatch(leverGuide("rdl", { armCm: 65 })!.explanation, /\d+ см/);
});

test("Присед и платформа: разные опоры, двусторонний тест не назначает глубину", () => {
  const leg = { femurCm: 48, tibiaCm: 40 };
  const squat = leverGuide("squat", leg)!;
  assert.match(squat.explanation, /8 см длиннее голени/);
  assert.match(squat.explanation, /таз дальше назад/);
  assert.doesNotMatch(leverGuide("legPress", leg)!.explanation, /таз дальше назад/);
  assert.notEqual(squat.cue, leverGuide("squat", { femurCm: 40, tibiaCm: 48 })?.cue);
  const deep = leverGuide("squat", measurements, { squatDepth: "below", torsoAngle: 60 })!;
  assert.match(deep.cue, /левую пятку/);
  assert.match(deep.explanation, /25 см впереди таза/);
  assert.match(deep.explanation, /слева 0 см, справа 8,5 см/);
  assert.match(leverGuide("legPress", { ankleRightCm: 2 }, { footHeight: "low" })!.cue, /обе пятки/);
  assert.match(leverGuide("legPress", { ankleLeftCm: 12, ankleRightCm: 6 }, { footHeight: "low" })!.cue, /правую пятку/);
  assert.match(leverGuide("legPress", measurements, { footHeight: "high", pressDepth: "deep" })!.cue, /спинки/);
  assert.doesNotMatch(leverGuide("legPress", measurements, { torsoAngle: 60 })!.explanation, /плечо|°/);
  for (const id of ["legcurl-seated", "legcurl-prone", "hack-squat", "smith-squat", "deadlift-bar", "row-bent-bar", "calf-standing"]) {
    assert.equal(leverGuide(leverMovement(id), measurements, { torsoAngle: 30 }), undefined, id);
  }
  assert.equal(leverGuide("squat", { armCm: 64 }), undefined);
  assert.equal(leverGuide("rdl", leg), undefined);
});

test("В зале подсказка по выбранному подходу, в списке только общее; собственный профиль не меняет чужую запись", () => {
  const [e] = makeWorkout(["legpress"]).exercises;
  const press = exerciseById(e.exerciseId)!;
  e.execution = { footHeight: "high", pressDepth: "deep" };
  e.sets[1].execution = { footHeight: "low" };
  const original = structuredClone(e);
  const cue = (idx?: number) => BiomechanicsProfileStore.workoutCue(press, profile, e, idx == null ? undefined : e.sets[idx]);
  assert.match(cue(0)!, /спинки/);
  assert.match(cue(1)!, /левую пятку/);
  assert.doesNotMatch(cue()!, /низкой постановке/);
  assert.equal(BiomechanicsProfileStore.workoutCue(press, DEFAULT_BIOMECHANICS_PROFILE, e), null);
  assert.equal(BiomechanicsProfileStore.workoutCue({ ...press, catalogRevision: 1 }, profile, e), null);
  assert.equal(lowerBodyGuide({ ...press, custom: { familyId: press.familyId, declaredZones: ["quads"] } }, e.execution, measurements), undefined);
  assert.deepEqual(e, original);
  e.sets[1].warmup = true;
  e.sets[0].execution = { footHeight: "low" };
  e.sets[2].execution = { footHeight: "low" };
  e.sets[1].execution = { footHeight: "high" };
  assert.match(cue()!, /низкой постановке/);
});

test("Наклон — характеристика варианта, а не новый подход, не пик сопротивления и не замер в журнале", () => {
  for (const id of ["rdl", "db-rdl", "squat", "front-squat", "goblet", "body-squat"]) {
    const [e] = makeWorkout([id]).exercises;
    const ex = exerciseById(id)!;
    e.execution = { torsoAngle: 30, tempo: "2-1" };
    const other = withSetTechnique(e.sets[0], { torsoAngle: 0 });
    e.sets = [other, e.sets[1]];
    const variant = ExecutionIdentity.profile(e, other);
    assert.equal(techniqueNote(recordedTechnique(ex, variant)!), "Корпус 0°");
    assert.equal(ExecutionIdentity.split(e).length, 2);
    assert.equal(setEmphasis(e, other, ex), undefined);
    const volume = regionalVolume(e.sets.map(s => volumeEntry(e, s)));
    assert.equal(volume.workingSets, 2);
    assert.equal(volume.unratedStretchSets, 2);
    assert.equal(ExecutionIdentity.profile(e, withSetTechnique(other, { torsoAngle: undefined }))?.torsoAngle, 30);
    assert.ok(lowerBodyGuide(ex, variant, measurements)?.personal);
    assert.equal(lowerBodyGuide(ex, variant)?.personal, undefined);
    const swap = ExerciseSwap.rename(e, exerciseById("bench")!);
    assert.deepEqual(swap.execution, { tempo: "2-1" });
    assert.equal(swap.sets[0].execution, undefined);
    assert.equal(ExerciseSwap.routineSets(e.sets, ex)[0].execution, undefined);
    assert.equal(other.execution?.torsoAngle, 0);
  }
  assert.equal(recordedTechnique(exerciseById("legpress"), { torsoAngle: 30 }), undefined);
  assert.equal(recordedTechnique(exerciseById("hack-squat"), { torsoAngle: 30 }), undefined);
});
