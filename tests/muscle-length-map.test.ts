import test from "node:test";
import assert from "node:assert/strict";
import { exerciseLength, lengthEntries, lengthMap } from "../src/domain/MuscleLengthMap";
import { EXERCISE_PROFILES_V3 } from "../src/domain/BiomechanicsCatalogV3";
import { exerciseById } from "../src/lib/catalog";
import { editorialTechnique } from "../src/domain/LowerBodyTechnique";
import { makeWorkout, type SetEntry, type Workout } from "../src/lib/model";

const options = { now: new Date("2026-11-10T12:00Z"), timeZone: "Europe/Saratov", from: "2026-11-09", through: "2026-11-15" };
const set = (extra: Partial<SetEntry> = {}): SetEntry => ({ id: crypto.randomUUID(), weight: 20, reps: 10, rir: 2, done: true, warmup: false, ...extra });
function visit(id: string, sets = [set()], date = "2026-11-09") {
  const w = makeWorkout([id], [], options.timeZone);
  w.date = date;
  w.createdAt = `${date}T09:00:00Z`;
  w.exercises[0].sets = sets;
  return w;
}
const map = (ws: Workout[]) => lengthMap(lengthEntries(ws, options));

test("Все редакционные варианты: одинаковые прямые цели в каталоге и обычном выполнении, без повторного зачёта", () => {
  for (const id of Object.keys(EXERCISE_PROFILES_V3)) {
    const exercise = exerciseById(id);
    if (!editorialTechnique(exercise)) continue;
    const preview = exerciseLength(exercise);
    assert.ok(preview, id);
    const assisted = exercise.recording.loadMode === "assisted_bodyweight";
    const w = visit(id, [set({ weight: assisted || exercise.recording.loadMode === "bodyweight" ? 0 : 20,
      assistanceKg: assisted ? 10 : undefined })]);
    const actual = map([w]);
    assert.equal(actual.total, 1, id);
    assert.equal(actual.rows.length, preview.areas.length, id);
    for (const area of preview.areas) {
      const target = actual.rows.find(r => r.region === area.region);
      assert.equal(target?.total, 1, id);
      assert.equal(target?.counts[area.position], 1, id);
    }
  }
});

test("Скотт: короткое положение плеча не меняем на длинное по пику момента; тренажёр и гриф имеют разное сопротивление", () => {
  const ez = exerciseLength(exerciseById("curl-preacher-ez")!)!;
  const machine = exerciseLength(exerciseById("curl-preacher-machine")!)!;
  assert.equal(EXERCISE_PROFILES_V3["curl-preacher-ez"].resistanceProfile, "lengthened");
  assert.equal(ez.areas[0].position, "short");
  assert.deepEqual(ez.areas, machine.areas);
  assert.notEqual(ez.resistance.force, machine.resistance.force);
  assert.match(machine.resistance.limit, /кулачка/);
  const incline = exerciseLength(exerciseById("curl-incline-db")!)!;
  assert.equal(incline.areas[0].position, "long");
  assert.match(incline.resistance.force, /рычаг мал/);
  assert.equal(exerciseLength({ ...exerciseById("curl")!, catalogRevision: 1 }), undefined);
});

test("На одну область — одна строка на подход. Три разных положения, своя амплитуда и трудный участок не смешиваются", () => {
  const ws = [visit("curl-incline-db", [set({ hardestPhase: "finish" }), set({ execution: { rom: "custom" } })]),
    visit("curl-preacher-ez"), visit("curl", [set({ rir: null })]), visit("row")];
  const before = structuredClone(ws);
  const report = map(ws);
  assert.equal(report.total, 5);
  const biceps = report.rows.find(r => r.label === "Бицепс")!;
  assert.equal(biceps.total, 4);
  assert.deepEqual(biceps.counts, { long: 1, neutral: 1, short: 1, unknown: 1 });
  assert.equal(biceps.conditions.length, 4);
  assert.equal(biceps.repeated, undefined);
  assert.deepEqual(ws, before);
});

test("Два региона ягодиц объединяются; приводящая появляется при глубокой технике, сгибание колена влияет только на бедро", () => {
  const report = map([visit("rdl", [set(), set({ execution: { rdlKnee: "bent" } })]), visit("barbell-hip-thrust"),
    visit("squat", [set({ execution: { squatDepth: "below" } }), set({ execution: { squatDepth: "above" } })])]);
  assert.equal(report.total, 5);
  assert.deepEqual(report.rows.find(r => r.label === "Ягодицы")?.counts, { long: 3, neutral: 0, short: 1, unknown: 0 });
  assert.equal(report.rows.find(r => r.region === "hams_hinge")?.counts.neutral, 1);
  assert.equal(report.rows.find(r => r.region === "adductor_magnus")?.counts.long, 1);
  assert.equal(report.rows.find(r => r.region === "quads_vasti")?.counts.unknown, 1);
  assert.equal(map([visit("deadlift-bar", [set({ execution: { rom: "shortened_partial" } })])]).rows
    .find(r => r.region === "hams_hinge")?.counts.unknown, 1);
});

test("Настройка подхода заменяет настройку упражнения, не теряем сторону, станцию и вес не превращаем в долю стимула", () => {
  const a = visit("curl-incline-db", [set({ weight: 15, performedSides: "left" }), set({ weight: 5, performedSides: "right" }),
    set({ execution: { rom: "full" } }), set({ execution: { rom: "lengthened_partial" } })]);
  a.exercises[0].execution = { rom: "shortened_partial" };
  const row = map([a]).rows[0];
  assert.deepEqual(row.counts, { long: 2, short: 2, neutral: 0, unknown: 0 });
  assert.equal(row.conditions.length, 4);
  assert.match(row.conditions[0].sources[0].technique, /левая/);
  assert.doesNotMatch(row.conditions[0].reason, /плане/);
  const machines = [visit("legcurl-seated"), visit("legcurl-seated")];
  machines.forEach((w, index) => { w.exercises[0].machineInstanceId = String(index); });
  assert.equal(map(machines).rows[0].conditions.length, 2);
});

test("Учитываем только подтверждённую работу и исходную нумерацию, фильтр RIR — фактический, источник полный", () => {
  const target = set();
  const w = visit("bench", [set({ warmup: true }), set({ done: false }), set({ rir: 4 }), target, { ...target },
    set({ rir: null }), set({ laidV2: { endedAt: 1234 } }), set({ droppedBy: "stop_set" }), set({ weight: 0 }), set({ reps: 0 })]);
  assert.equal(map([w, w]).total, 4);
  const entries = lengthEntries([w], options);
  const hard = lengthMap(entries, true);
  assert.equal(hard.total, 1);
  const [source] = hard.rows[0].conditions[0].sources;
  assert.equal(source.workout, w);
  assert.equal(source.number, 3);
  assert.equal(source.setId, target.id);
  assert.equal(lengthMap(entries).total, 4);
});

test("Старая редакция, другая неделя, будущее время и завтрашняя запись не входят в неделю", () => {
  const w = visit("curl");
  const later = { ...w, revision: 5, date: "2026-11-10", createdAt: "2026-11-10T13:00:00Z" };
  assert.equal(map([w, later, visit("curl", [set()], "2026-11-08"), visit("curl", [set()], "2026-11-11")]).total, 0);
  const tz = { ...options, now: new Date("2026-11-09T21:15:00Z") };
  const day = { ...later, createdAt: "2026-11-09T21:00:00Z" };
  assert.equal(lengthEntries([day], tz).length, 1);
  assert.equal(lengthEntries([day], { ...tz, timeZone: "UTC" }).length, 0);
});

test("Неизвестный вариант остаётся видимым вне разметки, а не становится нейтральным", () => {
  const legacy = visit("bench"), other = visit("curl"), missing = visit("bench");
  legacy.exercises[0].catalogRevision = 1;
  other.exercises[0].externalDefinition = exerciseById("curl");
  missing.exercises[0].exerciseId = "constructor";
  const report = map([legacy, other, missing]);
  assert.equal(report.unmapped.length, 3);
  assert.equal(report.rows.length, 0);
});

test("Одинаковый акцент — наблюдение только за несколько дней. Неизвестные положения не отбрасываются", () => {
  const a = visit("curl-incline-db", [set(), set(), set()]);
  const b = visit("curl-incline-db", [set()], "2026-11-10");
  assert.equal(map([a]).rows[0].repeated, undefined);
  assert.equal(map([a, b]).rows[0].repeated, "long");
  for (const extra of [visit("curl"), visit("curl-preacher-ez"), visit("curl", [set({ execution: { startAngle: 10 } })])]) {
    assert.equal(map([a, b, extra]).rows[0].repeated, undefined);
  }
});
