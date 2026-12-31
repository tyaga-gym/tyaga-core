import assert from "node:assert/strict";
import test from "node:test";
import { KinematicMuscleSolver, makeDescriptor } from "../src/domain/KinematicMuscleSolver";
import { SEED_KINEMATICS_74 as seed } from "../src/domain/KinematicSeed74";
import type { ExecutionProfileV4, KinematicDescriptor } from "../src/domain/KinematicTypesV4";

const solver = new KinematicMuscleSolver();
const apply = KinematicMuscleSolver.applyExecutionProfile;
const solve = (base: KinematicDescriptor, execution?: ExecutionProfileV4) =>
  solver.solveKinematics(apply(base, execution));

test("глубина приседа и жима меняет вклад ягодичной и приводящей, сохраняя квадрицепс", () => {
  const squatDepths = ["above", "parallel", "below"] as const;
  const pressDepths = ["shallow", "moderate", "deep"] as const;
  const variations = [
    ...["squat", "front-squat", "smith-squat", "body-squat", "hack-squat", "pendulum-squat", "goblet"]
      .map(id => ({ id, execution: squatDepths.map(squatDepth => ({ squatDepth })) })),
    { id: "legpress", execution: pressDepths.map(pressDepth => ({ pressDepth })) },
  ];
  for (const { id, execution } of variations) {
    const base = seed[id];
    const originalGeometry = { ...base.geometry };
    const results = execution.map(exec => {
      const descriptor = apply(base, exec);
      assert.deepEqual(descriptor.actions, base.actions, id);
      assert.deepEqual(descriptor.profile, base.profile, id);
      return solver.solveKinematics(descriptor);
    });
    assert.deepEqual(base.geometry, originalGeometry, id);
    assert.deepEqual(results.map(out => out.stretchScore), [1, 2, 3], id);
    for (const out of results) {
      assert.equal(out.regions.quads_vasti, 1, id);
      assert.equal(out.muscles["rectus-femoris"]?.role, "stabilizer", id);
      assert.equal(out.regions.hams_hinge, undefined, id);
    }
    for (const muscle of ["gluteus-maximus", "adductor-magnus"] as const) {
      const [shallow, middle, deep] = results.map(out => out.muscles[muscle]?.score ?? 0);
      assert.ok(shallow < middle && middle < deep, `${id}: ${muscle}`);
    }
    assert.ok((results[0].regions.adductor_magnus ?? 0) < (results[2].regions.adductor_magnus ?? 0), id);
  }
});

test("в жиме типизированная высота стоп приоритетна, но без глубины не доказывает мышечный акцент", () => {
  const base = seed.legpress;
  const fromText = apply(base, { stance: "high wide" });
  assert.equal(fromText.geometry.stanceFootHeight, "high");
  const typed = apply(base, { footHeight: "low", stance: "high wide" });
  assert.equal(typed.geometry.stanceFootHeight, "low");
  assert.equal(typed.geometry.stanceWidth, "wide");
  assert.deepEqual(solver.solveKinematics(typed), solver.solveKinematics(fromText));
  assert.deepEqual(solver.solveKinematics(fromText), solve(base));
  assert.equal(solve(base, { footHeight: "high", pressDepth: "shallow" }).regions.glutes_stretched, 0.5);
});

test("при том же сгибании бедра колено в РТ укорачивает заднюю поверхность, но не убирает основную роль ягодичных", () => {
  for (const base of [seed.rdl, seed["db-rdl"]]) {
    const slight = apply(base, { rdlKnee: "slight" });
    const bent = apply(slight, { rdlKnee: "bent" });
    assert.equal(slight.geometry.hipFlexionDeg, bent.geometry.hipFlexionDeg);
    assert.ok(slight.geometry.kneeFlexionDeg < bent.geometry.kneeFlexionDeg);
    assert.deepEqual(apply(bent, { rdlKnee: "slight" }), slight);
    const long = solver.solveKinematics(slight);
    const shorter = solver.solveKinematics(bent);
    assert.ok(long.stretchScore > shorter.stretchScore);
    assert.equal(shorter.resistanceProfile, long.resistanceProfile);
    for (const out of [long, shorter]) {
      assert.equal(out.muscles["gluteus-maximus"]?.role, "primary");
      assert.equal(out.regions.hams_hinge, 1);
      assert.equal(out.regions.hams_knee_flexion, undefined);
    }
  }
});

test("участие икроножной меньше при согнутом колене, камбаловидная участвует в обоих вариантах", () => {
  for (const id of ["calf-standing", "calf-standing-machine", "calf-legpress", "calf-seated"]) {
    const base = seed[id];
    const straight = solve(base, { calfKnee: "straight" });
    const bent = solve(base, { calfKnee: "bent" });
    assert.ok((straight.muscles.gastrocnemius?.score ?? 0) > (bent.muscles.gastrocnemius?.score ?? 0), id);
    assert.equal(straight.regions.calves_gastroc, 1, id);
    assert.equal(bent.regions.calves_gastroc, undefined, id);
    assert.ok(straight.regions.calves_soleus && bent.regions.calves_soleus, id);
    assert.equal(straight.resistanceProfile, bent.resistanceProfile, id);
  }
});

test("при одном диапазоне колена мышцы длиннее сидя, оба сгибания остаются сгибаниями колена", () => {
  const base = seed["legcurl-seated"];
  const prone = { ...base, geometry: { ...base.geometry, hipFlexionDeg: 10 } };
  for (const rom of ["full", "shortened_partial", "lengthened_partial"] as const) {
    const sitting = solve(base, { rom });
    const lying = solve(prone, { rom });
    assert.equal(sitting.resistanceProfile, lying.resistanceProfile);
    assert.ok(sitting.stretchScore > lying.stretchScore, rom);
    assert.deepEqual(sitting.muscles, lying.muscles);
    for (const out of [sitting, lying]) {
      assert.equal(out.regions.hams_knee_flexion, 1);
      assert.equal(out.regions.hams_hinge, undefined);
    }
  }
  assert.deepEqual(solve(seed["legcurl-prone"]).regions, { hams_knee_flexion: 1 });
});

test("пик сопротивления не переопределяет длину; неизвестные углы не имитируют глубокую позицию", () => {
  const shallow = apply(seed.legpress, { pressDepth: "shallow", rom: "lengthened_partial" });
  const shallowWithPeak = (peakTorqueZone: "lengthened" | "shortened") =>
    solver.solveKinematics({ ...shallow, profile: { ...shallow.profile, peakTorqueZone } });
  assert.equal(shallow.profile.peakTorqueZone, seed.legpress.profile.peakTorqueZone);
  assert.equal(shallowWithPeak("lengthened").stretchScore, 1);
  assert.equal(shallowWithPeak("shortened").stretchScore, 1);
  assert.equal(shallowWithPeak("shortened").resistanceProfile, "shortened");

  const unknown = makeDescriptor({ hip_extension: 1 }, {}, { implement: "dumbbell", peakTorqueZone: "lengthened" });
  assert.equal(solve(unknown).stretchScore, 2);
});

test("техника ног не изменяет дескрипторы чужих движений, а исходные паттерны сохраняются", () => {
  const technique: ExecutionProfileV4 = { squatDepth: "above", pressDepth: "deep", footHeight: "high", rdlKnee: "bent", calfKnee: "bent" };
  for (const id of ["bench", "row", "leg-extension", "legcurl-seated", "legcurl-prone", "barbell-hip-thrust", "glute-bridge", "trap-bar-deadlift", "deadlift-bar", "lunge-bar"]) {
    assert.deepEqual(apply(seed[id], technique), seed[id], id);
  }
  const { squatDepth, pressDepth, footHeight, calfKnee, rdlKnee } = technique;
  assert.deepEqual(apply(seed.legpress, { squatDepth, rdlKnee, calfKnee }), seed.legpress);
  assert.deepEqual(apply(seed["pendulum-squat"], { pressDepth, footHeight }), seed["pendulum-squat"]);
  assert.deepEqual(apply(seed["calf-legpress"], { squatDepth, pressDepth, footHeight, rdlKnee }), seed["calf-legpress"]);
  assert.equal(solve(seed["leg-extension"]).regions.quads_rectus_femoris, 1);
  assert.equal(solve(seed["glute-bridge"]).regions.glutes_shortened, 1);
  assert.equal(solve(seed["trap-bar-deadlift"]).regions.hams_hinge, 0.5);
});
