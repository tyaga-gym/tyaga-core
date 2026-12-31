import assert from "node:assert/strict";
import test from "node:test";
import { addCalendarDays } from "../src/lib/calendar";
import { makeExerciseEntry, makeSets, makeWorkout, type Routine, type Workout } from "../src/lib/model";
import { DeloadEngine } from "../src/domain/DeloadEngine";
import { reviewProgram, type ReviewInput } from "../src/domain/ProgramReview";
import { TrainingProgram } from "../src/domain/TrainingProgram";
import { trainingEffect } from "../src/domain/TrainingEffect";

const today = "2026-11-10";
const date = (delta: number) => addCalendarDays(today, delta);
const nowMs = Date.parse(`${today}T12:00Z`);
function entry(ids: string[], offset: number, reps: number, count: number, rir = 2): Workout {
  const w = makeWorkout(ids);
  w.date = date(offset);
  w.name = "План А";
  w.createdAt = `${w.date}T10:00Z`;
  w.routineId = "A";
  w.notes = "private note";
  for (const e of w.exercises) e.sets = makeSets(count, 60, reps, rir).map(s => ({ ...s, done: true }));
  return w;
}
function fixture(reps: number[], ids = ["bench"], counts: number[] = []) {
  const routine: Routine = { ...TrainingProgram.empty(), exercises: ids.map(id => makeExerciseEntry(id)),
    id: "A", name: "День А", days: [5], revision: 1 };
  const workouts = reps.map((n, i) => entry(ids, -3 - 7 * (reps.length - i - 1), n, counts[i] ?? 3));
  return { routines: [routine], workouts, nowMs, timeZone: "Europe/Saratov" } satisfies ReviewInput;
}
function contrast() {
  return fixture([8, 8, 8, 8, 8, 9, 8, 9, 9, 10, 10, 11], ["bench"], [4, 4, 4, 4, 4, 4]);
}
function marked() {
  const p = fixture([8, 8, 8, 8, 5, 8, 8, 10, 10, 5], ["bench", "squat"], [4, 4, 4, 4]);
  p.workouts[4].name = "План А [Разгрузка]";
  p.workouts[9].notes = "Разгрузочная неделя 5 из 5";
  return p;
}
const report = (p: ReviewInput) => trainingEffect(p, reviewProgram(p));
const first = (p: ReviewInput) => report(p).rows[0];

test("Одна тренировка один раз: три подхода 3/3 против четырёх 1/3, без автоматического изменения схемы", () => {
  const p = contrast();
  const original = structuredClone(p);
  const r = first(p);
  assert.deepEqual([r.kind, r.pairs, r.gains, r.losses, r.contrast.count], ["gains", 6, 4, 0, 3]);
  assert.deepEqual(r.counts.map(d => [d.count, d.pairs, d.gains, d.sets]), [[3, 3, 3, 18], [4, 3, 1, 24]]);
  assert.equal(new Set(r.evidence.flatMap(x => [x.before.date, x.after.date])).size, 12);
  assert.deepEqual(first({ ...p, workouts: [...p.workouts].reverse() }), r);
  assert.deepEqual(p, original);
  assert.doesNotMatch(JSON.stringify({ r, comparison: report(p).compare() }), /private note|createdAt|workouts|bodyMassKg|machineSnapshot|measurement|routineId|profile/);
});

test("Переход 3 → 4 не даёт рост, рваная последовательность и две пары не дают вывода", () => {
  const r = first(fixture([8, 9, 10, 10, 10], ["bench"], [3, 3, 4, 4, 4]));
  assert.deepEqual([r.pairs, r.gains, r.kind, r.unmatched], [2, 1, "few", 1]);
  assert.equal(r.contrast.count, undefined);
  const p = contrast();
  p.workouts.slice(-6).forEach((w, i) => w.exercises[0].sets.forEach(s => { s.reps = i % 2 ? 10 : 8; }));
  assert.deepEqual([first(p).kind, first(p).unstable, first(p).contrast.count], ["mixed", true, undefined]);
});

test("Рост за счёт падения RIR или последней строки не считается; запас, спад и неоднозначность различаются", () => {
  const p = fixture([8, 10]);
  const e = p.workouts[1].exercises[0];
  const outcome = () => first(p).evidence[0].outcome;
  e.sets[2].rir = 1;
  assert.equal(outcome(), "mixed");
  e.sets[2].rir = 2;
  e.sets[2].reps = 7;
  assert.equal(outcome(), "mixed");
  assert.equal(first(p).fades, 1);
  e.sets.forEach(s => { s.reps = 8; s.rir = 3; });
  assert.equal(outcome(), "reserve");
  e.sets.forEach(s => { s.rir = 1; });
  assert.equal(outcome(), "strain");
  e.sets.forEach(s => { s.reps = 7; });
  assert.equal(outcome(), "loss");
  e.sets.forEach(s => { s.weight = 62.5; s.reps = 8; s.rir = 2; });
  assert.equal(outcome(), "gain");
});

test("Больше прибавок с потерей повторов, меньшим запасом или разными интервалами не выделяем как продуктивную дозу", () => {
  const p = contrast();
  for (const w of p.workouts.slice(-6)) w.exercises[0].sets[2].reps -= 2;
  assert.equal(first(p).contrast.count, undefined);
  assert.match(first(p).contrast.note, /преимущества/);
  for (const w of p.workouts.slice(-6)) w.exercises[0].sets.forEach(s => { s.rir = 5; });
  assert.match(first(p).contrast.note, /исходный запас/);
  const q = contrast();
  q.workouts[0].date = date(-84);
  assert.match(first(q).contrast.note, /интервалы/);
  assert.equal(first(q).contrast.count, undefined);
});

test("Несопоставимые стартовые веса или повторы не дают победителя даже при 3/3 против 1/3", () => {
  for (const field of ["reps", "weight"] as const) {
    const p = contrast();
    p.workouts.slice(-6).forEach(w => w.exercises[0].sets.forEach(s => { s[field] += 5; }));
    const r = first(p);
    assert.deepEqual(r.counts.map(d => d.gains), [3, 1]);
    assert.equal(r.contrast.count, undefined);
    assert.match(r.contrast.note, /исходные веса/);
  }
});

test("Сомнительный замер отдыха исключает занятие, дополнительное занятие и сдвиг на три дня — сравнение периодов", () => {
  const p = fixture([8, 9]);
  p.workouts[1].exercises[0].sets[1].timing = {
    startedAtMs: null, completedAtMs: nowMs, estimatedWorkSec: 30, plannedRestSec: 120, localRestSec: null,
    systemicRestSec: null, effectiveRestSec: null, overtimeSec: 0, restRatio: null, restClass: "unknown",
    reliability: "invalid_batch", restConfidence: 0.25, idleGapTrimmedSec: 0, userOverrodeIdleAsRest: false,
  };
  assert.equal(first(p).pairs, 0);
  const q = marked();
  q.workouts.push(entry(["bench", "squat"], -15, 10, 3));
  assert.equal(report(q).compare().common.length, 0);
  q.workouts.pop();
  q.workouts[8].date = date(-13);
  assert.equal(report(q).compare().common.length, 0);
  q.workouts[8].date = date(-12);
  assert.equal(report(q).compare().common.length, 2);
});

test("При одинаковой доле тяжёлых подходов больше отказов блокирует вывод, а ничья не определяет лучший объём", () => {
  const p = contrast();
  p.workouts.forEach((w, i) => w.exercises[0].sets.forEach(s => { s.rir = i < 6 ? 1 : 0; }));
  const r = first(p);
  assert.equal(r.contrast.count, undefined);
  assert.equal(r.failures, 18);
  p.workouts.forEach((w, i) => w.exercises[0].sets.forEach(s => { s.reps = 6 + Math.ceil(i / 2); s.rir = 2; }));
  assert.equal(first(p).contrast.count, undefined);
  assert.match(first(p).contrast.note, /совпала/);
});

test("Гравитрон: меньше помощи при той же массе — рост, другая масса или другая станция не идут в сравнение", () => {
  const p = fixture([8, 8], ["pullup-assisted"]);
  for (const e of [...p.routines[0].exercises, ...p.workouts.map(w => w.exercises[0])]) {
    e.machineInstanceId = "station-private";
    e.bodyMassKg = 82;
  }
  p.workouts.forEach((w, i) => w.exercises[0].sets.forEach(s => { s.weight = 0; s.assistanceKg = i ? 20 : 25; }));
  const r = first(p);
  assert.deepEqual([r.gains, r.unit, r.evidence[0].after.load], [1, "кг помощи", 20]);
  assert.doesNotMatch(JSON.stringify(r), /station-private|bodyMassKg/);
  const e = p.workouts[0].exercises[0];
  e.bodyMassKg = 80;
  assert.equal(first(p).pairs, 0);
  e.bodyMassKg = 82;
  e.machineInstanceId = "other";
  assert.equal(first(p).pairs, 0);
  const station = first(fixture([8, 9], ["lat-pulldown"]));
  assert.match(station.issue!, /тренажёр/);
});

test("Техника, отметка тренажёра, особые серии, недописанная тренировка или разгрузка не склеивают соседние дни", () => {
  for (const key of ["rom", "gear", "unknown", "unchecked", "drop", "warm", "zero", "hide", "super", "load", "deload", "side", "extra"]) {
    const p = fixture([8, 9, 10]);
    p.workouts[0].date = date(-14);
    const w = p.workouts[1];
    const e = w.exercises[0];
    const s = e.sets[0];
    if (key === "rom") s.execution = { rom: "shortened_partial" };
    if (key === "gear") e.machineInstanceId = "another";
    if (key === "unknown") s.rir = null;
    if (key === "unchecked") s.done = false;
    if (key === "drop") s.droppedBy = "stop_set";
    if (key === "warm") e.sets.forEach(set => { set.warmup = true; });
    if (key === "zero") s.weight = 0;
    if (key === "hide") s.laidV2 = { suppressed: true };
    if (key === "super") e.supersetId = "group";
    if (key === "load") s.weight = 65;
    if (key === "deload") w.name = "Верх [Разгрузка]";
    if (key === "side") s.performedSides = "left";
    if (key === "extra") w.exercises.push(structuredClone(e));
    assert.equal(first(p).pairs, 0, key);
  }
});

test("Не сравниваем два занятия за один день, разные дни программы, свободные, слишком близкие или давние тренировки", () => {
  const p = fixture([8, 9]);
  const w = p.workouts[0];
  w.routineId = "B";
  assert.equal(first(p).pairs, 0);
  delete w.routineId;
  assert.equal(first(p).pairs, 0);
  w.routineId = "A";
  for (const offset of [-3, -4, -17, -200]) {
    w.date = date(offset);
    assert.equal(first(p).pairs, 0);
  }
  w.date = date(-10);
  p.workouts.push({ ...w, id: "another" });
  assert.equal(first(p).pairs, 0);
  assert.deepEqual(report({ ...p, templateId: "A", routines: [{ ...p.routines[0], days: [] }] }).rows, []);
});

test("Последняя редакция до отсечения будущего: повторы и более поздняя запись сегодня не попадают в прошлое", () => {
  const p = fixture([8, 9]);
  const w = p.workouts.at(-1)!;
  p.workouts.push(w);
  assert.equal(first(p).pairs, 1);
  p.workouts.push({ ...w, revision: 3, date: today, createdAt: `${today}T12:05Z` });
  assert.equal(first(p).pairs, 0);
  assert.equal(report({ ...p, workouts: [] }).compare().previous.local, null);
});

test("Две разгрузки: четыре недели до каждой, те же упражнения, результат и нагрузка по закрытым неделям", () => {
  const p = marked();
  const data = report(p);
  const b = data.compare();
  assert.deepEqual([b.choice, b.length, b.common.length], ["deload", 4, 2]);
  assert.deepEqual([b.previous.from, b.previous.through, b.recent.from, b.recent.through], [date(-71), date(-44), date(-36), date(-9)]);
  assert.deepEqual([b.previous.sets, b.recent.sets, b.previous.gains, b.recent.gains], [32, 24, 0, 2]);
  assert.match(b.summary, /большем числе/);
  assert.equal(b.recent.local, DeloadEngine.evaluateV2(p.workouts.slice(5, 9), { today: b.recent.through, now: new Date(p.nowMs), timeZone: p.timeZone }).ewmaLocal);
  assert.ok(b.previous.local! > b.recent.local!);
  assert.equal(data.compare(3).common.length, 0);
  assert.deepEqual(data.compare(), b);
  p.workouts.push(entry(["bench", "squat"], 0, 20, 8, 0));
  assert.deepEqual(report(p).compare(), b, "неполная неделя не меняет блоки");
});

test("Рост жима и сужение запаса приседа без отказов: признаки нагрузки не прячем за снижением объёма", () => {
  const p = marked();
  p.workouts.slice(5, 9).forEach((w, i) => w.exercises[1].sets.forEach(s => { s.reps = 8; s.rir = i < 2 ? 3 : 2; }));
  const b = report(p).compare();
  assert.deepEqual([b.recent.gains, b.recent.strain, b.recent.failures, b.recent.close], [1, 1, 0, 0]);
  assert.ok(b.previous.local! > b.recent.local!);
  assert.match(b.summary, /но вырос/);
});

test("Нет меток: два периода вместо выдуманного мезоцикла. Смена даты зависит от пояса, разрыв не равен разгрузке", () => {
  const p = fixture([8, 8, 9, 9, 10, 10, 9, 9]);
  const b = report(p).compare();
  assert.deepEqual([b.choice, b.marked, b.previous.gains, b.recent.losses], [4, false, 1, 1]);
  assert.equal(b.recent.through, "2026-11-08");
  assert.equal(report({ ...p, nowMs: Date.parse("2026-11-08T20:01Z"), timeZone: "UTC" }).compare().recent.through, "2026-11-01");
  p.workouts.splice(6, 1);
  const incomplete = report(p).compare();
  assert.equal(incomplete.common.length, 0);
  assert.equal(incomplete.recent.local, null);
  assert.match(incomplete.summary, /пропуск/);
});

test("Изменённая серия и пропуски исключаются из обеих сторон, а не только из слабого блока", () => {
  const p = marked();
  p.workouts[0].exercises[0].sets[1].rir = null;
  const b = report(p).compare();
  assert.deepEqual([b.common.length, b.previous.sets, b.recent.sets, b.recent.gains], [1, 16, 12, 1]);
  p.workouts[1].exercises[1].sets[0].weight = 0;
  const none = report(p).compare();
  assert.deepEqual([none.common.length, none.previous.local, none.recent.local], [0, null, null]);
  const mixed = marked();
  mixed.workouts.push(entry(["bench"], -4, 10, 4));
  assert.equal(report(mixed).compare().marked, false);
});
