import test from "node:test";
import assert from "node:assert/strict";
import { biomechanicsPassport, passportMeasures } from "../src/domain/BiomechanicsPassport";
import { phaseHistory } from "../src/domain/PhaseHistory";
import { forecastJournal } from "../src/domain/SeriesForecast";
import { EXERCISES, makeWorkout, progressKey, type SetEntry, type Workout } from "../src/lib/model";
import type { ExecutionProfile } from "../src/lib/types";

const options = { timeZone: "Europe/Saratov", today: "2026-11-10", now: new Date("2026-11-10T12:00:00Z") };
const profile = { biacromialCm: 40, measurements: { femurCm: 48, tibiaCm: 40, torsoCm: 60, armCm: 65,
  upperArmCm: 32, forearmCm: 24, ankleLeftCm: 0, ankleRightCm: 7.5 } };
const empty = { biacromialCm: null };
function session(day: number, id = "bench", execution?: ExecutionProfile, set?: Partial<SetEntry>) {
  const w = makeWorkout([id], [], options.timeZone);
  w.date = `2026-11-${String(day).padStart(2, "0")}`;
  w.createdAt = `${w.date}T10:00:00Z`;
  const e = w.exercises[0];
  e.execution = execution;
  e.sets = [{ id: crypto.randomUUID(), weight: 60, reps: 6, done: true, warmup: false, rir: 2, hardestPhase: "early", ...set }];
  return w;
}
const report = (...history: Workout[]) => biomechanicsPassport(history, profile, options);

test("Сравнение пар: ноль у стены — результат, разница двух сторон не норматив, расстояние до запястья не равно длине до хвата", () => {
  const data = passportMeasures(profile);
  assert.equal(data.count, 9);
  assert.deepEqual(data.groups.map(g => g.note), ["Бедро / голень · 1,20", "До запястья на прямой руке ≈ 56 см", "Рука на 5 см длиннее корпуса", "Слева на 7,5 см меньше"]);
  const partial = passportMeasures({ biacromialCm: 40.55, measurements: { tibiaCm: 0, femurCm: NaN, torsoCm: 110, ankleLeftCm: 0, ankleRightCm: -1 } });
  assert.equal(partial.count, 1);
  assert.equal(partial.biacromialCm, null);
  assert.match(partial.groups[0].note, /добавь .*справа/);
  assert.deepEqual(partial.groups[0].fields.map(f => f.cm), [0, undefined]);
  const preference = { ...empty, longLevers: true };
  assert.deepEqual(passportMeasures(preference), passportMeasures(empty));
  assert.equal(passportMeasures({ ...empty, measurements: { ankleLeftCm: 0, ankleRightCm: 0 } }).groups[0].note, "Одинаково с обеих сторон");
});

test("Один вариант жима: собственные углы и соотношение хвата, ровно те же наблюдения, что в Силе, никаких экспериментов", () => {
  const history = [2,3,7,8,9].map(d => session(d, "bench", { gripWidthCm: 60, elbowFlexionDeg: 90 }, { hardestPhase: d === 7 ? undefined : "early" }));
  const before = structuredClone(history);
  const result = report(...history);
  const [row] = result.movements;
  assert.equal(row.dates, 5);
  assert.equal(row.model?.arm?.reach, 40);
  assert.match(row.model!.text!, /1,50×.*10 см.*сгибании 90°/);
  assert.match(row.model!.limit!, /для симметричного хвата/);
  assert.deepEqual(row.observation?.repeat, { phase: "early", count: 4 });
  assert.equal(result.recurring, 1);
  assert.equal(row.observation?.days[2].phase, "missing");
  assert.equal("trial" in row.observation!, false);
  const source = forecastJournal(history, options, row.key).rows[0];
  assert.deepEqual(row.observation?.days, phaseHistory(source, options)?.days);
  const noData = biomechanicsPassport(history, empty, options).movements[0];
  assert.equal(noData.model?.text, undefined);
  assert.match(noData.model!.missing!, /ширину плеч/);
  assert.deepEqual(noData.observation, row.observation);
  assert.equal(noData.key, row.key);
  assert.deepEqual(history, before);
});

test("Варианты в одном занятии: замена в подходе не смешивает хват, угол, технику и исходную запись с разминкой", () => {
  const history = [4,5,6].map(day => session(day, "bench", { gripWidthCm: 60, elbowFlexionDeg: 90 }));
  const w = history[2];
  const e = w.exercises[0];
  const base = e.sets[0];
  const narrow = { ...base, id: "narrow", execution: { gripWidthCm: 40 }, weight: 20 };
  e.sets = [{ ...base, warmup: true, id: "warm" }, narrow, base, { ...base, id: "next", done: false }];
  const { movements } = report(...history);
  assert.equal(movements.length, 2);
  assert.equal(movements[0].key, progressKey(e, base));
  assert.equal(movements[0].recurring, true);
  assert.equal(movements[1].dates, 1);
  assert.equal(movements[1].key, progressKey(e, narrow));
  assert.equal(movements[1].source.workout, w);
  assert.equal(movements[1].source.setId, narrow.id);
  assert.match(movements[1].model!.text!, /1,00×.*90°/);
  assert.equal(movements[0].observation!.days[2].sources[0].workout, w);
  assert.equal(movements[0].observation!.days[2].sources[0].set.id, base.id);
});

test("Присед и тяга: вид сбоку по введённому углу, а не по усреднённой позе; не подменяем высоту хвата суммой сегментов", () => {
  const squat = session(2, "squat", { torsoAngle: 60 });
  const hinge = session(3, "rdl", { torsoAngle: 30 });
  const [a, b] = report(hinge, squat).movements;
  assert.match(a.model!.text!, /35 см ниже таза/);
  assert.equal(a.ankleNote, undefined);
  assert.match(b.model!.text!, /30 см впереди таза/);
  assert.match(b.ankleNote!, /Слева на 7,5/);
  assert.match(report(session(2, "rdl", { torsoAngle: 0 })).movements[0].model!.text!, /65 см ниже/);
  assert.match(report(session(2, "squat", { torsoAngle: 90 })).movements[0].model!.text!, /над тазом/);
  for (const torsoAngle of [-5, 135, undefined]) {
    const model = report(session(2, "squat", { torsoAngle })).movements[0].model;
    assert.equal(model?.text, undefined);
    assert.match(model!.missing!, /угол корпуса/);
  }
  const noArm = biomechanicsPassport([hinge], { ...profile, measurements: { ...profile.measurements, armCm: undefined } }, options);
  assert.match(noArm.movements[0].model!.missing!, /до центра хвата/);
  assert.equal(report(session(2, "hack-squat", { torsoAngle: 40 })).movements[0].model, undefined);
  assert.doesNotMatch(report(session(2, "flat-db-press", { gripWidthCm: 68, elbowFlexionDeg: 90 })).movements[0].model!.text!, /Хват/);
});

test("Равномерное усилие не слабое звено. Вне подтверждённого RIR, без станции или при укороченной амплитуде повтор не утверждаем", () => {
  for (const patch of [{ hardestPhase: "even" }, { rir: null }, { rir: 4 }, { execution: { rom: "custom" } }] as const) {
    const r = report(...[1,2,3].map(d => session(d, "bench", undefined, patch)));
    assert.equal(r.recurring, 0);
    assert.equal(r.movements[0].observation?.repeat?.phase, "hardestPhase" in patch ? "even" : undefined);
  }
  const records = [2,3,4].map(d => session(d, "lat-pulldown"));
  assert.match(report(...records).movements[0].observation!.issue!, /станц/);
  for (const w of records) w.exercises[0].equipmentNote = "Красная рама";
  assert.equal(report(...records).recurring, 1);
  records[1].exercises[0].equipmentNote = "Синяя рама";
  const split = report(...records);
  assert.equal(split.recurring, 0);
  assert.match(split.movements[1].technique, /Синяя рама/);
});

test("Ровно 12 недель в поясе профиля: новые редакции до отсечения, незачёт будущего времени, разгрузок, архива и неподходящих подходов", () => {
  const old = session(3);
  const later = { ...session(10), createdAt: "2026-11-10T14:00:00Z" };
  const revision = { ...session(11), id: old.id, revision: 5 };
  const early = { ...session(1), date: "2026-08-19", createdAt: "2026-08-19T13:00:00Z" };
  const legacy = session(6);
  legacy.exercises[0].catalogRevision = 1;
  const external = session(6);
  external.exercises[0].externalDefinition = EXERCISES.find(e => e.id === "bench");
  const result = report(old, later, revision, old, early, legacy, external, { ...session(2), notes: "Активная разгрузка DUP v2" },
    { ...early, id: "older", date: "2026-08-18" }, ...[{ weight: 0 }, { done: false }, { warmup: true }, { droppedBy: "stop_set" } as const].map(s => session(7, "bench", undefined, s)));
  assert.equal(result.from, early.date);
  assert.equal(result.movements.length, 1);
  assert.equal(result.movements[0].dates, 1);
  assert.equal(result.movements[0].source.workout, early);
  const local = biomechanicsPassport([session(10)], profile, { ...options, now: new Date("2026-11-10T20:01:00Z"), today: "2026-11-12" });
  assert.equal(local.through, "2026-11-11");
});
