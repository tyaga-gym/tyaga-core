import test from "node:test";
import assert from "node:assert/strict";
import { leverControls, leverKind, leverSetup, simulateLevers, type LeverSetup, type LeverValues } from "../src/domain/LeverSimulation";
import { resistanceSetup, simulateResistance } from "../src/domain/ResistanceModel";
import { exerciseById, makeWorkout } from "../src/lib/model";

const profile = { biacromialCm: 40, measurements: { upperArmCm: 32, forearmCm: 24, torsoCm: 60, femurCm: 48, tibiaCm: 40, armCm: 65 } };
const bench = leverSetup("bench", profile), squat = leverSetup("squat", profile), rdl = leverSetup("rdl", profile);
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, `${a} ≠ ${b}`);
const simulate = (setup: LeverSetup, edit: Partial<LeverValues>) => simulateLevers(setup, { ...setup.initial, ...edit });
function result(setup: LeverSetup, edit: Partial<LeverValues>) {
  const r = simulate(setup, edit);
  assert.ok("pose" in r, JSON.stringify(r));
  return r;
}
const entry = (id: string) => makeWorkout([id], [], "UTC").exercises[0];

test("Симулятор: неполные длины не смешиваются с примером и не выводятся из других замеров", () => {
  const example = leverSetup("bench", { biacromialCm: null });
  for (const width of [null, 24, 40.55, Infinity, NaN]) {
    const incomplete = leverSetup("bench", { ...profile, biacromialCm: width });
    assert.deepEqual(incomplete.missing, ["Ширина плеч"]);
    assert.deepEqual(incomplete.dimensions, example.dimensions);
  }
  assert.deepEqual(leverSetup("rdl", { ...profile, measurements: { ...profile.measurements, armCm: NaN } }).missing, ["Рука до хвата"]);
  for (const setup of [squat, rdl, bench]) {
    assert.deepEqual(setup.missing, []);
    assert.deepEqual(setup.recorded, []);
    assert.ok(result(setup, {}).pose);
  }
  assert.deepEqual(squat.dimensions.map(d => d.cm), [60, 48, 40]);
});

test("Симулятор: берёт технику конкретного подхода, не переносит углы на другие упражнения, не меняет журнал", () => {
  const e = entry("bench");
  e.execution = { gripWidthCm: 70, elbowFlexionDeg: 90, torsoAngle: 55 };
  e.sets[0].execution = { gripWidthCm: 45.5 };
  const before = structuredClone(e);
  const setup = leverSetup("bench", profile, e);
  assert.equal(setup.initial.grip, 45.5);
  assert.deepEqual(setup.recorded, ["flexion", "grip"]);
  assert.deepEqual(leverSetup("squat", profile, e), squat);
  result(setup, { grip: 50, flexion: 100 });
  assert.deepEqual(e, before);
  for (const invalid of [{ ...e, machineInstanceId: "smith" }, { ...e, catalogRevision: 1 as const }, { ...e, externalDefinition: exerciseById("bench") },
    { ...e, execution: { benchAngle: 15 } }, { ...e, performedSides: "left" as const }, entry("hack-squat"), entry("body-squat"), entry("incline-bar")]) {
    assert.equal(leverKind(invalid), undefined);
  }
  const hinge = entry("rdl");
  hinge.execution = { torsoAngle: 32.5 };
  assert.equal(leverSetup("rdl", profile, hinge).initial.torso, 32.5);
  hinge.execution = { torsoAngle: 110, startAngle: 55 };
  assert.deepEqual(leverSetup("rdl", profile, hinge), rdl);
});

test("Жим: при вертикальном предплечье хват меняет составляющие, а не длину плеча силы", () => {
  for (const grip of [20, 40, 60, 104]) {
    const { pose, arms } = result(bench, { grip });
    assert.ok(pose.kind === "bench");
    near(pose.lateral, (grip - 40) / 2);
    near(Math.hypot(pose.lateral, pose.forward), 32);
    near(pose.wrist.y, 24);
    assert.equal(pose.wrist.x, pose.elbow.x);
    assert.deepEqual(arms.map(a => a.cm), [32, 0]);
  }
  assert.equal(result(bench, { grip: 104 }).geometry[1].cm, 0);
  assert.ok("error" in simulate(bench, { grip: 104.1 }));
  assert.ok("error" in simulate(bench, { flexion: 0 }));
  const below = simulate(bench, { flexion: 150, grip: 40 });
  assert.ok("error" in below && below.error.includes("ниже уровня плеч"));
  const straight = result(bench, { flexion: 0, grip: 40 });
  assert.deepEqual(straight.arms.map(a => a.cm), [0, 0]);
  assert.equal(straight.geometry[2].cm, 56);
  near(result(bench, { flexion: 30 }).arms[0].cm, 16);
});

test("Присед: перемещение грифа меняет два рычага, сдвиг всей цепи не меняет ни одного", () => {
  const a = result(squat, {});
  near(a.arms[0].cm, 30);
  near(a.arms[1].cm, 18);
  assert.deepEqual(a.arms.map(d => d.side), ["впереди", "позади"]);
  const b = result(squat, { bar: 10 });
  near(b.arms[0].cm, 40);
  near(b.arms[1].cm, 8);
  const c = result(squat, { shin: 45 });
  c.arms.forEach((v, i) => near(v.cm, a.arms[i].cm));
  assert.notDeepEqual(c.geometry, a.geometry);
  assert.equal(result(squat, { bar: 18 }).arms[1].cm, 0);
  assert.equal(result(squat, { bar: 20 }).arms[1].side, "впереди");
  near(result(squat, { thigh: 60 }).arms[1].cm, 6);
  assert.ok("error" in simulate(squat, { thigh: -20, torso: 15 }));
});

test("Румынская тяга: согласована с кривой внешнего момента, отклонение руки меняет линию силы", () => {
  const setup = resistanceSetup(exerciseById("rdl"), profile)!;
  const data = simulateResistance(setup, { from: 0, to: 90, load: 100 });
  assert.ok("trace" in data);
  data.trace.angles!.forEach((torso, i) => near(result(rdl, { torso }).arms[0].cm, data.trace.signedArmsCm![i]));
  assert.equal(result(rdl, {}).geometry[0].cm, 35);
  const tilted = result(rdl, { torso: 60, arm: 30 });
  near(tilted.arms[0].cm, 62.5);
  near(tilted.arms[1].cm, 32.5);
  assert.ok("error" in simulate(rdl, { torso: 90, arm: -15 }));
});

test("Границы регуляторов и сетка поз: ошибка либо конечные расстояния без изменения длин сегментов", () => {
  for (const setup of [bench, squat, rdl]) {
    for (const id of setup.controls) {
      const { min, max } = leverControls[id];
      for (const v of [NaN, Infinity, min - 1, max + 1]) assert.ok("error" in simulate(setup, { [id]: v }));
      for (let v = min; v <= max; v++) {
        const r = simulate(setup, { [id]: v });
        if ("error" in r) continue;
        assert.ok([...r.arms, ...r.geometry].every(d => Number.isFinite(d.cm) && d.cm >= 0));
        const p = r.pose;
        if (p.kind === "bench") near(Math.hypot(p.elbow.x, p.elbow.y), 32);
        else near(Math.hypot(p.shoulder.x - p.hip.x, p.shoulder.y - p.hip.y), 60);
        if (p.kind === "squat") near(Math.hypot(p.knee.x - p.hip.x, p.knee.y - p.hip.y), 48);
        if (p.kind === "rdl") near(Math.hypot(p.shoulder.x - p.bar.x, p.shoulder.y - p.bar.y), 65);
      }
    }
  }
});
