import test from "node:test";
import assert from "node:assert/strict";
import { sessionMuscleLoad, withSetRom } from "../src/domain/SessionMuscleLoad";
import { MuscleReadiness } from "../src/domain/MuscleReadiness";
import { BiomechanicsEngine } from "../src/domain/BiomechanicsEngine";
import { TrainingVolume } from "../src/domain/TrainingVolume";
import { setEmphasis } from "../src/domain/MuscleEmphasis";
import { DEFAULT_SETTINGS, exerciseById, makeExerciseEntry, makeWorkout } from "../src/lib/model";
import type { SetEntry, Workout, WorkoutExercise } from "../src/lib/types";

const now = new Date("2026-11-11T12:00:00Z");
const work = (patch: Partial<SetEntry> = {}): SetEntry => ({
  id: crypto.randomUUID(), weight: 60, reps: 8, rir: 2, done: true, warmup: false, ...patch,
});
const entry = (id: string, ...sets: SetEntry[]): WorkoutExercise => ({ ...makeExerciseEntry(id), sets });
const workout = (...exercises: WorkoutExercise[]): Workout => ({ ...makeWorkout([], [], "UTC"), date: "2026-11-11", exercises, createdAt: now.toISOString() });
const report = (w: Workout, history: Workout[] = []) => sessionMuscleLoad(w, history, DEFAULT_SETTINGS, now);

test("Снятые стоп-сетом строки не остаются в плане мышц и не сдвигают номер следующего рабочего подхода", () => {
  const removed = work({ done: false, droppedBy: "stop_set" });
  const w = workout(entry("bench", work(), removed, work()), entry("triceps-push", work({ done: false, droppedBy: "stop_set" })));
  const { planned, done, editable, zones } = report(w);
  assert.deepEqual([planned, done], [2, 2]);
  assert.deepEqual(editable.map(item => item.number), [1, 2]);
  assert.equal(zones.find(z => z.id === "chest")!.directPlan, 2);
  const tri = zones.find(z => z.id === "triceps")!;
  assert.deepEqual([tri.directPlan, tri.indirectPlan, tri.sources.length, tri.sources[0].planned], [0, 2, 1, 2]);
});

test("Список тренировки и недельная цель отделены от пересечения прямой работы и помощи", () => {
  const w = workout(entry("bench", work(), work({ rir: 4 }), work({ rir: null })),
    entry("triceps-push", work(), work(), work({ done: false, reps: 0, weight: 0 })));
  const { zones, done, planned } = report(w);
  assert.deepEqual([done, planned], [5, 6]);
  const tri = zones.find(z => z.id === "triceps")!;
  assert.deepEqual([tri.direct, tri.indirect, tri.equivalents, tri.directPlan, tri.indirectPlan], [2, 3, 3.5, 3, 3]);
  assert.deepEqual([tri.weeklyDirect, tri.close, tri.missingRir], [2, 3, 1]);
  assert.deepEqual(tri.overlap, ["Трёхглавая плеча"]);
  assert.equal(tri.sources[0].catalog.lengthened, 0, "акцент груди в жиме не переходит на трицепс");
  assert.equal(tri.sources[1].catalog.mid, 2);
  assert.equal(zones.find(z => z.id === "chest")!.sources[0].catalog.lengthened, 3);
  assert.ok(!zones.some(z => z.id === "back"), "стабилизация не закрывает цель");
});

test("Положение по каталогу: тяга и хип-траст перекрываются по ягодицам, но работают с разным акцентом", () => {
  const w = workout(entry("rdl", work(), work()), entry("barbell-hip-thrust", work()));
  const { zones, stabilization } = report(w);
  const glutes = zones.find(z => z.id === "glutes")!;
  assert.deepEqual(glutes.sources.map(s => [s.catalog.lengthened, s.catalog.shortened]), [[2, 0], [0, 1]]);
  assert.deepEqual(glutes.overlap, ["Большая ягодичная", "Большая приводящая"]);
  assert.equal(glutes.equivalents, 3);
  assert.equal(zones.find(z => z.id === "hamstrings")!.equivalents, 2.5);
  assert.equal(stabilization.find(s => s.name === "Пресс")?.count, 3);
  const load = MuscleReadiness.fromWorkoutsV2([w], w.date, "UTC", now).find(g => g.id === "glutes")!;
  assert.deepEqual(load.emphasis, { lengthened: 17.6, shortened: 6.5, catalogSets: 3, recordedSets: 0 });
  assert.equal(load.residualLoadIndex, 24.1);
  assert.match(MuscleReadiness.describeEmphasis(load), /по каталогу/);
});

test("Акцент строки приоритетнее упражнения; сброс возвращает прежнее значение, хват и остальные строки не меняются", () => {
  const first = work({ execution: { grip: "узкий" } });
  const second = work({ execution: { rom: "custom" } });
  const e = entry("bench", first, second, work({ execution: { rom: "full" } }));
  e.execution = { rom: "lengthened_partial" };
  const edited = withSetRom(first, "shortened_partial");
  const w = workout({ ...e, sets: [edited, ...e.sets.slice(1)] });
  const source = report(w).zones.find(z => z.id === "chest")!.sources[0];
  assert.deepEqual(source.recorded, { lengthened: 0, shortened: 1 });
  assert.equal(source.catalog.lengthened, 1);
  assert.deepEqual(withSetRom(edited, undefined), first);
  assert.equal(withSetRom(second, undefined).execution, undefined);
  assert.deepEqual(first.execution, { grip: "узкий" });
  assert.equal(report(workout(e)).zones[0].sources[0].recorded.lengthened, 1);
  assert.equal(second.execution?.rom, "custom");
});

test("Частичная амплитуда остаётся в нагрузке, но не даёт ни обычный, ни скорректированный по RIR максимум", () => {
  const e = entry("bench", work());
  e.execution = { rom: "lengthened_partial" };
  for (const set of [e.sets[0], withSetRom(e.sets[0], "shortened_partial")]) {
    assert.equal(TrainingVolume.e1rm(set, e), null);
    assert.equal(BiomechanicsEngine.setProfile(e, set).rirAdjustedE1rm, null);
    assert.equal(report(workout({ ...e, sets: [set] })).zones[0].direct, 1);
  }
  const full = withSetRom(e.sets[0], "full");
  assert.ok(TrainingVolume.e1rm(full, e));
  assert.ok(BiomechanicsEngine.setProfile(e, full).rirAdjustedE1rm);
});

test("Индекс по положениям затухает вместе с суммой, а помощь и стабилизация не получают чужой акцент", () => {
  const w = workout(entry("bench", work({ execution: { rom: "shortened_partial" } }), work({ execution: { rom: "lengthened_partial" } })));
  const later = new Date(now.getTime() + 32 * 3600000);
  const groups = MuscleReadiness.fromWorkoutsV2([w], "2026-11-12", "UTC", later);
  const chest = groups.find(g => g.id === "chest")!;
  assert.equal(chest.residualLoadIndex, 6.5);
  assert.equal(chest.emphasis.recordedSets, 2);
  assert.equal(chest.emphasis.lengthened + chest.emphasis.shortened, chest.residualLoadIndex);
  assert.ok(Math.abs(chest.emphasis.shortened - 3.25) < 0.1 && Math.abs(chest.emphasis.lengthened - 3.25) < 0.1);
  assert.match(MuscleReadiness.describeEmphasis(chest), /по записи/);
  assert.ok(groups.filter(g => g.id !== "chest").every(g => !MuscleReadiness.describeEmphasis(g)));
});

test("Пересечение требует общей мышцы и стороны, а не только названия зоны", () => {
  const left = work({ performedSides: "left" });
  const right = work({ performedSides: "right" });
  const arms = report(workout(entry("curl", left), entry("curl-bar", right))).zones.find(z => z.id === "biceps")!;
  assert.deepEqual(arms.overlap, []);
  const shoulders = report(workout(entry("lateral", work()), entry("rear-delt-fly", work()))).zones.find(z => z.id === "shoulders")!;
  assert.deepEqual(shoulders.overlap, []);
});

test("В календарной неделе не дублируем редактируемую запись и берём последнюю версию до фильтра дат", () => {
  const w = workout(entry("bench", work()));
  const monday = { ...workout(entry("bench", work(), work())), date: "2026-11-09" };
  const moved = { ...monday, id: "moved" };
  const history = [w, monday, moved, { ...moved, revision: 3, date: "2026-11-08" }, { ...monday, id: "future", date: "2026-11-12" }];
  assert.equal(report(w, history).zones[0].weeklyDirect, 3);
  assert.equal(report({ ...w, date: "2026-11-12" }).done, 0);
  assert.equal(report({ ...w, date: "" }).eligible, false);
  assert.equal(report(workout()).zones.length, 0);
});

test("Не считаем разминку, повторяющуюся строку, неверные записи и неподтверждённые цели", () => {
  const one = work();
  const w = workout(entry("rdl", one, one, work({ warmup: true }), work({ weight: 0 }), work({ reps: -1 }), work({ done: false })));
  const { done, planned, zones, invalid } = report(w);
  assert.deepEqual([done, planned, invalid], [1, 4, 2]);
  assert.equal(zones.find(z => z.id === "hamstrings")!.direct, 1);
  assert.equal(zones.find(z => z.id === "glutes")!.directPlan, 4);
});

test("Для неизвестной техники, архива и работы на время не назначаем растяжение по названию", () => {
  const e = entry("bench", work());
  const bench = exerciseById("bench")!;
  const partial = withSetRom(work(), "lengthened_partial");
  assert.equal(setEmphasis(e, work({ execution: { startAngle: 30 } }), bench), undefined);
  assert.equal(setEmphasis(e, work(), exerciseById("bench", 1)!), undefined);
  assert.equal(setEmphasis(e, partial, { ...bench, recording: { ...bench.recording, type: "duration" } }), undefined);
  const hold = exerciseById("crunch")!;
  const timed = workout({ exerciseId: "custom:hold:1", catalogRevision: 3,
    externalDefinition: { ...hold, id: "custom:hold:1", familyId: "hold", name: "Планка", catalogRevision: 3,
      custom: { familyId: "hold", declaredZones: ["core"] }, recording: { ...hold.recording, type: "duration", e1rmEligible: false } },
    sets: [work({ weight: 0, durationSeconds: 30, reps: 1, rir: 0 })] });
  const row = report(timed).zones[0];
  assert.deepEqual([row.timed, row.missingRir, row.close], [1, 0, 0]);
  assert.equal(report(timed).editable.length, 0);
});
