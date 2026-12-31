import test from "node:test";
import assert from "node:assert/strict";
import { EXERCISES, exerciseById } from "../src/lib/catalog";
import { machineJoint, parameterValue, resistanceSetup, simulateResistance, type MachineMode, type ModelInput, type ResistanceContext } from "../src/domain/ResistanceModel";

const plan = (id: string, context?: ResistanceContext, mode?: MachineMode) => resistanceSetup(exerciseById(id), context, mode)!;
function trace(id: string, input: ModelInput, ctx?: ResistanceContext, mode?: MachineMode) {
  const result = simulateResistance(plan(id, ctx, mode), input);
  assert.ok("trace" in result, JSON.stringify(result));
  return result.trace;
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, `${a} ≠ ${b}`);
const measurements = { armCm: 67, upperArmCm: 32, forearmCm: 27, torsoCm: 60 };
const g = 9.80665;

test("Одинаковая сила на кисть: гантель 10 кг и штанга 20 кг дают одинаковый момент, не вдвое больше", () => {
  const db = trace("curl", { from: 0, to: 150 }, { weight: 10, measurements });
  const bar = trace("curl-bar", { from: 0, to: 150 }, { weight: 20, measurements });
  assert.deepEqual(db, bar);
  assert.equal(db.values.length, 101);
  assert.equal(db.values[0], 0);
  assert.equal(db.peak?.index, 60);
  near(db.peak!.value, g * 10 * 0.35);
  near(db.values[100], db.peak!.value / 2);
  assert.equal(db.angles![60], 90);
  assert.equal(plan("curl", { measurements }).fields[1].source, "Из профиля");
  const short = trace("hammer", { from: 0, to: 150 }, { weight: 10, measurements: { ...measurements, armCm: 62 } });
  near(short.peak!.value, g * 10 * 0.3);
  assert.equal(short.peak?.index, db.peak?.index);
  for (const m of [{ forearmCm: 24 }, { ...measurements, armCm: 55 }, { armCm: 68, forearmCm: 23 }, { ...measurements, upperArmCm: NaN }]) {
    assert.equal(plan("curl", { measurements: m }).fields[1].source, "Пример");
  }
});

test("Скамья Скотта: угол плеча сдвигает пик, отсечение амплитуды не переносит его в середину", () => {
  const straight = trace("curl", { from: 0, to: 120 });
  const preacher = trace("curl-preacher-ez", { from: 0, to: 120, tilt: 42 });
  assert.equal(straight.peak!.index, 75);
  assert.equal(preacher.peak!.index, 40);
  near(preacher.peak!.value, straight.peak!.value);
  const ctx = { execution: { rom: "lengthened_partial" as const } };
  assert.ok("error" in simulateResistance(plan("curl", ctx)));
  assert.ok("error" in simulateResistance(plan("curl", { execution: { startAngle: 15, endAngle: 75 } })));
  const partial = trace("curl", { from: 0, to: 60 }, ctx);
  assert.equal(partial.peak!.index, 100);
  assert.ok(partial.peak!.value < straight.peak!.value);
  const over = trace("curl-preacher-ez", { tilt: 60, from: 120, to: 145 });
  assert.equal(over.assisted, true);
  assert.equal(over.peak, undefined);
  assert.ok(over.values.every(v => v === 0));
});

test("Трос: вектор от кисти до последнего блока, знак момента, нет перевода веса стека в натяжение", () => {
  const setup = plan("curl-cable", { weight: 70 });
  assert.equal(setup.fields[0].source, "Пример");
  const ctx = { measurements, weight: 80 };
  const low = trace("curl-cable", { from: 0, to: 90, load: 100, horizontal: 35, vertical: 100 }, ctx);
  assert.equal(low.forceN, 100);
  assert.ok(low.signedArmsCm![0] < 0);
  near(low.signedArmsCm![100], 35);
  const heavy = trace("curl-cable", { from: 0, to: 90, load: 200, horizontal: 35, vertical: 100 }, ctx);
  assert.deepEqual(low.signedArmsCm, heavy.signedArmsCm);
  near(heavy.values[100], 2 * low.values[100]);
  assert.equal(low.values[0], 0);
  assert.ok(low.assisted);
  near(low.values[100], 35);
  const high = trace("triceps-push", { from: 90, to: 0, load: 100, horizontal: 35, vertical: 100 }, ctx);
  near(high.values[0], 35);
  near(high.values[100], 35 * 35 / Math.hypot(35, 135));
  assert.equal(high.assisted, false);
  const behind = trace("lateral-cable-single", { horizontal: -33, vertical: 67, load: 100 }, ctx);
  near(behind.values[0], 67);
  assert.equal(behind.peak!.index, 0);
  const free = trace("lateral", {}, ctx);
  assert.equal(free.peak!.index, 100);
  near(free.peak!.value, 0.67 * 80 * g);
  assert.ok("error" in simulateResistance(setup, { radius: 50, horizontal: 30, vertical: 40 }));
  assert.ok("error" in simulateResistance(setup, { radius: 35, horizontal: 0, vertical: 35 }));
});

test("Нижний и верхний блок: момент со знаком совпадает с натяжением × изменением длины троса на радиан движения", () => {
  const tension = 93.7;
  const step = 1e-6;
  for (const id of ["curl-cable", "triceps-push", "lateral-cable-single"]) {
    const high = id === "triceps-push";
    const tilt = id === "curl-cable" ? 37 : 0;
    for (const horizontal of [-145, -35, -5, 0, 45, 95, 165]) for (const radius of [17.6, 35, 60.9]) for (const vertical of [22.5, 53, 95, 250]) {
      const model = trace(id, { radius, load: tension, vertical, horizontal, tilt });
      const length = (a: number) => Math.hypot(horizontal - radius * Math.sin(a), (high ? vertical : -vertical) + radius * Math.cos(a)) / 100;
      model.angles!.forEach((angle, i) => {
        const a = (angle + tilt) * Math.PI / 180;
        const expected = tension * (length(a + step) - length(a - step)) / (2 * step) * (high ? -1 : 1);
        assert.ok(Math.abs(expected - tension * model.signedArmsCm![i] / 100) < 1e-6);
        assert.ok(Math.abs(Math.max(0, expected) - model.values[i]) < 1e-6);
      });
    }
  }
});

test("Румынская тяга: положение снаряда под плечами, обе гантели, вес тела не примешивается", () => {
  const ctx = { measurements, execution: { torsoAngle: 60 } };
  const bar = trace("rdl", { load: 80 }, ctx);
  const pair = trace("db-rdl", { load: 40 }, ctx);
  assert.deepEqual(bar, pair);
  near(bar.values[0], 80 * g * 0.3);
  assert.equal(bar.angles![0], 60);
  assert.equal(bar.values[100], 0);
  assert.equal(bar.peak!.index, 0);
  assert.equal(plan("triceps-db").factor, 0.5);
  near(trace("triceps-db", { load: 20, radius: 35, from: 90, to: 0 }).values[0], 0.35 * 10 * g);
  assert.equal(trace("fly-db-flat", {}, ctx).peak!.index, 0);
});

test("Жим: наклон, хват, размеры руки, вес и сгибание не определяют линию веса. Три наблюдения задают только оценку", () => {
  const ctx = { execution: { elbowFlexionDeg: 90, benchAngle: 0, gripWidthCm: 60 }, measurements, weight: 80 };
  const frozen = structuredClone(ctx);
  assert.ok("error" in simulateResistance(plan("bench", ctx)));
  const offsets = { first: 20, middle: 30, last: 10 };
  const bench = trace("bench", offsets, ctx);
  assert.deepEqual(bench, trace("flat-db-press", { ...offsets, load: 40 }));
  near(bench.values[25], 40 * g * 0.25);
  near(bench.values[75], 40 * g * 0.2);
  assert.equal(bench.peak!.index, 50);
  assert.deepEqual(frozen, ctx);
});

test("Тренажёр: неизвестное передаточное отношение не означает плоскую или нулевую кривую", () => {
  const ctx = { weight: 45, measurements };
  for (const e of EXERCISES.filter(e => machineJoint(e.id))) {
    assert.equal(resistanceSetup(e, ctx), undefined);
    if (["pec-deck-fly", "rear-delt-fly"].includes(e.id)) {
      assert.equal(resistanceSetup(e, ctx, "lever"), undefined);
    } else {
      assert.ok("error" in simulateResistance(resistanceSetup(e, ctx, "lever")!));
      const lever = trace(e.id, { load: 10, radius: 45, from: 30, to: 150 }, ctx, "lever");
      near(lever.peak!.value, 10 * g * 0.45);
      assert.equal(lever.peak!.index, 50);
    }
    const plateau = trace(e.id, { first: 20, middle: 20, last: 20 }, ctx, "measured");
    assert.deepEqual(plateau.peak, { index: 0, last: 100, value: 20 });
    assert.equal(plateau.forceN, undefined);
    assert.equal(plateau.angles, undefined);
  }
  for (const id of ["chest-press-machine", "legpress", "pushup", "squat"]) assert.equal(plan(id, ctx, "lever"), undefined);
});

test("Границы вводимых величин, пропуски и неподдерживаемые варианты не порождают вымышленную кривую", () => {
  const curl = exerciseById("curl")!;
  assert.equal(resistanceSetup({ ...curl, catalogRevision: 1 }), undefined);
  assert.equal(resistanceSetup({ ...curl, custom: { familyId: "biceps_curl", declaredZones: [] } }), undefined);
  assert.equal(resistanceSetup(undefined), undefined);
  const setup = plan("curl");
  for (const load of [-1, 0, NaN, Infinity, "", "  ", "5кг", "1e2", "1.234", "Infinity", 1001]) {
    assert.ok("error" in simulateResistance(setup, { load }));
  }
  assert.equal(parameterValue(setup.fields[0], { load: " 2,75 " }), 2.75);
  for (const input of [{ from: 50, to: 50 }, { from: 70, to: 40 }, { tilt: 90 }, { radius: -35 }]) {
    assert.ok("error" in simulateResistance(setup, input));
  }
  for (const e of EXERCISES) {
    const spec = resistanceSetup(e);
    if (!spec || spec.motion === "offsets") continue;
    const t = trace(e.id, {});
    assert.ok(t.values.every(v => Number.isFinite(v) && v >= 0));
    assert.ok(t.peak && !JSON.stringify(t).includes("measurements"));
  }
});
