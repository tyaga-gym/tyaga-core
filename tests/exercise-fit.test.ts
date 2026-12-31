import assert from "node:assert/strict";
import test from "node:test";
import { EXERCISES, exerciseById } from "../src/lib/catalog";
import { makeWorkout } from "../src/lib/model";
import { findFits, fitExecution, fitTargets, type FitContext, type FitOptions } from "../src/domain/ExerciseFit";
import { arcSpec, readArc } from "../src/domain/FitResistance";
import { resistanceNotes } from "../src/domain/ResistanceCatalog";
import { JointGuardEngine } from "../src/domain/JointGuardEngine";

const ex = (id: string) => exerciseById(id)!;
const nowMs = 1_800_000_000_000;
function match(id: string, options?: FitOptions, extra?: Partial<FitContext>) {
  return findFits({ source: ex(id), nowMs, pool: EXERCISES, ...extra }, options);
}
const ids = (result: ReturnType<typeof match>) => result.items.map(item => item.exercise.id);
const profile = { measurements: { femurCm: 52.3, tibiaCm: 39.8, ankleLeftCm: 4, ankleRightCm: 9, armCm: 67, upperArmCm: 32 } };

test("Одна мышца, а не только область: не заменять заднюю дельту средней, икроножную камбаловидной, бицепс плечевой", () => {
  assert.deepEqual(ids(match("rear-delt-fly", { broaden: true })), ["facepull-er"]);
  assert.ok(!ids(match("calf-standing")).includes("calf-seated"));
  assert.ok(ids(match("calf-standing", { target: "soleus" })).includes("calf-seated"));
  assert.ok(!ids(match("curl")).includes("curl-reverse-ez"));
  assert.ok(ids(match("curl", { target: "brachialis" })).includes("curl-reverse-ez"));
  assert.deepEqual(ids(match("leg-extension")), []);
  const quads = match("leg-extension", { broaden: true });
  assert.ok(quads.items.length > 4 && quads.items.every(a => !a.sameMovement));
  const shortHead = match("legcurl-prone", { target: "biceps-femoris-short", broaden: true, priority: "length" });
  assert.deepEqual(ids(shortHead), ["legcurl-seated"]);
  assert.equal(shortHead.items[0].matchesPriority, false);
  assert.equal(shortHead.items[0].reason, undefined);
  assert.ok(ids(match("bench")).includes("incline-chest-press-machine"));
  assert.ok(!ids(match("bench", { target: "pectoralis-sternal" })).includes("incline-chest-press-machine"));
  assert.ok(match("bench", { target: "soleus" }).error);
});

test("Путь локтя и угол скамьи уточняют цель только у исходного упражнения", () => {
  const execution = { benchAngle: 30 };
  const heads = fitTargets(ex("bench"), execution).map(m => m.id);
  assert.ok(heads.includes("pectoralis-clavicular") && !heads.includes("pectoralis-sternal"));
  const selected = match("bench", { target: "pectoralis-clavicular" }, { execution });
  assert.ok(ids(selected).includes("incline-db"));
  assert.ok(!ids(selected).includes("flat-db-press"));
  assert.deepEqual(fitTargets(ex("row"), { elbowPath: "tucked" }).map(m => m.id), ["latissimus-dorsi"]);
  assert.ok(!fitTargets(ex("curl"), { elbowPath: "tucked", benchAngle: 30 }).some(m => m.id.startsWith("pectoralis-")));
});

test("До сортировки исключаются свои, скрытые, дубли и непроверенные; результат не зависит от порядка выдачи", () => {
  for (const source of EXERCISES.filter(e => resistanceNotes(e))) {
    assert.ok(fitTargets(source).length > 0);
    const base = match(source.id);
    const reversed = match(source.id, {}, { pool: [...EXERCISES].reverse().concat(EXERCISES) });
    assert.deepEqual(reversed, base);
    assert.ok(!ids(base).includes(source.id));
    assert.ok(base.items.every(a => a.sameMovement));
  }
  const source = ex("curl"), alt = ex("curl-bar");
  const custom = { ...alt, custom: { familyId: "curl", declaredZones: alt.primary } };
  assert.ok(!findFits({ source: custom, pool: EXERCISES, nowMs }).items.length);
  const result = findFits({ source, nowMs, pool: [source, custom, { ...alt, catalogRevision: 1 }, ex("hammer")], excluded: new Set(["hammer"]) });
  assert.equal(result.items.length, 0);
  assert.ok(result.notice);
});

test("Опора — объяснимое предпочтение, не предписание: запреты, снаряд и полный комплект имеют приоритет", () => {
  const ctx = { profile };
  const before = structuredClone(ctx);
  const r = match("squat", {}, ctx);
  assert.deepEqual(ids(r).slice(0, 2).sort(), ["hack-squat", "legpress"]);
  assert.match(r.items[0].cue!.advantage!, /длиннее/);
  assert.match(r.items[0].cue!.text, /левую пятку/);
  assert.deepEqual(ids(match("squat", { available: [] }, ctx)), ["body-squat"]);
  assert.deepEqual(ids(match("squat", { limits: ["supported"], available: [] }, ctx)), []);
  assert.deepEqual(ids(match("squat", { limits: ["supported"] }, ctx)).sort(), ["hack-squat", "legpress"]);
  assert.deepEqual(ids(match("bench", { available: ["dumbbell"] })), ["pushup"]);
  assert.deepEqual(ids(match("bench", { available: ["dumbbell", "bench"], limits: ["supported"] })), ["flat-db-press"]);
  assert.deepEqual(ids(match("bench", { available: ["dumbbell", "bench"], limits: ["supported"] }, { excluded: new Set(["flat-db-press"]) })), []);
  assert.deepEqual(ctx, before);
  assert.doesNotMatch(JSON.stringify(r), /52[,.]3|39[,.]8|femurCm|tibiaCm|ankleLeftCm|estimatedWorkingWeight|loadMultiplier|score/i);
});

test("Положение растяжения зависит от движителя. У наклонной скамьи пик силы не сдвигается из-за длины бицепса", () => {
  const r = match("curl", { priority: "length" });
  assert.equal(r.items[0].exercise.id, "curl-incline-db");
  assert.equal(r.items[0].reading!.index, r.current!.index);
  assert.equal(r.items.filter(i => i.matchesPriority).length, 1);
  assert.equal(match("curl", { priority: "length", target: "brachialis" }).items.some(i => i.matchesPriority), false);
  assert.ok(match("curl", { priority: "length", limits: ["behind"] }).notice);
  assert.equal(match("legcurl-prone", { priority: "length" }).items[0].matchesPriority, true);
  const triceps = match("triceps-push", { priority: "length", limits: ["overhead"] });
  assert.deepEqual(ids(triceps), ["extension-v-pushdown"]);
  assert.ok(triceps.notice);
  assert.ok(!triceps.items[0].matchesPriority);
});

test("В сравнении указана строка-источник: без разминки, отменённых рядов и смешивания углов разных подходов", () => {
  const [entry] = makeWorkout(["rdl"]).exercises;
  entry.execution = { torsoAngle: 60 };
  const template = entry.sets[0];
  entry.sets = [
    { ...template, done: true, warmup: true, execution: { torsoAngle: 80 } },
    { ...template, done: false, warmup: false, execution: { torsoAngle: 55 } },
    { ...template, done: false, warmup: false, execution: { rom: "custom" } },
    { ...template, droppedBy: "stop_set", execution: { torsoAngle: 10 } },
  ];
  assert.equal(fitExecution(entry).execution?.torsoAngle, 55);
  assert.match(fitExecution(entry).sourceNote!, /первый плановый.*№1/);
  entry.sets[1].done = entry.sets[2].done = true;
  const before = structuredClone(entry);
  const selected = fitExecution(entry);
  assert.match(selected.sourceNote!, /отмеченный.*№2/);
  assert.deepEqual(selected.execution, { torsoAngle: 60, rom: "custom" });
  assert.ok(match("rdl", {}, selected).error);
  assert.deepEqual(entry, before);
});

test("Один диапазон для сопоставимых углов; частичный повтор без границ не превращается в полный", () => {
  const arc = { from: "0", to: "120", preacher: "60" };
  const r = match("curl", { arc, priority: "early" }, { profile });
  assert.equal(r.current!.index, 75);
  assert.equal(r.items[0].exercise.id, "curl-preacher-ez");
  assert.equal(r.items[0].reading!.index, 25);
  assert.equal(r.items[0].matchesPriority, true);
  assert.equal(r.items.find(i => i.exercise.id === "curl-preacher-machine")?.reading, undefined);
  assert.equal(r.items.find(i => i.exercise.id === "curl-cable")?.reading?.peak, undefined);
  const partial = { execution: { rom: "shortened_partial" as const } };
  assert.ok(match("curl", {}, partial).error);
  assert.ok(match("curl", {}, { execution: { startAngle: 10 } }).error);
  assert.equal(match("curl", { arc: { ...arc, from: "95" } }, partial).current?.index, 0);
  assert.ok(match("curl", { arc: { ...arc, preacher: "76" } }).error);
  assert.ok(match("lateral", { arc: { from: "90", to: "30" } }).error);
  assert.ok(match("bench", { priority: "late" }).error);
  assert.equal(arcSpec(ex("rdl"), { torsoAngle: 45 })?.initial.from, "45");
  const wider = match("rdl", { broaden: true, priority: "early" });
  assert.ok(wider.items.some(a => a.sameMovement && a.matchesPriority));
  assert.ok(wider.items.filter(a => !a.sameMovement).every(a => !a.reading && !a.matchesPriority));
});

test("Блок: для пика нужны геометрия троса и длина до хвата. Примерный радиус и цифра на стеке не подставляются", () => {
  const spec = arcSpec(ex("lateral"))!;
  const arc = { ...spec.initial, horizontal: "-60", vertical: "100" };
  const cable = ex("lateral-cable-single");
  assert.equal(readArc(cable, spec, arc)?.peak, undefined);
  assert.equal(readArc(cable, spec, arc, profile.measurements)?.index, 27);
  assert.equal(readArc(cable, spec, { ...arc, radius: "67" })?.index, 27);
  assert.equal(readArc(cable, spec, { ...arc, radius: "-5" }, profile.measurements)?.peak, undefined);
  assert.equal(readArc(cable, spec, { ...arc, horizontal: "0", vertical: "67" }, profile.measurements)?.peak, undefined);
  assert.equal(readArc(ex("curl"), spec, arc, profile.measurements), undefined);
  const r = match("lateral", { arc, priority: "early" }, { profile });
  assert.equal(r.items[0].matchesPriority, true);
  assert.equal(r.items[0].exercise.id, cable.id);
  assert.equal(r.current?.peak, "late");
  assert.equal(match("lateral", { arc, priority: "early" }).items.some(a => a.matchesPriority), false);
});

test("Разгибание сопоставляет только вертикальные плечи, требует убывания угла и геометрии верхнего блока", () => {
  const arc = { from: "110", to: "10" };
  const result = match("triceps-push", { arc, priority: "early" });
  assert.match(result.current!.text, /верхнего блока/);
  assert.deepEqual(result.items.filter(a => a.matchesPriority).map(a => a.exercise.id).sort(), ["skullcrusher-ez", "triceps-db"]);
  assert.ok(result.items.filter(a => a.matchesPriority).every(a => a.reading?.index === 20));
  assert.ok(match("triceps-push", { arc: { from: "10", to: "110" } }).error);
  const measured = match("triceps-push", { arc: { ...arc, horizontal: "30", vertical: "85", radius: "35" } });
  assert.ok(measured.current?.peak);
  assert.equal(measured.current?.index, measured.items.find(a => a.exercise.id === "extension-v-pushdown")?.reading?.index);
  assert.equal(measured.items.find(a => a.exercise.id === "extension-overhead-cable")?.reading, undefined);
  assert.ok(match("rdl", { priority: "length" }).items.find(a => a.exercise.id === "deadlift-stiff")?.matchesPriority);
});

test("Самочувствие проверяется до ранжирования и никогда не обходит красный флаг, свежую отметку или повышенный риск", () => {
  const log = { zone: "shoulder_anterior" as const, timestamp: nowMs - 100, severity: 1 as const };
  const active = { ...log, isAcuteNightOrRadiating: true };
  for (const source of ["bench", "squat"]) {
    const result = match(source, { broaden: true }, { pain: [active] });
    assert.ok(result.alert);
    assert.equal(result.items.length, 0);
    assert.equal(result.current, undefined);
  }
  const normal = ids(match("bench"));
  for (const timestamp of [nowMs + 1, nowMs - 15 * 86400000]) assert.deepEqual(ids(match("bench", {}, { pain: [{ ...active, timestamp }] })), normal);
  assert.deepEqual(ids(match("bench", {}, { pain: [active, { ...log, timestamp: nowMs, severity: 0 }] })), normal);
  const pain = [log];
  const guarded = match("bench", {}, { pain });
  assert.ok(guarded.restricted && guarded.items.length > 0 && guarded.items.length < normal.length);
  assert.ok(guarded.items.every(a => new JointGuardEngine().evaluateExerciseSafety(a.exercise.id, pain, false, nowMs).action === "allow"));
  assert.deepEqual(ids(match("bench", {}, { pain: [{ ...log, severity: 2 }] })), []);
});
