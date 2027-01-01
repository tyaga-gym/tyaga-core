import test from "node:test";
import assert from "node:assert/strict";
import { journalPairs, mechanicalPairs, mechanicalProfile } from "../src/domain/MechanicalPairs";
import { lengthEntries } from "../src/domain/MuscleLengthMap";
import { reviewProgram } from "../src/domain/ProgramReview";
import { TrainingProgram } from "../src/domain/TrainingProgram";
import { makeWorkout, type Workout } from "../src/lib/model";
import type { MachineInstance, SetEntry } from "../src/lib/types";
import { EXERCISES } from "../src/lib/catalog";
import { editorialTechnique } from "../src/domain/LowerBodyTechnique";

const window = { now: new Date("2026-11-10T12:00Z"), timeZone: "Europe/Saratov", from: "2026-11-09", through: "2026-11-15" };
function session(...ids: string[]) {
  const w = makeWorkout(ids, [], window.timeZone, false, new Date("2026-11-09T12:00Z"));
  for (const e of w.exercises) for (const s of e.sets) Object.assign(s, { weight: 20, reps: 10, done: true, rir: 2 });
  return w;
}
function plan(w: Workout, days = [0]) {
  const routine = { ...TrainingProgram.empty(), days, name: "День А", exercises: w.exercises };
  return reviewProgram({ nowMs: window.now.getTime(), timeZone: window.timeZone, workouts: [], routines: [routine], readOnly: true });
}
const report = (...workouts: Workout[]) => journalPairs(lengthEntries(workouts, window));
const hard = (...workouts: Workout[]) => journalPairs(lengthEntries(workouts, window), true);
const pair = (w: Workout) => report(w).pairs[0];

test("Каталог: для всех редакционных пар результат определён в обе стороны; только проверенные связки попадают в дубли", () => {
  const items = EXERCISES.filter(editorialTechnique).map(exercise => {
    const [entry] = session(exercise.id).exercises;
    const profile = mechanicalProfile(entry, entry.sets);
    assert.ok(profile, exercise.id);
    return { profile, count: 1, sessions: new Set(["test"]) };
  });
  const matched = [];
  for (const [i, a] of items.entries()) for (const b of items.slice(i + 1)) {
    const x = mechanicalPairs([a, b]).pairs[0], y = mechanicalPairs([b, a]).pairs[0];
    const ids = [a.profile.id, b.profile.id].sort().join("/");
    assert.equal(x?.kind, y?.kind, ids);
    if (!x) continue;
    if (x.kind === "similar") matched.push(ids);
    assert.match(x.reason, /[А-ЯЁа-яё]/);
    assert.doesNotMatch(x.reason, /%|удали|выкинь|обязательно замени/i);
  }
  assert.deepEqual(matched.sort(), ["bench/flat-db-press", "curl/curl-bar", "db-rdl/rdl", "incline-bar/incline-db"]);
});

test("Разбор плановых и выполненных пар сходится на прямых целях, опоре и силе, а не только на названии семейства", () => {
  for (const [left, right, kind, reason] of [
    ["bench", "flat-db-press", "similar", /независимо/], ["bench", "incline-db", "different", /прямые цели/],
    ["rdl", "barbell-hip-thrust", "different", /Ягодицы/], ["legcurl-seated", "legcurl-prone", "different", /бедра/],
    ["curl-preacher-ez", "curl-incline-db", "different", /Бицепс/], ["curl", "curl-cable", "different", /трос/],
    ["ohp-bar", "ohp", "different", /спинка/], ["squat", "legpress", "different", /опирается/],
    ["hack-squat", "legpress", "unknown", /кривая/], ["curl-preacher-ez", "curl-preacher-machine", "unknown", /Тренажёр/],
    ["lunge-bar", "lunge-reverse", "unknown", /траекторию/], ["row", "row-v-grip", "different", /цели/],
  ] as const) {
    const w = session(left, right);
    const before = structuredClone(w);
    const p = plan(w);
    assert.equal(p.comparisons.pairs.length, 1, left);
    assert.equal(p.comparisons.pairs[0].kind, kind, left);
    assert.equal(pair(w).kind, kind, left);
    assert.match(pair(w).reason, reason);
    assert.equal(p.groups.length, Number(kind === "similar"));
    assert.ok(p.lines.every(line => line.similar === (kind === "similar")));
    assert.equal(p.changes.length, 0);
    assert.deepEqual(w, before);
  }
  assert.equal(report(session("bench", "legpress")).pairs.length, 0);
});

test("При разных станциях, калибровке или неизвестном оборудовании нет ложных совпадений даже для той же машины", () => {
  const w = session("legpress", "legpress");
  const [a, b] = w.exercises;
  assert.equal(pair(w).kind, "unknown");
  a.machineInstanceId = "a";
  b.machineInstanceId = "b";
  assert.match(pair(w).reason, /Разные станции/);
  const station = (stackRatio: number): MachineInstance => ({ id: "a", nickname: "Платформа", gym: "Зал", aliases: [], revision: 1,
    model: { id: "m", manufacturer: "M", model: "X", mechanism: "selectorized", loadSemantics: "stack_marking" }, calibration: { stackRatio } });
  b.machineInstanceId = "a";
  a.machineSnapshot = station(2); b.machineSnapshot = station(1);
  assert.equal(pair(w).kind, "unknown");
  b.machineSnapshot = station(2);
  assert.equal(pair(w).kind, "similar");
  b.machineSnapshot.id = "another";
  assert.equal(pair(w).kind, "unknown");
  const cable = session("triceps-push", "extension-v-pushdown");
  cable.exercises.forEach(e => { e.machineInstanceId = "same"; });
  assert.equal(pair(cable).kind, "unknown");
  assert.equal(plan(cable).groups.length, 0);
});

test("Сторона, заданный угол и техника подхода важнее настройки упражнения; вес, темп и трудный участок не определяют сходство", () => {
  const w = session("bench", "flat-db-press");
  const [a, b] = w.exercises;
  a.execution = { benchAngle: 0, tempo: "2-0-1", rom: "full" };
  for (const s of a.sets) { s.weight = 70; s.reps = 4; s.hardestPhase = "middle"; }
  assert.equal(pair(w).kind, "similar");
  a.performedSides = "left"; b.performedSides = "right";
  assert.equal(report(w).pairs.length, 0);
  a.performedSides = b.performedSides = "both";
  b.execution = { benchAngle: 30 };
  assert.equal(pair(w).kind, "unknown");
  b.sets[1].execution = { benchAngle: 0 };
  const result = report(w);
  assert.deepEqual(result.pairs.map(row => [row.kind, row.total]), [["similar", 4], ["unknown", 5]]);
  assert.equal(result.total, 6);
  assert.deepEqual(result.pairs[0].right.sources?.map(s => s.number), [2]);
  const p = plan(w);
  assert.equal(p.groups.length, 0);
  assert.match(p.comparisons.pairs[0].reason, /меняются/);
  const one = { ...w, exercises: [b] };
  assert.equal(report(one).pairs.length, 0);
});

test("Свой диапазон, частичное выполнение и заметка не превращаются в обычный полный повтор", () => {
  const w = session("rdl", "db-rdl");
  const [a, b] = w.exercises;
  a.execution = { rom: "custom" };
  assert.match(pair(w).reason, /Своя амплитуда/);
  a.execution = { rom: "lengthened_partial" };
  assert.equal(pair(w).kind, "different");
  b.execution = { rom: "lengthened_partial" };
  assert.equal(pair(w).kind, "unknown");
  a.execution = b.execution = undefined;
  b.equipmentNote = "SECRET";
  assert.equal(pair(w).kind, "unknown");
  assert.doesNotMatch(JSON.stringify(plan(w).comparisons), /SECRET|duplicateKey|machineInstanceId/);
  const squat = session("squat", "legpress");
  squat.exercises[0].execution = { squatDepth: "above" };
  assert.equal(pair(squat).kind, "unknown");
});

test("Повтор по дням — частота, разные занятия в один день не склеиваются, повтор внутри одного дня виден", () => {
  const a = session("bench"), b = session("bench"), c = session("flat-db-press");
  b.date = "2026-11-10"; b.createdAt = "2026-11-10T08:00:00Z";
  assert.equal(report(a, b).pairs.length, 0);
  const p = report(a, b, c);
  assert.equal(p.pairs.length, 1);
  assert.equal(p.pairs[0].sameSession, false);
  assert.equal(p.pairs[0].total, 9);
  const oneDay = session("bench", "bench");
  assert.equal(pair(oneDay).onlyTogether, true);
  const across = report(a, oneDay);
  assert.equal(across.pairs[0].sameSession, true);
  assert.equal(across.pairs[0].onlyTogether, false);
  const repeated = plan(session("bench", "flat-db-press"), [1, 4]);
  assert.equal(repeated.comparisons.pairs[0].total, 12);
  assert.equal(repeated.comparisons.pairs[0].onlyTogether, false);
});

test("Окно, исправления, разминка, стоп, неподтверждённый и плановый RIR: ссылка ведёт в целый оригинал", () => {
  const w = session("bench", "flat-db-press", "legpress");
  const [a, b, c] = w.exercises;
  a.sets[0].rir = 4; a.sets[2].rir = null;
  b.sets[0].done = false; b.sets[1].warmup = true;
  c.sets[0].droppedBy = "stop_set"; c.sets[1].laidV2 = { suppressed: true }; c.sets[2].weight = 0;
  const append = (patch: Partial<SetEntry>) => a.sets.push({ ...a.sets[1], id: crypto.randomUUID(), ...patch });
  append({ kind: "warmup" }); append({ laidV2: { endedAt: 1234 } }); append({ id: a.sets[1].id });
  const future = session("bench", "incline-bar");
  future.date = "2026-11-10"; future.createdAt = "2026-11-10T15:00:00Z";
  const old = session("curl", "curl-bar");
  const revision = { ...old, revision: 5, date: "2026-11-08" };
  const result = hard(old, w, future, w, revision);
  assert.equal(result.pairs.length, 1);
  assert.equal(result.total, 2);
  const src = result.pairs[0].left.sources![0];
  assert.equal(src.workout, w);
  assert.equal(src.setId, a.sets[1].id);
  assert.equal(src.number, 2);
  assert.equal(src.workout.exercises.length, 3);
  a.sets[1].rir = 5;
  assert.equal(hard(w).pairs.length, 0);
});

test("Длительность не заимствует положение соседних строк; граница отчёта явная", () => {
  const w = session("bench", "flat-db-press");
  w.exercises[0].sets[1].durationSeconds = 20;
  assert.deepEqual(report(w).pairs.map(p => [p.kind, p.total]), [["similar", 5], ["unknown", 4]]);
  assert.equal(plan(w).groups.length, 0);
  const e = w.exercises[1];
  const profile = mechanicalProfile(e, e.sets)!;
  const large = mechanicalPairs(Array.from({ length: 83 }, (_, i) => ({ profile, count: 1, sessions: new Set([`${i}`]) })));
  assert.equal(large.omitted, 3);
  assert.equal(large.pairs.length, 0);
});

test("Старая редакция и собственное упражнение не подменяют проверенный вариант", () => {
  const w = session("bench", "flat-db-press", "curl");
  w.exercises[1].catalogRevision = 1;
  w.exercises[2].externalDefinition = { ...EXERCISES.find(e => e.id === "curl")! };
  const r = report(w);
  assert.equal(r.pairs.length, 0);
  assert.equal(r.unmapped, 6);
  assert.equal(r.total, 9);
});
