import test from "node:test";
import assert from "node:assert/strict";
import { exerciseResults } from "../src/domain/ExerciseResults";
import { phaseHistory } from "../src/domain/PhaseHistory";
import { phaseInput, phaseNote } from "../src/domain/PhaseMovement";
import { isEffortPhase } from "../src/domain/EffortPhase";
import { forecastJournal } from "../src/domain/SeriesForecast";
import { EXERCISES, makeWorkout, progressKey, type SetEntry, type Workout } from "../src/lib/model";
import type { EffortPhase } from "../src/lib/types";

const today = "2026-11-10";
const options = { timeZone: "Europe/Saratov", now: new Date("2026-11-10T12:00:00Z") };
const row = (hardestPhase?: EffortPhase, patch: Partial<SetEntry> = {}): SetEntry => ({
  id: crypto.randomUUID(), weight: 60, reps: 8, rir: 3, warmup: false, done: true, hardestPhase, ...patch,
});
function visit(day: number, sets = [row("early")], id = "bench") {
  const w = makeWorkout([id], [], options.timeZone);
  w.date = `2026-11-${String(day).padStart(2, "0")}`;
  w.createdAt = `${w.date}T10:00:00Z`;
  w.exercises[0].sets = sets;
  return w;
}
function analyze(records: Workout[], more: Partial<Parameters<typeof phaseHistory>[1]> = {}) {
  return phaseHistory(forecastJournal(records, options).rows[0], { today, ...more });
}

test("Смысл фаз зависит от направления движения, а не от названия или высоты снаряда", () => {
  for (const [id, phase, text] of [
    ["bench", "start", "У груди"], ["close-grip-bench", "early", "При отрыве от груди"],
    ["deadlift-bar", "middle", "У колен"], ["rdl", "start", "В нижней точке"],
    ["squat", "early", "На выходе из низа"], ["legpress", "finish", "В конце жима"],
    ["lat-pulldown", "start", "В верхней точке"], ["pullup", "start", "Из виса"],
    ["row", "finish", "У корпуса"], ["curl", "finish", "В конце сгибания"],
    ["triceps-push", "finish", "В конце разгибания"], ["lateral", "even", "Равномерно"],
  ] as const) {
    const e = visit(1, [row(phase)], id).exercises[0];
    assert.equal(phaseNote(e, e.sets[0]), text, id);
  }
  const e = visit(1).exercises[0];
  for (const set of [row("start", { warmup: true }), row("start", { done: false }), row("start", { reps: 0 }),
    row("start", { droppedBy: "stop_set" }), row("start", { weight: 0 }), row("start", { durationSeconds: 30 })]) {
    assert.equal(phaseInput(e, set), undefined);
  }
  assert.equal(phaseInput({ ...e, catalogRevision: 1 }, e.sets[0]), undefined);
  assert.equal(phaseInput({ ...e, externalDefinition: EXERCISES.find(x => x.id === "bench") }, e.sets[0]), undefined);
  for (const value of ["constructor", "__proto__", ["start"], "", "START", {}, 1, null]) assert.equal(isEffortPhase(value), false);
});

test("Пять подходов в один день не заменяют три даты. Разные ответы за день не перевешивают друг друга", () => {
  const a = visit(1, Array.from({ length: 5 }, () => row("early")));
  const one = analyze([a, a, visit(1)]);
  assert.equal(one?.days.length, 1);
  assert.equal(one?.repeat, undefined);
  const mixed = analyze([a, visit(1, [row("finish")]), visit(2), visit(3)]);
  assert.deepEqual(mixed?.days.map(d => d.phase), ["mixed", "early", "early"]);
  assert.equal(mixed?.repeat, undefined);
  assert.equal(mixed?.days[0].sources.length, 6);
});

test("Из пяти последних тяжёлых дней четыре совпадают; тренировка-источник полная, а не копия аналитики", () => {
  const end = visit(9, [row("start", { warmup: true }), row("early"), row("middle", { weight: 70, rir: 4 })]);
  const records = [end, visit(7), visit(2), visit(3), visit(4, [row("even")]), visit(6)];
  const before = structuredClone(records);
  const result = analyze(records);
  assert.deepEqual(result?.repeat, { phase: "early", count: 4 });
  assert.equal(result?.days[0].date, "2026-11-03");
  assert.equal(result?.days.at(-1)?.sources[0].workout, end);
  assert.equal(result?.days.at(-1)?.sources[0].set.id, end.exercises[0].sets[1].id);
  assert.match(result!.trial!.drill, /паузу у груди/);
  assert.equal(result?.trial?.variable, false);
  assert.equal(result?.other, 1);
  assert.deepEqual(records, before);
  assert.equal(analyze(records, { pause: "Есть отметка боли" })?.trial, undefined);
  assert.equal(analyze([...records, visit(10, [row("finish")])])?.repeat, undefined);
});

test("Без RIR и с неподтверждённым планом нет голоса. Пропущенная отметка не равна равномерному усилию", () => {
  const missing = visit(1, [row("early", { rir: null }), row("start", { laidV2: { endedAt: 1234 } })]);
  assert.equal(analyze([missing])?.other, 2);
  const two = [visit(2), visit(3), missing];
  assert.equal(analyze(two)?.repeat, undefined);
  const gaps = analyze([...two, visit(4, [row()]), visit(5, [row()]), visit(6)]);
  assert.equal(gaps?.marked, 3);
  assert.equal(gaps?.days[2].phase, "missing");
  assert.equal(gaps?.repeat, undefined);
  const steady = analyze([1, 2, 3].map(d => visit(d, [row("even")])));
  assert.equal(steady?.repeat?.phase, "even");
  assert.equal(steady?.trial, undefined);
  assert.equal(analyze([visit(1, [row()])]), undefined);
});

test("Фильтр веса действует и на отметки, смешанные веса за день не дают двойной зачёт", () => {
  const records = [1, 2, 3].map(d => visit(d, [row("finish"), row("early", { weight: 55 })]));
  assert.equal(analyze(records)?.repeat, undefined);
  assert.equal(analyze(records, { load: 55 })?.repeat?.phase, "early");
  assert.equal(analyze(records, { load: 60 })?.repeat?.phase, "finish");
  assert.equal(analyze(records, { load: 65 }), undefined);
  assert.equal(analyze([visit(1), visit(2), visit(3, [row("early", { weight: 55 })])])?.trial?.variable, true);
});

test("Замеры подсказывают, что проверить, но не дают голосов. Стороны и техника не смешиваются", () => {
  const records = [1, 2, 3].map(d => visit(d, [row("early", { execution: { gripWidthCm: 65 } })]));
  const profile = { biacromialCm: 40 };
  const result = analyze(records, { profile });
  assert.match(result!.trial!.personal!, /шире плеч/);
  assert.equal(result?.trial?.accent, undefined);
  assert.deepEqual(result?.repeat, analyze(records)?.repeat);
  const e = records[0].exercises[0];
  const key = progressKey(e, e.sets[0]);
  assert.equal(progressKey(e, { ...e.sets[0], hardestPhase: "even" }), key);
  records[1].exercises[0].sets[0].performedSides = "right";
  records[2].exercises[0].sets[0].execution = { gripWidthCm: 60 };
  assert.ok(exerciseResults(records, options).every(s => !phaseHistory(s, { today, profile })?.repeat));
});

test("Неполная амплитуда, неизвестная станция и масса тела не дают советов о полной траектории", () => {
  const partial = analyze([1, 2, 3].map(d => visit(d, [row("start", { execution: { rom: "shortened_partial" } })])));
  assert.equal(partial?.labels.start, "На старте");
  assert.equal(partial?.trial, undefined);
  const machine = [1, 2, 3].map(d => visit(d, [row("finish")], "lat-pulldown"));
  assert.match(analyze(machine)!.issue!, /станцию/);
  for (const w of machine) w.exercises[0].equipmentNote = "Блок 1";
  assert.equal(analyze(machine)?.repeat?.phase, "finish");
  machine[0].exercises[0].equipmentNote = "Блок 2";
  assert.equal(analyze(machine)?.repeat, undefined);
  const body = [1, 2, 3].map(d => visit(d, [row("finish", { weight: 0 })], "pullup"));
  assert.equal(analyze(body)?.trial, undefined);
  for (const w of body) w.exercises[0].bodyMassKg = 82;
  assert.ok(analyze(body)?.trial);
  body[1].exercises[0].bodyMassKg = 85;
  assert.equal(analyze(body)?.trial, undefined);
});

test("Три дня против трёх: сравниваем частоту, только если та же позиция, вес, повторы и запас", () => {
  const records = [1, 2, 3, 4, 5, 6].map(d => visit(d, [row(), row(d < 4 ? "early" : "even")]));
  const result = analyze(records);
  assert.equal(result?.days.length, 5);
  assert.equal(result?.comparison?.first.date, records[0].date);
  assert.equal(result?.comparison?.phase, "early");
  assert.equal(result?.comparison?.after, 0);
  for (const patch of [{ reps: 6 }, { rir: 1 }, { weight: 55 }, { hardestPhase: undefined }]) {
    const list = structuredClone(records);
    Object.assign(list[4].exercises[0].sets[1], patch);
    assert.equal(analyze(list)?.comparison, undefined);
  }
  records[5].exercises[0].sets.reverse();
  assert.equal(analyze(records)?.comparison, undefined);
  const paired = records.slice(0, 3);
  paired[0].exercises[0].supersetId = "pair";
  assert.equal(analyze(paired)?.trial, undefined);
  assert.match(analyze(paired)?.issue ?? "", /суперсет/);
});

test("Разгрузка, старые дни, будущие отметки и перезаписанные версии не создают сигнал", () => {
  const old = visit(1);
  old.date = "2026-08-01";
  old.createdAt = "2026-08-01T10:00:00Z";
  const later = visit(10);
  later.createdAt = "2026-11-10T15:00:00Z";
  const easy = visit(6);
  easy.name = "Жим (разгрузка)";
  const prev = visit(4);
  const corrected = { ...visit(4, [row()]), id: prev.id, revision: 3 };
  const result = analyze([visit(3), prev, old, later, visit(11), easy, corrected, visit(8)]);
  assert.deepEqual(result?.days.map(d => d.phase), ["early", "missing", "early"]);
  assert.equal(result?.trial, undefined);
});
