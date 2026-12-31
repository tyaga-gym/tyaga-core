import assert from "node:assert/strict";
import test from "node:test";
import { adaptationGroups } from "../src/domain/AdaptationGroups";
import { MuscleReadiness } from "../src/domain/MuscleReadiness";
import { entrySpec, exerciseById } from "../src/lib/catalog";
import type { SetEntry, V2SetPlan, Workout } from "../src/lib/types";

const today = "2028-03-06";
const zone = "Europe/Astrakhan";
const now = new Date("2028-03-05T20:05:00Z"); // 00:05 по местному времени.
const empty = { direct: 0, indirect: 0, hard: 0, unknownRir: 0, days: 0 };
function session(id: string, date: string, exercise: string, ...rows: Partial<SetEntry>[]): Workout {
  const sets = rows.map((row, i) => ({ id: `set-${i}`, weight: 20, reps: 8, rir: 2, done: true, warmup: false, ...row }));
  return { id, name: id, date, timeZone: zone, notes: "", duration: 30, exercises: [{ ...entrySpec(exercise), sets }] };
}
const readiness = (workouts: Workout[]) => MuscleReadiness.fromWorkoutsV2(workouts, today, zone, now);
const report = (workouts: Workout[]) => adaptationGroups(workouts, today, zone, now, readiness(workouts));

test("Семидневки по локальным датам через 29 февраля: все программы и свободные записи, дни не равны занятиям", () => {
  const journal = [
    session("за окном", "2028-02-21", "squat", {}),
    { ...session("старт", "2028-02-22", "bench", { rir: 4 }), routineId: "A" },
    session("конец", "2028-02-28", "bench", { rir: null }),
    { ...session("перенос", "2028-02-29", "bench", { rir: 3 }), routineId: "B", programDate: "2028-02-28" },
    session("свободная", today, "bench", { rir: 0 }, { rir: 4 }, { rir: null }),
    session("второе занятие", today, "triceps-push", { rir: 1 }),
    session("только раньше", "2028-02-22", "curl", {}),
    session("завтра", "2028-03-07", "squat", {}),
  ];
  const original = structuredClone(journal);
  const groups = report(journal);
  assert.deepEqual(groups.map(g => g.id), ["chest", "triceps", "biceps", "front_delts"]);
  assert.deepEqual(groups[0], {
    id: "chest", label: "Грудь", loaded: false,
    current: { direct: 4, indirect: 0, hard: 2, unknownRir: 1, days: 2 },
    previous: { direct: 2, indirect: 0, hard: 0, unknownRir: 1, days: 2 },
  });
  assert.deepEqual(groups[1].current, { direct: 1, indirect: 4, hard: 3, unknownRir: 1, days: 2 });
  assert.deepEqual(groups[2].current, empty);
  assert.deepEqual(groups[2].previous, { ...empty, direct: 1, days: 1, hard: 1 });
  assert.deepEqual(report([...journal].reverse()), groups);
  assert.deepEqual(journal, original);
});

test("Сначала последняя редакция, затем даты и часы: старая запись не возвращается, время изменения не считается временем нагрузки", () => {
  const old = session("завтра", "2028-03-02", "bench", {});
  const moved = { ...old, date: "2028-03-07", revision: 2 };
  const earlier = session("через минуту", "2028-03-03", "squat", {});
  const later = { ...earlier, date: today, updatedAt: "2028-03-05T20:01:00Z", createdAt: "2028-03-05T20:06:00Z" };
  const actual = { ...session("сейчас", today, "curl", {}, { id: "set-0" }), createdAt: now.toISOString(), updatedAt: "2028-03-09T12:00:00Z" };
  const journal = [moved, old, earlier, later, actual, actual];
  const groups = report(journal);
  assert.deepEqual(groups.map(g => g.id), ["biceps"]);
  assert.deepEqual(groups[0].current, { ...empty, direct: 1, days: 1, hard: 1 });
  assert.deepEqual(report([...journal].reverse()), groups);
});

test("Импорт через полночь остаётся в неделе старта, а ещё не окончившееся занятие не попадает никуда", () => {
  const wearable = { provider: "apple-health" as const, sourceName: "Часы", activityType: "HKWorkoutActivityTypeTraditionalStrengthTraining" as const,
    startedAt: "2028-02-28T19:50:00Z", endedAt: "2028-02-28T20:10:00Z", importedAt: now.toISOString(), heartRateSamples: 4 };
  const past = { ...session("граница", "2028-02-28", "leg-extension", {}), wearable };
  const future = { ...session("ещё идёт", "2028-03-05", "bench", {}), wearable: { ...wearable,
    startedAt: "2028-03-05T19:50:00Z", endedAt: "2028-03-05T20:10:00Z" } };
  const groups = report([past, future]);
  assert.deepEqual(groups.map(g => g.id), ["quads"]);
  assert.deepEqual(groups[0].current, empty);
  assert.deepEqual(groups[0].previous, { ...empty, direct: 1, days: 1, hard: 1 });
});

test("DUP: реальная разгрузка входит в объём, назначенный RIR не заменяет факт, пропуски и разминочные не входят", () => {
  const plan: V2SetPlan = { cycleId: "блок", scheduledDate: today, slot: "legs1", week: 6, wave: 1, stimulus: "H",
    role: "aux", index: 0, context: "тест", mode: "deload", target: { loadKg: 20, reps: 8, min: 6, max: 10, rir: 1, restSeconds: 90 } };
  const w = session("разгрузка", today, "leg-extension",
    { laidV2: { plan }, rir: 1 }, { laidV2: { plan, rirSource: "explicit" }, rir: 3 }, { rir: 5 },
    { done: false }, { warmup: true }, { droppedBy: "stop_set" }, { laidV2: { suppressed: true, rirSource: "explicit" } }, { reps: 0 });
  const hidden = session("скрытый", "2028-03-01", "rdl", { laidV2: { suppressed: true } });
  assert.deepEqual(report([hidden]), []);
  const groups = report([w, hidden]);
  assert.deepEqual(groups.map(g => g.id), ["quads"]);
  assert.deepEqual(groups[0].current, { direct: 3, indirect: 0, hard: 1, unknownRir: 1, days: 1 });
});

test("Только динамические роли V2, одна группа один раз за подход; остаточная нагрузка берётся из переданной оценки", () => {
  const journal = [session("спина", today, "row", {}, { rir: null }), session("ноги", today, "squat", {}, {}, {}, {}, {})];
  const items = readiness(journal);
  const groups = adaptationGroups(journal, today, zone, now, items);
  assert.ok(items.some(item => item.stabilizationSets10d > 0 && !item.directSets10d && !item.synergistSets10d));
  assert.deepEqual(groups.map(g => g.id), items.filter(item => item.directSets10d || item.synergistSets10d).map(item => item.id));
  for (const { id, current, previous, loaded } of groups) {
    const item = items.find(row => row.id === id)!;
    assert.deepEqual([current.direct, current.indirect, current.unknownRir], [item.directSets10d, item.synergistSets10d, item.imputedRirSets10d]);
    assert.deepEqual(previous, empty);
    assert.equal(loaded, item.residualLoadIndex !== null && !item.canTrain);
  }
  assert.equal(groups.find(g => g.id === "lats_upper_back")!.current.direct, 2);
  assert.equal(groups.find(g => g.id === "quads")!.loaded, true);
  const quads = items.find(item => item.id === "quads")!;
  assert.ok(adaptationGroups(journal, today, zone, now, [{ ...quads, residualLoadIndex: null, canTrain: false }]).every(g => !g.loaded));
  assert.deepEqual(adaptationGroups([], today, zone, now, items), []);
});

test("В работе на время нет ни запаса повторов, ни пропуска RIR даже с архивным значением", () => {
  const w = session("время", today, "crunch", { reps: 0, durationSeconds: 40, rir: 0 });
  const base = exerciseById("crunch")!;
  const id = "custom:hold:1";
  w.exercises[0] = { exerciseId: id, catalogRevision: 3, sets: w.exercises[0].sets,
    externalDefinition: { ...base, id, catalogRevision: 3, familyId: "hold", custom: { familyId: "hold", declaredZones: ["core"] },
      recording: { ...base.recording, type: "duration", e1rmEligible: false } } };
  assert.deepEqual(report([w]).find(g => g.id === "abs")!.current, { ...empty, direct: 1, days: 1 });
});
