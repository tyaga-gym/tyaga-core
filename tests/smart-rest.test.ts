import test from "node:test";
import assert from "node:assert/strict";
import { LockScreenWorkout } from "../src/domain/LockScreenWorkout";
import { priorHardWork, RestLoadHistory } from "../src/domain/RestLoadHistory";
import { newDraft } from "../src/lib/draft";
import { SmartRestPlanner } from "../src/domain/SmartRestPlanner";
import { WorkoutSetRest } from "../src/domain/WorkoutSetRest";
import { ANATOMICAL_MUSCLES, exerciseById, makeExerciseEntry, makeWorkout } from "../src/lib/model";
import type { Exercise, SetEntry } from "../src/lib/types";

const planner = new SmartRestPlanner();
const base = { fallbackSeconds: 100, inDeload: false };
const work = (patch: Partial<SetEntry> = {}): SetEntry => ({
  id: crypto.randomUUID(), weight: 60, reps: 8, rir: null, done: true, warmup: false, ...patch,
});
const entry = (id: string, ...sets: SetEntry[]) => ({ ...makeExerciseEntry(id), sets });
const ex = (id: string) => exerciseById(id)!;

test("Отдых: подтягивания не становятся подсобкой из-за низкой осевой нагрузки", () => {
  for (const id of ["pullup", "pullup-weighted", "bench", "dip-weighted"]) {
    assert.equal(planner.classify(ex(id)), "compound", id);
  }
  for (const id of ["db-row", "row-chest-supported", "legpress", "hack-squat"]) {
    assert.match(planner.recommend(ex(id)).label, /Многосуставное с опорой/, id);
  }
  assert.match(planner.recommend(ex("lat-pulldown")).label, /в тренажёре/);
  assert.match(planner.recommend(ex("squat")).label, /Тяжёлое многосуставное/);
  assert.match(planner.recommend(ex("lateral-machine")).label, /Изолирующее/);
  assert.equal(planner.recommend(ex("pullup-weighted"), work({ weight: 40, reps: 4, rir: 0 })).seconds, 180);
  assert.equal(planner.recommend(ex("lat-pulldown"), work({ reps: 10, rir: 3 })).seconds, 90);
});

test("Запас, силовые повторы и разгрузка: RIR 0 отличается от пропуска, лёгкая тройка не считается тяжёлой", () => {
  const bench = ex("bench");
  assert.deepEqual([null, 4, 2, 1, 0, NaN, -1].map(rir => planner.recommend(bench, work({ rir })).seconds),
    [120, 120, 120, 135, 150, 120, 120]);
  assert.equal(planner.recommend(bench, work({ reps: 3, rir: 5 })).seconds, 120);
  assert.equal(planner.recommend(bench, work({ warmup: true, reps: 3, rir: 0 })).seconds, 60);
  assert.equal(new SmartRestPlanner({ inDeload: true }).recommend(bench, work({ reps: 3, rir: 0 })).seconds, 90);
  assert.equal(new SmartRestPlanner(base).recommend(undefined, work()).seconds, 100);
});

test("Планка и работа на время: ни технический повтор, ни старый RIR не включают силовой режим", () => {
  const plank: Exercise = { ...ex("pushup"), name: "Планка", recording: { ...ex("pushup").recording, type: "duration" } };
  const hold = work({ durationSeconds: 30, weight: 0, reps: 1, rir: 0 });
  const short = planner.recommend(plank, hold);
  assert.match(short.label, /Статическое/);
  assert.equal(short.seconds, 60);
  assert.equal(planner.recommend(plank, { ...hold, reps: 12, rir: null }).seconds, short.seconds);
  assert.ok(planner.recommend(plank, { ...hold, durationSeconds: 90 }).seconds > short.seconds);
  assert.match(planner.recommend({ ...plank, name: "Бег" }, { ...hold, distanceKm: 1 }).label, /На время/);
  assert.equal(planner.recommend(undefined, hold).seconds, 60);
});

test("Считаются только уже отмеченные тяжёлые подходы, даже при выполнении не по порядку", () => {
  const current = work({ done: false });
  const first = work({ rir: 1 });
  const second = work({ rir: 2 });
  const rest = (...sets: SetEntry[]) => WorkoutSetRest.forSet(entry("bench", current, ...sets), 0, false, base);
  assert.equal(rest(first, second).seconds, 135);
  assert.equal(rest(first, first, current).seconds, 120);
  assert.equal(rest(first, { ...second, done: false }, work({ rir: 0, warmup: true }), work({ rir: null }),
    work({ weight: 0, rir: 0 }), work({ rir: 3 }), work({ rir: 0, kind: "myorep" })).seconds, 120);
  assert.equal(WorkoutSetRest.forSet(entry("bench", current, first, second), 0, true, base).seconds, 45);
  assert.equal(WorkoutSetRest.forSet(entry("lateral-machine", current), 0, true, base).seconds, 15);
  assert.equal(WorkoutSetRest.forSet(entry("bench", current, first, second), 0, false, { ...base, inDeload: true }).seconds, 90);
  assert.equal(current.done, false);
});

test("Работа той же мышцы учитывается, а несвязанные упражнения не удлиняют паузу", () => {
  const bench = entry("bench", work({ done: false }));
  const hard = Array.from({ length: 4 }, () => work({ rir: 1 }));
  const rest = (id: string) => WorkoutSetRest.forSet(bench, 0, false, { ...base, exercises: [bench, entry(id, ...hard)] });
  assert.equal(rest("incline-bar").seconds, 135);
  assert.equal(rest("squat").seconds, 120);
});

const hardSets = (length: number, patch: Partial<SetEntry> = {}) =>
  Array.from({ length }, () => work({ rir: 2, ...patch }));
const after = (target: ReturnType<typeof entry>, ...earlier: ReturnType<typeof entry>[]) =>
  WorkoutSetRest.forSet(target, 0, false, { ...base, exercises: [...earlier, target] });

test("Обычный жим: трицепс получает полподхода и не становится целью самого жима", () => {
  const triceps = entry("triceps-push", work());
  const bench = entry("bench", ...hardSets(4));
  assert.equal(after(triceps, bench).seconds, 75);
  assert.equal(after(entry("bench", work()), entry("triceps-db", ...hardSets(8))).seconds, 120);
  assert.equal(after(triceps, bench, entry("triceps-db", ...hardSets(1))).seconds, 75);
  const mixed = after(triceps, bench, entry("triceps-db", ...hardSets(2)));
  assert.equal(mixed.seconds, 90);
  assert.match(mixed.reason, /трицепс.*косвенн.*0,5/i);
  const direct = after(triceps, entry("close-grip-bench", ...hardSets(4)));
  assert.equal(direct.seconds, 90);
  assert.match(direct.reason, /трицепс/i);
  assert.doesNotMatch(direct.reason, /косвенн/i);
});

test("Помощники: 8 тяг дают 4 эквивалента, несколько сгибателей и разные цели не суммируются", () => {
  const curls = entry("curl", work());
  assert.equal(after(curls, entry("lat-pulldown", ...hardSets(7))).seconds, 75);
  const pulls = entry("lat-pulldown", ...hardSets(8));
  assert.equal(after(curls, pulls).seconds, 90);
  assert.equal(after(entry("incline-bar", work()), entry("fly", ...hardSets(2)), entry("triceps-db", ...hardSets(2))).seconds, 120);
  const priorWork = priorHardWork([pulls], curls, curls.sets[0], ex("curl"), false);
  const full = planner.recommend(ex("curl"), work({ reps: 4, rir: 0.5 }), { load: "heavier", priorWork });
  assert.match(full.reason, /сгибатели рук.*0,5/i);
});

test("Смена фазы не меняет вес подхода при зачёте накопленной работы", () => {
  const target = entry("triceps-push", work());
  for (const rom of ["full", "lengthened_partial", "shortened_partial"] as const) {
    const prior = (n: number) => entry("triceps-db", ...hardSets(n, { execution: { rom } }));
    assert.equal(after(target, prior(3)).seconds, 75);
    assert.equal(after(target, prior(4)).seconds, 90);
  }
});

test("С любым названием мышцы и всеми поправками текст причины не длиннее 240 знаков", () => {
  for (const { id } of ANATOMICAL_MUSCLES) {
    const full = planner.recommend(ex("bench"), work({ reps: 4, rir: 1 / 700000 }), {
      load: "heavier", priorWork: { muscleId: id, assisted: true },
    });
    assert.ok(full.reason.length <= 240, full.reason);
    assert.match(full.reason, /косвенные.*0,5/);
  }
});

test("Пучки дельт не смешиваются; стабилизация плеча и лопаток в жиме не даёт зачёт", () => {
  const front = entry("fly", ...hardSets(8));
  const rear = entry("rear-delt-fly", ...hardSets(4));
  assert.equal(after(entry("lateral", work()), front, rear).seconds, 75);
  assert.equal(after(entry("facepull-er", work()), entry("bench", ...hardSets(8))).seconds, 75);
  const press = after(entry("ohp", work()), front);
  assert.equal(press.seconds, 135);
  assert.match(press.reason, /передняя дельта.*0,5/i);
  assert.equal(after(entry("ohp", work()), entry("lateral", ...hardSets(2)), entry("fly", ...hardSets(4))).seconds, 120);
});

test("Для парного движения порог проверяется отдельно на каждой стороне, отметка подхода важнее карточки", () => {
  const both = entry("row-single-cable", work());
  const left = { ...entry("db-row", ...hardSets(2)), performedSides: "left" as const };
  const right = { ...entry("db-row", ...hardSets(2, { performedSides: "right" })), performedSides: "left" as const };
  const paired = entry("db-row", ...hardSets(2));
  assert.equal(after(both, left, right).seconds, 90);
  assert.equal(after(both, paired).seconds, 90);
  assert.equal(after(both, left, paired).seconds, 105);
  assert.equal(after(entry("row-single-cable", work({ performedSides: "right" })), left, paired).seconds, 90);
  assert.equal(after(entry("row-single-cable", work({ performedSides: "right" })), right, paired).seconds, 105);
});

test("Один зачёт по сильнейшей роли, а совпадение движения остаётся приоритетным и не удваивает надбавку", () => {
  const def = ex("triceps-db");
  const role = def.muscles[0];
  const snapshot: Exercise = { ...def, id: "custom:tri", catalogRevision: 3,
    custom: { familyId: "tri", declaredZones: ["triceps"] },
    muscles: [{ ...role, role: "assistant" }, role, { ...role, role: "stabilizer" }, role] };
  const custom = (n: number) => ({ exerciseId: snapshot.id, catalogRevision: 3 as const, externalDefinition: snapshot, sets: hardSets(n) });
  const triceps = entry("triceps-push", work());
  assert.equal(after(triceps, custom(3)).seconds, 75);
  assert.equal(after(triceps, custom(4)).seconds, 90);
  const same = after(entry("triceps-push", work(), ...hardSets(2)), custom(4));
  assert.equal(same.seconds, 90);
  assert.match(same.reason, /2\+ тяжёлых подхода этого упражнения/);
});

test("При общем зачёте фильтруем повторы записей, некорректные подходы и неподтверждённый запас v2", () => {
  const target = entry("triceps-push", work());
  const valid = hardSets(3);
  const noise = entry("triceps-db", ...valid, valid[0], work({ rir: 0, warmup: true }), work({ rir: 1, durationSeconds: 30 }),
    work({ rir: 0, reps: 0 }), work({ rir: 0, kind: "dropset" }), work({ rir: 3 }), work({ rir: 2, done: false }), work());
  assert.equal(after(target, noise).seconds, 75);
  const v2 = (prior: SetEntry[]) => WorkoutSetRest.forSet(target, 0, false,
    { ...base, v2: true, exercises: [entry("triceps-db", ...prior), target] });
  assert.equal(v2(hardSets(4)).seconds, 75);
  assert.equal(v2(hardSets(4, { laidV2: { rirSource: "explicit" } })).seconds, 90);
});

const current = { ...makeWorkout([], [], "UTC"), date: "2026-11-09" };
const previous = { ...makeWorkout([], [], "UTC"), date: "2026-11-01" };

test("Относительная тяжесть: недавние рабочие подходы, а не случайный рекорд или чужая амплитуда", () => {
  const bench = entry("bench", work({ reps: 4, weight: 85, done: false }));
  const reference = { ...previous, exercises: [entry("bench", work({ weight: 80, reps: 6, rir: 1 }))] };
  const rest = (...history: typeof reference[]) => WorkoutSetRest.forSet(bench, 0, false,
    { ...base, loads: new RestLoadHistory(history, current) });
  assert.equal(rest().seconds, 150);
  assert.equal(rest(reference).seconds, 165);
  assert.match(rest(reference).reason, /85% расчётного 1ПМ/);
  for (const patch of [{ id: current.id }, { date: "2026-11-10" }, { date: "2026-08-21" }, { name: "Верх [Разгрузка]" }]) {
    assert.equal(rest({ ...reference, ...patch }).seconds, 150);
  }
  for (const patch of [{ done: false }, { warmup: true }, { rir: null }, { execution: { rom: "shortened_partial" as const } },
    { kind: "dropset" as const }, { rir: 5 }]) {
    const revised = { ...reference, revision: 3, exercises: [entry("bench", { ...reference.exercises[0].sets[0], ...patch })] };
    assert.equal(rest(reference, revised).seconds, 150);
  }
  bench.sets[0].weight = 50;
  assert.equal(rest(reference).seconds, 150);
});

test("Подтягивания: считаем массу тела плюс груз или минус помощь, а не одни блины", () => {
  const compare = (id: string, before: Partial<SetEntry>, after: Partial<SetEntry>, mass?: number) => {
    const station = id === "pullup-assisted" ? { machineInstanceId: "gravitron" } : {};
    const prior = { ...entry(id, work(before)), ...station, bodyMassKg: 80 };
    const live = { ...entry(id, work(after)), ...station, bodyMassKg: mass };
    const loads = new RestLoadHistory([{ ...previous, exercises: [prior] }], current);
    return WorkoutSetRest.forSet(live, 0, false, { ...base, loads });
  };
  assert.equal(compare("pullup-weighted", { weight: 20 }, { weight: 30 }, 80).seconds, 135);
  assert.equal(compare("pullup-weighted", { weight: 20 }, { weight: 30 }, 70).seconds, 120);
  assert.equal(compare("pullup-weighted", { weight: 20 }, { weight: 30 }).seconds, 120);
  assert.equal(compare("pullup-assisted", { weight: 0, assistanceKg: 20 }, { weight: 0, assistanceKg: 10 }, 80).seconds, 105);
  assert.equal(compare("pullup-assisted", { weight: 0, assistanceKg: 20 }, { weight: 0, assistanceKg: 30 }, 80).seconds, 90);
});

test("Вес стека сравним только на том же тренажёре, с той же настройкой и стороной", () => {
  const prior = { ...entry("row-single-cable", work({ weight: 20 })), machineInstanceId: "A", performedSides: "left" as const };
  const live = { ...prior, sets: [work({ weight: 25 })] };
  const loads = new RestLoadHistory([{ ...previous, exercises: [prior] }], current);
  const rest = (patch: Partial<ReturnType<typeof entry>>) => WorkoutSetRest.forSet({ ...live, ...patch }, 0, false, { ...base, loads });
  assert.equal(rest({}).seconds, 105);
  assert.equal(rest({ machineInstanceId: "B" }).seconds, 90);
  assert.equal(rest({ performedSides: "right" }).seconds, 90);
  assert.equal(rest({ execution: { grip: "нейтральный" } }).seconds, 90);
  const unidentified = { ...live, machineInstanceId: undefined };
  const anonymousLoads = new RestLoadHistory([{ ...previous, exercises: [{ ...prior, machineInstanceId: undefined }] }], current);
  assert.equal(WorkoutSetRest.forSet(unidentified, 0, false, { ...base, loads: anonymousLoads }).seconds, 90);
  for (const id of ["meadows-row", "landmine-row"]) assert.equal(planner.classify(ex(id)), "compound");
});

test("Блокировка: у всех шагов те же поправки, что в открытой тренировке, и исходное пояснение после возврата", () => {
  const start = Date.parse(`${current.date}T10:00:00Z`);
  const sets = Array.from({ length: 3 }, () => work({ weight: 85, reps: 4, rir: 1, done: false }));
  const live = entry("bench", ...sets);
  const d = newDraft({ ...current, exercises: [live] }, false, start);
  const history = [{ ...previous, exercises: [entry("bench", work({ weight: 80, reps: 6, rir: 1 }))] }];
  const queue = LockScreenWorkout.plan(d, "A", { settings: { restSeconds: 100 }, history }, start)!;
  assert.deepEqual(queue.steps.map(s => s.restSeconds), [180, 180, 195]);
  const loads = new RestLoadHistory(history, current);
  let draft = d;
  for (const [i, step] of queue.steps.entries()) {
    const rest = WorkoutSetRest.forSet(draft.workout.exercises[0], i, false, { ...base, loads });
    assert.equal(step.restSeconds, rest.seconds);
    const at = start + (i + 1) * 240000;
    draft = LockScreenWorkout.apply(draft, "A", [{ ...queue, completedAt: at, id: `tap${i}`, step }], at)!;
    assert.deepEqual(draft.restRecommendation, { seconds: rest.seconds, label: rest.label, reason: rest.reason });
    assert.equal(draft.restUntil, at + rest.seconds * 1000);
  }
  assert.ok(sets.every(s => !s.done));
});
