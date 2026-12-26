import test from "node:test";
import assert from "node:assert/strict";
import { SessionComparison } from "../src/domain/SessionComparison";
import { EXERCISES, makeWorkout, progressKey, type SetEntry, type Workout } from "../src/lib/model";

function workout(day: string, ...ids: string[]): Workout {
  const w = makeWorkout(ids, [], "UTC");
  w.date = `2026-10-${day}`;
  w.createdAt = `${w.date}T10:00:00Z`;
  w.exercises.forEach(e => { e.sets = [set(8)]; });
  return w;
}
const set = (reps: number, patch: Partial<SetEntry> = {}): SetEntry => ({
  id: crypto.randomUUID(), weight: 80, reps, done: true, warmup: false, rir: 2, ...patch,
});

test("Итоги: у каждого движения своя дата; одинаковый максимум не скрывает два повтора в конце серии", () => {
  const older = workout("01", "bench", "squat");
  const press = workout("05", "bench");
  const squat = workout("07", "squat");
  const current = workout("09", "bench", "squat", "body-squat");
  press.exercises[0].sets = [set(8), set(7), set(6), set(16, { weight: 50 })];
  current.exercises[0].sets = [set(15, { warmup: true }), set(8), set(8), set(7), set(20, { weight: 50 })];
  const result = SessionComparison.compare(current, [older, squat, current, press], "UTC")!;
  const bench = result.exercises.find(e => e.key === progressKey(current.exercises[0]))!;
  assert.equal(bench.previous, press);
  assert.equal(bench.currentLabel, "80 × 8");
  assert.equal(bench.totalDelta, 2);
  assert.equal(bench.improved, true);
  assert.deepEqual(bench.after.sets.map(s => s.reps), [8, 8, 7]);
  assert.equal(result.exercises.find(e => e.key === progressKey(current.exercises[1]))?.previous, squat);
  assert.equal(result.baselines[0].key, progressKey(current.exercises[2]));
});

test("Рекорд повторов требует прошлого результата именно на этом весе, а не просто роста с прошлой недели", () => {
  const old = workout("01", "bench");
  old.exercises[0].sets = [set(3, { weight: 85 }), set(10)];
  const recent = workout("04", "bench");
  const current = workout("05", "bench");
  const facts = () => SessionComparison.compare(current, [recent, old], "UTC")!.exercises[0];
  current.exercises[0].sets = [set(10)];
  assert.equal(facts().trend, "up");
  assert.equal(facts().bestAtLoad, false);
  current.exercises[0].sets = [set(11)];
  assert.equal(facts().bestAtLoad, true);
  current.exercises[0].sets = [set(11, { weight: 90 })];
  assert.equal(facts().bestAtLoad, false);
  assert.equal(SessionComparison.compare(current, [], "UTC")!.baselines[0].bestAtLoad, false);
});

test("Итоги: одинаковая программа имеет приоритет отдельно для каждого движения, затем последний доступный вариант", () => {
  const both = workout("01", "bench", "squat");
  const plan = { ...workout("03", "bench"), routineId: "push" };
  const other = workout("05", "bench", "squat");
  const current = { ...workout("07", "bench", "squat"), routineId: "push" };
  const result = SessionComparison.compare(current, [other, plan, both], "UTC")!;
  assert.equal(result.previousId, plan.id);
  assert.deepEqual(result.exercises.map(r => r.previous.id).sort(), [other.id, plan.id].sort());
});

test("Итоги: незавершённые, разгрузка, разминка, поздние записи, повторы ID и неподходящая амплитуда не становятся базой", () => {
  const older = workout("02", "bench");
  const deload = { ...workout("06", "bench"), name: "Верх [Разгрузка]" };
  const superseded = workout("07", "bench");
  const partial = workout("08", "bench");
  partial.exercises[0].sets[0].execution = { rom: "shortened_partial" };
  const current = workout("09", "bench");
  const later = { ...workout("09", "bench"), createdAt: "2026-10-09T14:00:00Z" };
  const tied = workout("09", "bench");
  const actual = set(9);
  current.exercises[0].sets = [set(16, { weight: 100, warmup: true }), set(20, { kind: "dropset" }),
    actual, actual, set(20, { done: false }), set(10, { execution: { rom: "lengthened_partial" } })];
  const all = [deload, { ...workout("08", "bench"), name: "Верх (разгрузка)" }, later, tied, current, older,
    superseded, { ...superseded, date: "2026-10-12", revision: 3 }, partial];
  const snapshot = structuredClone(all);
  const result = SessionComparison.compare(current, all, "UTC")!;
  assert.equal(result.exercises.length, 1);
  assert.equal(result.exercises[0].previous, older);
  assert.deepEqual(result.exercises[0].after.sets, [actual]);
  assert.equal(result.baselines.length, 1);
  assert.deepEqual(all, snapshot);
  assert.equal(SessionComparison.compare(deload, all, "UTC"), null);
});

test("Итоги: смена веса и повторов, разнонаправленные изменения и лишний подход не превращаются в однозначный рост", () => {
  const before = workout("02", "bench");
  const after = workout("03", "bench");
  const row = () => SessionComparison.compare(after, [before], "UTC")!.exercises[0];
  before.exercises[0].sets = [set(8), set(7)];
  after.exercises[0].sets = [set(8), set(7), set(6)];
  assert.equal(row().totalDelta, null);
  assert.equal(row().improved, false);
  after.exercises[0].sets = [set(9), set(5)];
  assert.equal(row().totalDelta, -1);
  assert.equal(row().trend, "mixed");
  after.exercises[0].sets = [set(6, { weight: 90 }), set(6, { weight: 90 })];
  assert.equal(row().totalDelta, null);
  assert.equal(row().trend, "mixed");
  assert.equal(row().improved, false);
});

test("Итоги: станция без идентификатора не даёт подтверждённой прибавки, помощь направлена обратно, длительность — в секундах", () => {
  const assist = EXERCISES.find(e => e.recording.loadMode === "assisted_bodyweight")!.id;
  const hold = EXERCISES.find(e => e.id === "pushup")!;
  const before = workout("01", assist, "triceps-push", "pushup");
  const after = workout("09", assist, "triceps-push", "pushup");
  for (const w of [before, after]) {
    w.exercises[2] = { ...w.exercises[2], exerciseId: "custom:hold:1", catalogRevision: 3,
      externalDefinition: { ...hold, id: "custom:hold:1", name: "Планка", catalogRevision: 3,
        custom: { familyId: "hold", declaredZones: ["core"] }, recording: { ...hold.recording, type: "duration" } } };
    w.exercises[0].equipmentNote = "гравитрон 1";
    w.exercises[0].sets = [set(8, { weight: 0, assistanceKg: w === before ? 20 : 15 })];
    w.exercises[1].sets = [set(w === before ? 8 : 10)];
    w.exercises[2].sets = [set(1, { weight: 0, durationSeconds: w === before ? 35 : 50 })];
  }
  const rows = SessionComparison.compare(after, [before], "UTC")!.exercises;
  assert.equal(rows.find(r => r.metricKind === "assistance")?.trend, "up");
  assert.equal(rows.find(r => r.metricKind === "load")?.trend, "station");
  assert.equal(rows.find(r => r.metricKind === "duration")?.deltaLabel, "+15 с");
});
