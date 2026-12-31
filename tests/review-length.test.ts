import assert from "node:assert/strict";
import test from "node:test";
import { EXERCISE_PROFILES_V3, type HypertrophyRegionId } from "../src/domain/BiomechanicsCatalogV3";
import { regionalVolume, volumeEntry } from "../src/domain/RegionalVolume";
import { reviewLength } from "../src/domain/ReviewLength";
import { EXERCISES, entrySpec, exerciseById } from "../src/lib/catalog";
import type { ExecutionProfile, WorkoutExercise } from "../src/lib/types";

function plan(id: string, execution?: ExecutionProfile, row?: ExecutionProfile): WorkoutExercise {
  return { ...entrySpec(id), execution,
    sets: [{ id: "planned", weight: 0, reps: 8, rir: null, warmup: false, done: false, execution: row }] };
}

// Тесты поз проверяют и условие вызова: именно этот подход даёт региону прямой объём.
function assess(id: string, region: HypertrophyRegionId, execution?: ExecutionProfile, row?: ExecutionProfile) {
  const entry = plan(id, execution, row);
  const [set] = entry.sets;
  const { volumes } = regionalVolume([volumeEntry(entry, set)]);
  assert.equal(volumes.find(v => v.region === region)?.direct, 1, `${id}: ${region}`);
  return reviewLength(entry, set, region);
}

test("Бицепс: одно и то же положение локтя сравниваем с разным положением плеча, а не с пиком момента", () => {
  assert.equal(EXERCISE_PROFILES_V3["curl-preacher-ez"].resistanceProfile, "lengthened");
  assert.equal(EXERCISE_PROFILES_V3["curl-preacher-ez"].stretchScore, 3);
  const incline = assess("curl-incline-db", "biceps_stretch");
  assert.equal(incline.position, "long");
  assert.match(incline.reason, /плечо за корпусом/);
  for (const id of ["curl-preacher-ez", "curl-preacher-machine"]) {
    const supported = assess(id, "biceps_stretch");
    assert.equal(supported.position, "short");
    assert.match(supported.reason, /при том же угле локтя/);
  }
  for (const id of ["curl", "curl-bar", "curl-cable"]) assert.equal(assess(id, "biceps_stretch").position, "neutral");
  assert.equal(assess("hammer-seated", "brachialis").position, "neutral");
});

test("Поднятая рука удлиняет длинную головку трицепса; в разгибании вниз нет смещения для остальных головок", () => {
  for (const id of ["triceps-db", "extension-overhead-cable", "french-press-cable"]) {
    const result = assess(id, "triceps_long_head");
    assert.equal(result.position, "long");
    assert.match(result.reason, /длинную головку/);
  }
  for (const id of ["triceps-push", "extension-v-pushdown", "close-grip-bench"]) {
    assert.equal(assess(id, "triceps_lateral_medial").position, "neutral");
  }
});

test("В наклоне сгибание колена меняет оценку задней поверхности бедра, но не большой ягодичной", () => {
  for (const id of ["rdl", "db-rdl"]) {
    assert.equal(assess(id, "hams_hinge").position, "long");
    assert.equal(assess(id, "hams_hinge", { rdlKnee: "bent" }, { rdlKnee: "slight" }).position, "long");
    assert.equal(assess(id, "hams_hinge", { rdlKnee: "slight" }, { rdlKnee: "bent" }).position, "neutral");
    assert.equal(assess(id, "glutes_stretched", { rdlKnee: "bent" }).position, "long");
  }
  assert.equal(assess("deadlift-stiff", "hams_hinge").position, "long");
  for (const id of ["barbell-hip-thrust", "glute-bridge"]) {
    assert.equal(assess(id, "glutes_shortened").position, "short");
  }
});

test("Сгибание ног: вывод о бедре касается только двусуставных мышц, не короткой головки", () => {
  const seated = assess("legcurl-seated", "hams_knee_flexion");
  const prone = assess("legcurl-prone", "hams_knee_flexion");
  assert.deepEqual([seated.position, prone.position], ["long", "short"]);
  for (const r of [seated, prone]) {
    assert.match(r.reason, /двусуставные/);
    assert.match(r.reason, /при том же угле колена/i);
  }
});

test("Голень: согнутое колено не означает укороченную камбаловидную; строка меняет прямую цель", () => {
  for (const id of ["calf-seated", "calf-legpress", "calf-standing", "calf-standing-machine"]) {
    const soleus = assess(id, "calves_soleus", { calfKnee: "straight" }, { calfKnee: "bent" });
    assert.equal(soleus.position, "neutral");
    assert.match(soleus.reason, /не пересекает колено/);
    assert.equal(assess(id, "calves_gastroc", { calfKnee: "bent" }, { calfKnee: "straight" }).position, "long");
  }
  assert.equal(assess("calf-seated", "calves_soleus").position, "neutral");
  assert.equal(assess("calf-standing", "calves_gastroc").position, "long");
  assert.equal(assess("calf-seated", "calves_soleus", { rom: "lengthened_partial" }).position, "long");
});

test("Глубина: отметка низа неглубокого движения не даёт растяжения; высота стоп сама по себе не даёт глубины", () => {
  for (const [id, shallow, deep] of [
    ["legpress", { pressDepth: "shallow" }, { pressDepth: "deep" }],
    ["front-squat", { squatDepth: "above" }, { squatDepth: "below" }],
    ["hack-squat", { squatDepth: "above" }, { squatDepth: "below" }],
  ] as const) {
    const lower = assess(id, "quads_vasti", { ...deep, rom: "lengthened_partial" }, shallow);
    assert.equal(lower.position, "unknown");
    assert.match(lower.reason, /глубин/i);
    assert.equal(assess(id, "quads_vasti", shallow, { rom: "shortened_partial" }).position, "short");
    for (const region of ["quads_vasti", "glutes_stretched", "adductor_magnus"] as const) {
      assert.equal(assess(id, region, shallow, deep).position, "long");
    }
  }
  assert.equal(assess("legpress", "glutes_stretched", { footHeight: "high" }).position, "neutral");
  assert.equal(assess("squat", "glutes_stretched", { squatDepth: "parallel" }).position, "neutral");
  assert.equal(assess("leg-extension", "quads_rectus_femoris").position, "neutral");
});

test("Запись подхода важнее настройки упражнения и типового исполнения, углы без отметки участка не интерпретируются", () => {
  const id = "curl-incline-db", region = "biceps_stretch";
  assert.equal(assess(id, region, { rom: "lengthened_partial" }, { rom: "shortened_partial" }).position, "short");
  assert.equal(assess(id, region, { rom: "shortened_partial" }, { rom: "full" }).position, "long");
  assert.equal(assess(id, region, { rom: "shortened_partial" }, { rom: "custom" }).position, "unknown");
  assert.equal(assess(id, region, { rom: "shortened_partial" }, { tempo: "slow" }).position, "short");
  assert.equal(assess("bench", "chest_upper", { benchAngle: 30 }, { rom: "lengthened_partial" }).position, "long");
  for (const p of [{ startAngle: 0 }, { endAngle: 20 }, { benchAngle: 30 }, { torsoAngle: 0 }]) {
    assert.equal(assess(id, region, { rom: "full" }, p).position, "unknown");
  }
  assert.equal(assess("rdl", "glutes_stretched", { torsoAngle: 35 }).position, "unknown");
  assert.equal(assess("row", "lats", { elbowPath: "tucked" }).position, "unknown");
  assert.equal(assess("bench", "chest_upper", { benchAngle: 30 }).position, "unknown");
  assert.equal(assess("incline-bar", "chest_upper", { benchAngle: 30 }).position, "neutral");
});

test("Обычная амплитуда не получает положение из имени региона, балла растяжения или профиля нагрузки", () => {
  for (const [id, region] of [["lateral", "delt_mid"], ["lateral-cable-single", "delt_mid"], ["bench", "chest_mid_lower"],
    ["squat", "glutes_stretched"], ["pullup", "lats"], ["row-bent-bar", "upper_back"]] as const) {
    assert.equal(assess(id, region).position, "neutral");
    assert.equal(assess(id, region, { rom: "full" }).position, "neutral");
  }
});

test("Не переносим участок на стабилизаторы или на двусуставную мышцу с неоднозначным движением", () => {
  for (const region of ["hams_hinge", "spinal_erectors"] as const) {
    assert.equal(assess("deadlift-bar", region, { rom: "lengthened_partial" }).position, "unknown");
  }
  assert.equal(assess("deadlift-bar", "glutes_stretched", { rom: "lengthened_partial" }).position, "long");
  assert.equal(assess("ab-roller", "core_abs", { rom: "shortened_partial" }).position, "unknown");
});

test("Старые, личные, внешние, неверные и временные записи не заимствуют позу у совпавшего названия или id", () => {
  const entry = plan("curl-incline-db", { rom: "lengthened_partial" });
  const [set] = entry.sets;
  const ex = exerciseById(entry.exerciseId)!;
  const copy = { ...ex, custom: { familyId: "mine", declaredZones: ex.primary } };
  const cases: WorkoutExercise[] = [
    { ...entry, catalogRevision: 1 }, { ...entry, catalogRevision: undefined },
    { ...entry, exerciseId: "constructor" }, { ...entry, exerciseId: "wger:123" },
    { ...entry, catalogRevision: 3, externalDefinition: copy },
    { ...entry, exerciseId: "custom:copy", externalDefinition: { ...copy, id: "custom:copy" } },
    { ...entry, execution: { rom: "invalid" as ExecutionProfile["rom"] } },
  ];
  for (const e of cases) assert.equal(reviewLength(e, set, "biceps_stretch").position, "unknown");
  assert.equal(reviewLength(entry, { ...set, durationSeconds: 30 }, "biceps_stretch").position, "unknown");
});

test("Все прямые цели каталога: одинаковый результат для одинакового плана, без изменения входа, замеров или текста пользователя", () => {
  const positions = new Set<string>();
  for (const exercise of EXERCISES) {
    const entry = plan(exercise.id, { grip: "SECRET", tempo: "2-1-2" });
    const before = structuredClone(entry);
    const [set] = entry.sets;
    for (const { region, direct } of regionalVolume([volumeEntry(entry, set)]).volumes) {
      if (!direct) continue;
      const r = reviewLength(entry, set, region);
      assert.deepEqual(r, reviewLength(entry, set, region));
      assert.match(r.reason, /[а-яё]/i);
      assert.doesNotMatch(r.reason, /SECRET|\d|%|°|пик|сопротивлен|балл|замер/i);
      positions.add(r.position);
    }
    assert.deepEqual(entry, before);
  }
  assert.deepEqual([...positions].sort(), ["long", "neutral", "short", "unknown"]);
});
